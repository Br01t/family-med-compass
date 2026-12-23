import { randomUUID } from "node:crypto";
import { describe, it, expect } from "vitest";
import { Client, types } from "pg";

/**
 * Regressioni dell'audit del 23/12/2026 (migrazione 20261223000000).
 * Ogni prova impersona un utente reale (ruolo "authenticated" + claim JWT, quindi con
 * privilegi, RLS e trigger attivi) dentro una transazione annullata alla fine.
 * Serve solo Postgres: TEST_DB_URL (default: Supabase locale).
 */
types.setTypeParser(1700, Number); // numeri con decimali
const DB_URL = process.env.TEST_DB_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

type Ctx = {
  c: Client;
  anna: string; // titolare, piano Max
  carlo: string; // caregiver secondario
  bad: string; // estraneo, piano Free
  pia: string; // paziente con account
  as: (uid: string) => Promise<void>;
  root: () => Promise<void>;
  denied: (sql: string, params?: unknown[]) => Promise<boolean>;
  val: (sql: string, params?: unknown[]) => Promise<any>;
};

async function scenario(fn: (x: Ctx) => Promise<void>) {
  const c = new Client({ connectionString: DB_URL });
  await c.connect();
  try {
    await c.query("BEGIN");
    const [anna, carlo, bad, pia] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    for (const [id, name, role] of [
      [anna, "Anna", "caregiver"], [carlo, "Carlo", "caregiver"],
      [bad, "Bad", "caregiver"], [pia, "Pia", "paziente"],
    ]) {
      await c.query("INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, $3)", [
        id, `${id}@test.local`, JSON.stringify({ name, role }),
      ]);
    }
    await c.query("UPDATE public.profiles SET subscription_plan_own = 'max' WHERE id = $1", [anna]);
    // handle_new_user crea già un paziente per Pia: qui usiamo quello del nostro scenario
    await c.query("DELETE FROM public.patients WHERE user_id = $1", [pia]);
    await c.query(
      `INSERT INTO public.patients (id, name, owner_user_id, primary_caregiver_id, user_id)
       VALUES ('p_nonna', 'Nonna', $1, $1, $2)`, [anna, pia]);
    await c.query(
      "INSERT INTO public.caregiver_patients (caregiver_id, patient_id) VALUES ($1,'p_nonna'), ($2,'p_nonna')",
      [anna, carlo]);
    await c.query(
      `INSERT INTO public.therapies (id, patient_id, name, packs, pills_per_pack, pills_remaining, timeout_minutes)
       VALUES ('t_nonna', 'p_nonna', 'Farmaco', 1, 30, 30, 60)`);
    await c.query(
      "INSERT INTO public.patient_medical_profiles (patient_id, diagnoses) VALUES ('p_nonna', 'Riservata')");

    const root = async () => { await c.query("RESET ROLE"); };
    const as = async (uid: string) => {
      await root();
      await c.query("SELECT set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ sub: uid, role: "authenticated" }),
      ]);
      await c.query("SET LOCAL ROLE authenticated");
    };
    const denied = async (sql: string, params: unknown[] = []) => {
      await c.query("SAVEPOINT s");
      try {
        await c.query(sql, params);
        await c.query("RELEASE SAVEPOINT s");
        return false;
      } catch {
        await c.query("ROLLBACK TO SAVEPOINT s");
        return true;
      }
    };
    const val = async (sql: string, params: unknown[] = []) => {
      const row = (await c.query(sql, params)).rows[0];
      return row ? Object.values(row)[0] : undefined;
    };
    await fn({ c, anna, carlo, bad, pia, as, root, denied, val });
  } finally {
    await c.query("ROLLBACK").catch(() => {});
    await c.end();
  }
}

const dose = (id: string, offset: string) =>
  `INSERT INTO public.events (id, therapy_id, patient_id, scheduled_at)
   VALUES ('${id}', 't_nonna', 'p_nonna', now() + interval '${offset}')`;

/** Lo stesso upsert di saveEventDoc() in src/lib/supabase-service.ts */
const confirm = (id: string, status = "taken") =>
  `INSERT INTO public.events (id, therapy_id, patient_id, scheduled_at, status)
   VALUES ('${id}', 't_nonna', 'p_nonna', now(), '${status}')
   ON CONFLICT (id) DO UPDATE SET therapy_id = excluded.therapy_id, patient_id = excluded.patient_id,
     scheduled_at = excluded.scheduled_at, status = excluded.status`;

const ownPatient = (uid: string) =>
  `INSERT INTO public.patients (id, name, owner_user_id) VALUES ('p_bad', 'Mio', '${uid}')`;

describe("Accesso ai dati di altre famiglie", () => {
  it("un estraneo non può spostare il proprio collegamento su un altro paziente", async () => {
    await scenario(async ({ c, bad, as, denied, val }) => {
      await as(bad);
      await c.query(ownPatient(bad));
      await c.query("INSERT INTO public.caregiver_patients (caregiver_id, patient_id) VALUES ($1, 'p_bad')", [bad]);
      expect(await denied("UPDATE public.caregiver_patients SET patient_id = 'p_nonna' WHERE caregiver_id = $1", [bad])).toBe(true);
      expect(await val("SELECT count(*)::int FROM public.patient_medical_profiles")).toBe(0);
      expect(await val("SELECT count(*)::int FROM public.therapies WHERE patient_id = 'p_nonna'")).toBe(0);
    });
  });

  it("un caregiver sospeso non vede più nulla e non può riattivarsi", async () => {
    await scenario(async ({ c, carlo, as, denied, val }) => {
      await as(carlo);
      expect(await val("SELECT count(*)::int FROM public.patient_medical_profiles")).toBe(1); // controllo
      await c.query("RESET ROLE");
      await c.query("UPDATE public.caregiver_patients SET suspended_at = now() WHERE caregiver_id = $1", [carlo]);
      await as(carlo);
      expect(await val("SELECT count(*)::int FROM public.patient_medical_profiles")).toBe(0);
      expect(await val("SELECT count(*)::int FROM public.therapies")).toBe(0);
      expect(await val("SELECT jsonb_array_length(public.export_my_data()->'therapies')")).toBe(0);
      expect(await denied("SELECT public.get_patient_dose_history('p_nonna', 30)")).toBe(true);
      expect(await denied("UPDATE public.caregiver_patients SET suspended_at = NULL WHERE caregiver_id = $1", [carlo])).toBe(true);
    });
  });

  it("una dose non può agganciarsi alla terapia di un'altra famiglia (scorte altrui)", async () => {
    await scenario(async ({ c, bad, as, root, denied, val }) => {
      await as(bad);
      await c.query(ownPatient(bad));
      expect(await denied(
        `INSERT INTO public.events (id, therapy_id, patient_id, scheduled_at, status)
         VALUES ('x1', 't_nonna', 'p_bad', now(), 'taken')`)).toBe(true);
      await root();
      expect(await val("SELECT pills_remaining FROM public.therapies WHERE id = 't_nonna'")).toBe(30);
    });
  });

  it("nessuna funzione dello schema public è eseguibile senza accesso", async () => {
    await scenario(async ({ c }) => {
      const r = await c.query(
        `SELECT p.oid::regprocedure::text AS f FROM pg_proc p
          WHERE p.pronamespace = 'public'::regnamespace AND has_function_privilege('anon', p.oid, 'EXECUTE')`);
      expect(r.rows).toEqual([]);
    });
  });

  it("le funzioni interne non sono eseguibili nemmeno dagli utenti", async () => {
    await scenario(async ({ c, bad, as, denied }) => {
      await as(bad);
      for (const f of ["process_dose_schedule()", "_get_notes_encryption_key()", "cleanup_audit_log()",
                       "rollup_adherence_monthly()", `sync_effective_plan('${bad}')`, `audit_actor_name('${bad}')`]) {
        expect(await denied(`SELECT public.${f}`), f).toBe(true);
      }
      expect(await denied("SELECT * FROM public.caregiver_dashboard_stats")).toBe(true);
      await c.query("SELECT * FROM public.get_my_patients()"); // quelle dell'app restano disponibili
    });
  });
});

describe("Limiti del piano", () => {
  it("un paziente senza titolare viene assegnato a chi lo crea e conta nel limite Free", async () => {
    await scenario(async ({ c, bad, as, denied, val }) => {
      await as(bad);
      await c.query("INSERT INTO public.patients (id, name) VALUES ('p_1', 'Uno')");
      expect(await val("SELECT owner_user_id FROM public.patients WHERE id = 'p_1'")).toBe(bad);
      expect(await denied("INSERT INTO public.patients (id, name) VALUES ('p_2', 'Due')")).toBe(true);
    });
  });

  it("non si crea un paziente a nome di un altro utente (Free -> funzioni Max)", async () => {
    await scenario(async ({ anna, bad, as, denied }) => {
      await as(bad);
      expect(await denied("INSERT INTO public.patients (id, name, user_id, primary_caregiver_id) VALUES ('p_y','x',$1,$2)", [anna, bad])).toBe(true);
    });
  });

  it("titolarità e sospensione non si modificano dal client; il resto sì", async () => {
    await scenario(async ({ c, anna, carlo, bad, as, denied, val }) => {
      await as(anna);
      expect(await denied("UPDATE public.patients SET owner_user_id = $1 WHERE id = 'p_nonna'", [bad])).toBe(true);
      expect(await denied("UPDATE public.patients SET suspended_at = now() WHERE id = 'p_nonna'")).toBe(true);
      expect(await denied("UPDATE public.patients SET primary_caregiver_id = $1 WHERE id = 'p_nonna'", [bad])).toBe(true);
      await c.query("UPDATE public.patients SET name = 'Nonna Maria', primary_caregiver_id = $1 WHERE id = 'p_nonna'", [carlo]);
      expect(await val("SELECT name FROM public.patients WHERE id = 'p_nonna'")).toBe("Nonna Maria");
    });
  });
});

describe("Conferma delle dosi", () => {
  for (const who of ["anna", "carlo", "pia"] as const) {
    it(`conferma riuscita per: ${{ anna: "titolare", carlo: "caregiver secondario", pia: "paziente" }[who]}; la scorta cala di 1`, async () => {
      await scenario(async (x) => {
        await x.c.query(dose("d1", "0 minutes"));
        await x.as(x[who]);
        await x.c.query(confirm("d1"));
        await x.root();
        expect(await x.val("SELECT status FROM public.events WHERE id = 'd1'")).toBe("taken");
        expect(await x.val("SELECT pills_remaining FROM public.therapies WHERE id = 't_nonna'")).toBe(29);
        expect(await x.val("SELECT count(*)::int FROM public.stock_movements WHERE event_id = 'd1'")).toBe(1);
      });
    });
  }

  it("un estraneo non può confermare né spostare una dose", async () => {
    await scenario(async ({ c, bad, carlo, as, denied }) => {
      await c.query(dose("d1", "0 minutes"));
      await as(bad);
      expect(await denied(confirm("d1"))).toBe(true);
      await as(carlo);
      expect(await denied("UPDATE public.events SET scheduled_at = now() + interval '1 day' WHERE id = 'd1'")).toBe(true);
    });
  });

  it("il caregiver secondario non può comunque modificare la terapia", async () => {
    await scenario(async ({ c, carlo, as, root, val }) => {
      await as(carlo);
      await c.query("UPDATE public.therapies SET dosage = '999 mg' WHERE id = 't_nonna'");
      await root();
      expect(await val("SELECT dosage FROM public.therapies WHERE id = 't_nonna'")).toBeNull();
    });
  });
});

describe("Scheduler", () => {
  it("un dato malformato non ferma i promemoria degli altri", async () => {
    await scenario(async ({ c, bad, as, root, denied, val }) => {
      await as(bad);
      await c.query(ownPatient(bad));
      expect(await denied("INSERT INTO public.therapies (id, patient_id, name, times) VALUES ('t_bad','p_bad','x','{99:99}')")).toBe(true);
      await root();
      // dati già presenti da prima della correzione: inseriti senza passare dalla guardia
      await c.query("INSERT INTO public.therapies (id, patient_id, name, times) VALUES ('t_bad','p_bad','x','{99:99}')");
      await c.query(
        `INSERT INTO public.events (id, therapy_id, patient_id, scheduled_at, timeline)
         VALUES ('e_big', 't_bad', 'p_bad', now() - interval '1 day', jsonb_build_array(repeat('a', 4980)))`);
      await c.query("UPDATE public.events SET status = 'skipped' WHERE status = 'scheduled' AND id <> 'e_big'");
      await c.query(dose("late", "-3 hours"));
      await c.query("SELECT public.process_dose_schedule()");
      expect(await val("SELECT status FROM public.events WHERE id = 'late'")).toBe("missed");
      expect(await val("SELECT status FROM public.events WHERE id = 'e_big'")).toBe("missed");
    });
  });

  it("le notifiche hanno i nomi che fanno suonare la sveglia nell'app", async () => {
    await scenario(async ({ c, pia }) => {
      await c.query(dose("pre", "9 minutes"));
      await c.query(dose("due", "0 minutes"));
      await c.query(dose("post", "-11 minutes"));
      await c.query("SELECT public.process_dose_schedule()");
      await c.query("SELECT public.process_dose_schedule()");
      const r = await c.query(
        "SELECT event_id, kind FROM public.notifications WHERE target_user_id = $1 ORDER BY event_id", [pia]);
      expect(r.rows).toEqual([
        { event_id: "due", kind: "due" },
        { event_id: "post", kind: "reminder_post" },
        { event_id: "pre", kind: "reminder_pre" },
      ]);
    });
  });

  it("dose rimandata: ultima chiamata, poi mancata e familiari avvisati", async () => {
    await scenario(async ({ c, carlo, val }) => {
      await c.query(dose("s1", "-6 minutes"));
      await c.query("UPDATE public.events SET status = 'snoozed', snoozed_until = now() - interval '1 minute' WHERE id = 's1'");
      await c.query("SELECT public.process_dose_schedule()");
      expect(await val("SELECT count(*)::int FROM public.notifications WHERE event_id = 's1' AND kind = 'final_due'")).toBe(1);
      expect(await val("SELECT status FROM public.events WHERE id = 's1'")).toBe("snoozed");

      await c.query("UPDATE public.events SET snoozed_until = now() - interval '11 minutes' WHERE id = 's1'");
      await c.query("SELECT public.process_dose_schedule()");
      expect(await val("SELECT status FROM public.events WHERE id = 's1'")).toBe("missed");
      expect(await val("SELECT count(*)::int FROM public.notifications WHERE event_id = 's1' AND kind = 'missed' AND target_user_id = $1", [carlo])).toBe(1);
    });
  });

  it("fermare o cambiare una terapia toglie subito le dosi future superate", async () => {
    await scenario(async ({ c, anna, as, root, val }) => {
      const hhmm = (h: number) => val(
        "SELECT to_char((now() + make_interval(hours => $1)) AT TIME ZONE 'Europe/Rome', 'HH24:MI')", [h]);
      const [a, b] = [await hhmm(2), await hhmm(3)];
      const future = `SELECT string_agg(to_char(scheduled_at AT TIME ZONE 'Europe/Rome', 'HH24:MI'), ',')
                        FROM public.events WHERE therapy_id = 't_nonna' AND status = 'scheduled' AND scheduled_at > now()`;
      await as(anna);
      await c.query("UPDATE public.therapies SET times = ARRAY[$1] WHERE id = 't_nonna'", [a]);
      expect(await val(future)).toBe(a); // generata subito, senza aspettare il cron
      await c.query("UPDATE public.therapies SET times = ARRAY[$1] WHERE id = 't_nonna'", [b]);
      expect(await val(future)).toBe(b);
      await c.query("UPDATE public.therapies SET active = false WHERE id = 't_nonna'");
      expect(await val(future)).toBeNull();
      await root();
    });
  });
});

describe("Consensi GDPR", () => {
  it("sono registrati insieme all'account, anche senza sessione (conferma email attiva)", async () => {
    await scenario(async ({ c }) => {
      const id = randomUUID();
      await c.query("INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, $3)", [
        id, `${id}@test.local`,
        JSON.stringify({ name: "N", role: "caregiver", consents: ["terms_privacy", "health_data", "age_declaration", "altro"] }),
      ]);
      const r = await c.query("SELECT kind FROM public.user_consents WHERE user_id = $1 ORDER BY kind", [id]);
      expect(r.rows.map((x) => x.kind)).toEqual(["age_declaration", "health_data", "terms_privacy"]);
    });
  });
});

describe("Verifica in due passaggi", () => {
  it("con MFA attiva la sola password non legge nulla; con il codice sì; senza MFA nulla cambia", async () => {
    await scenario(async ({ c, anna, carlo, as, root, denied, val }) => {
      await c.query(
        `INSERT INTO auth.mfa_factors (id, user_id, factor_type, status, created_at, updated_at)
         VALUES ($1, $2, 'totp', 'verified', now(), now())`, [randomUUID(), anna]);
      await as(anna); // aal1
      for (const t of ["patients", "therapies", "patient_medical_profiles", "profiles"]) {
        expect(await val(`SELECT count(*)::int FROM public.${t}`), t).toBe(0);
      }
      expect(await denied("SELECT public.export_my_data()")).toBe(true);
      expect(await denied("SELECT * FROM public.get_my_patients()")).toBe(true);
      expect(await denied("SELECT * FROM public.get_family_group_data('p_nonna', 5)")).toBe(true);
      expect(await denied("SELECT public.delete_my_account()")).toBe(true);

      await root();
      await c.query("SELECT set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ sub: anna, role: "authenticated", aal: "aal2" }),
      ]);
      await c.query("SET LOCAL ROLE authenticated");
      expect(await val("SELECT count(*)::int FROM public.patients")).toBe(1);
      expect(await val("SELECT jsonb_array_length(public.export_my_data()->'therapies')")).toBe(1);

      await as(carlo); // nessun fattore attivo
      expect(await val("SELECT count(*)::int FROM public.therapies")).toBe(1);
    });
  });
});
