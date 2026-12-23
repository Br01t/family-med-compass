import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client, types } from "pg";

/** Paziente che si gestisce da solo, inviti, uscita dal gruppo. Database vero (locale). */
types.setTypeParser(1700, Number); // numeri con decimali
const DB_URL = process.env.TEST_DB_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const db = new Client({ connectionString: DB_URL });
const users: string[] = [];
let mario: string, anna: string, bruno: string, eva: string, p: string;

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
const addTherapy = (user: string, name = "Ramipril", patient = p) =>
  as(user, "INSERT INTO public.therapies (id, patient_id, name, dosage, quantity, pills_remaining, pills_per_pack, packs, low_stock_threshold, active) VALUES ($1, $2, $3, '5 mg', 1, 30, 30, 1, 5, true) RETURNING id", [`t_${randomUUID()}`, patient, name]).then((r) => r.rows[0].id as string);
const invite = (user: string, asPrimary?: boolean) =>
  as(user, asPrimary === undefined ? "SELECT * FROM public.create_family_invite($1)" : `SELECT * FROM public.create_family_invite($1, 1440, 1, ${asPrimary})`, [p]).then((r) => r.rows[0].code as string);
const redeem = (user: string, code: string) => as(user, "SELECT public.redeem_family_invite($1) r", [code]).then((r) => r.rows[0].r);
const primary = async () => (await rows("SELECT primary_caregiver_id v FROM public.patients WHERE id = $1", [p]))[0]?.v;
const DENIED = /row-level security|Solo |Non /;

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
  mario = await newUser("Mario", "paziente", "pro"); // si è registrato da solo
  anna = await newUser("Anna");
  bruno = await newUser("Bruno");
  eva = await newUser("Eva"); // estranea
  p = `p_${mario}`;
});

describe("Senza caregiver principale", () => {
  it("il paziente crea, modifica, elimina terapie, gestisce scorte e scheda medica", async () => {
    const t = await addTherapy(mario);
    expect((await as(mario, "UPDATE public.therapies SET dosage = '10 mg' WHERE id = $1", [t])).rowCount).toBe(1);
    expect((await as(mario, "SELECT public.change_therapy_stock($1, 1) n", [t])).rows[0].n).toBe(60);
    await as(mario, "INSERT INTO public.patient_medical_profiles (patient_id) VALUES ($1)", [p]);
    expect((await as(mario, "DELETE FROM public.therapies WHERE id = $1", [t])).rowCount).toBe(1);
  });

  it("solo sul proprio paziente, e nessun altro su di lui", async () => {
    const other = await newUser("Luisa", "paziente", "pro");
    await expect(addTherapy(mario, "X", `p_${other}`)).rejects.toThrow(DENIED);
    await expect(addTherapy(eva)).rejects.toThrow(DENIED);
  });

  it("vale il limite del piano Free", async () => {
    await db.query("UPDATE public.profiles SET subscription_plan_own = 'free' WHERE id = $1", [mario]);
    for (const n of ["A", "B", "C"]) await addTherapy(mario, n);
    await expect(addTherapy(mario, "D")).rejects.toThrow(/Limite di 3/);
  });

  it("riceve lui l'avviso di scorta bassa e nessuna frase su familiari che non ci sono", async () => {
    const t = await addTherapy(mario);
    await as(mario, "SELECT public.change_therapy_stock($1, 0, 27)", [t]);
    await db.query("INSERT INTO public.events (id, therapy_id, patient_id, scheduled_at, status) VALUES ($1, $2, $3, now() - interval '3 hours', 'missed')", [`e_${randomUUID()}`, t, p]);
    const n = await rows("SELECT kind, message FROM public.notifications WHERE target_user_id = $1 ORDER BY kind", [mario]);
    expect(n.map((r) => r.kind)).toEqual(["low_stock", "missed"]);
    expect(n.map((r) => r.message).join()).not.toMatch(/familiare|per Mario/);
  });

  it("una dose dimenticata si può ancora segnare come presa: la scorta scala", async () => {
    const t = await addTherapy(mario);
    const e = `e_${randomUUID()}`;
    await db.query("INSERT INTO public.events (id, therapy_id, patient_id, scheduled_at, status) VALUES ($1, $2, $3, now() - interval '3 hours', 'missed')", [e, t, p]);
    await as(mario, "UPDATE public.events SET status = 'taken' WHERE id = $1", [e]);
    expect((await rows("SELECT pills_remaining n FROM public.therapies WHERE id = $1", [t]))[0].n).toBe(29);
  });
});

describe("Inviti e passaggio di gestione", () => {
  it("chi entra come gestore diventa principale e il paziente non modifica più", async () => {
    const t = await addTherapy(mario);
    await redeem(anna, await invite(mario));
    expect(await primary()).toBe(anna);
    await expect(addTherapy(mario)).rejects.toThrow(DENIED);
    expect((await as(mario, "UPDATE public.therapies SET dosage = 'x' WHERE id = $1", [t])).rowCount).toBe(0);
    await expect(as(mario, "SELECT public.change_therapy_stock($1, 1)", [t])).rejects.toThrow(DENIED);
    await addTherapy(anna);
  });

  it("chi entra solo per seguire non toglie la gestione al paziente", async () => {
    await redeem(anna, await invite(mario, false));
    expect(await primary()).toBeNull();
    await addTherapy(mario);
    await expect(addTherapy(anna)).rejects.toThrow(DENIED);
  });

  it("il paziente può riprendere la gestione e ridarla", async () => {
    await redeem(anna, await invite(mario));
    await as(mario, "UPDATE public.patients SET primary_caregiver_id = NULL WHERE id = $1", [p]);
    await addTherapy(mario);
    await expect(addTherapy(anna)).rejects.toThrow(DENIED);
    await as(mario, "UPDATE public.patients SET primary_caregiver_id = $2 WHERE id = $1", [p, anna]);
    await addTherapy(anna);
    await expect(as(mario, "UPDATE public.patients SET primary_caregiver_id = $2 WHERE id = $1", [p, eva])).rejects.toThrow(/gruppo di cura/);
  });

  it("un caregiver già nel gruppo non consuma il codice", async () => {
    await redeem(anna, await invite(mario));
    const code = await invite(mario);
    await redeem(anna, code);
    expect(await redeem(bruno, code)).toBe(p);
  });
});

describe("Uscita dal gruppo", () => {
  it("il paziente toglie l'accesso anche al principale e torna a gestirsi", async () => {
    await redeem(anna, await invite(mario));
    await as(mario, "DELETE FROM public.caregiver_patients WHERE patient_id = $1 AND caregiver_id = $2", [p, anna]);
    expect(await primary()).toBeNull();
    await addTherapy(mario);
    expect((await as(anna, "SELECT id FROM public.patients WHERE id = $1", [p])).rowCount).toBe(0);
    await expect(as(anna, "SELECT public.reset_patient_history($1)", [p])).rejects.toThrow(DENIED);
  });

  it("chi esce non può rientrare con un codice generato prima", async () => {
    await redeem(anna, await invite(mario));
    const code = await invite(anna);
    await as(mario, "DELETE FROM public.caregiver_patients WHERE patient_id = $1 AND caregiver_id = $2", [p, anna]);
    expect((await redeem(anna, code)).message).toBe("Codice non valido");
  });

  it("chi perde il ruolo di principale perde i codici non usati", async () => {
    await redeem(anna, await invite(mario));
    const code = await invite(anna);
    await as(mario, "UPDATE public.patients SET primary_caregiver_id = NULL WHERE id = $1", [p]);
    expect((await redeem(bruno, code)).message).toBe("Codice non valido");
  });

  it("nessuno si aggiunge da solo a un gruppo, nemmeno il paziente", async () => {
    for (const u of [mario, eva])
      await expect(as(u, "INSERT INTO public.caregiver_patients (caregiver_id, patient_id) VALUES ($1, $2)", [u, p])).rejects.toThrow(DENIED);
  });

  it("se il principale elimina il suo account il paziente e le sue terapie restano", async () => {
    await redeem(anna, await invite(mario));
    await addTherapy(anna);
    await as(anna, "SELECT public.delete_my_account()");
    expect((await rows("SELECT count(*)::int n FROM public.therapies WHERE patient_id = $1", [p]))[0].n).toBe(1);
    await addTherapy(mario);
  });
});

it("azzerare lo storico non cambia le scorte", async () => {
  const t = await addTherapy(mario);
  await as(mario, "SELECT public.change_therapy_stock($1, 0, 12)", [t]);
  await as(mario, "SELECT public.reset_patient_history($1)", [p]);
  expect((await rows("SELECT pills_remaining n FROM public.therapies WHERE id = $1", [t]))[0].n).toBe(18);
});

it("ruolo ed email dell'account non si cambiano dal client", async () => {
  await as(mario, "UPDATE public.profiles SET role = 'caregiver', email = 'vittima@example.com', name = 'Mario B' WHERE id = $1", [mario]);
  expect(await rows("SELECT role::text, email, name FROM public.profiles WHERE id = $1", [mario])).toEqual([
    { role: "paziente", email: `${mario}@test.local`, name: "Mario B" },
  ]);
  await expect(as(mario, "INSERT INTO public.user_roles (user_id, role) VALUES ($1, 'caregiver')", [mario])).rejects.toThrow(/non è modificabile/);
  await as(mario, "INSERT INTO public.user_roles (user_id, role) VALUES ($1, 'paziente') ON CONFLICT (user_id, role) DO UPDATE SET role = EXCLUDED.role", [mario]);
});

it("avvisi al gestore: uno per tipo ogni ora, invisibili agli utenti", async () => {
  const key = `prova-${randomUUID()}`;
  const claim = async () => (await rows("SELECT public.claim_owner_alert($1) v", [key]))[0].v;
  expect([await claim(), await claim()]).toEqual([true, false]);
  await db.query("UPDATE public.owner_alerts SET sent_at = now() - interval '2 hours' WHERE key = $1", [key]);
  expect(await claim()).toBe(true);
  await expect(as(mario, "SELECT public.claim_owner_alert('x')")).rejects.toThrow(/permission denied/);
  await expect(as(mario, "SELECT * FROM public.owner_alerts")).rejects.toThrow(/permission denied/);
  await db.query("DELETE FROM public.owner_alerts WHERE key = $1", [key]);
});

it("mezza compressa: la scorta scala di 0,5 e l'avviso si legge bene", async () => {
  const t = await addTherapy(mario);
  await as(mario, "UPDATE public.therapies SET quantity = 0.5, pills_remaining = 5 WHERE id = $1", [t]);
  const e = `e_${randomUUID()}`;
  await db.query("INSERT INTO public.events (id, therapy_id, patient_id, scheduled_at, status) VALUES ($1, $2, $3, now(), 'scheduled')", [e, t, p]);
  await as(mario, "UPDATE public.events SET status = 'taken' WHERE id = $1", [e]);
  expect(Number((await rows("SELECT pills_remaining n FROM public.therapies WHERE id = $1", [t]))[0].n)).toBe(4.5);
  expect((await rows("SELECT message FROM public.notifications WHERE target_user_id = $1 AND kind = 'low_stock'", [mario]))[0].message).toContain("Restano 4,5 unità");
  expect(Number((await as(mario, "SELECT public.change_therapy_stock($1, 0, 0.5) n", [t])).rows[0].n)).toBe(4);
  const [ev] = await rows("SELECT count(*)::int n FROM public.audit_log WHERE entity_id = $1", [t]);
  expect(ev.n).toBe(0); // piano Pro: niente registro, ma il trigger è attivo e non dà errori
});
