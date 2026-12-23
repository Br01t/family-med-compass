#!/usr/bin/env node
/**
 * Prepara un account Stripe per FamilyMed: prodotti, prezzi, portale clienti e webhook.
 * Si può rilanciare quando si vuole: riusa ciò che esiste già.
 *
 *   STRIPE_SECRET_KEY=sk_test_... APP_URL=https://app.tuodominio.it node scripts/stripe-setup.mjs
 *
 * I prezzi sono letti da src/lib/subscription.ts, gli stessi mostrati nell'app.
 */
import { readFileSync } from "node:fs";
import Stripe from "stripe";

const key = process.env.STRIPE_SECRET_KEY;
const appUrl = process.env.APP_URL?.replace(/\/+$/, "");
if (!key || !appUrl) {
  console.error("Servono STRIPE_SECRET_KEY e APP_URL (vedi il commento in cima al file).");
  process.exit(1);
}
if (!/^https:\/\//.test(appUrl) && !/^http:\/\/localhost/.test(appUrl)) {
  console.error("APP_URL deve iniziare con https://");
  process.exit(1);
}
const stripe = new Stripe(key, process.env.STRIPE_API_HOST ? {
  host: process.env.STRIPE_API_HOST, port: process.env.STRIPE_API_PORT, protocol: "http" } : {});

const source = readFileSync(new URL("../src/lib/subscription.ts", import.meta.url), "utf8");
function readPrice(plan, field) {
  const block = source.slice(source.indexOf(`  ${plan}: {`));
  const match = new RegExp(`${field}:\\s*([\\d.]+)`).exec(block);
  if (!match) throw new Error(`Prezzo ${plan}.${field} non trovato in subscription.ts`);
  return Math.round(Number(match[1]) * 100);
}

const portalProducts = [];
for (const plan of ["pro", "max"]) {
  const id = `familymed_${plan}`;
  const name = `FamilyMed ${plan === "pro" ? "Pro" : "Max"}`;
  const product = await stripe.products.retrieve(id).catch((e) => {
    if (e.code !== "resource_missing") throw e;
    return stripe.products.create({ id, name, metadata: { app: "familymed", plan } });
  });
  const prices = [];
  for (const [interval, field] of [["month", "priceMonth"], ["year", "priceYear"]]) {
    const lookup_key = `familymed_${plan}_${interval}`;
    const amount = readPrice(plan, field);
    const existing = (await stripe.prices.list({ lookup_keys: [lookup_key], active: true })).data[0];
    const same = existing?.unit_amount === amount && existing.currency === "eur" && existing.tax_behavior === "inclusive";
    const price = same ? existing : await stripe.prices.create({
      product: product.id, currency: "eur", unit_amount: amount, tax_behavior: "inclusive",
      recurring: { interval }, lookup_key, transfer_lookup_key: true,
      metadata: { app: "familymed", plan },
    });
    console.log(`${same ? "già presente" : "creato"}: ${lookup_key} ${(amount / 100).toFixed(2)} EUR (${price.id})`);
    prices.push(price.id);
  }
  portalProducts.push({ product: product.id, prices });
}

const portal = {
  business_profile: { privacy_policy_url: `${appUrl}/privacy`, terms_of_service_url: `${appUrl}/termini` },
  default_return_url: `${appUrl}/abbonamento`,
  metadata: { app: "familymed" },
  features: {
    customer_update: { enabled: true, allowed_updates: ["address", "tax_id"] },
    invoice_history: { enabled: true },
    payment_method_update: { enabled: true },
    subscription_cancel: { enabled: true, mode: "at_period_end" },
    subscription_update: {
      enabled: true, default_allowed_updates: ["price"], products: portalProducts,
      // conguaglio addebitato subito: niente mesi di piano superiore pagati "alla prossima fattura"
      proration_behavior: "always_invoice",
    },
  },
};
const configurations = await stripe.billingPortal.configurations.list({ active: true, limit: 100 });
const current = configurations.data.find((c) => c.metadata?.app === "familymed");
if (current) await stripe.billingPortal.configurations.update(current.id, portal);
else await stripe.billingPortal.configurations.create(portal);
console.log(`portale clienti: ${current ? "aggiornato" : "creato"}`);

const enabled_events = [
  "checkout.session.completed", "customer.subscription.created", "customer.subscription.updated",
  "customer.subscription.deleted", "customer.subscription.paused", "customer.subscription.resumed",
  "invoice.paid", "invoice.payment_failed", "charge.dispute.created",
];
const url = `${appUrl}/api/billing/webhook`;
if (url.startsWith("http://localhost")) {
  console.log(`\nIn locale usa la CLI di Stripe: stripe listen --forward-to ${url}`);
} else {
  const hooks = await stripe.webhookEndpoints.list({ limit: 100 });
  const hook = hooks.data.find((h) => h.url === url);
  if (hook) {
    await stripe.webhookEndpoints.update(hook.id, { enabled_events, disabled: false });
    console.log("webhook: aggiornato (il segreto è quello già salvato; lo rivedi nella Dashboard)");
  } else {
    const created = await stripe.webhookEndpoints.create({ url, enabled_events, description: "FamilyMed" });
    console.log(`webhook: creato\n\nSalva subito questo segreto, non verrà più mostrato:\n  STRIPE_WEBHOOK_SECRET=${created.secret}`);
  }
}
