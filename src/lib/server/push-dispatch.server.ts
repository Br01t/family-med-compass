import { logger } from "@/lib/logger";
import { requireEnv } from "./env.server";
import { adminClient } from "./supabase.server";
import { sendPush, type VapidKeys } from "./web-push.server";

type Claimed = {
  outbox_id: number;
  subscription_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  kind: string;
  title: string | null;
  message: string | null;
  tag: string;
};

/** Testi senza dati sanitari: si leggono anche a schermo bloccato. */
const GENERIC: Record<string, { title: string; body: string }> = {
  reminder_pre: { title: "Promemoria", body: "Tra poco è prevista una terapia." },
  due: { title: "È ora della terapia", body: "Apri FamilyMed per confermare." },
  reminder_post: { title: "Terapia da confermare", body: "Non risulta ancora confermata." },
  final_due: { title: "Ultima chiamata", body: "Apri FamilyMed e conferma la terapia." },
  missed: { title: "Una terapia non è stata confermata", body: "Apri FamilyMed per i dettagli." },
  skipped: { title: "Una terapia è stata saltata", body: "Apri FamilyMed per i dettagli." },
  low_stock: { title: "Scorta quasi finita", body: "Apri FamilyMed per i dettagli." },
  care_due: { title: "È ora di una terapia", body: "Apri FamilyMed per vedere quale e confermarla." },
  care_post: { title: "Terapia da confermare", body: "Una dose non risulta ancora confermata." },
  test: { title: "FamilyMed", body: "Le notifiche funzionano su questo dispositivo." },
};
const PATIENT_REMINDERS = new Set(["reminder_pre", "due", "reminder_post", "final_due"]);
const CARE_REMINDERS = new Set(["care_due", "care_post"]);
const isReminder = (kind: string) => PATIENT_REMINDERS.has(kind) || CARE_REMINDERS.has(kind);

function pageFor(kind: string): string {
  if (PATIENT_REMINDERS.has(kind)) return "/paziente";
  if (CARE_REMINDERS.has(kind) || kind === "missed") return "/dose-da-confermare";
  return kind === "test" ? "/impostazioni" : "/notifiche";
}

export function pushPayload(item: Pick<Claimed, "kind" | "title" | "message" | "tag">): string {
  const generic = GENERIC[item.kind] ?? { title: "FamilyMed", body: "Hai una nuova notifica." };
  return JSON.stringify({
    title: item.title ?? generic.title,
    body: item.title ? (item.message ?? "") : generic.body,
    // testo generico: cinque farmaci alla stessa ora sarebbero cinque avvisi identici, ne resta uno
    tag: item.title ? item.tag : item.kind,
    url: pageFor(item.kind),
    sticky: ["due", "final_due", "missed", "care_due"].includes(item.kind),
  });
}

export async function dispatchPush(): Promise<{ sent: number; failed: number }> {
  const admin = adminClient();
  const vapid: VapidKeys = {
    publicKey: requireEnv("VAPID_PUBLIC_KEY"),
    privateKey: requireEnv("VAPID_PRIVATE_KEY"),
    subject: requireEnv("VAPID_SUBJECT"),
  };
  // Workers Free: 50 richieste esterne per esecuzione. 20 messaggi con 2 dispositivi in media.
  const { data, error } = await admin.rpc("push_claim", { _limit: 20 });
  if (error) throw error;
  const items = (data as Claimed[]).slice(0, 45);

  const results = await Promise.all(
    items.map(async (item) => ({
      item,
      result: await sendPush(item, pushPayload(item), vapid, {
        ttl: isReminder(item.kind) ? 15 * 60 : 6 * 3600,
      }),
    })),
  );

  const retry = new Set(results.filter((r) => r.result === "retry").map((r) => r.item.outbox_id));
  const { error: finishError } = await admin.rpc("push_finish", {
    // con più dispositivi, se uno solo va ritentato il "tag" evita doppioni sugli altri
    _done: [...new Set(items.map((i) => i.outbox_id))].filter((id) => !retry.has(id)),
    _gone: results.filter((r) => r.result === "gone").map((r) => r.item.subscription_id),
    _ok: results.filter((r) => r.result === "ok").map((r) => r.item.subscription_id),
  });
  if (finishError) throw finishError;

  const sent = results.filter((r) => r.result === "ok").length;
  const failed = results.length - sent;
  if (failed) logger.warn(`[push] ${failed} messaggi non consegnati su ${results.length}`);
  return { sent, failed };
}
