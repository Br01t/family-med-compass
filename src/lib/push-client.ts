import { supabase } from "@/lib/supabase";
import { fetchAppConfig } from "@/lib/billing-client";
import { logger } from "@/lib/logger";

/** Dettagli (nome del farmaco) scelti su questo dispositivo. */
const DETAILS_KEY = "familymed:push-details";

export type PushState =
  | "unsupported" // browser senza notifiche push
  | "needs-install" // iPhone/iPad: solo dall'app aggiunta alla schermata Home
  | "unavailable" // server non configurato
  | "denied" // bloccate dall'utente nel browser
  | "off"
  | "on";

function isIos(): boolean {
  return (
    /iphone|ipad|ipod/i.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}

function isInstalled(): boolean {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as { standalone?: boolean }).standalone === true
  );
}

function toBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64url.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

async function registration(): Promise<ServiceWorkerRegistration | undefined> {
  return navigator.serviceWorker.getRegistration();
}

export function showsDetails(): boolean {
  try {
    return localStorage.getItem(DETAILS_KEY) === "1";
  } catch {
    return false;
  }
}

export async function getPushState(): Promise<PushState> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    return isIos() && !isInstalled() ? "needs-install" : "unsupported";
  }
  if (!(await fetchAppConfig()).pushKey) return "unavailable";
  if (Notification.permission === "denied") return "denied";
  const subscription = await (await registration())?.pushManager.getSubscription();
  return subscription && Notification.permission === "granted" ? "on" : "off";
}

async function save(subscription: PushSubscription, details: boolean): Promise<void> {
  const { endpoint, keys } = subscription.toJSON();
  const { error } = await supabase.rpc("save_push_subscription", {
    _endpoint: endpoint,
    _p256dh: keys?.p256dh,
    _auth: keys?.auth,
    _show_details: details,
  });
  if (error) throw error;
}

/** Va chiamata da un tocco dell'utente: i browser rifiutano la richiesta altrimenti. */
export async function enablePush(details = showsDetails()): Promise<PushState> {
  const { pushKey } = await fetchAppConfig();
  if (!pushKey) return "unavailable";
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return permission === "denied" ? "denied" : "off";

  await navigator.serviceWorker.register("/sw.js");
  const { pushManager } = await navigator.serviceWorker.ready;
  let subscription = await pushManager.getSubscription();
  const key = subscription?.options.applicationServerKey;
  // Chiavi del server cambiate: la vecchia iscrizione non riceverebbe più nulla.
  if (subscription && key && btoa(String.fromCharCode(...new Uint8Array(key))) !== btoa(String.fromCharCode(...toBytes(pushKey)))) {
    await subscription.unsubscribe();
    subscription = null;
  }
  subscription ??= await pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: toBytes(pushKey),
  });
  try {
    localStorage.setItem(DETAILS_KEY, details ? "1" : "0");
  } catch {
    // preferenza non salvata: al prossimo avvio si torna al testo generico
  }
  try {
    await save(subscription, details);
  } catch (error) {
    // iscrizione rimasta da un altro account: la si rifà da capo, con chiavi nuove
    logger.warn("[push] iscrizione rifatta", error);
    await subscription.unsubscribe();
    await save(
      await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toBytes(pushKey) }),
      details,
    );
  }
  return "on";
}

/** Riallinea il server a ogni accesso: il browser può rinnovare l'iscrizione da solo. */
export async function refreshPush(): Promise<void> {
  try {
    if ((await getPushState()) === "on") await enablePush();
  } catch (error) {
    logger.warn("[push] riallineamento non riuscito", error);
  }
}

/** Da chiamare PRIMA del logout: su un dispositivo condiviso non devono più arrivare avvisi. */
export async function disablePush(): Promise<void> {
  try {
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) return;
    const subscription = await (await registration())?.pushManager.getSubscription();
    if (!subscription) return;
    // Annullare nel browser basta da solo a fermare gli avvisi, anche senza rete.
    await subscription.unsubscribe();
    await supabase.from("push_subscriptions").delete().eq("endpoint", subscription.endpoint);
  } catch (error) {
    logger.warn("[push] disattivazione non completa", error);
  }
}

export async function sendTestPush(): Promise<void> {
  const { error } = await supabase.rpc("request_test_push");
  if (error) throw error;
}
