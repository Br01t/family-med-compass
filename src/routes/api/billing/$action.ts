import { createFileRoute } from "@tanstack/react-router";
import type {} from "@tanstack/react-start";
import { z } from "zod";
import {
  cancelAtPeriodEnd,
  closeBilling,
  createCheckout,
  createPlanChange,
  createPortal,
  resumeSubscription,
  syncUser,
  withdraw,
} from "@/lib/server/billing.server";
import { handle, HttpError, json, limitRequests, readJson } from "@/lib/server/http.server";
import { requireUser } from "@/lib/server/supabase.server";

const ids = z.array(z.string().max(100));
const plan = z.object({ plan: z.enum(["pro", "max"]), interval: z.enum(["month", "year"]) });
const choices = z
  .object({
    patients: ids.max(10),
    therapies: z.record(z.string().max(100), ids.max(500)),
    caregivers: z.record(z.string().max(100), ids.max(10)),
  })
  .optional();
const checkout = plan.extend({ acceptTerms: z.literal(true), startNow: z.literal(true) });
const change = plan.extend({ choices });
const cancel = z.object({ choices });

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) throw new HttpError(400, "Richiesta non valida");
  return result.data;
}

/** Azioni sull'abbonamento dell'utente connesso. L'utente viene SEMPRE dal token verificato,
 *  mai dal corpo della richiesta. */
export const Route = createFileRoute("/api/billing/$action")({
  server: {
    handlers: {
      POST: ({ request, params }: { request: Request; params: { action: string } }) =>
        handle(`billing/${params.action}`, async () => {
          await limitRequests(request, "billing");
          const user = await requireUser(request);
          const body = await readJson(request);
          switch (params.action) {
            case "checkout": {
              const input = parse(checkout, body);
              return json({ url: await createCheckout(user, input.plan, input.interval) });
            }
            case "change": {
              const input = parse(change, body);
              return json({ url: await createPlanChange(user, input.plan, input.interval, input.choices) });
            }
            case "portal":
              return json({ url: await createPortal(user) });
            case "cancel":
              await cancelAtPeriodEnd(user, parse(cancel, body).choices);
              return json({ ok: true });
            case "resume":
              await resumeSubscription(user);
              return json({ ok: true });
            case "sync":
              await syncUser(user);
              return json({ ok: true });
            case "withdraw":
              return json(await withdraw(user));
            case "close":
              await closeBilling(user);
              return json({ ok: true });
            default:
              throw new HttpError(404, "Non trovato");
          }
        }),
    },
  },
});
