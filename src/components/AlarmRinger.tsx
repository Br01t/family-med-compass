import { doseUnits } from "@/lib/therapy";
import { useEffect, useMemo, useRef, useState } from "react";
import { AlertOctagon, Bell, Check, Clock, Timer } from "lucide-react";
import { useFamilyMed } from "@/lib/store";
import { Button } from "@/components/ui/button";
import { getPrimedAlarmAudioContext } from "@/lib/alarm-audio";
import { toast } from "sonner";
import { logger } from "@/lib/logger";

function formatMMSS(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "00:00";
  const total = Math.floor(ms / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

type ModalNotif = {
  id: string;
  kind: "reminder_pre" | "due" | "reminder_post" | "final_due";
  title: string;
  message: string | null;
  therapy_id: string | null;
  patient_id: string | null;
  event_id: string | null;
  created_at: string;
};

const RANK: Record<ModalNotif["kind"], number> = {
  reminder_pre: 1,
  due: 2,
  reminder_post: 3,
  final_due: 4,
};

function isModalKind(kind: string): kind is ModalNotif["kind"] {
  return kind in RANK;
}

/** Dose già gestita: nessuna sveglia. */
function isClosed(status: string): boolean {
  return status === "taken" || status === "skipped" || status === "missed";
}

/** Una notifica vecchia (app riaperta ore dopo) non deve far suonare la sveglia. */
function isStale(createdAt: string): boolean {
  return Date.now() - new Date(createdAt).getTime() > 2 * 60 * 60 * 1000;
}

/** Dopo la fine del rimando il server aspetta altri 10 minuti prima di segnare la dose
 *  come dimenticata (process_dose_schedule): il conto alla rovescia usa lo stesso valore. */
const FINAL_GRACE_MS = 10 * 60_000;
/** Attesa minima del server prima di segnare una dose come dimenticata. */
const MIN_TIMEOUT_MIN = 30;

const HANDLED_KEY = "familymed:handledModals:v1";

function loadHandled(): Set<string> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = window.localStorage.getItem(HANDLED_KEY);
    return new Set(raw ? (JSON.parse(raw) as string[]) : []);
  } catch {
    return new Set();
  }
}
function saveHandled(set: Set<string>) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      HANDLED_KEY,
      JSON.stringify(Array.from(set).slice(-500)),
    );
  } catch {
    // storage non disponibile: al massimo la modale verrà riproposta
  }
}

/**
 * Modali in-app per il paziente sostitutivi delle notifiche push:
 *  - `reminder_pre`: card informativa, senza suono, con "Ho capito"
 *  - `due` / `final_due`: sveglia insistente con suono, vibrazione e wakelock
 *
 * Ogni notifica visualizzata viene marcata come letta subito, così non
 * viene riproposta al successivo mount o refresh realtime.
 */
export function AlarmRinger() {
  const {
    user, userProfile, data,
    confirmDose, snoozeDose, skipDose, markNotificationRead,
  } = useFamilyMed();
  const [modal, setModal] = useState<ModalNotif | null>(null);
  const [busy, setBusy] = useState(false);
  const handledRef = useRef<Set<string>>(loadHandled());


  const audioCtxRef = useRef<AudioContext | null>(null);
  const oscRef = useRef<{ osc: OscillatorNode; gain: GainNode } | null>(null);
  const vibrateIntervalRef = useRef<number | null>(null);
  const wakeLockRef = useRef<any>(null);

  const isPatient = userProfile?.role === "paziente";
  const isAlarm =
    modal?.kind === "due" ||
    modal?.kind === "reminder_post" ||
    modal?.kind === "final_due";

  // Sceglie la notifica più urgente ancora da gestire. Una più urgente sostituisce quella
  // già aperta (es. "è ora" al posto del preavviso).
  useEffect(() => {
    if (!user || !isPatient) return;
    let best: ModalNotif | null = null;
    for (const n of data.notifications) {
      if (!isModalKind(n.kind)) continue;
      if (n.targetUserId && n.targetUserId !== user.id) continue;
      if (n.read || handledRef.current.has(n.id)) continue;
      if (!n.eventId || isStale(n.createdAt)) continue;
      const event = data.events.find((e) => e.id === n.eventId);
      if (event && isClosed(event.status)) continue;
      if (!best || RANK[n.kind] > RANK[best.kind]) {
        best = {
          id: n.id,
          kind: n.kind,
          title: n.title,
          message: n.message,
          therapy_id: n.therapyId ?? null,
          patient_id: n.patientId ?? null,
          event_id: n.eventId,
          created_at: n.createdAt,
        };
      }
    }
    if (!best || (modal && RANK[best.kind] <= RANK[modal.kind])) return;
    handledRef.current.add(best.id);
    saveHandled(handledRef.current);
    // La notifica sostituita non verrà più mostrata: la segniamo letta.
    if (modal) void markNotificationRead(modal.id);
    setModal(best);
  }, [modal, data.notifications, data.events, isPatient, user, markNotificationRead]);

  // La dose è stata chiusa altrove (altro dispositivo, familiare, server): la sveglia tace.
  useEffect(() => {
    if (!modal?.event_id) return;
    const event = data.events.find((e) => e.id === modal.event_id);
    if (event && isClosed(event.status)) setModal(null);
  }, [modal, data.events]);

  // Sveglia insistente solo per due/final_due
  useEffect(() => {
    if (!modal || !isAlarm) return;

    if ("wakeLock" in navigator) {
      (navigator as any).wakeLock
        .request("screen")
        .then((wl: any) => (wakeLockRef.current = wl))
        .catch(() => {});
    }

    let cancelled = false;
    try {
      void getPrimedAlarmAudioContext().then((ctx) => {
        // chiusa prima che l'audio fosse pronto: senza questo controllo suonerebbe per sempre
        if (!ctx || cancelled) return;
        audioCtxRef.current = ctx;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.value = 880;
        gain.gain.value = 0;
        osc.connect(gain).connect(ctx.destination);
        osc.start();
        oscRef.current = { osc, gain };
        const beep = () => {
          if (!audioCtxRef.current) return;
          const now = audioCtxRef.current.currentTime;
          gain.gain.cancelScheduledValues(now);
          gain.gain.setValueAtTime(0.001, now);
          gain.gain.exponentialRampToValueAtTime(0.5, now + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
        };
        beep();
        const beepInterval = window.setInterval(beep, 1000);
        vibrateIntervalRef.current = beepInterval;
      });
    } catch (err) {
      logger.warn("[alarm] audio failed:", err);
    }

    if ("vibrate" in navigator) navigator.vibrate([400, 200, 400, 200, 400]);
    const vib = window.setInterval(() => {
      if ("vibrate" in navigator) navigator.vibrate([400, 200, 400]);
    }, 3000);

    return () => {
      cancelled = true;
      if (vibrateIntervalRef.current) window.clearInterval(vibrateIntervalRef.current);
      window.clearInterval(vib);
      if (oscRef.current) {
        try {
          oscRef.current.osc.stop();
        } catch {
          // già fermo
        }
        oscRef.current = null;
      }
      audioCtxRef.current = null;
      if ("vibrate" in navigator) navigator.vibrate(0);
      if (wakeLockRef.current) {
        try {
          wakeLockRef.current.release();
        } catch {
          // già rilasciato
        }
        wakeLockRef.current = null;
      }
    };
  }, [modal, isAlarm]);

  const therapy = useMemo(
    () => (modal ? data.therapies.find((t) => t.id === modal.therapy_id) : undefined),
    [modal, data.therapies],
  );

  const scheduledAt = useMemo(
    () => (modal?.event_id ? extractScheduledFromEventId(modal.event_id) : new Date()),
    [modal?.event_id],
  );

  // Recupera l'evento per leggere snoozed_until reale (fonte di verità per il
  // countdown della modale final_due).
  const eventForModal = useMemo(() => {
    if (!modal) return undefined;
    return data.events.find(
      (e) =>
        e.therapyId === modal.therapy_id &&
        Math.abs(new Date(e.scheduledAt).getTime() - scheduledAt.getTime()) < 60_000,
    );
  }, [modal, data.events, scheduledAt]);

  // Tick al secondo per aggiornare i countdown
  const [nowTs, setNowTs] = useState<number>(() => Date.now());
  useEffect(() => {
    if (!modal) return;
    const id = window.setInterval(() => setNowTs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [modal]);

  // Nessun salto automatico: allo scadere del conto alla rovescia la modale resta aperta.
  // Prima la dose veniva registrata come "saltata" da sola, anche aprendo l'app pochi minuti
  // in ritardo, e il paziente non poteva più confermarla. Se non risponde nessuno è il server
  // a segnarla "dimenticata" e ad avvisare i familiari.

  if (!modal || !isPatient) return null;

  const postMin = Math.max(1, Number(therapy?.postReminderMinutes ?? 5));
  // Il rimando dura ESATTAMENTE quanto il postReminderMinutes della terapia,
  // ed è concesso una sola volta. Dopo lo scadere, la dose è dimenticata.
  const snoozeMin = postMin;
  const timeoutMin = Math.max(MIN_TIMEOUT_MIN, Number(therapy?.timeoutMinutes ?? 180));
  const reminderBeforeMin = Math.max(1, Math.abs(therapy?.reminderIntervals?.[0] ?? 10));

  // Ha già rimandato una volta?
  const alreadySnoozed = Boolean(
    eventForModal?.snoozedUntil ||
      eventForModal?.status === "snoozed" ||
      eventForModal?.timeline?.some((t) => t.kind === "snoozed"),
  );

  const msToScheduled = scheduledAt.getTime() - nowTs;
  const msToPostDeadline = scheduledAt.getTime() + postMin * 60_000 - nowTs;
  const msToMissedDeadline = scheduledAt.getTime() + timeoutMin * 60_000 - nowTs;
  // Ultima chiamata: fine del rimando + tolleranza del server.
  const snoozeEndMs = eventForModal?.snoozedUntil
    ? new Date(eventForModal.snoozedUntil).getTime()
    : new Date(modal.created_at).getTime();
  const msFinalRemaining = snoozeEndMs + FINAL_GRACE_MS - nowTs;

  async function handleAction(action: "confirm" | "snooze" | "skip" | "dismiss") {
    if (!modal || busy) return;
    setBusy(true);
    try {
      if (action !== "dismiss" && therapy && user) {
        try {
          if (action === "confirm") {
            await confirmDose({
              therapyId: therapy.id,
              scheduledAt,
              confirmedBy: userProfile?.name ?? "Paziente",
            });
            toast.custom(() => (
              <div className="flex items-center gap-3 rounded-2xl border border-border/60 bg-card px-4 py-3 shadow-lg">
                
                <div>
                  <p className="text-sm font-bold">Dose registrata</p>
                  <p className="text-xs text-muted-foreground">
                    Ottimo, è tutto in ordine. Ci vediamo alla prossima.
                  </p>
                </div>
              </div>
            ));
          } else if (action === "snooze") {
            await snoozeDose({
              therapyId: therapy.id,
              scheduledAt,
              minutes: therapy.postReminderMinutes ?? 5,
            });
          } else if (action === "skip") {
            await skipDose({ therapyId: therapy.id, scheduledAt });
          }
        } catch (err) {
          logger.warn("[modal] action failed:", err);
          // La dose NON è stata registrata: lo diciamo e lasciamo la modale aperta.
          toast.error("Non è stato possibile registrare la dose", {
            description: "Controlla la connessione e riprova.",
          });
          return;
        }
      }
      void Promise.resolve(markNotificationRead(modal.id)).catch(() => {});
      setModal(null);
    } finally {
      setBusy(false);
    }
  }


  // --- Reminder pre: modale leggera ---
  if (modal.kind === "reminder_pre") {
    return (
      <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-background/80 backdrop-blur-sm p-4 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))]">
        <div className="max-h-[90vh] w-full max-w-[calc(100vw-2rem)] overflow-y-auto rounded-3xl border-2 border-primary/60 bg-card p-4 shadow-xl sm:max-w-md sm:p-6">
          <div className="flex items-center justify-center gap-3">
            <Bell className="size-7 text-primary" />
            <p className="text-sm font-black uppercase tracking-widest text-primary">
              Promemoria
            </p>
          </div>
          <h2 className="mt-4 text-center text-2xl font-black tracking-tight">
            {therapy?.name ?? modal.title}
          </h2>
          {therapy && (
            <p className="mt-2 text-center text-base font-semibold text-muted-foreground">
              {doseUnits(therapy.quantity)} — {therapy.dosage}
            </p>
          )}
          {modal.message && (
            <p className="mt-2 text-center text-sm text-muted-foreground">{modal.message}</p>
          )}

          {/* Timer countdown all'orario della dose */}
          <div className="mt-4 rounded-2xl bg-primary-soft p-4 text-center">
            <div className="flex items-center justify-center gap-2 text-xs font-bold uppercase tracking-widest text-primary">
              <Timer className="size-4" /> Manca all'orario della dose
            </div>
            <div className="mt-1 text-3xl font-black tabular-nums text-primary">
              {formatMMSS(msToScheduled)}
            </div>
            <div className="mt-1 text-xs text-muted-foreground">
              Preavviso: {reminderBeforeMin} min · Dose alle{" "}
              {scheduledAt.toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" })}
            </div>
          </div>

          <Button
            size="lg"
            className="mt-6 h-12 w-full font-semibold"
            onClick={() => handleAction("dismiss")}
            disabled={busy}
          >
            Ho capito
          </Button>
        </div>
      </div>
    );
  }

  // --- Due / Reminder post / Final due: sveglia ---
  const isFinal = modal.kind === "final_due";
  const alarmMsRemaining = isFinal ? msFinalRemaining : msToMissedDeadline;
  const alarmCritical = alarmMsRemaining <= 2 * 60_000;

  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-background/95 backdrop-blur-sm p-4 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))]">
      <div className="max-h-[90vh] w-full max-w-[calc(100vw-2rem)] overflow-y-auto rounded-3xl border-4 border-primary bg-card p-4 shadow-2xl animate-pulse-slow sm:max-w-md sm:p-6">
        <div className="flex items-center justify-center gap-3">
          <AlertOctagon className="size-8 text-primary animate-bounce" />
          <p className="text-sm font-black uppercase tracking-widest text-primary">
            {modal.kind === "final_due" ? "Ultima chiamata" : modal.kind === "reminder_post" ? "Non l'hai ancora preso" : "È ora del farmaco"}
          </p>
        </div>

        <h2 className="mt-4 text-center text-3xl font-black tracking-tight">
          {therapy?.name ?? modal.title}
        </h2>
        {therapy && (
          <p className="mt-2 text-center text-lg font-semibold text-muted-foreground">
            {doseUnits(therapy.quantity)} — {therapy.dosage}
          </p>
        )}
        {modal.message && (
          <p className="mt-2 text-center text-sm text-muted-foreground">{modal.message}</p>
        )}

        {/* Pannello timer */}
        <div className="mt-4 space-y-2 rounded-2xl border border-border/60 bg-secondary/30 p-4">
          {!isFinal && (
            <>
              <TimerRow
                label="Tempo per confermare"
                value={formatMMSS(msToPostDeadline)}
                hint={`fino a ${postMin} min dopo l'orario`}
                tone={msToPostDeadline > 0 ? "warning" : "muted"}
              />
              <TimerRow
                label="Ritardo massimo (poi dimenticata)"
                value={formatMMSS(msToMissedDeadline)}
                hint={`totale ${timeoutMin} min dall'orario`}
                tone={alarmCritical ? "danger" : "primary"}
              />
              <p className="pt-1 text-[11px] text-muted-foreground">
                {alreadySnoozed
                  ? "Hai già rimandato questa dose: non puoi rimandarla di nuovo."
                  : `Puoi rimandare UNA sola volta di ${snoozeMin} min. Se poi non confermi, la dose sarà segnata come dimenticata e i tuoi familiari verranno avvisati.`}
              </p>
            </>
          )}
          {isFinal && (
            <>
              <TimerRow
                label="Ultima occasione: confermare ora"
                value={formatMMSS(msFinalRemaining)}
                hint="Allo scadere la dose sarà segnata come dimenticata"
                tone={alarmCritical ? "danger" : "primary"}
              />
              <p className="pt-1 text-[11px] text-muted-foreground">
                Non puoi più rimandare questa dose.
              </p>
            </>
          )}
        </div>

        <div className="mt-6 grid gap-3">
          <Button size="lg" className="h-14 text-lg font-bold" onClick={() => handleAction("confirm")} disabled={busy}>
            <Check className="mr-2 size-6" /> Ho preso il farmaco
          </Button>
          {(modal.kind === "due" || modal.kind === "reminder_post") && !alreadySnoozed && (
            <Button
              size="lg"
              variant="outline"
              className="h-12 font-semibold"
              onClick={() => handleAction("snooze")} disabled={busy}
            >
              <Clock className="mr-2 size-5" /> Rimanda di {snoozeMin} min (ultima volta)
            </Button>
          )}

          <Button
            size="sm"
            variant="ghost"
            className="text-muted-foreground"
            onClick={() => handleAction("skip")} disabled={busy}
          >
            Salta questa dose
          </Button>
          {modal.kind === "final_due" && (
            <p className="text-center text-xs text-muted-foreground">
              Non è più possibile rimandare questa dose.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

function TimerRow({
  label, value, hint, tone,
}: {
  label: string; value: string; hint?: string;
  tone: "primary" | "warning" | "danger" | "muted";
}) {
  const toneCls =
    tone === "danger" ? "text-destructive"
    : tone === "warning" ? "text-warning-foreground"
    : tone === "primary" ? "text-primary"
    : "text-muted-foreground";
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">{label}</p>
        {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
      </div>
      <div className={`shrink-0 text-2xl font-black tabular-nums ${toneCls}`}>{value}</div>
    </div>
  );
}

function extractScheduledFromEventId(eventId: string): Date {
  const parts = eventId.split("_");
  const ms = Number(parts[parts.length - 1]);
  if (Number.isFinite(ms)) return new Date(ms);
  return new Date();
}