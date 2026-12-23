/**
 * Web Push senza dipendenze: cifratura RFC 8291 (aes128gcm) e firma VAPID RFC 8292 con
 * WebCrypto, disponibile su Cloudflare Workers. Il contenuto è leggibile solo dal
 * dispositivo del destinatario, non da Google, Apple o Mozilla che lo trasportano.
 */
type Bytes = Uint8Array<ArrayBuffer>;

const text = new TextEncoder();

export function fromBase64Url(value: string): Bytes {
  const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

export function toBase64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function concat(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

async function hkdf(secret: Bytes, salt: Bytes, info: Bytes, length: number): Promise<Bytes> {
  const key = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(
    await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8),
  );
}

export async function encryptPayload(
  payload: string,
  receiver: { p256dh: string; auth: string },
  // solo per i test con i vettori della RFC
  fixed?: { keys: CryptoKeyPair; salt: Bytes },
): Promise<Bytes> {
  const curve = { name: "ECDH", namedCurve: "P-256" };
  const receiverPublic = fromBase64Url(receiver.p256dh);
  const keys = fixed?.keys ?? (await crypto.subtle.generateKey(curve, true, ["deriveBits"]));
  const salt = fixed?.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const senderPublic = new Uint8Array(await crypto.subtle.exportKey("raw", keys.publicKey));
  const shared = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "ECDH", public: await crypto.subtle.importKey("raw", receiverPublic, curve, false, []) },
      keys.privateKey,
      256,
    ),
  );
  const secret = await hkdf(
    shared,
    fromBase64Url(receiver.auth),
    concat(text.encode("WebPush: info\0"), receiverPublic, senderPublic),
    32,
  );
  const contentKey = await hkdf(secret, salt, concat(text.encode("Content-Encoding: aes128gcm\0")), 16);
  const nonce = await hkdf(secret, salt, concat(text.encode("Content-Encoding: nonce\0")), 12);
  const aes = await crypto.subtle.importKey("raw", contentKey, "AES-GCM", false, ["encrypt"]);
  const body = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce },
      aes,
      concat(text.encode(payload), Uint8Array.of(2)),
    ),
  );
  // salt (16) | dimensione record 4096 (4) | lunghezza chiave (1) | chiave (65) | testo cifrato
  return concat(salt, Uint8Array.of(0, 0, 16, 0, senderPublic.length), senderPublic, body);
}

export interface VapidKeys {
  publicKey: string;
  privateKey: string;
  /** mailto: o https: con cui il servizio push può contattare il gestore. */
  subject: string;
}

export async function vapidAuthorization(
  endpoint: string,
  vapid: VapidKeys,
  now = Date.now(),
): Promise<string> {
  const publicKey = fromBase64Url(vapid.publicKey);
  const key = await crypto.subtle.importKey(
    "jwk",
    {
      kty: "EC",
      crv: "P-256",
      x: toBase64Url(publicKey.slice(1, 33)),
      y: toBase64Url(publicKey.slice(33, 65)),
      d: vapid.privateKey,
    },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const part = (value: object) => toBase64Url(text.encode(JSON.stringify(value)));
  const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part({
    aud: new URL(endpoint).origin,
    exp: Math.floor(now / 1000) + 12 * 3600,
    sub: vapid.subject,
  })}`;
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    text.encode(unsigned),
  );
  return `vapid t=${unsigned}.${toBase64Url(new Uint8Array(signature))}, k=${vapid.publicKey}`;
}

/** "ok" consegnata, "gone" dispositivo non più valido, "retry" da ritentare, "drop" rifiutata. */
export type PushResult = "ok" | "gone" | "retry" | "drop";

/** Stesso elenco del CHECK in push_subscriptions: mai chiamare indirizzi qualsiasi. */
const PUSH_HOSTS =
  /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)$/;

export async function sendPush(
  target: { endpoint: string; p256dh: string; auth: string },
  payload: string,
  vapid: VapidKeys,
  options: { ttl: number; topic?: string },
): Promise<PushResult> {
  const url = new URL(target.endpoint);
  if (url.protocol !== "https:" || !PUSH_HOSTS.test(url.host)) return "gone";
  try {
    const response = await fetch(target.endpoint, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(8000),
      headers: {
        Authorization: await vapidAuthorization(target.endpoint, vapid),
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        TTL: String(options.ttl),
        Urgency: "high",
        ...(options.topic ? { Topic: options.topic } : {}),
      },
      body: await encryptPayload(payload, target),
    });
    await response.body?.cancel();
    if (response.ok) return "ok";
    if (response.status === 404 || response.status === 410) return "gone";
    return response.status === 429 || response.status >= 500 ? "retry" : "drop";
  } catch {
    return "retry";
  }
}
