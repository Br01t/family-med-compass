import http from "node:http";
import { createHmac } from "node:crypto";
import type { AddressInfo } from "node:net";

/**
 * Stripe finto, in memoria, per provare la logica dei pagamenti senza rete né account.
 * Copre solo le chiamate usate da src/lib/server/billing.server.ts. Non sostituisce una prova
 * con le chiavi di test vere (vedi STRIPE_SETUP.md).
 */
type Row = Record<string, any>;
const DAY = 86_400;

function parseForm(body: string): Row {
  const out: Row = {};
  for (const [key, value] of new URLSearchParams(body)) {
    const path = key.replace(/\]/g, "").split("[");
    let node = out;
    path.forEach((part, i) => {
      if (i === path.length - 1) node[part] = value;
      else node = node[part] ??= {};
    });
  }
  return out;
}

export async function startFakeStripe(port = 0) {
  let seq = 0;
  const id = (prefix: string) => `${prefix}_${Date.now().toString(36)}${++seq}`;
  const db = {
    customers: new Map<string, Row>(),
    subscriptions: new Map<string, Row>(),
    sessions: new Map<string, Row>(),
    refunds: [] as Row[],
    invoices: [] as Row[],
    portal: [] as Row[],
    charges: new Map<string, Row>(),
    balance: [] as Row[],
  };
  const idempotent = new Map<string, Row>();
  const calls: string[] = [];
  const cents: Row = { pro_month: 499, pro_year: 3999, max_month: 999, max_year: 7999 };
  const price = (plan: string, interval: string): Row => ({
    id: `price_${plan}_${interval}`, object: "price", currency: "eur", unit_amount: cents[`${plan}_${interval}`],
    recurring: { interval, interval_count: 1 }, metadata: { app: "familymed", plan },
  });
  const list = (data: Row[]) => ({ object: "list", data, has_more: false, url: "" });
  const now = () => Math.floor(Date.now() / 1000);

  /** Il cliente completa (o no) il pagamento. */
  function subscribe(customer: string, plan: string, interval = "month", over: Row = {}): Row {
    const start = over.start_date ?? now();
    const length = interval === "year" ? 365 * DAY : 30 * DAY;
    const sub: Row = {
      id: id("sub"), object: "subscription", customer, status: "active", created: start, start_date: start,
      cancel_at_period_end: false, cancel_at: null, metadata: {},
      items: { object: "list", data: [{ id: id("si"), price: price(plan, interval), current_period_start: start, current_period_end: start + length }] },
      ...over,
    };
    db.subscriptions.set(sub.id, sub);
    if (sub.status === "active") {
      invoice(sub, cents[`${plan}_${interval}`], start);
    }
    return sub;
  }

  /** Fattura pagata; con importo negativo diventa credito del cliente, come in Stripe. */
  function invoice(sub: Row, amount: number, created: number) {
    const row = {
      id: id("in"), object: "invoice", subscription: sub.id, status: "paid", created,
      amount_paid: Math.max(0, amount), payment_intent: id("pi"),
      lines: list([{ period: { start: created, end: sub.items.data[0].current_period_end } }]),
    };
    db.invoices.push(row);
    if (amount < 0) db.balance.push({ customer: sub.customer, amount, invoice: row.id, type: "applied_to_invoice" });
    if (amount > 0) db.charges.set(row.payment_intent, { id: row.payment_intent.replace("pi", "ch"), object: "charge", customer: sub.customer });
    return row;
  }
  const balanceOf = (customer: string) =>
    db.balance.filter((t) => t.customer === customer).reduce((sum, t) => sum + t.amount, 0);

  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const url = new URL(req.url!, "http://x");
    const query = parseForm(url.search.slice(1));
    const body = parseForm(raw);
    const path = url.pathname.replace("/v1/", "");
    calls.push(`${req.method} ${path}`);
    const send = (value: Row | undefined) => {
      const found = value ?? { error: { type: "invalid_request_error", code: "resource_missing", message: "No such object" } };
      res.writeHead(value ? 200 : 404, { "Content-Type": "application/json", "Request-Id": id("req") });
      res.end(JSON.stringify(found));
    };
    const key = req.headers["idempotency-key"] as string | undefined;
    if (req.method === "POST" && key && idempotent.has(key)) return send(idempotent.get(key));
    const save = (value: Row) => {
      if (key) idempotent.set(key, value);
      return send(value);
    };
    const [kind, ref, action] = path.split("/");

    if (path === "prices") {
      const lookup = String(Object.values(query.lookup_keys ?? {})[0] ?? "").replace("familymed_", "").split("_");
      return send(list(cents[lookup.join("_")] ? [price(lookup[0], lookup[1])] : []));
    }
    if (kind === "customers" && action === "balance_transactions") {
      if (req.method === "GET") return send(list(db.balance.filter((t) => t.customer === ref)));
      const row = { customer: ref, amount: Number(body.amount), metadata: body.metadata, type: "adjustment" };
      db.balance.push(row);
      return save(row);
    }
    if (kind === "customers") {
      if (req.method === "POST") {
        const row = { id: id("cus"), object: "customer", email: body.email, metadata: body.metadata ?? {} };
        db.customers.set(row.id, row);
        return save(row);
      }
      const customer = db.customers.get(ref);
      return send(customer && { ...customer, balance: balanceOf(ref) });
    }
    if (kind === "subscriptions") {
      if (!ref) return send(list([...db.subscriptions.values()].filter((s) => s.customer === query.customer)));
      const sub = db.subscriptions.get(ref);
      if (sub && req.method === "DELETE") sub.status = "canceled";
      if (sub && req.method === "POST" && body.cancel_at_period_end) sub.cancel_at_period_end = body.cancel_at_period_end === "true";
      return send(sub);
    }
    if (path.startsWith("checkout/sessions")) {
      const session = db.sessions.get(path.split("/")[2]);
      if (session) {
        if (path.endsWith("/expire")) session.status = "expired";
        return send(session);
      }
      if (req.method === "GET") return send(list([...db.sessions.values()].filter((s) => s.customer === query.customer && s.status === "open")));
      const row = { id: id("cs"), object: "checkout.session", status: "open", customer: body.customer, url: "https://checkout.stripe.com/c/pay/x", request: body };
      db.sessions.set(row.id, row);
      return save(row);
    }
    if (path === "billing_portal/configurations") return send(list([{ id: "bpc_1", metadata: { app: "familymed" } }]));
    if (path === "billing_portal/sessions") {
      db.portal.push(body);
      return send({ id: id("bps"), url: "https://billing.stripe.com/p/session/x" });
    }
    if (path === "invoices") return send(list(db.invoices.filter((i) => i.subscription === query.subscription)));
    if (path === "invoice_payments") {
      return send(list(db.invoices.filter((i) => i.id === query.invoice).map((i) => ({
        id: id("inpay"), amount_paid: i.amount_paid, payment: { type: "payment_intent", payment_intent: i.payment_intent } }))));
    }
    if (path === "refunds") {
      if (req.method === "GET") return send(list(db.refunds.filter((r) => r.payment_intent === query.payment_intent)));
      const row = { id: id("re"), object: "refund", amount: Number(body.amount), payment_intent: body.payment_intent, metadata: body.metadata };
      db.refunds.push(row);
      return save(row);
    }
    if (kind === "charges") return send([...db.charges.values()].find((c) => c.id === ref));
    return send(undefined);
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    db, calls, cents, price, subscribe, invoice, balanceOf,
    close: () => new Promise((resolve) => server.close(resolve)),
    /** Evento firmato come fa Stripe. */
    event(type: string, object: Row, secret: string, timestamp = now()) {
      const payload = JSON.stringify({ id: id("evt"), object: "event", type, data: { object } });
      const signature = createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest("hex");
      return { payload, signature: `t=${timestamp},v1=${signature}` };
    },
  };
}
