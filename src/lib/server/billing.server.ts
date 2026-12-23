import Stripe from "stripe";
import type { User } from "@supabase/supabase-js";
import { LEGAL_CONTACT, missingLegalFields } from "@/lib/legal-contact";
import { logger } from "@/lib/logger";
import { formatPrice, PLAN_LIMITS } from "@/lib/subscription";
import { alertOwner } from "./alert.server";
import { sendEmail } from "./email.server";
import { requireEnv, serverEnv } from "./env.server";
import { HttpError } from "./http.server";
import { adminClient } from "./supabase.server";

export type PaidPlan = "pro" | "max";
export type Interval = "month" | "year";
type AppUser = Pick<User, "id"> & { email: string };

/** Stati in cui l'abbonamento dà diritto al piano (gli stessi di billing_is_live nel DB). */
const LIVE = new Set<string>(["active", "trialing", "past_due"]);
/** Stati in cui esiste ancora qualcosa da chiudere su Stripe. */
const OPEN = new Set<string>([...LIVE, "incomplete", "unpaid", "paused"]);
const WITHDRAWAL_DAYS = 14;

// ---------------------------------------------------------------- configurazione

function isTestKey(key: string): boolean {
  return /^(sk|rk)_test_/.test(key);
}

export function stripeClient(): Stripe {
  const key = requireEnv("STRIPE_SECRET_KEY");
  // Uno Stripe finto per i test automatici: mai utilizzabile con chiavi vere.
  const mock = isTestKey(key) ? serverEnv("STRIPE_MOCK_URL") : undefined;
  const mockUrl = mock ? new URL(mock) : undefined;
  return new Stripe(key, {
    ...(mockUrl && { host: mockUrl.hostname, port: mockUrl.port, protocol: "http" as const }),
    httpClient: Stripe.createFetchHttpClient(),
    maxNetworkRetries: 2,
    timeout: 15_000,
  });
}

/** Motivo per cui i pagamenti non sono disponibili, o null se è tutto pronto. */
export function paymentsBlocker(): string | null {
  for (const name of [
    "STRIPE_SECRET_KEY",
    "STRIPE_WEBHOOK_SECRET",
    "SUPABASE_SERVICE_ROLE_KEY",
    "APP_URL",
  ] as const) {
    if (!serverEnv(name)) return `manca ${name}`;
  }
  // Con chiavi vere non si incassa nulla finché i dati obbligatori del venditore non ci sono.
  if (!isTestKey(serverEnv("STRIPE_SECRET_KEY")!)) {
    const missing = missingLegalFields();
    if (missing.length) return `dati legali da compilare: ${missing.join(", ")}`;
    if (!serverEnv("RESEND_API_KEY") || !serverEnv("EMAIL_FROM")) {
      return "manca l'invio email (conferma del contratto e ricevuta del recesso)";
    }
  }
  return null;
}

function assertPaymentsReady() {
  const blocker = paymentsBlocker();
  if (!blocker) return;
  logger.warn(`[billing] pagamenti non attivi: ${blocker}`);
  throw new HttpError(503, "I pagamenti non sono ancora attivi.");
}

function returnUrl(query = ""): string {
  return `${requireEnv("APP_URL").replace(/\/+$/, "")}/abbonamento${query}`;
}

export function lookupKey(plan: PaidPlan, interval: Interval): string {
  return `familymed_${plan}_${interval}`;
}

export function priceCents(plan: PaidPlan, interval: Interval): number {
  const limits = PLAN_LIMITS[plan];
  return Math.round((interval === "year" ? limits.priceYear : limits.priceMonth) * 100);
}

/** Il prezzo su Stripe deve essere identico a quello mostrato: altrimenti non si vende. */
async function findPrice(stripe: Stripe, plan: PaidPlan, interval: Interval): Promise<Stripe.Price> {
  const { data } = await stripe.prices.list({ lookup_keys: [lookupKey(plan, interval)], active: true });
  const price = data[0];
  if (
    !price ||
    price.currency !== "eur" ||
    price.unit_amount !== priceCents(plan, interval) ||
    price.recurring?.interval !== interval ||
    price.recurring.interval_count !== 1
  ) {
    logger.error(`[billing] prezzo ${lookupKey(plan, interval)} assente o diverso da quello mostrato`);
    throw new HttpError(503, "Piano momentaneamente non acquistabile. Riprova più tardi.");
  }
  return price;
}

// ---------------------------------------------------------------- cliente e sincronizzazione

async function customerOf(userId: string) {
  const { data, error } = await adminClient()
    .from("billing_customers")
    .select("stripe_customer_id, blocked")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  return data as { stripe_customer_id: string; blocked: boolean } | null;
}

async function ensureCustomer(stripe: Stripe, user: AppUser): Promise<string> {
  const existing = await customerOf(user.id);
  if (existing?.blocked) {
    throw new HttpError(
      403,
      `Acquisto non disponibile per questo account. Scrivi a ${LEGAL_CONTACT.supportEmail}.`,
    );
  }
  if (existing) return existing.stripe_customer_id;
  // A Stripe arrivano solo email e un identificativo: nessun dato sanitario.
  const customer = await stripe.customers.create(
    { email: user.email, preferred_locales: ["it"], metadata: { app: "familymed", user_id: user.id } },
    { idempotencyKey: `customer:${user.id}` },
  );
  const { error } = await adminClient()
    .from("billing_customers")
    .upsert(
      { user_id: user.id, stripe_customer_id: customer.id },
      { onConflict: "user_id", ignoreDuplicates: true },
    );
  if (error) throw error;
  return (await customerOf(user.id))!.stripe_customer_id;
}

function planOfPrice(price: Stripe.Price): { plan: PaidPlan; interval: Interval } | null {
  const plan = price.metadata.plan;
  const interval: string | undefined = price.recurring?.interval;
  if ((plan !== "pro" && plan !== "max") || (interval !== "month" && interval !== "year")) return null;
  return { plan, interval };
}

async function listSubscriptions(stripe: Stripe, customerId: string): Promise<Stripe.Subscription[]> {
  const { data } = await stripe.subscriptions.list({ customer: customerId, status: "all", limit: 20 });
  return data;
}

/** Quella che conta: prima le attive, poi il piano più alto, poi la più recente. */
function pickSubscription(subscriptions: Stripe.Subscription[]) {
  return subscriptions
    .flatMap((subscription) => {
      const item = subscription.items.data[0];
      const known = item && planOfPrice(item.price);
      return known ? [{ subscription, item, ...known }] : [];
    })
    .sort(
      (a, b) =>
        Number(LIVE.has(b.subscription.status)) - Number(LIVE.has(a.subscription.status)) ||
        (LIVE.has(a.subscription.status) ? Number(b.plan === "max") - Number(a.plan === "max") : 0) ||
        b.subscription.created - a.subscription.created,
    )[0];
}

const iso = (seconds: number) => new Date(seconds * 1000).toISOString();

/**
 * Allinea il piano allo stato REALE su Stripe. Non si fida del contenuto né dell'ordine
 * degli eventi: rilegge sempre, quindi eventi doppi, persi o fuori ordine non fanno danni.
 */
export async function syncCustomer(stripe: Stripe, customerId: string): Promise<void> {
  const admin = adminClient();
  const { data: customer, error } = await admin
    .from("billing_customers")
    .select("user_id")
    .eq("stripe_customer_id", customerId)
    .maybeSingle();
  if (error) throw error;
  if (!customer) {
    // Pagamento arrivato dopo la cancellazione dell'account (scheda rimasta aperta): si chiude
    // subito, per non addebitare chi non ha più un account. Il rimborso è da fare a mano.
    const orphan = await stripe.customers.retrieve(customerId);
    if (orphan.deleted || orphan.metadata.app !== "familymed") return;
    const { data: exists } = await admin
      .from("profiles")
      .select("id")
      .eq("id", orphan.metadata.user_id)
      .maybeSingle();
    if (exists) throw new Error("Cliente Stripe non ancora collegato: Stripe ritenterà l'evento");
    for (const s of await listSubscriptions(stripe, customerId)) {
      if (!OPEN.has(s.status)) continue;
      await stripe.subscriptions.cancel(s.id);
      logger.error("[billing] abbonamento chiuso per account inesistente: valuta il rimborso", customerId);
      await alertOwner("rimborso", `Pagamento arrivato per un account eliminato: valuta il rimborso su Stripe. Il codice cliente è nei log.`, `rimborso-${customerId}`);
    }
    return;
  }

  const startedAt = new Date().toISOString();
  const all = await listSubscriptions(stripe, customerId);
  const live = all.filter((s) => LIVE.has(s.status));
  if (live.length > 1) logger.error("[billing] più abbonamenti attivi per un cliente", customerId);
  const best = pickSubscription(all);
  if (!best) return;

  const { subscription, item, plan, interval } = best;
  const { data: needsContract, error: applyError } = await admin.rpc("billing_apply", {
    _user_id: customer.user_id,
    _subscription_id: subscription.id,
    _status: subscription.status,
    _plan: plan,
    _interval: interval,
    _started_at: iso(subscription.start_date),
    _period_end: iso(item.current_period_end),
    // il portale può usare cancel_at al posto di cancel_at_period_end
    _cancel_at_period_end: subscription.cancel_at_period_end || subscription.cancel_at !== null,
    _synced_at: startedAt,
  });
  if (applyError) throw applyError;
  if (needsContract) await sendContractEmail(stripe, customer.user_id, customerId, best);
}

async function sendContractEmail(
  stripe: Stripe,
  userId: string,
  customerId: string,
  { subscription, item, plan, interval }: NonNullable<ReturnType<typeof pickSubscription>>,
) {
  const customer = await stripe.customers.retrieve(customerId);
  if (customer.deleted || !customer.email) return;
  const price = `${formatPrice(priceCents(plan, interval) / 100)} ${interval === "year" ? "all'anno" : "al mese"}`;
  const sent = await sendEmail({
    to: customer.email,
    subject: `Conferma dell'abbonamento FamilyMed ${PLAN_LIMITS[plan].name}`,
    idempotencyKey: `contract-${subscription.id}`,
    text: [
      `Il tuo abbonamento FamilyMed ${PLAN_LIMITS[plan].name} è attivo.`,
      "",
      `Prezzo: ${price}, imposte incluse.`,
      `Data di conclusione: ${formatDateTime(new Date(subscription.start_date * 1000))}.`,
      `Codice contratto: ${subscription.id}.`,
      `Prossima scadenza: ${formatDate(iso(item.current_period_end))}. Il rinnovo è automatico: per evitarlo puoi disdire fino a quel giorno, dalla pagina ${returnUrl()}. Il piano resta attivo fino alla fine del periodo già pagato.`,
      "",
      `Recesso: hai ${WITHDRAWAL_DAYS} giorni dalla conclusione del contratto per recedere senza motivo. Apri ${returnUrl()} e scegli "Recedi dal contratto qui", oppure scrivi a ${LEGAL_CONTACT.supportEmail}. Hai chiesto che il servizio iniziasse subito: se recedi ti rimborsiamo i giorni non usati.`,
      "",
      `Condizioni complete: ${returnUrl().replace("/abbonamento", "/termini")}`,
      "",
      `Venditore: ${LEGAL_CONTACT.sellerName}, ${LEGAL_CONTACT.address}, P.IVA ${LEGAL_CONTACT.vatNumber}.`,
    ].join("\n"),
  });
  if (sent) {
    const { error } = await adminClient()
      .from("billing_subscriptions")
      .update({ contract_email_sent_at: new Date().toISOString() })
      .eq("user_id", userId)
      .eq("stripe_subscription_id", subscription.id);
    if (error) throw error;
  }
}

const formatDate = (value: string) =>
  new Date(value).toLocaleDateString("it-IT", { timeZone: "Europe/Rome", dateStyle: "long" });

/** Avviso scritto prima del rinnovo annuale (art. 65-bis Codice del consumo), da 40 a 30 giorni prima. */
export async function sendRenewalNotices(): Promise<number> {
  if (!serverEnv("RESEND_API_KEY") || !serverEnv("EMAIL_FROM")) return 0;
  const admin = adminClient();
  const { data, error } = await admin.rpc("billing_due_renewal_notices");
  if (error) throw error;
  let sent = 0;
  for (const row of data as { user_id: string; email: string; plan: PaidPlan; period_end: string }[]) {
    const limits = PLAN_LIMITS[row.plan];
    const date = formatDate(row.period_end);
    const ok = await sendEmail({
      to: row.email,
      subject: `Il tuo abbonamento FamilyMed si rinnova il ${date}`,
      idempotencyKey: `renewal-${row.user_id}-${row.period_end}`,
      text: [
        `Il tuo abbonamento annuale FamilyMed ${limits.name} scade il ${date} e si rinnova per un altro anno a ${formatPrice(limits.priceYear)}, imposte incluse.`,
        "",
        `Se non vuoi rinnovarlo, disdici entro il ${date} da ${returnUrl()} (pulsante "Disdici"). Se vuoi continuare non devi fare nulla.`,
        "",
        `Assistenza: ${LEGAL_CONTACT.supportEmail}`,
      ].join("\n"),
    });
    if (!ok) continue;
    const { error: updateError } = await admin
      .from("billing_subscriptions")
      .update({ renewal_notice_for: row.period_end })
      .eq("user_id", row.user_id);
    if (updateError) throw updateError;
    sent++;
  }
  return sent;
}

function formatDateTime(date: Date): string {
  return date.toLocaleString("it-IT", {
    timeZone: "Europe/Rome",
    dateStyle: "long",
    timeStyle: "medium",
  });
}

// ---------------------------------------------------------------- azioni dell'utente

export async function createCheckout(user: AppUser, plan: PaidPlan, interval: Interval): Promise<string> {
  assertPaymentsReady();
  const stripe = stripeClient();
  const customer = await ensureCustomer(stripe, user);

  const subscriptions = await listSubscriptions(stripe, customer);
  if (subscriptions.some((s) => LIVE.has(s.status) || s.status === "unpaid" || s.status === "paused")) {
    await syncCustomer(stripe, customer);
    throw new HttpError(409, "Hai già un abbonamento: per cambiarlo usa «Gestisci abbonamento».");
  }
  const price = await findPrice(stripe, plan, interval);

  // Prova dell'accettazione, scritta prima di mandare l'utente a pagare.
  const { error } = await adminClient()
    .from("user_consents")
    .insert(["sale_terms", "immediate_start"].map((kind) => ({ user_id: user.id, kind, granted: true })));
  if (error) throw error;

  // Un solo pagamento aperto alla volta: due schede non possono creare due abbonamenti.
  const open = await stripe.checkout.sessions.list({ customer, status: "open", limit: 10 });
  for (const session of open.data) {
    await stripe.checkout.sessions.expire(session.id).catch(async (cause) => {
      const now = await stripe.checkout.sessions.retrieve(session.id);
      if (now.status === "complete") {
        throw new HttpError(409, "Il pagamento è già stato completato: ricarica la pagina.");
      }
      if (now.status === "open") throw cause;
    });
  }

  const session = await stripe.checkout.sessions.create({
    mode: "subscription",
    customer,
    client_reference_id: user.id,
    line_items: [{ price: price.id, quantity: 1 }],
    locale: "it",
    success_url: returnUrl("?esito=ok"),
    cancel_url: returnUrl("?esito=annullato"),
    expires_at: Math.floor(Date.now() / 1000) + 31 * 60,
    subscription_data: { metadata: { app: "familymed", user_id: user.id } },
    custom_text: {
      submit: {
        message: `Ordine con obbligo di pagamento: ${formatPrice(priceCents(plan, interval) / 100)} ${
          interval === "year" ? "all'anno" : "al mese"
        }, imposte incluse, con rinnovo automatico. Disdici quando vuoi dall'app.`,
      },
    },
  });
  if (!session.url) throw new Error("Stripe non ha restituito l'indirizzo di pagamento");
  return session.url;
}

async function portalConfiguration(stripe: Stripe): Promise<string> {
  const { data } = await stripe.billingPortal.configurations.list({ active: true, limit: 100 });
  const found = data.find((c) => c.metadata?.app === "familymed");
  if (!found) throw new Error("Portale clienti non configurato: esegui scripts/stripe-setup.mjs");
  return found.id;
}

async function requireLiveSubscription(stripe: Stripe, userId: string) {
  const customer = await customerOf(userId);
  const best = customer && pickSubscription(await listSubscriptions(stripe, customer.stripe_customer_id));
  if (!customer || !best || !LIVE.has(best.subscription.status)) {
    throw new HttpError(404, "Nessun abbonamento attivo.");
  }
  return { customerId: customer.stripe_customer_id, ...best };
}

/** Pagina Stripe per carta, ricevute e disdetta. */
export async function createPortal(user: AppUser): Promise<string> {
  const stripe = stripeClient();
  const customer = await customerOf(user.id);
  if (!customer) throw new HttpError(404, "Non hai ancora pagamenti da gestire.");
  const session = await stripe.billingPortal.sessions.create({
    customer: customer.stripe_customer_id,
    configuration: await portalConfiguration(stripe),
    locale: "it",
    return_url: returnUrl("?esito=gestione"),
  });
  return session.url;
}

async function saveChoices(userId: string, choices: unknown) {
  if (choices === undefined) return;
  const { error } = await adminClient()
    .from("billing_subscriptions")
    .update({ downgrade_choices: choices })
    .eq("user_id", userId);
  if (error) throw error;
}

/** Cambio Pro/Max o mensile/annuale: importo e conguaglio li mostra e li fa confermare Stripe. */
export async function createPlanChange(
  user: AppUser,
  plan: PaidPlan,
  interval: Interval,
  choices: unknown,
): Promise<string> {
  assertPaymentsReady();
  const stripe = stripeClient();
  const current = await requireLiveSubscription(stripe, user.id);
  if (current.subscription.status === "past_due") {
    throw new HttpError(409, "C'è un pagamento in sospeso: aggiorna prima la carta.");
  }
  const price = await findPrice(stripe, plan, interval);
  if (current.item.price.id === price.id) throw new HttpError(409, "Hai già questo piano.");
  await syncCustomer(stripe, current.customerId);
  await saveChoices(user.id, choices);
  const session = await stripe.billingPortal.sessions.create({
    customer: current.customerId,
    configuration: await portalConfiguration(stripe),
    locale: "it",
    return_url: returnUrl("?esito=gestione"),
    flow_data: {
      type: "subscription_update_confirm",
      subscription_update_confirm: {
        subscription: current.subscription.id,
        items: [{ id: current.item.id, price: price.id, quantity: 1 }],
      },
      after_completion: { type: "redirect", redirect: { return_url: returnUrl("?esito=ok") } },
    },
  });
  return session.url;
}

/** Disdetta: il piano resta fino a fine periodo, poi si applicano le scelte salvate. */
export async function cancelAtPeriodEnd(user: AppUser, choices: unknown): Promise<void> {
  const stripe = stripeClient();
  const { customerId, subscription } = await requireLiveSubscription(stripe, user.id);
  await syncCustomer(stripe, customerId);
  await saveChoices(user.id, choices);
  await stripe.subscriptions.update(subscription.id, { cancel_at_period_end: true });
  await syncCustomer(stripe, customerId);
}

export async function resumeSubscription(user: AppUser): Promise<void> {
  const stripe = stripeClient();
  const { customerId, subscription } = await requireLiveSubscription(stripe, user.id);
  await stripe.subscriptions.update(subscription.id, { cancel_at_period_end: false });
  await syncCustomer(stripe, customerId);
}

/** Dopo il ritorno da Stripe, se il webhook non è ancora arrivato. */
export async function syncUser(user: AppUser): Promise<void> {
  const customer = await customerOf(user.id);
  if (!customer) return;
  const { data } = await adminClient()
    .from("billing_subscriptions")
    .select("synced_at")
    .eq("user_id", user.id)
    .maybeSingle();
  // al massimo una rilettura ogni 3 secondi per utente
  if (data && Date.now() - new Date(data.synced_at as string).getTime() < 3000) return;
  await syncCustomer(stripeClient(), customer.stripe_customer_id);
}

async function closeAll(stripe: Stripe, customerId: string) {
  const open = await stripe.checkout.sessions.list({ customer: customerId, status: "open", limit: 10 });
  for (const session of open.data) await stripe.checkout.sessions.expire(session.id).catch(() => {});
  for (const subscription of await listSubscriptions(stripe, customerId)) {
    if (OPEN.has(subscription.status)) await stripe.subscriptions.cancel(subscription.id);
  }
}

/** Prima di eliminare l'account: nessun addebito deve poter più partire. */
export async function closeBilling(user: AppUser): Promise<void> {
  const customer = await customerOf(user.id);
  if (!customer) return;
  const stripe = stripeClient();
  await closeAll(stripe, customer.stripe_customer_id);
  await syncCustomer(stripe, customer.stripe_customer_id);
}

// ---------------------------------------------------------------- recesso (14 giorni)

const intentId = (value: string | { id: string } | null | undefined) =>
  typeof value === "string" ? value : value?.id;

/**
 * Quanto restituire: per ogni fattura, la parte che copre i giorni non ancora usati. Il servizio è
 * iniziato subito su richiesta espressa del cliente, che paga solo i giorni goduti (art. 57 c. 3
 * Codice del consumo): così il recesso non diventa un modo per avere il piano gratis.
 */
async function withdrawalAmounts(
  stripe: Stripe,
  customerId: string,
  subscriptionId: string,
  requestedAt: Date,
) {
  const requested = requestedAt.getTime() / 1000;
  const unused = new Map<string, number>();
  const refunds: { paymentIntent: string; amount: number }[] = [];
  const invoices = await stripe.invoices.list({ subscription: subscriptionId, status: "paid", limit: 100 });
  for (const invoice of invoices.data) {
    if (!invoice.id) continue;
    const end = Math.max(...invoice.lines.data.map((line) => line.period.end));
    const share = Math.min(1, Math.max(0, (end - requested) / Math.max(1, end - invoice.created)));
    unused.set(invoice.id, share);
    if (invoice.amount_paid <= 0) continue;
    const payments = await stripe.invoicePayments.list({ invoice: invoice.id, status: "paid" });
    for (const p of payments.data) {
      const paymentIntent = intentId(p.payment.payment_intent);
      const amount = Math.ceil((p.amount_paid ?? 0) * share);
      if (paymentIntent && amount > 0) refunds.push({ paymentIntent, amount });
    }
  }

  // Credito cliente (in Stripe è un saldo negativo). Quello nato in questo contratto da un passaggio
  // a un piano più basso è già compreso nel rimborso e va tolto; quello che c'era prima ed è stato
  // speso qui torna al cliente per i giorni non usati.
  let adjustment = 0;
  const { data } = await stripe.customers.listBalanceTransactions(customerId, { limit: 100 });
  for (const t of data) {
    const share = unused.get(intentId(t.invoice) ?? "");
    if (share !== undefined) adjustment += t.amount < 0 ? -t.amount : -Math.ceil(t.amount * share);
  }
  const alreadyAdjusted = data.some((t) => t.metadata?.withdrawal === subscriptionId);
  return { refunds, creditAdjustment: alreadyAdjusted ? 0 : adjustment };
}

export function withdrawalDeadline(startedAt: Date): Date {
  // 14 giorni pieni oltre a quello di conclusione
  return new Date(startedAt.getTime() + (WITHDRAWAL_DAYS + 1) * 86_400_000);
}

/**
 * Recesso: chiusura immediata e rimborso dei giorni non usati.
 * Ripetibile: se si interrompe a metà, un nuovo tentativo riprende senza rimborsare due volte.
 */
export async function withdraw(user: AppUser): Promise<{ receipt: string; emailed: boolean }> {
  const stripe = stripeClient();
  const admin = adminClient();
  const customer = await customerOf(user.id);
  if (!customer) throw new HttpError(404, "Nessun contratto da cui recedere.");
  const customerId = customer.stripe_customer_id;

  const { data: previous, error } = await admin
    .from("billing_withdrawals")
    .select("stripe_subscription_id, refunded_at")
    .eq("user_id", user.id);
  if (error) throw error;
  const pending = previous.find((w) => !w.refunded_at);

  let subscriptionId = pending?.stripe_subscription_id as string | undefined;
  if (!subscriptionId) {
    const { subscription } = await requireLiveSubscription(stripe, user.id);
    if (Date.now() > withdrawalDeadline(new Date(subscription.start_date * 1000)).getTime()) {
      throw new HttpError(409, "I 14 giorni per il recesso sono passati. Puoi comunque disdire quando vuoi.");
    }
    subscriptionId = subscription.id;
    const { error: insertError } = await admin
      .from("billing_withdrawals")
      .insert({ user_id: user.id, stripe_subscription_id: subscriptionId });
    if (insertError && insertError.code !== "23505") throw insertError;
  }

  const { data: row, error: rowError } = await admin
    .from("billing_withdrawals")
    .select("requested_at, refunded_at, receipt")
    .eq("stripe_subscription_id", subscriptionId)
    .single();
  if (rowError) throw rowError;
  if (row.refunded_at) return { receipt: row.receipt as string, emailed: false };

  const requestedAt = new Date(row.requested_at as string);
  const subscription = await stripe.subscriptions.retrieve(subscriptionId);
  if (OPEN.has(subscription.status)) await stripe.subscriptions.cancel(subscriptionId);

  const { refunds, creditAdjustment } = await withdrawalAmounts(
    stripe,
    customerId,
    subscriptionId,
    requestedAt,
  );
  let refunded = 0;
  for (const { paymentIntent, amount } of refunds) {
    // Se un tentativo precedente si è interrotto dopo il rimborso, non si ripete.
    const existing = await stripe.refunds.list({ payment_intent: paymentIntent, limit: 100 });
    const done = existing.data.find((r) => r.metadata?.withdrawal === subscriptionId);
    if (!done) {
      await stripe.refunds.create(
        { payment_intent: paymentIntent, amount, metadata: { app: "familymed", withdrawal: subscriptionId } },
        { idempotencyKey: `withdraw:${subscriptionId}:${paymentIntent}` },
      );
    }
    refunded += done?.amount ?? amount;
  }
  if (creditAdjustment !== 0) {
    const account = await stripe.customers.retrieve(customerId);
    const credit = account.deleted ? 0 : -account.balance;
    const amount = Math.min(creditAdjustment, credit);
    if (amount !== 0) {
      await stripe.customers.createBalanceTransaction(
        customerId,
        { amount, currency: "eur", description: "Recesso", metadata: { withdrawal: subscriptionId } },
        { idempotencyKey: `withdraw-credit:${subscriptionId}` },
      );
    }
  }

  const receipt = [
    "RICEVUTA DI RECESSO — FamilyMed",
    "",
    `Dichiarazione: ${user.email} recede dal contratto di abbonamento ${subscriptionId}.`,
    `Trasmessa il ${formatDateTime(requestedAt)} (ora italiana).`,
    `Rimborso disposto: ${formatPrice(refunded / 100)} sullo stesso metodo di pagamento.`,
    "Il rimborso copre i giorni non usati: il servizio è iniziato subito su tua richiesta.",
    "L'abbonamento è chiuso e non ci saranno altri addebiti.",
    "",
    `Venditore: ${LEGAL_CONTACT.sellerName}, ${LEGAL_CONTACT.address}. Assistenza: ${LEGAL_CONTACT.supportEmail}.`,
  ].join("\n");
  const { error: updateError } = await admin
    .from("billing_withdrawals")
    .update({ refund_cents: refunded, refunded_at: new Date().toISOString(), receipt })
    .eq("stripe_subscription_id", subscriptionId);
  if (updateError) throw updateError;

  await syncCustomer(stripe, customerId);
  const emailed = await sendEmail({
    to: user.email,
    subject: "Ricevuta di recesso — FamilyMed",
    text: receipt,
    idempotencyKey: `withdraw-${subscriptionId}`,
  });
  return { receipt, emailed };
}

// ---------------------------------------------------------------- webhook

export const WEBHOOK_EVENTS = [
  "checkout.session.completed",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "customer.subscription.paused",
  "customer.subscription.resumed",
  "invoice.paid",
  "invoice.payment_failed",
  "charge.dispute.created",
] as const;

const idOf = (value: string | { id: string } | null | undefined) =>
  typeof value === "string" ? value : value?.id;

export async function handleWebhook(payload: string, signature: string | null): Promise<void> {
  const stripe = stripeClient();
  let event: Stripe.Event;
  try {
    event = await stripe.webhooks.constructEventAsync(
      payload,
      signature ?? "",
      requireEnv("STRIPE_WEBHOOK_SECRET"),
      undefined,
      Stripe.createSubtleCryptoProvider(),
    );
  } catch {
    throw new HttpError(400, "Firma non valida");
  }

  if (event.type === "charge.dispute.created") {
    // Contestazione in banca: niente servizio gratis nel frattempo, e niente nuovi acquisti.
    const charge = await stripe.charges.retrieve(idOf(event.data.object.charge)!);
    const customerId = idOf(charge.customer);
    if (!customerId) return;
    const { data, error } = await adminClient()
      .from("billing_customers")
      .update({ blocked: true })
      .eq("stripe_customer_id", customerId)
      .select("user_id");
    if (error) throw error;
    if (!data.length) return; // non è un cliente di questa app
    await closeAll(stripe, customerId);
    await syncCustomer(stripe, customerId);
    await alertOwner("contestazione", `Un cliente ha contestato un addebito: rispondi da Stripe entro la scadenza.`, `contestazione-${customerId}`);
    return;
  }

  if (!(WEBHOOK_EVENTS as readonly string[]).includes(event.type)) return;
  const customerId = idOf((event.data.object as { customer?: string | { id: string } | null }).customer);
  if (customerId) await syncCustomer(stripe, customerId);
}
