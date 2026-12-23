import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "pg";
import { TEST_CONFIG } from "../fixtures/test-constants";
import { dispatchPush } from "@/lib/server/push-dispatch.server";

/** Coda degli avvisi ad app chiusa: permessi, contenuto, invio. Database vero, servizi push finti. */
const DB_URL = process.env.TEST_DB_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const db = new Client({ connectionString: DB_URL });
const users: string[] = [];
let pia: string;
let patient: string;
let therapy: string;
const device = () => ({
  endpoint: `https://fcm.googleapis.com/fcm/send/${randomUUID()}`,
  p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  auth: randomBytes(16).toString("base64url"),
});
type Device = ReturnType<typeof device>;

async function as<T>(id: string, fn: () => Promise<T>): Promise<T> {
  await db.query("BEGIN");
  try {
    await db.query("SELECT set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: id, role: "authenticated" })]);
    await db.query("SET LOCAL ROLE authenticated");
    const result = await fn();
    await db.query("COMMIT");
    return result;
  } catch (e) {
    await db.query("ROLLBACK");
    throw e;
  }
}
const save = (id: string, d: Device, details = false) =>
  as(id, () => db.query("SELECT public.save_push_subscription($1, $2, $3, $4)", [d.endpoint, d.p256dh, d.auth, details]));
async function newUser(role = "caregiver") {
  const id = randomUUID();
  await db.query("INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, $3)", [id, `${id}@test.local`, JSON.stringify({ name: "U", role })]);
  users.push(id);
  return id;
}
const dose = (id: string, offset: string) =>
  db.query(`INSERT INTO public.events (id, therapy_id, patient_id, scheduled_at) VALUES ($1, $2, $3, now() + $4::interval)`, [id, therapy, patient, offset]);
const queue = async () => (await db.query("SELECT count(*)::int n FROM public.push_outbox WHERE user_id = ANY($1)", [users])).rows[0].n;

/** Sostituisce solo le chiamate ai servizi push; quelle al database passano. */
function mockPushService(status: (url: string) => number) {
  const real = globalThis.fetch;
  const sent: string[] = [];
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith("https://fcm.")) return real(input, init);
    sent.push(url);
    return Promise.resolve(new Response(null, { status: status(url) }));
  });
  return sent;
}

beforeAll(async () => {
  await db.connect();
  await db.query("SELECT set_config('request.jwt.claims', '{}', false)");
  vi.stubEnv("SUPABASE_URL", TEST_CONFIG.supabaseUrl);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", TEST_CONFIG.supabaseServiceRoleKey);
  vi.stubEnv("VAPID_PUBLIC_KEY", "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8");
  vi.stubEnv("VAPID_PRIVATE_KEY", "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw");
  vi.stubEnv("VAPID_SUBJECT", "mailto:a@example.test");
});
afterAll(async () => {
  await db.query("DELETE FROM public.patients WHERE user_id = ANY($1)", [users]);
  await db.query("DELETE FROM auth.users WHERE id = ANY($1)", [users]);
  await db.end();
  vi.unstubAllEnvs();
});
beforeEach(async () => {
  vi.unstubAllGlobals();
  await db.query("DELETE FROM public.push_outbox");
  pia = await newUser("paziente");
  patient = `p_${pia}`;
  therapy = `t_${randomUUID()}`;
  await db.query("INSERT INTO public.therapies (id, patient_id, name, dosage, pills_remaining) VALUES ($1, $2, 'Ramipril', '5 mg', 30)", [therapy, patient]);
});

describe("Avvisi ad app chiusa", () => {
  it("dose all'ora -> un avviso al dispositivo, una volta sola, senza nominare il farmaco", async () => {
    const d = device();
    await save(pia, d);
    await dose(`e_${randomUUID()}`, "0 minutes");
    await db.query("SELECT public.process_dose_schedule()");
    await db.query("SELECT public.process_dose_schedule()");
    const claim = await db.query("BEGIN").then(() => db.query("SELECT kind, title, message FROM public.push_claim(20)"));
    await db.query("ROLLBACK");
    expect(claim.rows).toEqual([{ kind: "due", title: null, message: null }]);

    const sent = mockPushService(() => 201);
    await dispatchPush();
    await dispatchPush();
    expect(sent).toEqual([d.endpoint]);
    expect(await queue()).toBe(0);
  });

  it("con i dettagli attivi il titolo contiene il farmaco", async () => {
    await save(pia, device(), true);
    await dose(`e_${randomUUID()}`, "0 minutes");
    await db.query("SELECT public.process_dose_schedule()");
    const { rows } = await db.query("SELECT title FROM public.push_claim(20)");
    expect(rows[0].title).toContain("Ramipril");
  });

  it("dose già confermata, o nessun dispositivo: nessun avviso", async () => {
    const id = `e_${randomUUID()}`;
    await dose(id, "0 minutes");
    await db.query("SELECT public.process_dose_schedule()");
    expect(await queue()).toBe(0); // nessun dispositivo: niente in coda

    await save(pia, device());
    const second = `e_${randomUUID()}`;
    await dose(second, "10 seconds");
    await db.query("SELECT public.process_dose_schedule()");
    expect(await queue()).toBe(1);
    await db.query("UPDATE public.events SET status = 'taken' WHERE id = $1", [second]);
    const sent = mockPushService(() => 201);
    await dispatchPush();
    expect(sent).toEqual([]);
  });

  it("dispositivo scaduto rimosso; servizio non raggiungibile ritentato al massimo 3 volte", async () => {
    const gone = device();
    const slow = device();
    await save(pia, gone);
    await save(pia, slow);
    await as(pia, () => db.query("SELECT public.request_test_push()"));
    const sent = mockPushService((url) => (url === gone.endpoint ? 410 : 503));
    await dispatchPush();
    const left = await db.query("SELECT endpoint FROM public.push_subscriptions WHERE user_id = $1", [pia]);
    expect(left.rows.map((r) => r.endpoint)).toEqual([slow.endpoint]);
    for (let i = 0; i < 5; i++) {
      await db.query("UPDATE public.push_outbox SET claimed_at = now() - interval '3 minutes'");
      await dispatchPush();
    }
    expect(sent.filter((u) => u === slow.endpoint)).toHaveLength(3);
    expect(await queue()).toBe(0);
  });

  it("due invii contemporanei non duplicano", async () => {
    for (let i = 0; i < 5; i++) await save(pia, device());
    await as(pia, () => db.query("SELECT public.request_test_push()"));
    const sent = mockPushService(() => 201);
    await Promise.all([dispatchPush(), dispatchPush(), dispatchPush()]);
    expect(sent).toHaveLength(5);
  });

  it("indirizzi estranei rifiutati, massimo 10 dispositivi, una prova alla volta", async () => {
    for (const endpoint of ["https://evil.test/x", "http://fcm.googleapis.com/x", "https://fcm.googleapis.com.evil.test/x", "https://x.evil.test/.notify.windows.com/"]) {
      await expect(save(pia, { ...device(), endpoint }), endpoint).rejects.toThrow(/check constraint/);
    }
    for (let i = 0; i < 12; i++) await save(pia, device());
    expect((await db.query("SELECT count(*)::int n FROM public.push_subscriptions WHERE user_id = $1", [pia])).rows[0].n).toBe(10);
    for (let i = 0; i < 4; i++) await as(pia, () => db.query("SELECT public.request_test_push()"));
    expect(await queue()).toBe(1);
  });

  it("un estraneo non vede, non cancella e non sottrae il dispositivo; stesso telefono con altro account sì", async () => {
    const d = device();
    await save(pia, d);
    const other = await newUser();
    expect((await as(other, () => db.query("SELECT id FROM public.push_subscriptions"))).rows).toEqual([]);
    await as(other, () => db.query("DELETE FROM public.push_subscriptions WHERE endpoint = $1", [d.endpoint]));
    await expect(save(other, { ...d, auth: device().auth })).rejects.toThrow(/già registrato/);
    await expect(as(pia, () => db.query("SELECT p256dh FROM public.push_subscriptions"))).rejects.toThrow(/permission denied/);
    await expect(as(pia, () => db.query("SELECT * FROM public.push_claim(5)"))).rejects.toThrow(/permission denied/);
    await expect(as(pia, () => db.query("SELECT * FROM public.push_outbox"))).rejects.toThrow(/permission denied/);

    await save(other, d); // stesse chiavi: è davvero lo stesso browser
    const owner = await db.query("SELECT user_id FROM public.push_subscriptions WHERE endpoint = $1", [d.endpoint]);
    expect(owner.rows).toEqual([{ user_id: other }]);
  });
});
