/**
 * Segreti del server. Su Cloudflare si impostano con `wrangler secret put NOME`,
 * in locale nel file .dev.vars o .env.development.local. Mai con prefisso VITE_:
 * finirebbero nel codice inviato al browser.
 */
export type ServerEnvName =
  | "SUPABASE_URL"
  | "SUPABASE_PUBLISHABLE_KEY"
  | "SUPABASE_SERVICE_ROLE_KEY"
  | "APP_URL"
  | "STRIPE_SECRET_KEY"
  | "STRIPE_WEBHOOK_SECRET"
  | "STRIPE_MOCK_URL"
  | "RESEND_API_KEY"
  | "EMAIL_FROM"
  | "SLACK_ALERT_WEBHOOK_URL"
  | "VAPID_PUBLIC_KEY"
  | "VAPID_PRIVATE_KEY"
  | "VAPID_SUBJECT"
  | "PUSH_DISPATCH_SECRET";

export function serverEnv(name: ServerEnvName): string | undefined {
  const worker = (globalThis as { __env__?: Record<string, unknown> }).__env__?.[name];
  const value = typeof worker === "string" ? worker : process.env[name];
  return value?.trim() || undefined;
}

type RateLimiter = { limit: (options: { key: string }) => Promise<{ success: boolean }> };

/** Contatore di Cloudflare (wrangler.toml). In locale non c'è: nessun limite. */
export function rateLimiter(): RateLimiter | undefined {
  return (globalThis as { __env__?: { API_LIMIT?: RateLimiter } }).__env__?.API_LIMIT;
}

export function requireEnv(name: ServerEnvName): string {
  const value = serverEnv(name);
  if (!value) throw new Error(`Configurazione server mancante: ${name}`);
  return value;
}
