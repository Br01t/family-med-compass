#!/usr/bin/env node
/** Genera le chiavi per le notifiche push. Da eseguire UNA volta: cambiarle dopo
 *  scollega tutti i dispositivi già registrati. */
import { generateKeyPairSync, randomBytes } from "node:crypto";

const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const jwk = privateKey.export({ format: "jwk" });
const publicKey = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, "base64url"), Buffer.from(jwk.y, "base64url")]);
console.log(`VAPID_PUBLIC_KEY=${publicKey.toString("base64url")}`);
console.log(`VAPID_PRIVATE_KEY=${jwk.d}`);
console.log(`PUSH_DISPATCH_SECRET=${randomBytes(32).toString("base64url")}`);
