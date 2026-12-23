/** Codice arrivato da un link o QR d'invito: sopravvive a login e registrazione. */
const KEY = "familymed:invite";

export function rememberInvite(code: string): void {
  const clean = code.trim().toUpperCase();
  if (!/^[A-Z0-9]{4,12}$/.test(clean)) return;
  try {
    localStorage.setItem(KEY, clean);
  } catch {
    // memoria non disponibile: il codice si può sempre scrivere a mano
  }
}

export function pendingInvite(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function clearInvite(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // niente da fare
  }
}
