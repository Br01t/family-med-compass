import { useCallback, useEffect, useState } from "react";
import { BellRing } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useFamilyMedAuth } from "@/lib/store";
import {
  disablePush,
  enablePush,
  getPushState,
  sendTestPush,
  showsDetails,
  type PushState,
} from "@/lib/push-client";

const DISMISSED_KEY = "familymed:push-dismissed";

const TEXT: Record<Exclude<PushState, "on" | "off">, string> = {
  unsupported:
    "Questo browser non supporta gli avvisi ad app chiusa. Usa Chrome, Edge, Firefox o Safari aggiornati.",
  "needs-install":
    "Su iPhone e iPad gli avvisi funzionano solo dall'app installata: in Safari tocca Condividi, poi «Aggiungi alla schermata Home», e attivali da lì.",
  unavailable: "Gli avvisi ad app chiusa non sono ancora attivi su questo servizio.",
  denied:
    "Le notifiche sono bloccate per FamilyMed. Riattivale dalle impostazioni del browser o del telefono, poi torna qui.",
};

function usePush() {
  const { user } = useFamilyMedAuth();
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => setState(await getPushState()), []);
  useEffect(() => {
    if (user) void refresh();
  }, [user, refresh]);

  const run = useCallback(
    async (action: () => Promise<unknown>) => {
      setBusy(true);
      try {
        await action();
      } catch {
        toast.error("Operazione non riuscita", { description: "Controlla la connessione e riprova." });
      } finally {
        await refresh();
        setBusy(false);
      }
    },
    [refresh],
  );
  return { user, state, busy, run };
}

/** Riquadro in Impostazioni: vale per il dispositivo in uso. */
export function PushCard() {
  const { user, state, busy, run } = usePush();
  const [details, setDetails] = useState(false);
  useEffect(() => setDetails(showsDetails()), []);
  if (!user || !state) return null;

  return (
    <section className="rounded-3xl border border-border/60 bg-card p-4 shadow-card sm:p-6">
      <div className="flex items-center gap-2">
        <BellRing className="size-5 text-primary" />
        <h2 className="text-lg font-black tracking-tight">Avvisi ad app chiusa</h2>
      </div>
      {state !== "on" && state !== "off" ? (
        <p className="mt-2 text-sm text-muted-foreground">{TEXT[state]}</p>
      ) : (
        <>
          <div className="mt-3 flex items-center justify-between gap-4">
            <label htmlFor="push-on" className="text-sm">
              Ricevi promemoria e avvisi su questo dispositivo
            </label>
            <Switch
              id="push-on"
              checked={state === "on"}
              disabled={busy}
              onCheckedChange={(on) => run(on ? () => enablePush(details) : disablePush)}
            />
          </div>
          {state === "on" && (
            <>
              <div className="mt-3 flex items-center justify-between gap-4">
                <label htmlFor="push-details" className="text-sm">
                  Mostra il nome del farmaco
                  <span className="block text-xs text-muted-foreground">
                    Si leggerà anche a schermo bloccato.
                  </span>
                </label>
                <Switch
                  id="push-details"
                  checked={details}
                  disabled={busy}
                  onCheckedChange={(on) => {
                    setDetails(on);
                    void run(() => enablePush(on));
                  }}
                />
              </div>
              <Button
                variant="outline"
                size="sm"
                className="mt-4"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    await sendTestPush();
                    toast.info("Prova richiesta", {
                      description: "Chiudi l'app: l'avviso arriva entro un minuto o due.",
                    });
                  })
                }
              >
                Invia una prova
              </Button>
            </>
          )}
          <p className="mt-4 text-xs text-muted-foreground">
            Gli avvisi dipendono da rete, batteria e modalità silenziosa del telefono: non usarli come
            unico promemoria per farmaci salvavita.
          </p>
        </>
      )}
    </section>
  );
}

/** Invito ad attivare gli avvisi, nelle pagine principali. Si può chiudere. */
export function PushPrompt() {
  const { user, state, busy, run } = usePush();
  const [dismissed, setDismissed] = useState(true);
  useEffect(() => {
    try {
      setDismissed(localStorage.getItem(DISMISSED_KEY) === "1");
    } catch {
      setDismissed(false);
    }
  }, []);
  if (!user || dismissed || (state !== "off" && state !== "needs-install")) return null;

  return (
    <section className="my-4 rounded-2xl border border-primary/30 bg-primary-soft/40 p-4">
      <p className="flex items-center gap-2 text-sm font-bold">
        <BellRing className="size-4 text-primary" /> Ricevi gli avvisi anche ad app chiusa
      </p>
      <p className="mt-1 text-sm text-muted-foreground">
        {state === "off" ? "Senza, la sveglia suona solo con l'app aperta." : TEXT["needs-install"]}
      </p>
      <div className="mt-3 flex gap-2">
        {state === "off" && (
          <Button size="sm" disabled={busy} onClick={() => run(() => enablePush())}>
            Attiva
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setDismissed(true);
            try {
              localStorage.setItem(DISMISSED_KEY, "1");
            } catch {
              // verrà riproposto
            }
          }}
        >
          Non ora
        </Button>
      </div>
    </section>
  );
}
