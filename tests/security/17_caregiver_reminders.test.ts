import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client, types } from "pg";

/** Promemoria ai caregiver, conferme, scorte, ruoli e consenso. Database vero (locale). */
types.setTypeParser(1700, Number); // numeri con decimali
const DB_URL = process.env.TEST_DB_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const db = new Client({ connectionString: DB_URL });
const users: string[] = [];
let anna: string, bruno: string, eva: string, nonna: string, therapy: string;

const rows = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows;
async function as(id: string, sql: string, p: unknown[] = []) {
  await db.query("BEGIN");
  try {
    await db.query("SELECT set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: id, role: "authenticated" })]);
    await db.query("SET LOCAL ROLE authenticated");
    const result = await db.query(sql, p);
    await db.query("COMMIT");
    return result;
  } catch (e) {
    await db.query("ROLLBACK");
    throw e;
  }
}
async function newUser(name: string, role = "caregiver", plan = "free") {
  const id = randomUUID();
  await db.query("INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, $3)", [id, `${id}@test.local`, JSON.stringify({ name, role })]);
  await db.query("UPDATE public.profiles SET subscription_plan_own = $2 WHERE id = $1", [id, plan]);
  users.push(id);
  return id;
}
async function dose(offset: string, status = "scheduled") {
  const id = `e_${randomUUID()}`;
  await db.query("INSERT INTO public.events (id, therapy_id, patient_id, scheduled_at, status) VALUES ($1, $2, $3, now() + $4::interval, $5)", [id, therapy, nonna, offset, status]);
  return id;
}
const remind = (id: string) => as(id, "INSERT INTO public.dose_reminder_prefs (user_id, patient_id) VALUES ($1, $2)", [id, nonna]);
const tick = () => db.query("SELECT public.queue_caregiver_dose_reminders()");
const got = async (id: string) =>
  (await rows("SELECT kind FROM public.notifications WHERE target_user_id = $1 ORDER BY kind", [id])).map((r) => r.kind);
const stock = async () => (await rows("SELECT pills_remaining n FROM public.therapies WHERE id = $1", [therapy]))[0].n;

beforeAll(async () => {
  await db.connect();
  await db.query("SELECT set_config('request.jwt.claims', '{}', false)");
});
afterAll(async () => {
  await db.query("DELETE FROM public.patients WHERE owner_user_id = ANY($1) OR user_id = ANY($1)", [users]);
  await db.query("DELETE FROM auth.users WHERE id = ANY($1)", [users]);
  await db.end();
});
beforeEach(async () => {
  anna = await newUser("Anna", "caregiver", "pro"); // ha creato la nonna, che non ha un account
  bruno = await newUser("Bruno");
  eva = await newUser("Eva"); // estranea
  nonna = `p_${randomUUID()}`;
  therapy = `t_${randomUUID()}`;
  await db.query("INSERT INTO public.patients (id, name, owner_user_id) VALUES ($1, 'Nonna', $2)", [nonna, anna]);
  await db.query("INSERT INTO public.caregiver_patients (caregiver_id, patient_id) VALUES ($1, $3), ($2, $3)", [anna, bruno, nonna]);
  await db.query("INSERT INTO public.therapies (id, patient_id, name, dosage, quantity, pills_remaining, pills_per_pack, packs, low_stock_threshold, post_reminder_minutes) VALUES ($1, $2, 'Ramipril', '5 mg', 1, 30, 30, 1, 5, 5)", [therapy, nonna]);
});

describe("Promemoria al caregiver", () => {
  it("arriva solo a chi lo ha attivato, una volta, con farmaco e paziente", async () => {
    await remind(anna);
    await dose("0 seconds");
    await tick();
    await tick();
    expect(await got(anna)).toEqual(["care_due"]);
    expect(await got(bruno)).toEqual([]);
    const [n] = await rows("SELECT title FROM public.notifications WHERE target_user_id = $1", [anna]);
    expect(n.title).toBe("È ora: Ramipril per Nonna");
  });

  it("secondo avviso se non confermata, nessuno se già gestita, futura o vecchia", async () => {
    await remind(anna);
    await dose("-6 minutes");
    await dose("-1 minute", "taken");
    await dose("-2 minutes", "snoozed");
    await dose("10 minutes");
    await dose("-3 hours");
    await tick();
    expect((await got(anna)).filter((k) => k.startsWith("care_"))).toEqual(["care_post"]);
  });

  it("terapia sospesa o caregiver rimosso: niente avvisi", async () => {
    await remind(anna);
    await remind(bruno);
    await dose("0 seconds");
    await db.query("DELETE FROM public.caregiver_patients WHERE caregiver_id = $1", [bruno]);
    await tick();
    expect(await got(bruno)).toEqual([]);
    await db.query("DELETE FROM public.notifications WHERE target_user_id = $1", [anna]);
    await db.query("UPDATE public.therapies SET suspended = true WHERE id = $1", [therapy]);
    await tick();
    expect(await got(anna)).toEqual([]);
  });

  it("un estraneo non può attivarlo, né attivarlo per altri o leggere le scelte altrui", async () => {
    await expect(remind(eva)).rejects.toThrow(/row-level security/);
    await expect(as(bruno, "INSERT INTO public.dose_reminder_prefs (user_id, patient_id) VALUES ($1, $2)", [anna, nonna])).rejects.toThrow(/row-level security/);
    await remind(anna);
    expect((await as(bruno, "SELECT * FROM public.dose_reminder_prefs")).rows).toEqual([]);
  });

  it("consenso ai dati sanitari revocato: nessun avviso finché non torna", async () => {
    await remind(anna);
    await db.query("INSERT INTO public.user_consents (user_id, kind, granted, revoked_at) VALUES ($1, 'health_data', true, now())", [anna]);
    await dose("0 seconds");
    await tick();
    expect(await got(anna)).toEqual([]);
    await db.query("INSERT INTO public.user_consents (user_id, kind, granted) VALUES ($1, 'health_data', true)", [anna]);
    await tick();
    expect(await got(anna)).toEqual(["care_due"]);
  });
});

describe("Conferme", () => {
  it("firma chi conferma davvero; la seconda conferma e un 'salta' in ritardo non cambiano nulla", async () => {
    const id = await dose("-1 minute");
    await as(bruno, "UPDATE public.events SET status = 'taken', confirmed_by = $2 WHERE id = $1", [id, anna]);
    await as(anna, "UPDATE public.events SET status = 'taken', confirmed_by = $2 WHERE id = $1", [id, anna]);
    await as(anna, "UPDATE public.events SET status = 'skipped' WHERE id = $1", [id]);
    const [e] = await rows("SELECT status, confirmed_by FROM public.events WHERE id = $1", [id]);
    expect(e).toEqual({ status: "taken", confirmed_by: bruno });
    expect(await stock()).toBe(29);
    const [n] = await rows("SELECT title FROM public.notifications WHERE target_user_id = $1", [anna]);
    expect(n.title).toBe("Bruno ha confermato Ramipril per Nonna");
    expect(await got(bruno)).toEqual([]);
  });

  it("anche una dose inserita direttamente ha la firma vera", async () => {
    await as(bruno, "INSERT INTO public.events (id, therapy_id, patient_id, scheduled_at, status, confirmed_by) VALUES ($1, $2, $3, now(), 'taken', $4)", [`e_${randomUUID()}`, therapy, nonna, anna]);
    expect(await rows("SELECT confirmed_by FROM public.events WHERE therapy_id = $1 AND status = 'taken'", [therapy])).toEqual([{ confirmed_by: bruno }]);
  });

  it("l'avviso di rimando riporta i minuti scelti", async () => {
    const id = await dose("-1 minute");
    await as(bruno, "UPDATE public.events SET status = 'snoozed', snoozed_until = now() + interval '60 minutes' WHERE id = $1", [id]);
    const [n] = await rows("SELECT message FROM public.notifications WHERE target_user_id = $1", [anna]);
    expect(n.message).toContain("rimandata di 60 min");
  });
});

describe("Scorte", () => {
  const change = (id: string, packs: number, remove: number) =>
    as(id, "SELECT public.change_therapy_stock($1, $2, $3) n", [therapy, packs, remove]).then((r) => r.rows[0].n);
  it("si sommano, non scendono sotto zero e avvisano quando sono basse", async () => {
    expect(await change(anna, 1, 0)).toBe(60);
    expect(await change(anna, 0, 56)).toBe(4);
    expect(await got(bruno)).toEqual(["low_stock"]);
    expect(await change(anna, 0, 100)).toBe(0);
    const moves = await rows("SELECT sum(delta)::int s FROM public.stock_movements WHERE therapy_id = $1", [therapy]);
    expect(moves[0].s).toBe(-30);
  });
  it("solo il principale; valori assurdi rifiutati", async () => {
    await expect(change(bruno, 1, 0)).rejects.toThrow(/Solo chi gestisce/);
    await expect(change(eva, 1, 0)).rejects.toThrow(/Solo chi gestisce/);
    for (const [p, r] of [[-1, 0], [0, -5], [999, 0], [0, 0], [1, 1]]) await expect(change(anna, p, r)).rejects.toThrow(/non valida/);
  });
});

describe("Ruoli", () => {
  const promote = (by: string, who: string | null) =>
    as(by, "UPDATE public.patients SET primary_caregiver_id = $2 WHERE id = $1", [nonna, who]);
  const rename = async (by: string) =>
    (await as(by, "UPDATE public.therapies SET notes = 'x' WHERE id = $1", [therapy])).rowCount;

  it("il principale nominato gestisce le terapie; tolto l'incarico non più", async () => {
    expect(await rename(bruno)).toBe(0);
    await promote(anna, bruno);
    expect(await rename(bruno)).toBe(1);
    expect(await rename(anna)).toBe(1);
    await as(bruno, "SELECT public.create_family_invite($1, 60, 1)", [nonna]);
    await promote(anna, null);
    expect(await rename(bruno)).toBe(0);
  });

  it("il nominato non può estromettere chi ha creato il paziente, eliminarlo, azzerarlo o nominare altri", async () => {
    await promote(anna, bruno);
    expect((await as(bruno, "DELETE FROM public.caregiver_patients WHERE caregiver_id = $1", [anna])).rowCount).toBe(0);
    expect((await as(bruno, "DELETE FROM public.patients WHERE id = $1", [nonna])).rowCount).toBe(0);
    await expect(as(bruno, "SELECT public.reset_patient_history($1)", [nonna])).rejects.toThrow(/azzerare lo storico/);
    await expect(promote(bruno, anna)).rejects.toThrow(/creato il paziente/);
    expect((await as(anna, "DELETE FROM public.caregiver_patients WHERE caregiver_id = $1", [bruno])).rowCount).toBe(1);
    expect(await rename(bruno)).toBe(0);
  });

  it("nessun caregiver può eliminare chi ha un proprio account", async () => {
    const pia = await newUser("Pia", "paziente");
    const id = `p_${pia}`;
    await db.query("INSERT INTO public.caregiver_patients (caregiver_id, patient_id) VALUES ($1, $2)", [bruno, id]);
    await db.query("UPDATE public.patients SET primary_caregiver_id = $1 WHERE id = $2", [bruno, id]);
    expect((await as(bruno, "DELETE FROM public.patients WHERE id = $1", [id])).rowCount).toBe(0);
    expect((await as(pia, "DELETE FROM public.patients WHERE id = $1", [id])).rowCount).toBe(1);
  });
});

it("le funzioni interne non sono eseguibili dagli utenti", async () => {
  for (const call of ["queue_caregiver_dose_reminders()", `notify_low_stock('${therapy}')`, "system_health()", "push_claim(1)"]) {
    await expect(as(anna, `SELECT public.${call}`), call).rejects.toThrow(/permission denied/);
  }
});
