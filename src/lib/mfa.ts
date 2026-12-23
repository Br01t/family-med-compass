import type { Session } from "@supabase/supabase-js";

/**
 * True se l'account ha la verifica in due passaggi attiva ma questa sessione ha superato
 * solo la password. Va trattata come "non connesso": la stessa regola è applicata dal
 * database (migrazione 20261223010000_enforce_mfa.sql).
 */
export function sessionNeedsMfa(session: Pick<Session, "access_token" | "user"> | null): boolean {
  if (!session) return false;
  const hasFactor = (session.user.factors ?? []).some((f) => f.status === "verified");
  if (!hasFactor) return false;
  try {
    const payload = session.access_token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return (JSON.parse(atob(payload)) as { aal?: string }).aal !== "aal2";
  } catch {
    return true;
  }
}
