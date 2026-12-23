import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { useFamilyMed } from "@/lib/store";
import {
  CONSENTS_CHANGED_EVENT,
  fetchMyConsents,
  grantConsents,
  missingConsents,
  type RequiredConsent,
} from "@/lib/consents";
import { logger } from "@/lib/logger";

/** Pagine sempre raggiungibili: quelle pubbliche e le Impostazioni, da cui si possono
 *  comunque scaricare o eliminare i propri dati. */
const OPEN_PATHS = [
  "/",
  "/login",
  "/registrati",
  "/reset-password",
  "/privacy",
  "/termini",
  "/cookie",
  "/prezzi",
  "/guida-pubblica",
  "/impostazioni",
];

const LABELS: Record<RequiredConsent, string> = {
  terms_privacy: "Ho letto e accetto i Termini di Servizio e l'Informativa Privacy.",
  health_data:
    "Presto il consenso esplicito al trattamento dei dati relativi alla salute per l'erogazione del servizio (art. 9.2.a GDPR). Posso revocarlo in qualsiasi momento dalle Impostazioni.",
};

/**
 * Richiede i consensi mancanti o revocati prima di usare le funzioni sanitarie.
 * Se il controllo non riesce (rete assente) NON blocca: impedire a un paziente di
 * confermare una dose sarebbe peggio.
 */
export function ConsentGate() {
  const { user, logout } = useFamilyMed();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (r) => r.location.pathname });
  const [missing, setMissing] = useState<RequiredConsent[]>([]);
  const [checked, setChecked] = useState<Partial<Record<RequiredConsent, boolean>>>({});
  const [saving, setSaving] = useState(false);
  const userId = user?.id;

  const refresh = useCallback(async () => {
    if (!userId) {
      setMissing([]);
      return;
    }
    try {
      setMissing(missingConsents(await fetchMyConsents(userId)));
    } catch (err) {
      logger.warn("[ConsentGate] verifica non riuscita", err);
      setMissing([]);
    }
  }, [userId]);

  useEffect(() => {
    void refresh();
    window.addEventListener(CONSENTS_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(CONSENTS_CHANGED_EVENT, refresh);
  }, [refresh]);

  const path = pathname.replace(/\/+$/, "") || "/";
  if (!userId || missing.length === 0 || OPEN_PATHS.includes(path)) return null;

  async function handleAccept() {
    if (!userId) return;
    setSaving(true);
    try {
      await grantConsents(userId, missing);
      setChecked({});
    } catch {
      toast.error("Consenso non registrato", { description: "Controlla la connessione e riprova." });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="consent-title"
      className="fixed inset-0 z-[9998] flex items-center justify-center bg-background p-4"
    >
      <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-3xl border border-border bg-card p-6 shadow-xl">
        <ShieldCheck className="size-8 text-primary" />
        <h2 id="consent-title" className="mt-3 text-xl font-black tracking-tight">
          Serve il tuo consenso
        </h2>
        <p className="mt-2 text-sm text-muted-foreground">
          Per gestire terapie e dati sanitari dobbiamo avere un consenso valido registrato.
        </p>
        <div className="mt-4 space-y-3">
          {missing.map((kind) => (
            <label key={kind} className="flex cursor-pointer items-start gap-3 text-sm leading-snug">
              <Checkbox
                checked={checked[kind] ?? false}
                onCheckedChange={(v) => setChecked((c) => ({ ...c, [kind]: v === true }))}
                className="mt-0.5"
              />
              <span>{LABELS[kind]}</span>
            </label>
          ))}
        </div>
        <p className="mt-4 text-xs text-muted-foreground">
          <Link to="/termini" className="underline">
            Termini
          </Link>
          {" · "}
          <Link to="/privacy" className="underline">
            Privacy
          </Link>
          {" · "}
          <Link to="/impostazioni" className="underline">
            Scarica o elimina i miei dati
          </Link>
        </p>
        <div className="mt-5 grid gap-2">
          <Button onClick={handleAccept} disabled={saving || missing.some((k) => !checked[k])}>
            {saving ? "Salvataggio…" : "Conferma e continua"}
          </Button>
          <Button
            variant="ghost"
            onClick={async () => {
              await logout();
              navigate({ to: "/login", replace: true });
            }}
          >
            Esci
          </Button>
        </div>
      </div>
    </div>
  );
}
