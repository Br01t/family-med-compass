import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { alertOwner } from "@/lib/server/alert.server";

const SLACK = "https://hooks.slack.com/services/T/B/X";
let first: () => Response; // risposta del database: è il primo avviso di quest'ora?
let slack: () => Response;
let sent: string[];

beforeEach(() => {
  vi.stubEnv("SLACK_ALERT_WEBHOOK_URL", SLACK);
  vi.stubEnv("SUPABASE_URL", "https://prova.supabase.co");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "chiave");
  sent = [];
  first = () => Response.json(true);
  slack = () => new Response("ok");
  vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
    if (String(url) !== SLACK) return first();
    sent.push(JSON.parse(String(init?.body)).text);
    return slack();
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("scrive sul canale Slack", async () => {
  await alertOwner("webhook", "Un'operazione non è riuscita.");
  expect(sent).toHaveLength(1);
  expect(sent[0]).toContain("Un'operazione non è riuscita.");
});
it("già avvisato nell'ultima ora: niente", async () => {
  first = () => Response.json(false);
  await alertOwner("webhook", "x");
  expect(sent).toEqual([]);
});
it("database fermo: avvisa comunque", async () => {
  first = () => {
    throw new Error("rete");
  };
  await alertOwner("webhook", "x");
  expect(sent).toHaveLength(1);
});
it("Slack fermo o non configurato: nessun errore", async () => {
  slack = () => {
    throw new Error("rete");
  };
  await expect(alertOwner("webhook", "x")).resolves.toBeUndefined();
  vi.stubEnv("SLACK_ALERT_WEBHOOK_URL", "");
  sent = [];
  await alertOwner("webhook", "x");
  expect(sent).toEqual([]);
});
