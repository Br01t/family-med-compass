import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "pg";
import { startFakeStripe } from "../fixtures/fake-stripe";
import { TEST_CONFIG } from "../fixtures/test-constants";
import * as billing from "@/lib/server/billing.server";
import { requireUser } from "@/lib/server/supabase.server";

/**
 * Abbonamenti dall'acquisto al recesso: codice server vero, database vero (locale), Stripe finto.
 * Prerequisito: `npx supabase start`.
 */
const DB_URL = process.env.TEST_DB_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const SECRET = "whsec_test";
const DAY = 86_400;
const db = new Client({ connectionString: DB_URL });
let stripe: Awaited<ReturnType<typeof startFakeStripe>>;
let user: { id: string; email: string };
const created: string[] = [];

const one = async (sql: string, params: unknown[] = []) => (await db.query(sql, params)).rows[0];
const plan = async (id = user.id) => (await one("SELECT subscription_plan_own p FROM public.profiles WHERE id = $1", [id])).p;
const customerId = async () => (await one("SELECT stripe_customer_id c FROM public.billing_customers WHERE user_id = $1", [user.id])).c;

async function newUser() {
  const id = randomUUID();
  const email = `${id}@test.local`;
  await db.query("INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, $3)", [
    id, email, JSON.stringify({ name: "Bill", role: "caregiver" }),
  ]);
  created.push(id);
  return { id, email };
}
async function webhook(type: string, object: object, secret = SECRET, timestamp?: number) {
  const event = stripe.event(type, object, secret, timestamp);
  await billing.handleWebhook(event.payload, event.signature);
}
/** Checkout + pagamento riuscito + webhook. */
async function buy(which: "pro" | "max", interval: "month" | "year" = "month", over = {}) {
  await billing.createCheckout(user, which, interval);
  for (const s of stripe.db.sessions.values()) if (s.status === "open") s.status = "complete";
  const sub = stripe.subscribe(await customerId(), which, interval, over);
  await webhook("customer.subscription.created", sub);
  return sub;
}
async function addPatients(n: number, therapies = 0) {
  for (let i = 0; i < n; i++) {
    const id = `p_${randomUUID()}`;
    await db.query("INSERT INTO public.patients (id, name, owner_user_id, created_at) VALUES ($1, $2, $3, now() + $4 * interval '1 second')", [id, `P${i}`, user.id, i]);
    for (let t = 0; t < therapies; t++) await db.query("INSERT INTO public.therapies (id, patient_id, name) VALUES ($1, $2, 'T')", [`t_${randomUUID()}`, id]);
  }
}
const refundedFor = (sub: { id: string }) =>
  stripe.db.refunds
    .filter((r) => stripe.db.invoices.some((i) => i.subscription === sub.id && i.payment_intent === r.payment_intent))
    .reduce((sum, r) => sum + r.amount, 0);
const active = async () => (await one("SELECT count(*)::int n FROM public.patients WHERE owner_user_id = $1 AND suspended_at IS NULL", [user.id])).n;

beforeAll(async () => {
  await db.connect();
  await db.query("SELECT set_config('request.jwt.claims', '{}', false)");
  stripe = await startFakeStripe();
  vi.stubEnv("SUPABASE_URL", TEST_CONFIG.supabaseUrl);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", TEST_CONFIG.supabaseServiceRoleKey);
  vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", TEST_CONFIG.supabaseAnonKey);
  vi.stubEnv("APP_URL", "https://app.example.test");
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_x");
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", SECRET);
  vi.stubEnv("STRIPE_MOCK_URL", stripe.url);
  vi.stubEnv("RESEND_API_KEY", "");
});
afterAll(async () => {
  await db.query("DELETE FROM public.billing_subscriptions WHERE user_id = ANY($1)", [created]);
  await db.query("DELETE FROM auth.users WHERE id = ANY($1)", [created]);
  await db.query("DELETE FROM public.patients WHERE owner_user_id IS NULL AND user_id IS NULL AND name LIKE 'P_'");
  await db.end();
  await stripe.close();
  vi.unstubAllEnvs();
});
beforeEach(async () => {
  user = await newUser();
});

describe("Acquisto", () => {
  it("aprire il pagamento non attiva nulla; pagarlo sì", async () => {
    const url = await billing.createCheckout(user, "pro", "month");
    expect(url).toMatch(/^https:\/\/checkout\.stripe\.com\//);
    expect(await plan()).toBe("free");
    await webhook("customer.subscription.created", stripe.subscribe(await customerId(), "pro"));
    expect(await plan()).toBe("pro");
  });

  it("registra l'accettazione delle condizioni prima del pagamento", async () => {
    await billing.createCheckout(user, "max", "year");
    const r = await db.query("SELECT kind FROM public.user_consents WHERE user_id = $1 ORDER BY kind", [user.id]);
    expect(r.rows.map((x) => x.kind)).toEqual(["immediate_start", "sale_terms"]);
  });

  it("pagamento non riuscito: nessun piano", async () => {
    await billing.createCheckout(user, "pro", "month");
    const sub = stripe.subscribe(await customerId(), "pro", "month", { status: "incomplete" });
    await webhook("customer.subscription.created", sub);
    expect(await plan()).toBe("free");
  });

  it("due schede aperte: resta valido un solo pagamento, e con un abbonamento attivo non se ne crea un altro", async () => {
    await billing.createCheckout(user, "pro", "month");
    await billing.createCheckout(user, "max", "month");
    const customer = await customerId();
    expect([...stripe.db.sessions.values()].filter((s) => s.customer === customer && s.status === "open")).toHaveLength(1);
    await webhook("customer.subscription.created", stripe.subscribe(customer, "max"));
    await expect(billing.createCheckout(user, "pro", "month")).rejects.toThrow(/Hai già un abbonamento/);
  });

  it("prezzo su Stripe diverso da quello mostrato: non vende", async () => {
    stripe.cents.pro_month = 1;
    await expect(billing.createCheckout(user, "pro", "month")).rejects.toThrow(/non acquistabile/);
    stripe.cents.pro_month = 499;
  });

  it("con chiavi vere non vende finché mancano i dati legali", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_live_x");
    expect(billing.paymentsBlocker()).toMatch(/dati legali/);
    await expect(billing.createCheckout(user, "pro", "month")).rejects.toThrow(/non sono ancora attivi/);
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_x");
  });
});

describe("Webhook", () => {
  it("firma falsa, segreto sbagliato o evento vecchio: rifiutati", async () => {
    await billing.createCheckout(user, "pro", "month");
    const sub = { ...stripe.subscribe(await customerId(), "max") };
    await expect(webhook("customer.subscription.created", sub, "whsec_altro")).rejects.toThrow(/Firma/);
    await expect(webhook("customer.subscription.created", sub, SECRET, Math.floor(Date.now() / 1000) - 3600)).rejects.toThrow(/Firma/);
    await expect(billing.handleWebhook("{}", null)).rejects.toThrow(/Firma/);
    expect(await plan()).toBe("free");
  });

  it("non si fida del contenuto: conta lo stato reale su Stripe", async () => {
    const sub = await buy("pro");
    sub.status = "canceled";
    await webhook("customer.subscription.updated", { ...sub, status: "active" });
    expect(await plan()).toBe("free");
  });

  it("eventi ripetuti e fuori ordine non cambiano il risultato", async () => {
    const sub = await buy("max");
    for (let i = 0; i < 3; i++) await webhook("invoice.paid", { customer: sub.customer });
    await webhook("invoice.payment_failed", { customer: sub.customer });
    expect(await plan()).toBe("max");
  });

  it("una lettura vecchia non sovrascrive una più recente", async () => {
    const sub = await buy("pro");
    await db.query(
      "SELECT public.billing_apply($1, $2, 'canceled', 'pro', 'month', now(), now(), false, now() - interval '1 hour')",
      [user.id, sub.id]);
    expect(await plan()).toBe("pro");
  });

  it("cliente sconosciuto: ignorato; account eliminato dopo il pagamento: abbonamento chiuso", async () => {
    await webhook("customer.subscription.created", { customer: "cus_inesistente" }).catch(() => undefined);
    stripe.db.customers.set("cus_orphan", { id: "cus_orphan", object: "customer", metadata: { app: "familymed", user_id: randomUUID() } });
    const sub = stripe.subscribe("cus_orphan", "pro");
    await webhook("customer.subscription.created", sub);
    expect(sub.status).toBe("canceled");
  });
});

describe("Disdetta, insoluti, contestazioni", () => {
  it("disdetta: il piano resta fino a fine periodo, poi si applicano le scelte dell'utente", async () => {
    const sub = await buy("pro");
    await addPatients(2, 5);
    const patients = (await db.query("SELECT id FROM public.patients WHERE owner_user_id = $1 ORDER BY created_at", [user.id])).rows.map((r) => r.id);
    const keep = (await db.query("SELECT id FROM public.therapies WHERE patient_id = $1 ORDER BY id LIMIT 3", [patients[1]])).rows.map((r) => r.id);
    await billing.cancelAtPeriodEnd(user, { patients: [patients[1]], therapies: { [patients[1]]: keep }, caregivers: {} });
    expect(await plan()).toBe("pro");
    expect(await active()).toBe(2);
    await billing.resumeSubscription(user);
    expect(sub.cancel_at_period_end).toBe(false);

    await billing.cancelAtPeriodEnd(user, { patients: [patients[1]], therapies: { [patients[1]]: keep }, caregivers: {} });
    sub.status = "canceled";
    await webhook("customer.subscription.deleted", sub);
    expect(await plan()).toBe("free");
    const left = await db.query("SELECT id FROM public.patients WHERE owner_user_id = $1 AND suspended_at IS NULL", [user.id]);
    expect(left.rows.map((r) => r.id)).toEqual([patients[1]]);
    const th = await db.query("SELECT id FROM public.therapies WHERE patient_id = $1 AND active ORDER BY id", [patients[1]]);
    expect(th.rows.map((r) => r.id)).toEqual(keep);
  });

  it("senza scelte (o con scelte manomesse) tiene i dati più vecchi e non cancella nulla", async () => {
    const sub = await buy("max");
    await addPatients(4, 5);
    await billing.cancelAtPeriodEnd(user, { patients: ["p_di_un_altro"], therapies: {}, caregivers: {} });
    sub.status = "canceled";
    await webhook("customer.subscription.deleted", sub);
    expect(await active()).toBe(1);
    expect((await one("SELECT count(*)::int n FROM public.patients WHERE owner_user_id = $1", [user.id])).n).toBe(4);
    expect((await one("SELECT count(*)::int n FROM public.therapies t JOIN public.patients p ON p.id = t.patient_id WHERE p.owner_user_id = $1 AND p.suspended_at IS NULL AND t.active", [user.id])).n).toBe(3);
  });

  it("carta rifiutata: tolleranza finché Stripe ritenta, poi Free", async () => {
    const sub = await buy("pro");
    sub.status = "past_due";
    await webhook("invoice.payment_failed", { customer: sub.customer });
    expect(await plan()).toBe("pro");
    sub.status = "unpaid";
    await webhook("customer.subscription.updated", sub);
    expect(await plan()).toBe("free");
  });

  it("Max -> Free -> Pro: tornano solo i pazienti previsti da Pro", async () => {
    const sub = await buy("max");
    await addPatients(6);
    sub.status = "canceled";
    await webhook("customer.subscription.deleted", sub);
    expect(await active()).toBe(1);
    await buy("pro", "month", { start_date: Math.floor(Date.now() / 1000) + 5 });
    expect(await plan()).toBe("pro");
    expect(await active()).toBe(2);
  });

  it("contestazione in banca: servizio chiuso e nuovi acquisti bloccati", async () => {
    const sub = await buy("pro");
    const charge = [...stripe.db.charges.values()].find((c) => c.customer === sub.customer)!;
    await webhook("charge.dispute.created", { charge: charge.id });
    expect(sub.status).toBe("canceled");
    expect(await plan()).toBe("free");
    await expect(billing.createCheckout(user, "pro", "month")).rejects.toThrow(/non disponibile per questo account/);
  });

  it("chi paga non può scendere di piano dal client né eliminare l'account senza chiudere l'abbonamento", async () => {
    const sub = await buy("pro");
    await db.query("BEGIN");
    await db.query("SELECT set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: user.id, role: "authenticated" })]);
    await db.query("SET LOCAL ROLE authenticated");
    await expect(db.query("SELECT public.perform_downgrade('free', '{}', '{}')")).rejects.toThrow(/abbonamento attivo/);
    await db.query("ROLLBACK");
    await expect(db.query("DELETE FROM auth.users WHERE id = $1", [user.id])).rejects.toThrow(/chiuso l'abbonamento/);
    await billing.closeBilling(user);
    expect(sub.status).toBe("canceled");
    await db.query("DELETE FROM auth.users WHERE id = $1", [user.id]);
  });
});

describe("Cambio piano", () => {
  it("passa dalla pagina di conferma di Stripe, sul proprio abbonamento", async () => {
    const sub = await buy("pro");
    await billing.createPlanChange(user, "max", "month", undefined);
    const flow = stripe.db.portal.at(-1)!.flow_data.subscription_update_confirm;
    expect(flow.subscription).toBe(sub.id);
    expect(flow.items["0"].price).toBe("price_max_month");
    expect(await plan()).toBe("pro"); // solo dopo la conferma
    sub.items.data[0].price = stripe.price("max", "month");
    await webhook("customer.subscription.updated", sub);
    expect(await plan()).toBe("max");
    await expect(billing.createPlanChange(user, "max", "month", undefined)).rejects.toThrow(/già questo piano/);
  });
});

describe("Recesso entro 14 giorni", () => {
  it("chiude subito, rimborsa tutto, una volta sola, con ricevuta datata", async () => {
    const sub = await buy("max", "year");
    const [a, b] = await Promise.all([billing.withdraw(user), billing.withdraw(user)]);
    expect(sub.status).toBe("canceled");
    expect(await plan()).toBe("free");
    expect(refundedFor(sub)).toBe(7999);
    for (const { receipt } of [a, b]) {
      expect(receipt).toContain(user.email);
      expect(receipt).toMatch(/Trasmessa il \d+ \w+ \d{4} .*\d{2}:\d{2}:\d{2}/);
      expect(receipt).toContain("79,99");
    }
  });

  it("rimborsa solo i giorni non usati, già dalla prima volta: niente prove gratis a ripetizione", async () => {
    const sub = await buy("pro", "month", { start_date: Math.floor(Date.now() / 1000) - 10 * DAY });
    await billing.withdraw(user);
    const amount = refundedFor(sub);
    expect(amount).toBeGreaterThanOrEqual(332); // 20 giorni su 30 di 4,99 euro
    expect(amount).toBeLessThanOrEqual(334);
  });

  it("annuale Max -> Pro mensile -> recesso: il credito non si somma al rimborso", async () => {
    const now = Math.floor(Date.now() / 1000);
    const sub = await buy("max", "year", { start_date: now - 5 * DAY });
    // Passaggio a Pro mensile dal portale: Stripe trasforma il resto dell'anno in credito.
    sub.items.data[0] = { ...sub.items.data[0], price: stripe.price("pro", "month"), current_period_end: now + 30 * DAY };
    stripe.invoice(sub, 499 - Math.floor((7999 * 360) / 365), now);
    expect(stripe.balanceOf(sub.customer)).toBeLessThan(-7000);
    await billing.withdraw(user);
    expect(refundedFor(sub)).toBeGreaterThanOrEqual(7889);
    expect(refundedFor(sub)).toBeLessThanOrEqual(7891);
    expect(stripe.balanceOf(sub.customer)).toBe(0);
  });

  it("il credito che c'era già prima resta del cliente", async () => {
    await billing.createCheckout(user, "pro", "month");
    const customer = await customerId();
    stripe.db.balance.push({ customer, amount: -2000, invoice: null, type: "adjustment" });
    const sub = await buy("pro");
    const paid = stripe.db.invoices.find((i) => i.subscription === sub.id)!;
    paid.amount_paid = 0; // la fattura è stata coperta dal credito
    stripe.db.balance.push({ customer, amount: 499, invoice: paid.id, type: "applied_to_invoice" });
    await billing.withdraw(user);
    expect(refundedFor(sub)).toBe(0);
    expect(stripe.balanceOf(customer)).toBe(-2000);
  });

  it("se si interrompe dopo il rimborso, riprovare non rimborsa due volte", async () => {
    const sub = await buy("pro");
    await billing.withdraw(user);
    const before = refundedFor(sub);
    await db.query("UPDATE public.billing_withdrawals SET refunded_at = NULL WHERE user_id = $1", [user.id]);
    await billing.withdraw(user);
    expect(refundedFor(sub)).toBe(before);
  });

  it("dopo la scadenza è rifiutato, senza rimborsi", async () => {
    await buy("pro", "month", { start_date: Math.floor(Date.now() / 1000) - 16 * DAY });
    const before = stripe.db.refunds.length;
    await expect(billing.withdraw(user)).rejects.toThrow(/14 giorni/);
    expect(stripe.db.refunds).toHaveLength(before);
    expect(await plan()).toBe("pro");
  });
});

describe("Rinnovo annuale", () => {
  it("un solo avviso scritto, almeno 30 giorni prima; niente avviso a chi ha disdetto o paga al mese", async () => {
    const real = globalThis.fetch;
    const emails: { to: string[]; text: string }[] = [];
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("EMAIL_FROM", "FamilyMed <a@example.test>");
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input).startsWith("https://api.resend.com/")) return real(input, init);
      emails.push(JSON.parse(String(init?.body)));
      return Promise.resolve(new Response("{}", { status: 200 }));
    });
    const now = Math.floor(Date.now() / 1000);
    const due = user;
    await buy("pro", "year", { start_date: now - 326 * DAY }); // scade tra 39 giorni
    user = await newUser();
    const cancelled = user;
    await buy("pro", "year", { start_date: now - 326 * DAY, cancel_at_period_end: true });
    user = await newUser();
    const monthly = user;
    await buy("pro", "month");
    expect(emails.filter((e) => /è attivo/.test(e.text))).toHaveLength(3); // conferme del contratto

    emails.length = 0;
    await billing.sendRenewalNotices();
    await billing.sendRenewalNotices();
    const to = emails.map((e) => e.to[0]);
    expect(to.filter((x) => x === due.email)).toHaveLength(1);
    expect(to).not.toContain(cancelled.email);
    expect(to).not.toContain(monthly.email);
    expect(emails.find((e) => e.to[0] === due.email)!.text).toMatch(/39,99.*disdici entro il/s);
    vi.unstubAllGlobals();
    vi.stubEnv("RESEND_API_KEY", "");
  });
});

describe("Accesso", () => {
  it("senza token valido nessuna azione", async () => {
    const request = (auth?: string) => new Request("https://x.test", { headers: auth ? { authorization: auth } : {} });
    await expect(requireUser(request())).rejects.toThrow(/Accedi/);
    await expect(requireUser(request("Bearer non.un.token"))).rejects.toThrow(/Sessione scaduta/);
  });

  it("i dati di fatturazione si leggono solo in proprio e non si scrivono", async () => {
    await buy("pro");
    const other = await newUser();
    const asUser = async (id: string, sql: string) => {
      await db.query("BEGIN");
      try {
        await db.query("SELECT set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: id, role: "authenticated" })]);
        await db.query("SET LOCAL ROLE authenticated");
        return (await db.query(sql)).rows;
      } finally {
        await db.query("ROLLBACK");
      }
    };
    expect(await asUser(user.id, "SELECT plan FROM public.billing_subscriptions")).toEqual([{ plan: "pro" }]);
    expect(await asUser(other.id, "SELECT plan FROM public.billing_subscriptions")).toEqual([]);
    for (const sql of [
      "UPDATE public.billing_subscriptions SET plan = 'max'",
      "SELECT * FROM public.billing_customers",
      `SELECT public.billing_apply('${other.id}', 's', 'active', 'max', 'month', now(), now(), false, now())`,
      `SELECT public.apply_downgrade('${user.id}', 'free', '{}', '{}', '{}')`,
    ]) {
      await expect(asUser(other.id, sql), sql).rejects.toThrow(/permission denied/);
    }
  });
});
