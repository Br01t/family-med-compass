import { doseUnits } from "@/lib/therapy";
import { useEffect, useMemo, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { AlertTriangle, Check, Pill, XCircle } from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/AppShell";
import { Button } from "@/components/ui/button";
import { useFamilyMed } from "@/lib/store";
import { CAREGIVER_ACK_TAG, formatTime, getOpenDoses, isDoseAcknowledged, statusLabel, type ScheduledDose } from "@/lib/therapy";
import type { MedicationEvent } from "@/lib/mock-data";
import { cn } from "@/lib/utils";
import { hapticTap } from "@/lib/feedback";
import { logger } from "@/lib/logger";

export const Route = createFileRoute("/dose-da-confermare")({
  head: () => ({
    meta: [
      { title: "Dose da confermare — FamilyMed" },
      {
        name: "description",
        content:
          "Rivedi le dosi non assunte dai pazienti e conferma manualmente quelle prese davvero.",
      },
    ],
  }),
  component: DoseDaConfermarePage,
});

const ACK_TAG = CAREGIVER_ACK_TAG;

function DoseDaConfermarePage() {
  const { data, user, confirmDose, skipDose, acknowledgeDose, subscriptionPlan } = useFamilyMed();
  const [patientFilter, setPatientFilter] = useState<string>("");
  const [busy, setBusy] = useState<string | null>(null);

  const pending = useMemo(() => {
    const isFree = subscriptionPlan === "free";
    const cutoffMs = isFree ? 7 * 24 * 60 * 60 * 1000 : 180 * 24 * 60 * 60 * 1000;
    const now = Date.now();
    return data.events
      .filter(
        (e) =>
          (e.status === "missed" || e.status === "skipped") &&
          !isDoseAcknowledged(e) &&
          (!patientFilter || e.patientId === patientFilter) &&
          now - new Date(e.scheduledAt).getTime() <= cutoffMs,
      )
      .sort(
        (a, b) =>
          new Date(b.scheduledAt).getTime() - new Date(a.scheduledAt).getTime(),
      );
  }, [data.events, patientFilter, subscriptionPlan]);

  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const open = useMemo(
    () =>
      getOpenDoses(
        data,
        data.patients.filter((p) => !p.suspendedAt && (!patientFilter || p.id === patientFilter)).map((p) => p.id),
        now,
      ),
    [data, patientFilter, now],
  );

  const handleOpen = async (dose: ScheduledDose, action: "confirm" | "skip") => {
    if (busy) return;
    setBusy(dose.id);
    try {
      const target = { therapyId: dose.therapy.id, scheduledAt: dose.scheduledAt };
      if (action === "confirm") await confirmDose({ ...target, confirmedBy: user?.id ?? "caregiver" });
      else await skipDose(target);
      hapticTap();
      toast.success(action === "confirm" ? "Dose confermata" : "Dose segnata come saltata", {
        description: "Gli altri familiari lo vedono subito.",
      });
    } catch (err) {
      logger.error("[dose-da-confermare] azione fallita", err);
      toast.error("Dose NON registrata", { description: "Controlla la connessione e riprova." });
    } finally {
      setBusy(null);
    }
  };

  const handleConfirm = async (e: MedicationEvent) => {
    if (busy) return;
    setBusy(e.id);
    try {
      await confirmDose({
        therapyId: e.therapyId,
        scheduledAt: new Date(e.scheduledAt),
        confirmedBy: user?.id ?? "caregiver",
      });
      hapticTap();
      toast.success("Dose confermata", {
        description: "La scorta è stata scalata di conseguenza.",
      });
    } catch (err) {
      logger.error("[dose-da-confermare] Conferma dose fallita", err);
      toast.error("Errore nella conferma");
    } finally {
      setBusy(null);
    }
  };

  const handleAcknowledge = async (e: MedicationEvent) => {
    if (busy) return;
    setBusy(e.id);
    try {
      await acknowledgeDose({
        therapyId: e.therapyId,
        scheduledAt: new Date(e.scheduledAt),
        note: ACK_TAG,
      });
      hapticTap();
      toast.success("Segnata come gestita");
    } catch (err) {
      logger.error("[dose-da-confermare] Acknowledge dose fallito", err);
      toast.error("Errore nell'aggiornamento");
    } finally {
      setBusy(null);
    }
  };

  return (
    <AppShell
      title="Dosi da confermare"
      subtitle="Quelle di adesso e quelle dimenticate o saltate"
    >
      <div className="mb-4 flex flex-wrap items-center gap-3">
        {data.patients.length > 1 && (
          <select
            value={patientFilter}
            onChange={(e) => setPatientFilter(e.target.value)}
            className="w-full rounded-full border border-border bg-card px-4 py-1.5 text-xs font-bold text-foreground sm:w-auto"
          >
            <option value="">Tutti i pazienti</option>
            {data.patients.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        )}
        <span className="ml-auto text-xs font-bold uppercase tracking-widest text-muted-foreground">
          {open.length + pending.length} in sospeso
        </span>
      </div>

      {open.length > 0 && (
        <section className="mb-8" aria-labelledby="dosi-di-adesso">
          <h2 id="dosi-di-adesso" className="mb-3 text-sm font-bold uppercase tracking-widest text-muted-foreground">
            Adesso
          </h2>
          <ul className="space-y-3">
            {open.map((dose) => (
              <li key={dose.id} className="rounded-2xl border border-primary/40 bg-card p-4 shadow-sm sm:p-5">
                <p className="text-xs font-bold text-primary">
                  {data.patients.find((p) => p.id === dose.therapy.patientId)?.name} ·{" "}
                  {formatTime(dose.scheduledAt)}
                  {dose.status === "snoozed" && ` · ${statusLabel.snoozed}`}
                </p>
                <p className="mt-1 text-lg font-black leading-tight">{dose.therapy.name}</p>
                <p className="text-sm text-muted-foreground">
                  {dose.therapy.dosage} · {doseUnits(dose.therapy.quantity)}
                </p>
                <div className="mt-4 flex gap-2">
                  <Button className="flex-1 gap-2" loading={busy === dose.id} onClick={() => handleOpen(dose, "confirm")}>
                    <Check className="size-4" /> Presa
                  </Button>
                  <Button variant="outline" disabled={busy !== null} onClick={() => handleOpen(dose, "skip")}>
                    Salta
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {pending.length === 0 ? (
        <div className="rounded-3xl border border-dashed border-border/60 bg-card p-12 text-center">
          <Pill className="mx-auto size-10 text-muted-foreground" />
          <p className="mt-4 text-lg font-black">
            {open.length > 0 ? "Nient'altro da rivedere" : "Tutto sotto controllo"}
          </p>
          <p className="mt-1 text-sm text-muted-foreground">
            Nessuna dose dimenticata o saltata da rivedere.
          </p>
        </div>
      ) : (
        <ul className="space-y-3">
          {pending.map((e) => {
            const therapy = data.therapies.find((t) => t.id === e.therapyId);
            const patient = data.patients.find((p) => p.id === e.patientId);
            const scheduledDate = new Date(e.scheduledAt);
            const tone =
              e.status === "missed"
                ? "bg-destructive/10 text-destructive"
                : "bg-accent-soft text-accent";
            const label = e.status === "missed" ? "Dimenticata" : "Saltata";
            return (
              <li
                key={e.id}
                className="rounded-2xl border border-border/60 bg-card p-4 shadow-sm sm:p-5"
              >
                <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-3 sm:gap-4">
                  <div className={cn("grid size-10 shrink-0 place-items-center rounded-xl sm:size-12", tone)}>
                    <AlertTriangle className="size-6" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={cn(
                          "rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider",
                          tone,
                        )}
                      >
                        {label}
                      </span>
                      {patient && (
                        <span className="text-xs font-bold text-primary">
                          {patient.name}
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-base font-black leading-tight">
                      {therapy?.name ?? "Farmaco"}
                    </p>
                    <p className="text-sm text-muted-foreground">
                      {therapy?.dosage} · {doseUnits(therapy?.quantity ?? 1)}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Prevista{" "}
                      {scheduledDate.toLocaleDateString("it-IT", {
                        day: "numeric",
                        month: "short",
                      })}{" "}
                      alle {formatTime(scheduledDate)}
                    </p>
                  </div>
                  <div className="shrink-0 text-right text-xs text-muted-foreground">
                    {scheduledDate.toLocaleDateString("it-IT", {
                      weekday: "short",
                    })}
                  </div>
                </div>

                <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
                  <Button
                    size="sm"
                    onClick={() => handleConfirm(e)}
                    loading={busy === e.id}
                    className="w-full gap-2 sm:w-auto"
                  >
                    <Check className="size-4" />
                    Segna come confermata
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => handleAcknowledge(e)}
                    loading={busy === e.id}
                    className="w-full gap-2 sm:w-auto"
                  >
                    <XCircle className="size-4" />
                    Segnala come gestita
                  </Button>
                </div>
                <p className="mt-2 text-[11px] text-muted-foreground">
                  Conferma solo dopo aver parlato con il paziente. "Confermata"
                  scala la dose dalle scorte. "Gestita" rimuove l'alert senza
                  modificare le scorte (la dose resta {label.toLowerCase()}).
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </AppShell>
  );
}