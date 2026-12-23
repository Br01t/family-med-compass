import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { logger } from "@/lib/logger";
import type { SubscriptionPlan } from "@/lib/subscription";

type BillingAction =
  | "checkout"
  | "change"
  | "portal"
  | "cancel"
  | "resume"
  | "sync"
  | "withdraw"
  | "close";

export async function billingRequest<T = { ok: true }>(
  action: BillingAction,
  body: Record<string, unknown> = {},
): Promise<T> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error("Accedi per continuare");
  const response = await fetch(`/api/billing/${action}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const result = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(result.error ?? "Operazione non riuscita. Riprova tra poco.");
  return result;
}

/** Apre una pagina ospitata da Stripe. Nessuno script di Stripe viene caricato nell'app. */
export async function goToStripe(
  action: "checkout" | "change" | "portal",
  body: Record<string, unknown> = {},
) {
  const { url } = await billingRequest<{ url: string }>(action, body);
  if (!/^https:\/\/([a-z0-9-]+\.)*stripe\.com\//.test(url) && !import.meta.env.DEV) {
    throw new Error("Indirizzo di pagamento non riconosciuto");
  }
  window.location.assign(url);
}

export interface AppConfig {
  payments: boolean;
  pushKey: string | null;
}

let configPromise: Promise<AppConfig> | null = null;

export function fetchAppConfig(): Promise<AppConfig> {
  configPromise ??= fetch("/api/config")
    .then((r) => {
      if (!r.ok) throw new Error(`stato ${r.status}`);
      return r.json() as Promise<AppConfig>;
    })
    .catch((error) => {
      configPromise = null; // riprova alla prossima richiesta
      logger.warn("[config] non disponibile", error);
      return { payments: false, pushKey: null };
    });
  return configPromise;
}

export interface MySubscription {
  status: string;
  plan: Exclude<SubscriptionPlan, "free">;
  billing_interval: "month" | "year";
  started_at: string;
  current_period_end: string | null;
  cancel_at_period_end: boolean;
}

export function isLive(subscription: MySubscription | null): boolean {
  return !!subscription && ["active", "trialing", "past_due"].includes(subscription.status);
}

/** Stesso calcolo del server (withdrawalDeadline). */
export function canWithdraw(subscription: MySubscription | null, now = Date.now()): boolean {
  if (!subscription || !isLive(subscription)) return false;
  return now <= new Date(subscription.started_at).getTime() + 15 * 86_400_000;
}

export function useMySubscription(userId: string | undefined) {
  const [subscription, setSubscription] = useState<MySubscription | null>(null);
  const [receipt, setReceipt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    if (!userId) {
      setLoading(false);
      return null;
    }
    const [sub, withdrawal] = await Promise.all([
      supabase
        .from("billing_subscriptions")
        .select("status, plan, billing_interval, started_at, current_period_end, cancel_at_period_end")
        .eq("user_id", userId)
        .maybeSingle(),
      supabase
        .from("billing_withdrawals")
        .select("receipt")
        .eq("user_id", userId)
        .order("requested_at", { ascending: false })
        .limit(1),
    ]);
    if (sub.error) logger.warn("[abbonamento] stato non disponibile", sub.error);
    const row = (sub.data as MySubscription | null) ?? null;
    setSubscription(row);
    setReceipt((withdrawal.data?.[0]?.receipt as string | null | undefined) ?? null);
    setLoading(false);
    return row;
  }, [userId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { subscription, receipt, loading, reload };
}
