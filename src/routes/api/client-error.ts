import { createFileRoute } from "@tanstack/react-router";
import type {} from "@tanstack/react-start";
import { z } from "zod";
import { logger } from "@/lib/logger";
import { alertOwner } from "@/lib/server/alert.server";
import { handle, HttpError, json, limitRequests, readJson } from "@/lib/server/http.server";

const PAGES = [
  "/", "/login", "/registrati", "/reset-password", "/prezzi", "/privacy", "/termini", "/cookie", "/guida-pubblica",
  "/caregiver", "/pazienti", "/terapie", "/dose-da-confermare", "/scorte", "/storico-report", "/eccezioni",
  "/paziente", "/le-mie-terapie", "/parametri", "/diario", "/notifiche", "/impostazioni", "/guida", "/abbonamento",
] as const;

// Chiunque può chiamarlo: accetta solo valori di forma nota, così su Slack non arriva testo libero.
const report = z.object({
  path: z.enum(PAGES).catch("/"),
  type: z.string().regex(/^[A-Za-z]{1,40}$/).catch("Error"),
  at: z.string().regex(/^[\w.-]{1,80}\.js:\d{1,7}:\d{1,7}$/).optional().catch(undefined),
});

/** Una pagina si è rotta nel browser di un utente: avvisa il gestore, una volta l'ora per pagina. */
export const Route = createFileRoute("/api/client-error")({
  server: {
    handlers: {
      POST: ({ request }: { request: Request }) =>
        handle("client-error", async () => {
          await limitRequests(request, "client-error");
          const parsed = report.safeParse(await readJson(request));
          if (!parsed.success) throw new HttpError(400, "Richiesta non valida");
          const { path, type, at } = parsed.data;
          logger.error("[pagina]", { path, type, at });
          await alertOwner("pagina", `La pagina ${path} si è rotta per un utente (${type}${at ? `, ${at}` : ""}).`, `pagina-${path}`);
          return json({ ok: true });
        }),
    },
  },
});
