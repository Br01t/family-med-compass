import { useEffect, useState } from "react";
import { BellRing } from "lucide-react";
import { toast } from "sonner";
import { Switch } from "@/components/ui/switch";
import { useFamilyMedAuth } from "@/lib/store";
import { getDoseReminder, setDoseReminder } from "@/lib/supabase-service";
import { getPushState, type PushState } from "@/lib/push-client";
import { Link } from "@tanstack/react-router";

/** Avviso all'ora di ogni dose di questo paziente. Vale solo per chi lo attiva. */
export function DoseReminderCard({ patientId, hasAccount }: { patientId: string; hasAccount: boolean }) {
  const { user } = useFamilyMedAuth();
  const [on, setOn] = useState<boolean | null>(null);
  const [push, setPush] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const userId = user?.id;

  useEffect(() => {
    if (!userId) return;
    let stopped = false;
    getDoseReminder(userId, patientId)
      .then((value) => !stopped && setOn(value))
      .catch(() => undefined); // non leggibile: il riquadro resta nascosto
    void getPushState().then((state) => !stopped && setPush(state));
    return () => {
      stopped = true;
    };
  }, [userId, patientId]);

  if (!userId || on === null) return null;

  const toggle = async (value: boolean) => {
    setBusy(true);
    try {
      await setDoseReminder(userId, patientId, value);
      setOn(value);
    } catch {
      toast.error("Modifica non riuscita", { description: "Controlla la connessione e riprova." });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-3xl border border-border/60 bg-card p-4 shadow-card sm:p-6">
      <div className="flex items-center justify-between gap-4">
        <label htmlFor="dose-reminder" className="flex items-center gap-2 text-base font-black tracking-tight">
          <BellRing className="size-5 shrink-0 text-primary" /> Avvisami all'ora di ogni dose
        </label>
        <Switch id="dose-reminder" checked={on} disabled={busy} onCheckedChange={toggle} />
      </div>
      <p className="mt-2 text-sm text-muted-foreground">
        {on
          ? "Ricevi un avviso all'orario e uno se la dose non è ancora confermata. Vale solo per te."
          : hasAccount
            ? "Il paziente riceve già i promemoria sul suo telefono. Attivalo se vuoi riceverli anche tu."
            : "Questo paziente non ha un proprio account: se nessuno lo attiva, all'ora della dose non viene avvisato nessuno."}
      </p>
      {on && push !== null && push !== "on" && (
        <p className="mt-2 text-sm font-semibold text-accent">
          Ad app chiusa non arriverà nulla finché non attivi gli avvisi su questo dispositivo:{" "}
          <Link to="/impostazioni" className="underline">
            apri Impostazioni
          </Link>
          .
        </p>
      )}
    </section>
  );
}
