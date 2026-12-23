import { createClient, type SupabaseClient, type User } from "@supabase/supabase-js";
import { sessionNeedsMfa } from "@/lib/mfa";
import { requireEnv } from "./env.server";
import { HttpError } from "./http.server";

const options = { auth: { persistSession: false, autoRefreshToken: false } };

/** Bypassa la RLS: ogni query deve filtrare esplicitamente per l'utente verificato. */
export function adminClient(): SupabaseClient {
  return createClient(requireEnv("SUPABASE_URL"), requireEnv("SUPABASE_SERVICE_ROLE_KEY"), options);
}

/** Utente che fa la richiesta, verificato da Supabase (firma, scadenza, account esistente). */
export async function requireUser(request: Request): Promise<User & { email: string }> {
  const token = /^Bearer (\S+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token) throw new HttpError(401, "Accedi per continuare");
  const client = createClient(requireEnv("SUPABASE_URL"), requireEnv("SUPABASE_PUBLISHABLE_KEY"), options);
  const { data, error } = await client.auth.getUser(token);
  if (error || !data.user?.email) throw new HttpError(401, "Sessione scaduta: accedi di nuovo");
  if (sessionNeedsMfa({ access_token: token, user: data.user })) {
    throw new HttpError(401, "Completa la verifica in due passaggi");
  }
  return data.user as User & { email: string };
}
