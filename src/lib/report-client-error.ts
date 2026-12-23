/**
 * Segnala al gestore che una pagina si è rotta: solo pagina, tipo di errore e punto del codice.
 * Mai il messaggio dell'errore, che può contenere dati personali.
 */
export function reportClientError(error: unknown): void {
  if (typeof window === "undefined") return;
  const stack = error instanceof Error ? (error.stack ?? "") : "";
  void fetch("/api/client-error", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      path: `/${window.location.pathname.split("/")[1] ?? ""}`,
      type: error instanceof Error ? error.name : "Error",
      at: /[\w.-]+\.js:\d+:\d+/.exec(stack)?.[0],
    }),
    keepalive: true,
  }).catch(() => undefined);
}
