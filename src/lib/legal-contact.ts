// Dati del venditore e titolare del trattamento: unico punto da compilare. Li usano
// Informativa, Termini, Cookie Policy, email e il controllo che impedisce di incassare
// pagamenti veri finché mancano (src/lib/server/billing.server.ts).
//
// ⚠️ Sostituire tutto ciò che è tra parentesi quadre prima di pubblicare.

export const LEGAL_CONTACT = {
  /** Nome e cognome (ditta individuale) o ragione sociale. */
  sellerName: "[NOME COGNOME / RAGIONE SOCIALE]",
  /** Es. "Ditta individuale", "S.r.l." */
  legalForm: "[FORMA GIURIDICA]",
  vatNumber: "[PARTITA IVA]",
  /** Indirizzo completo: via, CAP, città, provincia. */
  address: "[INDIRIZZO COMPLETO]",
  pec: "[PEC]",
  phone: "[TELEFONO]",
  /** Email per le richieste privacy. */
  privacyEmail: "[EMAIL PRIVACY]",
  /** Email per supporto tecnico e assistenza sugli abbonamenti. */
  supportEmail: "giacomo.piccinini1@gmail.com",
} as const;

/** Campi ancora da compilare. */
export function missingLegalFields(contact: Record<string, string> = LEGAL_CONTACT): string[] {
  return Object.entries(contact)
    .filter(([, value]) => !value.trim() || value.includes("["))
    .map(([key]) => key);
}
