import { createFileRoute } from "@tanstack/react-router";
import type {} from "@tanstack/react-start";
import { paymentsBlocker } from "@/lib/server/billing.server";
import { serverEnv } from "@/lib/server/env.server";
import { handle, json } from "@/lib/server/http.server";

/** Cosa è attivo su questo server. Solo dati pubblici. */
export const Route = createFileRoute("/api/config")({
  server: {
    handlers: {
      GET: () =>
        handle("config", async () =>
          json({ payments: paymentsBlocker() === null, pushKey: serverEnv("VAPID_PUBLIC_KEY") ?? null }),
        ),
    },
  },
});
