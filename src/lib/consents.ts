import { supabase } from "@/lib/supabase";
import { logger } from "@/lib/logger";

export const REQUIRED_CONSENTS = ["terms_privacy", "health_data"] as const;
export type RequiredConsent = (typeof REQUIRED_CONSENTS)[number];

/** Emesso dopo ogni modifica dei consensi, per aggiornare chi li mostra. */
export const CONSENTS_CHANGED_EVENT = "familymed:consents-changed";

export type ConsentRow = {
  kind: string;
  granted: boolean;
  granted_at: string;
  revoked_at: string | null;
};

export async function fetchMyConsents(userId: string): Promise<ConsentRow[]> {
  const { data, error } = await supabase
    .from("user_consents")
    .select("kind, granted, granted_at, revoked_at")
    .eq("user_id", userId)
    .order("granted_at", { ascending: false });
  if (error) throw error;
  return (data ?? []) as ConsentRow[];
}

export function activeConsent(rows: ConsentRow[], kind: string): ConsentRow | undefined {
  return rows.find((r) => r.kind === kind && r.granted && !r.revoked_at);
}

export function missingConsents(rows: ConsentRow[]): RequiredConsent[] {
  return REQUIRED_CONSENTS.filter((k) => !activeConsent(rows, k));
}

export async function grantConsents(userId: string, kinds: readonly string[]): Promise<void> {
  if (kinds.length === 0) return;
  const userAgent = typeof navigator !== "undefined" ? navigator.userAgent : null;
  const { error } = await supabase
    .from("user_consents")
    .insert(kinds.map((kind) => ({ user_id: userId, kind, granted: true, user_agent: userAgent })));
  if (error) {
    logger.error("[GDPR] Consensi non registrati:", error);
    throw error;
  }
  window.dispatchEvent(new Event(CONSENTS_CHANGED_EVENT));
}

export async function revokeHealthConsent(): Promise<void> {
  const { error } = await supabase.rpc("revoke_my_consent", { _kind: "health_data" });
  if (error) throw error;
  window.dispatchEvent(new Event(CONSENTS_CHANGED_EVENT));
}
