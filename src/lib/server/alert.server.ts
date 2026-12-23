import { logger } from "@/lib/logger";
import { serverEnv } from "./env.server";
import { adminClient } from "./supabase.server";

/**
 * Avvisa il gestore sul suo canale Slack (SLACK_ALERT_WEBHOOK_URL). Al massimo una volta l'ora
 * per tipo di problema. Nessun dettaglio dell'errore: può contenere dati personali e sta già nei
 * log di Cloudflare. Non deve mai far fallire l'operazione che l'ha chiamata.
 */
export async function alertOwner(name: string, message: string, onceKey = name): Promise<void> {
  const url = serverEnv("SLACK_ALERT_WEBHOOK_URL");
  if (!url) return;
  try {
    // Se il database non risponde si avvisa comunque: è proprio il caso da sapere.
    const { data: first, error } = await adminClient()
      .rpc("claim_owner_alert", { _key: onceKey })
      .abortSignal(AbortSignal.timeout(3000));
    if (!error && first === false) return;
  } catch (error) {
    logger.warn("[alert] controllo ripetizioni non riuscito", error);
  }
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: `:rotating_light: *FamilyMed: ${name}*\n${message}\nDettagli: Cloudflare > Workers > family-med-compass > Logs, cerca "[${name}]".`,
      }),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) logger.error("[alert] Slack ha rifiutato il messaggio", response.status);
  } catch (error) {
    logger.error("[alert] Slack non raggiungibile", error);
  }
}
