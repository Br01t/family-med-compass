import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatPrice, PLAN_LIMITS } from "@/lib/subscription";
import type { MySubscription } from "@/lib/billing-client";

/** Riepilogo obbligatorio prima del pagamento (art. 51 Codice del consumo). */
export function CheckoutDialog({
  plan,
  interval,
  busy,
  onConfirm,
  onClose,
}: {
  plan: "pro" | "max";
  interval: "month" | "year";
  busy: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const [terms, setTerms] = useState(false);
  const [startNow, setStartNow] = useState(false);
  const limits = PLAN_LIMITS[plan];
  const price = interval === "year" ? limits.priceYear : limits.priceMonth;
  const period = interval === "year" ? "all'anno" : "al mese";

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-h-[90vh] w-full max-w-[calc(100vw-2rem)] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Abbonamento {limits.name}</DialogTitle>
          <DialogDescription>Controlla il riepilogo prima di pagare.</DialogDescription>
        </DialogHeader>
        <ul className="space-y-1.5 rounded-2xl border border-border/60 p-4 text-sm">
          <li className="text-xl font-black">
            {formatPrice(price)} <span className="text-sm font-medium">{period}, imposte incluse</span>
          </li>
          <li>
            Fino a {limits.maxPatients} pazienti e {limits.maxCaregiversPerPatient} persone per paziente.
          </li>
          <li>Rinnovo automatico ogni {interval === "year" ? "anno" : "mese"}, allo stesso prezzo.</li>
          <li>Disdici quando vuoi da questa pagina: il piano resta fino a fine periodo.</li>
          <li>Hai 14 giorni per recedere, con il pulsante «Recedi dal contratto qui» in questa pagina.</li>
        </ul>
        <label className="flex cursor-pointer items-start gap-3 text-sm leading-snug">
          <Checkbox checked={terms} onCheckedChange={(v) => setTerms(v === true)} className="mt-0.5" />
          <span>
            Accetto le{" "}
            <Link to="/termini" target="_blank" className="underline">
              condizioni di vendita
            </Link>
            .
          </span>
        </label>
        <label className="flex cursor-pointer items-start gap-3 text-sm leading-snug">
          <Checkbox checked={startNow} onCheckedChange={(v) => setStartNow(v === true)} className="mt-0.5" />
          <span>
            Chiedo che il servizio inizi subito, durante i 14 giorni di recesso. Se recedo pago
            solo i giorni già usati e mi viene rimborsato il resto.
          </span>
        </label>
        <DialogFooter className="flex-col gap-2 sm:flex-row">
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Annulla
          </Button>
          <Button onClick={onConfirm} disabled={busy || !terms || !startNow}>
            {busy ? "Apertura…" : "Ordina con obbligo di pagamento"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Secondo passo del recesso (art. 54-bis): conferma esplicita e separata. */
export function WithdrawDialog({
  subscription,
  email,
  busy,
  onConfirm,
  onClose,
}: {
  subscription: MySubscription;
  email: string;
  busy: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="w-full max-w-[calc(100vw-2rem)] sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Recesso dal contratto</DialogTitle>
          <DialogDescription>
            {email} recede dall'abbonamento {PLAN_LIMITS[subscription.plan].name} concluso il{" "}
            {new Date(subscription.started_at).toLocaleDateString("it-IT")}.
          </DialogDescription>
        </DialogHeader>
        <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
          <li>L'abbonamento si chiude subito e ti rimborsiamo i giorni non usati sulla stessa carta.</li>
          <li>Torni al piano Free. I dati in eccesso restano sospesi per 30 giorni, poi vengono eliminati.</li>
          <li>Ricevi una ricevuta con data e ora della richiesta.</li>
        </ul>
        <DialogFooter className="flex-col gap-2 sm:flex-row">
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Annulla
          </Button>
          <Button variant="destructive" onClick={onConfirm} disabled={busy}>
            {busy ? "Invio…" : "Conferma recesso"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
