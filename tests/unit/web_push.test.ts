import { createDecipheriv, createECDH, hkdfSync } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  encryptPayload,
  fromBase64Url,
  sendPush,
  toBase64Url,
  vapidAuthorization,
} from "@/lib/server/web-push.server";
import { pushPayload } from "@/lib/server/push-dispatch.server";

/** Vettori ufficiali: RFC 8291, appendice A. */
const RFC = {
  text: "When I grow up, I want to be a watermelon",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
  receiverPrivate: "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94",
  receiverPublic:
    "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  senderPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  senderPublic:
    "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  body: "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
};

async function keyPair(privateKey: string, publicKey: string): Promise<CryptoKeyPair> {
  const raw = fromBase64Url(publicKey);
  const curve = { name: "ECDH", namedCurve: "P-256" };
  const xy = { kty: "EC", crv: "P-256", x: toBase64Url(raw.slice(1, 33)), y: toBase64Url(raw.slice(33)) };
  return {
    publicKey: await crypto.subtle.importKey("raw", raw, curve, true, []),
    privateKey: await crypto.subtle.importKey("jwk", { ...xy, d: privateKey }, curve, true, ["deriveBits"]),
  };
}

/** Ciò che fa il telefono: implementazione indipendente, con il modulo crypto di Node. */
function decrypt(body: Uint8Array, privateKey: Buffer, publicKey: Buffer, auth: Buffer): string {
  const b = Buffer.from(body);
  const salt = b.subarray(0, 16);
  const sender = b.subarray(21, 21 + b[20]);
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(privateKey);
  const ikm = Buffer.from(
    hkdfSync("sha256", ecdh.computeSecret(sender), auth, Buffer.concat([Buffer.from("WebPush: info\0"), publicKey, sender]), 32));
  const key = Buffer.from(hkdfSync("sha256", ikm, salt, "Content-Encoding: aes128gcm\0", 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, "Content-Encoding: nonce\0", 12));
  const data = b.subarray(21 + b[20]);
  const decipher = createDecipheriv("aes-128-gcm", key, nonce);
  decipher.setAuthTag(data.subarray(-16));
  const plain = Buffer.concat([decipher.update(data.subarray(0, -16)), decipher.final()]);
  expect(plain.at(-1)).toBe(2);
  return plain.subarray(0, -1).toString("utf8");
}

const vapid = { publicKey: RFC.senderPublic, privateKey: RFC.senderPrivate, subject: "mailto:a@example.test" };
afterEach(() => vi.unstubAllGlobals());

describe("Web Push", () => {
  it("produce esattamente il messaggio della RFC 8291", async () => {
    const body = await encryptPayload(
      RFC.text,
      { p256dh: RFC.receiverPublic, auth: RFC.auth },
      { keys: await keyPair(RFC.senderPrivate, RFC.senderPublic), salt: fromBase64Url(RFC.salt) },
    );
    expect(toBase64Url(body)).toBe(RFC.body);
  });

  it("il dispositivo decifra il messaggio, e ogni invio è diverso", async () => {
    const phone = createECDH("prime256v1");
    const publicKey = phone.generateKeys();
    const auth = Buffer.from("0123456789abcdef");
    const target = { p256dh: publicKey.toString("base64url"), auth: auth.toString("base64url") };
    const text = '{"title":"È ora della terapia"}';
    const [a, b] = [await encryptPayload(text, target), await encryptPayload(text, target)];
    expect(decrypt(a, phone.getPrivateKey(), publicKey, auth)).toBe(text);
    expect(decrypt(b, phone.getPrivateKey(), publicKey, auth)).toBe(text);
    expect(toBase64Url(a)).not.toBe(toBase64Url(b));
  });

  it("la firma VAPID è valida e legata al servizio push", async () => {
    const header = await vapidAuthorization("https://fcm.googleapis.com/fcm/send/abc", vapid);
    const [, token] = /^vapid t=(\S+), k=\S+$/.exec(header)!;
    const [h, p, s] = token.split(".");
    const claims = JSON.parse(Buffer.from(p, "base64url").toString());
    expect(claims.aud).toBe("https://fcm.googleapis.com");
    expect(claims.exp).toBeLessThan(Date.now() / 1000 + 86_400);
    const key = await crypto.subtle.importKey("raw", fromBase64Url(vapid.publicKey), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    expect(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, fromBase64Url(s), new TextEncoder().encode(`${h}.${p}`))).toBe(true);
  });

  it("interpreta le risposte e non chiama mai indirizzi estranei", async () => {
    const target = { endpoint: "https://fcm.googleapis.com/fcm/send/x", p256dh: RFC.receiverPublic, auth: RFC.auth };
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    for (const [status, expected] of [[201, "ok"], [410, "gone"], [404, "gone"], [429, "retry"], [503, "retry"], [403, "drop"]] as const) {
      fetchMock.mockResolvedValueOnce(new Response(null, { status }));
      expect(await sendPush(target, "{}", vapid, { ttl: 60 })).toBe(expected);
    }
    fetchMock.mockRejectedValueOnce(new Error("rete"));
    expect(await sendPush(target, "{}", vapid, { ttl: 60 })).toBe("retry");
    fetchMock.mockClear();
    for (const endpoint of ["https://evil.test/", "http://fcm.googleapis.com/x", "https://fcm.googleapis.com.evil.test/", "https://127.0.0.1/", "https://fcm.googleapis.com:8443/"]) {
      expect(await sendPush({ ...target, endpoint }, "{}", vapid, { ttl: 60 }), endpoint).toBe("gone");
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("senza consenso ai dettagli il testo non contiene il farmaco", () => {
    const generic = JSON.parse(pushPayload({ kind: "due", title: null, message: null, tag: "e1" }));
    expect(generic).toMatchObject({ title: "È ora della terapia", url: "/paziente", sticky: true });
    const detailed = JSON.parse(pushPayload({ kind: "due", title: "È ora: Ramipril", message: "5 mg", tag: "e1" }));
    expect(detailed).toMatchObject({ title: "È ora: Ramipril", body: "5 mg" });
  });
});
