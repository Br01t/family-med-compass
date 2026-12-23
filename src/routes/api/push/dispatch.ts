import { createFileRoute } from "@tanstack/react-router";
import type {} from "@tanstack/react-start";
import { logger } from "@/lib/logger";
import { sendRenewalNotices } from "@/lib/server/billing.server";
import { alertOwner } from "@/lib/server/alert.server";
import { requireEnv } from "@/lib/server/env.server";
import { handle, HttpError, json, secretsMatch } from "@/lib/server/http.server";
import { dispatchPush } from "@/lib/server/push-dispatch.server";

/** Chiamato solo dal database (push_request_dispatch), con un segreto condiviso. */
export const Route = createFileRoute("/api/push/dispatch")({
  server: {
    handlers: {
      POST: ({ request }: { request: Request }) =>
        handle("push/dispatch", async () => {
          const expected = `Bearer ${requireEnv("PUSH_DISPATCH_SECRET")}`;
          if (!(await secretsMatch(request.headers.get("authorization") ?? "", expected))) {
            throw new HttpError(401, "Non autorizzato");
          }
          // Un problema con le email non deve fermare i promemoria, e viceversa.
          const renewals = await sendRenewalNotices().catch((error) => {
            logger.error("[rinnovi] avvisi non inviati", error);
            void alertOwner("rinnovi", "Gli avvisi di rinnovo degli abbonamenti annuali non sono partiti.");
            return 0;
          });
          return json({ ...(await dispatchPush()), renewals });
        }),
    },
  },
});
