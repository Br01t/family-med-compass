import { logger } from "@/lib/logger";
import { serverEnv } from "./env.server";

/** Invio con Resend (lo stesso fornitore di EMAIL_SETUP.md). Restituisce false se non
 *  configurato o non riuscito: chi chiama decide cosa fare. */
export async function sendEmail(input: {
  to: string;
  subject: string;
  text: string;
  idempotencyKey: string;
}): Promise<boolean> {
  const apiKey = serverEnv("RESEND_API_KEY");
  const from = serverEnv("EMAIL_FROM");
  if (!apiKey || !from) return false;
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": input.idempotencyKey,
      },
      body: JSON.stringify({ from, to: [input.to], subject: input.subject, text: input.text }),
    });
    if (!response.ok) logger.error("[email] invio rifiutato", `stato ${response.status}`);
    return response.ok;
  } catch (error) {
    logger.error("[email] invio non riuscito", error);
    return false;
  }
}
