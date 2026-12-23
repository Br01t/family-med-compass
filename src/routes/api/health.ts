import { createFileRoute } from "@tanstack/react-router";
import type {} from "@tanstack/react-start";
import { limitRequests, HttpError, json } from "@/lib/server/http.server";
import { adminClient } from "@/lib/server/supabase.server";

/** Per il controllo automatico: 200 se database, promemoria e invii funzionano, altrimenti 503. */
export const Route = createFileRoute("/api/health")({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        try {
          await limitRequests(request, "health");
          const { data, error } = await adminClient().rpc("system_health");
          if (error) throw error;
          const checks = data as { scheduler: boolean; push: boolean };
          return json({ database: true, ...checks }, checks.scheduler && checks.push ? 200 : 503);
        } catch (error) {
          if (error instanceof HttpError) return json({ error: error.message }, error.status);
          return json({ database: false }, 503);
        }
      },
    },
  },
});
