import { logger } from "@/lib/logger";
import { alertOwner } from "./alert.server";
import { rateLimiter } from "./env.server";

/** Errore con un messaggio che può essere mostrato all'utente. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

/** Esegue un endpoint: gli errori imprevisti vanno nei log, all'utente un testo generico. */
export async function handle(name: string, fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof HttpError) return json({ error: error.message }, error.status);
    logger.error(`[${name}]`, error);
    await alertOwner(name, "Un'operazione del server non è riuscita.");
    return json({ error: "Operazione non riuscita. Riprova tra poco." }, 500);
  }
}

/** Ferma chi martella un endpoint: 30 richieste al minuto per indirizzo. */
export async function limitRequests(request: Request, scope: string): Promise<void> {
  const ip = request.headers.get("cf-connecting-ip");
  if (!ip) return;
  const result = await rateLimiter()?.limit({ key: `${scope}:${ip}` });
  if (result && !result.success) throw new HttpError(429, "Troppe richieste. Riprova tra un minuto.");
}

/** Legge il corpo con un tetto di dimensione. */
export async function readText(request: Request, maxBytes: number): Promise<string> {
  if (Number(request.headers.get("content-length") ?? 0) > maxBytes) {
    throw new HttpError(413, "Richiesta troppo grande");
  }
  const reader = request.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > maxBytes) throw new HttpError(413, "Richiesta troppo grande");
    text += decoder.decode(value, { stream: true });
  }
}

export async function readJson(request: Request): Promise<unknown> {
  const text = await readText(request, 100_000);
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw new HttpError(400, "Richiesta non valida");
  }
}

/** Confronto che non rivela, dal tempo impiegato, quanti caratteri sono giusti. */
export async function secretsMatch(a: string, b: string): Promise<boolean> {
  const digest = async (s: string) =>
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  const [x, y] = await Promise.all([digest(a), digest(b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}
