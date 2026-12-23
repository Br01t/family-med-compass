import { type User } from "@supabase/supabase-js";
import { supabase } from "./supabase";
import { type Role } from "./mock-data";
import { addPatientDoc } from "./supabase-service";

import { type SubscriptionPlan } from "./subscription";
import { logger } from "@/lib/logger";

export interface UserProfile {
  uid: string;
  email: string;
  name: string;
  role: Role;
  /** Piano effettivo: anche quello del gruppo in cui si è invitati. */
  subscriptionPlan: SubscriptionPlan;
  /** Piano pagato in proprio: è quello che vale per i propri pazienti. */
  ownPlan: SubscriptionPlan;
  createdAt: string;
}

/**
 * Ottiene il profilo utente dalla tabella public.profiles in base all'UID.
 */
function getFallbackProfile(user: Partial<User> | null | undefined): UserProfile | null {
  const metadata = (user?.user_metadata ?? {}) as Record<string, unknown>;
  const role = metadata.role;

  if (role !== "paziente" && role !== "caregiver") {
    return null;
  }

  return {
    uid: user?.id ?? "",
    email: (user?.email as string | undefined) ?? "",
    name: (metadata.name as string | undefined) ?? user?.email ?? "",
    role,
    // mai dai metadati: li può scrivere l'utente stesso
    subscriptionPlan: "free",
    ownPlan: "free",
    createdAt: new Date().toISOString(),
  };
}

// Cache in-memory 24 ore per eliminare query ripetute a public.profiles
const profileCache = new Map<string, { profile: UserProfile; expiresAt: number }>();
const PROFILE_TTL_MS = 24 * 60 * 60 * 1000;

export function invalidateUserProfileCache(uid?: string) {
  if (uid) profileCache.delete(uid);
  else profileCache.clear();
}

export async function getUserProfile(
  uid: string,
  fallbackUser?: Partial<User> | null,
  retries = 2,
): Promise<UserProfile | null> {
  if (!supabase || !uid) return null;

  const cached = profileCache.get(uid);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.profile;
  }

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const { data, error } = await supabase
        .from("profiles")
        .select("id, email, name, role, subscription_plan, subscription_plan_own, created_at")
        .eq("id", uid)
        .maybeSingle();

      if (error) {
        // Errore di rete/RLS momentaneo: riprova prima di arrenderti.
        logger.warn(`Profilo non disponibile (tentativo ${attempt + 1}/${retries + 1}):`, error.message);
        if (attempt < retries) {
          await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
          continue;
        }
        return getFallbackProfile(fallbackUser);
      }

      if (!data) {
        return getFallbackProfile(fallbackUser);
      }

      const fallback = getFallbackProfile(fallbackUser);

      const result: UserProfile = {
        uid: data.id,
        email: data.email ?? fallback?.email ?? "",
        name: data.name ?? fallback?.name ?? "",
        role: (data.role as Role) ?? fallback?.role ?? "caregiver",
        subscriptionPlan: (data.subscription_plan ?? "free") as SubscriptionPlan,
        ownPlan: (data.subscription_plan_own ?? "free") as SubscriptionPlan,
        createdAt: data.created_at ?? fallback?.createdAt ?? new Date().toISOString(),
      };

      profileCache.set(uid, { profile: result, expiresAt: Date.now() + PROFILE_TTL_MS });
      return result;
    } catch (error) {
      logger.error(`Errore nel recupero del profilo utente (tentativo ${attempt + 1}/${retries + 1}):`, error);
      if (attempt < retries) {
        await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
        continue;
      }
    }
  }
  return getFallbackProfile(fallbackUser);
}

/**
 * Registra un nuovo utente con email, password, nome e ruolo desiderato.
 * Solo "paziente" o "caregiver" sono ruoli validi in fase di registrazione.
 * Se il ruolo è "paziente", crea automaticamente un record nella tabella patients.
 * Il trigger del database configura automaticamente la riga in public.profiles
 * a partire dai metadata passati qui sotto (vedi supabase/schema.sql).
 */
export async function signUpUser(params: {
  email: string;
  password: string;
  name: string;
  role: Role;
  captchaToken?: string;
  /** Consensi spuntati nel modulo: li registra il database insieme all'account
   *  (trigger on_auth_user_consents), anche se manca ancora la conferma dell'email. */
  consents: string[];
}): Promise<UserProfile> {
  if (!supabase) throw new Error("Supabase non inizializzato");

  const { data, error } = await supabase.auth.signUp({
    email: params.email,
    password: params.password,
    options: {
      data: {
        name: params.name,
        role: params.role,
        consents: params.consents,
        consent_user_agent: typeof navigator !== "undefined" ? navigator.userAgent : null,
      },
      captchaToken: params.captchaToken,
    },
  });

  if (error) throw error;
  if (!data.user) throw new Error("Errore durante la creazione dell'account.");

  try {
    await supabase.from("profiles").upsert(
      {
        id: data.user.id,
        email: params.email,
        name: params.name,
        role: params.role,
        created_at: new Date().toISOString(),
      },
      { onConflict: "id" }
    );
  } catch (profileError) {
    logger.warn("Profilo non creato automaticamente, continuo con il fallback metadata:", profileError);
  }

  // Se il ruolo è "paziente", crea automaticamente il record nel DB
  if (params.role === "paziente") {
    try {
      await addPatientDoc({
        id: `p_${data.user.id}`,
        name: params.name,
        photo: undefined,
        birthYear: undefined,
        caregiverIds: [],
        userId: data.user.id,
      });
    } catch (patientError) {
      // Non blocchiamo la registrazione: il trigger Supabase o il recovery al login
      // provvederanno a creare il record paziente automaticamente.
      logger.error("[signUpUser] Creazione paziente fallita (sarà recuperata al login):", patientError);
    }
  }

  // Se il ruolo è "caregiver", crea il record nella tabella caregivers
  if (params.role === "caregiver") {
    try {
      await supabase.from("caregivers").insert({
        id: data.user.id,
        name: params.name,
      });
    } catch {
      // Il record potrebbe già esistere via trigger — non blocchiamo
    }
  }

  return {
    uid: data.user.id,
    email: params.email,
    name: params.name,
    role: params.role,
    subscriptionPlan: "free",
    ownPlan: "free",
    createdAt: new Date().toISOString(),
  };
}

export function formatAuthError(error: unknown): string {
  if (!error) {
    return "Si è verificato un errore imprevisto. Riprova più tardi.";
  }

  const err = error as Record<string, unknown>;
  const message =
    (typeof err.message === "string" && err.message) ||
    (typeof err.error_description === "string" && err.error_description) ||
    (typeof err.error === "string" && err.error) ||
    (typeof err.details === "string" && err.details) ||
    (typeof err.hint === "string" && err.hint) ||
    "Si è verificato un errore durante l'autenticazione.";

  return message;
}

/**
 * Effettua il login con email e password.
 */
export async function signInUser(params: {
  email: string;
  password: string;
  captchaToken?: string;
}): Promise<User | null> {
  if (!supabase) throw new Error("Supabase non inizializzato");
  const { data, error } = await supabase.auth.signInWithPassword({
    email: params.email,
    password: params.password,
    options: params.captchaToken ? { captchaToken: params.captchaToken } : undefined,
  });
  if (error) throw error;
  return data.user;
}