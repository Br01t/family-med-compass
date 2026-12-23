import { createFileRoute } from "@tanstack/react-router";
import type {} from "@tanstack/react-start";
import { handleWebhook } from "@/lib/server/billing.server";
import { handle, json, readText } from "@/lib/server/http.server";

/** Eventi di Stripe. Autenticati dalla firma: serve il corpo originale, non riscritto. */
export const Route = createFileRoute("/api/billing/webhook")({
  server: {
    handlers: {
      POST: ({ request }: { request: Request }) =>
        handle("billing/webhook", async () => {
          const payload = await readText(request, 1_000_000);
          await handleWebhook(payload, request.headers.get("stripe-signature"));
          return json({ received: true });
        }),
    },
  },
});
