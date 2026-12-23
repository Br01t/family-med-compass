import { doseUnits } from "@/lib/therapy";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { FileDown, Lock } from "lucide-react";
import { toast } from "sonner";
import { RoleShell } from "@/components/RoleShell";
import { Button } from "@/components/ui/button";
import { useFamilyMed } from "@/lib/store";
import { fetchEventsForPatientRange, fetchPatientAdherenceHistory, type MonthlyAdherence } from "@/lib/supabase-service";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { MedicationEvent } from "@/lib/mock-data";
import {
  doseDelayMinutes,
  isSettled,
  formatTime,
  getDosesForPatientOnDate,
  statusLabel,
  statusTone,
  wasTakenLate,
  type ScheduledDose,
} from "@/lib/therapy";

import { downloadGroupHistoryReportPdf, downloadHistoryReportPdf } from "@/lib/therapy-report";
import { cn } from "@/lib/utils";
import { useFeatureToggles } from "@/lib/feature-toggles";
import { DisabledFeatureBanner } from "@/components/DisabledFeatureBanner";
import { UpgradeModal } from "@/components/UpgradeModal";
import { logger } from "@/lib/logger";


export const Route = createFileRoute("/storico-report")({
  head: () => ({
    meta: [
      { title: "Storico & Report — FamilyMed" },
      {
        name: "description",
        content:
          "Storico giornaliero delle assunzioni e report di aderenza calcolati dai dati reali.",
      },
    ],
  }),
  component: HistoryReportPage,
});

type PeriodDays = 7 | 30 | 90;

type PerTherapyEntry = {
  name: string;
  scheduled: number;
  taken: number;
  late: number;
  skipped: number;
};

type StatusFilterKey = "taken" | "late" | "missed" | "skipped";

const STATUS_FILTERS: { key: StatusFilterKey; label: string; tone: string }[] = [
  { key: "taken", label: "Confermate", tone: "border-success/40 bg-success/10 text-success" },
  { key: "late", label: "In ritardo", tone: "border-warning/40 bg-warning/10 text-warning-foreground" },
  { key: "missed", label: "Dimenticate", tone: "border-destructive/40 bg-destructive/10 text-destructive" },
  { key: "skipped", label: "Saltate", tone: "border-accent/40 bg-accent-soft text-accent" },
];

function doseMatchesStatus(dose: ScheduledDose, statuses: Set<StatusFilterKey>): boolean {
  if (statuses.size === 0) return true;
  const takenLate = wasTakenLate(dose);
  if (statuses.has("taken") && dose.status === "taken" && !takenLate) return true;
  if (statuses.has("late") && (dose.status === "late" || takenLate)) return true;
  if (statuses.has("missed") && dose.status === "missed") return true;
  if (statuses.has("skipped") && dose.status === "skipped") return true;
  return false;
}

/** Verifica se la sezione è attiva. Il contenuto è un componente a parte perché
 *  React non ammette hook dopo un `return` condizionale. */
function HistoryReportPage() {
  const { toggles } = useFeatureToggles();

  if (!toggles.storico) {
    return (
      <RoleShell title="Storico & Report" subtitle="Attività e aderenza">
        <DisabledFeatureBanner featureName="Storico & Report" />
      </RoleShell>
    );
  }


  return <HistoryReportPageContent />;
}

function HistoryReportPageContent() {
  const { data, subscriptionPlan, ownPlan, user } = useFamilyMed();
  const [groupBusy, setGroupBusy] = useState(false);
  const [upgradeModalOpen, setUpgradeModalOpen] = useState(false);
  const patients = data.patients;
  const [chosenId, setPatientId] = useState<string | undefined>();
  // I pazienti arrivano dopo il primo disegno: finché non si sceglie vale il primo.
  const patientId = chosenId ?? patients[0]?.id;
  const isFree = subscriptionPlan === "free";
  const [period, setPeriod] = useState<PeriodDays>(isFree ? 7 : 30);
  const [selected, setSelected] = useState<Date | null>(null);
  const [hoveredBar, setHoveredBar] = useState<number | null>(null);
  const [therapyFilter, setTherapyFilter] = useState<Set<string>>(new Set());
  const [statusFilter, setStatusFilter] = useState<Set<StatusFilterKey>>(new Set());

  const now = new Date();


  // La finestra globale dello store copre solo ~9 giorni (basta per
  // l'aderenza a 7gg mostrata nel resto dell'app). Questa è l'unica pagina
  // che usa periodi più lunghi: quando l'utente sceglie 30 o 90 giorni,
  // facciamo una fetch dedicata SOLO per il paziente selezionato, non per
  // tutti i pazienti seguiti — ed evitiamo di richiederla se non serve
  // (periodo 7gg copre quanto già disponibile globalmente).
  const [extraEvents, setExtraEvents] = useState<MedicationEvent[]>([]);
  const [loadingExtra, setLoadingExtra] = useState(false);

  // Andamento aderenza a lungo termine (Opzione B, punto 10 audit): a
  // differenza di `events`, questi aggregati mensili non vengono mai
  // cancellati dal cron di retention a 180gg — coprono l'intera storia del
  // paziente, non solo gli ultimi 7/30/90 giorni selezionabili sopra.
  const [monthlyHistory, setMonthlyHistory] = useState<MonthlyAdherence[]>([]);
  const [loadingMonthly, setLoadingMonthly] = useState(false);

  useEffect(() => {
    if (!patientId) {
      setMonthlyHistory([]);
      return;
    }
    let cancelled = false;
    setLoadingMonthly(true);
    fetchPatientAdherenceHistory(patientId)
      .then((rows) => {
        if (!cancelled) setMonthlyHistory(rows);
      })
      .catch((err) => {
        logger.error("[storico-report] Errore fetch aderenza mensile:", err);
        if (!cancelled) setMonthlyHistory([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingMonthly(false);
      });
    return () => {
      cancelled = true;
    };
  }, [patientId]);

  // Aggrega per mese su tutte le terapie del paziente (media pesata sulle
  // dosi, non media semplice delle percentuali) e prepara le label per il
  // grafico, in ordine cronologico crescente.
  const monthlyChartData = useMemo(() => {
    const byMonth = new Map<string, { label: string; scheduled: number; taken: number }>();
    for (const row of monthlyHistory) {
      const key = `${row.year}-${String(row.month).padStart(2, "0")}`;
      const entry = byMonth.get(key) ?? {
        label: new Date(row.year, row.month - 1, 1).toLocaleDateString("it-IT", {
          month: "short",
          year: "2-digit",
        }),
        scheduled: 0,
        taken: 0,
      };
      entry.scheduled += row.doses_scheduled;
      entry.taken += row.doses_taken;
      byMonth.set(key, entry);
    }
    return Array.from(byMonth.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([, v]) => ({
        label: v.label,
        aderenza: v.scheduled > 0 ? Math.round((v.taken / v.scheduled) * 100) : 0,
      }));
  }, [monthlyHistory]);

  useEffect(() => {
    if (!patientId || period <= 7 || isFree) {
      setExtraEvents([]);
      return;
    }
    let cancelled = false;
    setLoadingExtra(true);
    fetchEventsForPatientRange(patientId, period)
      .then((rows) => {
        if (!cancelled) setExtraEvents(rows);
      })
      .catch(() => {
        if (!cancelled) toast.error("Storico non caricato", { description: "I dati mostrati sono parziali." });
      })
      .finally(() => {
        if (!cancelled) setLoadingExtra(false);
      });
    return () => {
      cancelled = true;
    };
  }, [patientId, period]);

  // Dati "effettivi" per i calcoli di questa pagina: fondiamo gli eventi
  // extra (se il periodo >7gg li richiede) con quelli già in store,
  // deduplicando per id. Non tocca lo store globale.
  const effectiveData = useMemo(() => {
    if (period <= 7 || extraEvents.length === 0) return data;
    const byId = new Map(data.events.map((e) => [e.id, e]));
    for (const e of extraEvents) byId.set(e.id, e);
    return { ...data, events: Array.from(byId.values()) };
  }, [data, extraEvents, period]);

  // Elenco terapie disponibili per il paziente selezionato (chip filtro).
  const patientTherapies = useMemo(() => {
    if (!patientId) return [];
    return effectiveData.therapies
      .filter((t) => t.patientId === patientId)
      .map((t) => ({ id: t.id, name: t.name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [effectiveData.therapies, patientId]);

  // Dati filtrati: se l'utente ha selezionato specifiche terapie, restringiamo
  // effectiveData.therapies al sottoinsieme. Passato a getDosesForPatientOnDate
  // e al PDF per tenere allineati schermata e download.
  const filteredData = useMemo(() => {
    if (therapyFilter.size === 0) return effectiveData;
    return {
      ...effectiveData,
      therapies: effectiveData.therapies.filter(
        (t) => t.patientId !== patientId || therapyFilter.has(t.id),
      ),
    };
  }, [effectiveData, therapyFilter, patientId]);

  // Reset del filtro terapie quando cambia paziente (le vecchie id non esistono più).
  useEffect(() => {
    setTherapyFilter(new Set());
  }, [patientId]);


  // Calendario del mese
  const days = useMemo(() => {
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0);
    const startPad = (monthStart.getDay() + 6) % 7;
    const total = startPad + monthEnd.getDate();
    const cells = Math.ceil(total / 7) * 7;
    return Array.from({ length: cells }, (_, i) => {
      const d = new Date(monthStart);
      d.setDate(1 + i - startPad);
      return d;
    });
  }, [now.getMonth(), now.getFullYear()]);

  // Statistiche per il periodo (dati reali da data.events + programma terapie)
  const stats = useMemo(() => {
    if (!patientId) {
      return {
        scheduled: 0,
        taken: 0,
        late: 0,
        skipped: 0,
        avgDelay: 0,
        adherence: 0,
        bars: [] as { date: Date; pct: number; count: number }[],
        perTherapy: [] as (PerTherapyEntry & {
          therapyId: string;
          adherence: number;
        })[],
      };
    }
    let scheduled = 0;
    let taken = 0;
    let late = 0;
    let skipped = 0;
    const delays: number[] = [];
    const bars: { date: Date; pct: number; count: number }[] = [];
    const perTherapy = new Map<string, PerTherapyEntry>();

    for (let i = period - 1; i >= 0; i--) {
      const d = new Date(now);
      d.setDate(d.getDate() - i);
      const doses = getDosesForPatientOnDate(filteredData, patientId, d, now).filter(
        (dose) => doseMatchesStatus(dose, statusFilter),
      );

      let dayScheduled = 0;
      let dayTaken = 0;
      for (const dose of doses) {
        if (!isSettled(dose, now)) continue;
        scheduled++;
        dayScheduled++;
        const entry =
          perTherapy.get(dose.therapy.id) ??
          {
            name: dose.therapy.name,
            scheduled: 0,
            taken: 0,
            late: 0,
            skipped: 0,
          };
        entry.scheduled++;
        if (dose.status === "taken") {
          taken++;
          dayTaken++;
          entry.taken++;
          const delay = doseDelayMinutes(dose);
          if (delay !== null && delay >= 0) delays.push(delay);
          // Anche se ormai confermata, se è stata presa oltre il timeout va
          // comunque contata come dose "in ritardo" nello storico.
          if (wasTakenLate(dose)) {
            late++;
            entry.late++;
          }
        } else if (dose.status === "late") {
          late++;
          entry.late++;
        } else if (dose.status === "skipped") {
          skipped++;
          entry.skipped++;
        }
        perTherapy.set(dose.therapy.id, entry);
      }
      bars.push({
        date: d,
        pct: dayScheduled === 0 ? 0 : Math.round((dayTaken / dayScheduled) * 100),
        count: dayScheduled,
      });
    }

    const avgDelay =
      delays.length === 0
        ? 0
        : Math.round(delays.reduce((a, b) => a + b, 0) / delays.length);
    const adherence = scheduled === 0 ? 0 : Math.round((taken / scheduled) * 100);

    const perTherapyList = Array.from(perTherapy.entries())
      .map(([therapyId, v]) => ({
        therapyId,
        ...v,
        adherence: v.scheduled === 0 ? 0 : Math.round((v.taken / v.scheduled) * 100),
      }))
      .sort((a, b) => b.scheduled - a.scheduled);

    return {
      scheduled,
      taken,
      late,
      skipped,
      avgDelay,
      adherence,
      bars,
      perTherapy: perTherapyList,
    };
  }, [filteredData, patientId, period, statusFilter]);

  const ownPatients = patients.filter((p) => p.ownerUserId === user?.id && !p.suspendedAt);
  const downloadGroup = async () => {
    setGroupBusy(true);
    try {
      const rows = await Promise.all(ownPatients.map((p) => fetchEventsForPatientRange(p.id, period)));
      downloadGroupHistoryReportPdf({ ...data, events: rows.flat() }, ownPatients, period);
      toast.success("PDF di tutti i pazienti scaricato");
    } catch (error) {
      logger.error("[storico-report] PDF di gruppo non creato", error);
      toast.error("PDF non creato", { description: "Controlla la connessione e riprova." });
    } finally {
      setGroupBusy(false);
    }
  };

  const summary = (d: Date) => {
    if (!patientId) return null;
    if (d > now) return null;
    const doses = getDosesForPatientOnDate(filteredData, patientId, d, now).filter(
      (dose) => doseMatchesStatus(dose, statusFilter),
    );
    const past = doses.filter((x) => isSettled(x, now));
    if (past.length === 0) return null;
    const missed = past.some((x) => x.status === "skipped" || x.status === "missed");
    const someLate = past.some((x) => x.status === "late" || wasTakenLate(x));
    const allTaken = past.every((x) => x.status === "taken") && !someLate;
    return { total: past.length, allTaken, someLate, missed };
  };

  const dayDoses =
    selected && patientId
      ? getDosesForPatientOnDate(filteredData, patientId, selected, now).filter(
          (dose) => doseMatchesStatus(dose, statusFilter),
        )
      : [];


  return (
    <RoleShell
      title="Storico & Report"
      subtitle="Assunzioni reali, aderenza e statistiche"
    >
      {/* Selettori */}
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
        <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:overflow-visible sm:px-0 sm:pb-0">
          {patients.length > 1 && patients.map((p) => (
            <button
              key={p.id}
              onClick={() => setPatientId(p.id)}
              className={cn(
                "whitespace-nowrap rounded-full border px-4 py-2 text-sm font-semibold transition shrink-0",
                patientId === p.id
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border bg-card hover:bg-secondary",
              )}
            >
              {p.name}
            </button>
          ))}
        </div>
        
        {/* Griglia fissa a 3 colonne su mobile per evitare overflow di testo o pillole */}
        <div className="flex items-center gap-2 sm:ml-auto">
          <div className="grid grid-cols-3 gap-1 w-full rounded-full border border-border bg-card p-1 sm:w-auto sm:flex">
            {[7, 30, 90].map((p) => {
              const isLocked = isFree && p > 7;
              return (
                <button
                  key={p}
                  onClick={() => {
                    if (isLocked) {
                      setUpgradeModalOpen(true);
                      return;
                    }
                    setPeriod(p as PeriodDays);
                  }}
                  className={cn(
                    "rounded-full py-1.5 px-2 text-[11px] font-bold uppercase tracking-wider transition text-center whitespace-nowrap sm:px-3 flex items-center justify-center gap-1",
                    period === p
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <span>{p} giorni</span>
                  {isLocked && <Lock className="size-3 opacity-70" />}
                </button>
              );
            })}
          </div>
          {loadingExtra && (
            <span className="hidden sm:inline text-[10px] text-muted-foreground whitespace-nowrap">
              Carico storico…
            </span>
          )}
        </div>

        <Button
          variant="outline"
          size="sm"
          className="w-full sm:w-auto font-bold"
          disabled={!patientId || loadingExtra || stats.scheduled === 0}
          onClick={() => {
            if (subscriptionPlan === "free") {
              setUpgradeModalOpen(true);
              return;
            }
            const p = patients.find((x) => x.id === patientId);
            if (!p) return;
            downloadHistoryReportPdf(filteredData, p, period, new Date(), statusFilter);
            toast.success(`Storico PDF ${period} giorni scaricato`, { description: p.name });
          }}
        >
          <FileDown className="mr-1.5 size-4" />
          Scarica PDF {period}gg
        </Button>
        {ownPlan === "max" && ownPatients.length > 1 && (
          <Button
            variant="outline"
            size="sm"
            className="w-full sm:w-auto font-bold"
            disabled={groupBusy}
            onClick={downloadGroup}
          >
            <FileDown className="mr-1.5 size-4" />
            {groupBusy ? "Preparo…" : "PDF di tutti i pazienti"}
          </Button>
        )}
      </div>

      {/* Filtri terapie e stati (applicati a schermata + PDF) */}
      {patientId && (
        <div className="mt-4 space-y-3">
          {patientTherapies.length > 0 && (
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <p className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
                  Filtra per terapia
                </p>
                {therapyFilter.size > 0 && (
                  <button
                    onClick={() => setTherapyFilter(new Set())}
                    className="text-[10px] font-semibold text-primary hover:underline"
                  >
                    Mostra tutte
                  </button>
                )}
              </div>
              <div className="-mx-4 flex flex-wrap gap-1.5 overflow-x-auto px-4 sm:mx-0 sm:overflow-visible sm:px-0">
                {patientTherapies.map((t) => {
                  const active = therapyFilter.has(t.id);
                  return (
                    <button
                      key={t.id}
                      onClick={() =>
                        setTherapyFilter((prev) => {
                          const next = new Set(prev);
                          if (next.has(t.id)) next.delete(t.id);
                          else next.add(t.id);
                          return next;
                        })
                      }
                      className={cn(
                        "shrink-0 whitespace-nowrap rounded-full border px-3 py-1 text-xs font-semibold transition",
                        active
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border bg-card text-muted-foreground hover:bg-secondary",
                      )}
                    >
                      {t.name}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <p className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
                Filtra per stato
              </p>
              {statusFilter.size > 0 && (
                <button
                  onClick={() => setStatusFilter(new Set())}
                  className="text-[10px] font-semibold text-primary hover:underline"
                >
                  Tutti gli stati
                </button>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {STATUS_FILTERS.map((s) => {
                const active = statusFilter.has(s.key);
                return (
                  <button
                    key={s.key}
                    onClick={() =>
                      setStatusFilter((prev) => {
                        const next = new Set(prev);
                        if (next.has(s.key)) next.delete(s.key);
                        else next.add(s.key);
                        return next;
                      })
                    }
                    className={cn(
                      "shrink-0 whitespace-nowrap rounded-full border px-3 py-1 text-xs font-semibold transition",
                      active
                        ? s.tone
                        : "border-border bg-card text-muted-foreground hover:bg-secondary",
                    )}
                  >
                    {s.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}




      {/* KPI - Risolto il collasso forzando grid-cols-2 nativo e gestendo i box spaiati */}
      <div className="mt-6 grid grid-cols-2 gap-2 sm:gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
        <Stat label={`Aderenza ${period}gg`} value={stats.scheduled === 0 ? "–" : `${stats.adherence}%`} tone="primary" className="col-span-2 sm:col-span-1" />
        <Stat label="Dosi programmate" value={String(stats.scheduled)} tone="muted" />
        <Stat label="Dosi in ritardo" value={String(stats.late)} tone="warning" />
        <Stat label="Dosi saltate" value={String(stats.skipped)} tone="accent" />
        <Stat label="Ritardo medio" value={`${stats.avgDelay} min`} tone="primary" className="col-span-2 sm:col-span-1 md:col-span-2 lg:col-span-1" />
      </div>

      {stats.scheduled === 0 && (
        <div className="mt-4 rounded-2xl border border-dashed border-border bg-surface-muted p-4 text-sm text-muted-foreground">
          Nessuna assunzione registrata per il periodo selezionato.
        </div>
      )}

      {/* Grafico */}
      <div className="mt-6 rounded-3xl border border-border/60 bg-card p-4 sm:p-6 shadow-card">
        <div className="flex items-baseline justify-between">
          <h3 className="text-base sm:text-lg font-black tracking-tight">
            Aderenza giornaliera
          </h3>
          <span className="text-xs text-muted-foreground">
            Ultimi {period} giorni
          </span>
        </div>
        <div className="mt-5 overflow-x-auto -mx-4 px-4 sm:mx-0 sm:px-0">
          <div className="flex h-32 min-w-[600px] items-end gap-[3px]">
            {stats.bars.map((b, i) => (
              <div
                key={i}
                className="group relative flex flex-1 flex-col items-center cursor-pointer"
                onMouseEnter={() => setHoveredBar(i)}
                onMouseLeave={() => setHoveredBar(null)}
                onClick={() =>
                  setHoveredBar((current) => (current === i ? null : i))
                }
              >
                {hoveredBar === i && b.count > 0 && (
                  <div className="absolute bottom-full z-10 mb-2 rounded-xl bg-card px-3 py-2 text-xs shadow-lg border border-border whitespace-nowrap left-1/2 -translate-x-1/2">
                    <p className="font-bold">
                      {b.pct}% aderenza
                    </p>
                    <p className="text-muted-foreground">
                      {b.count} dosi programmate
                    </p>
                    <p className="text-muted-foreground">
                      {b.date.toLocaleDateString("it-IT", {
                        day: "numeric",
                        month: "short",
                      })}
                    </p>
                  </div>
                )}

                <div className="flex h-28 w-full items-end">
                  <div
                    className={cn(
                      "w-full rounded-t transition-all",
                      b.count === 0
                        ? "bg-muted"
                        : b.pct >= 90
                          ? "bg-primary"
                          : b.pct >= 70
                            ? "bg-warning"
                            : "bg-accent",
                    )}
                    style={{
                      height: `${Math.max(
                        b.pct,
                        b.count === 0 ? 4 : 6,
                      )}%`,
                    }}
                  />
                </div>

                {period <= 30 && (
                  <span className="mt-1 text-[9px] text-muted-foreground">
                    {b.date.getDate()}
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Calendario + dettaglio giornaliero */}
      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="rounded-3xl border border-border/60 bg-card p-4 sm:p-6 shadow-card">
          <h3 className="text-base sm:text-lg font-black capitalize tracking-tight">
            {now.toLocaleDateString("it-IT", { month: "long", year: "numeric" })}
          </h3>
          <div className="mt-4 grid grid-cols-7 gap-1 text-center text-[10px] sm:text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
            {["Lun", "Mar", "Mer", "Gio", "Ven", "Sab", "Dom"].map((d, idx) => (
              <div key={idx} className="hidden sm:block">{d}</div>
            ))}
            {["L", "M", "M", "G", "V", "S", "D"].map((d, idx) => (
              <div key={idx} className="sm:hidden">{d}</div>
            ))}
          </div>
          <div className="mt-2 grid grid-cols-7 gap-1">
            {days.map((d, i) => {
              const inMonth = d.getMonth() === now.getMonth();
              const isToday = d.toDateString() === now.toDateString();
              const s = summary(d);
              // Stessa priorità ovunque: dimenticate > qualche ritardo > tutte prese.
              const tone = s
                ? s.missed
                  ? "bg-accent-soft text-accent ring-accent/30"
                  : s.someLate
                    ? "bg-warning/15 text-warning-foreground ring-warning/30"
                    : "bg-success/15 text-success ring-success/30"
                : "";
              const dotColor = s
                ? s.missed
                  ? "bg-accent"
                  : s.someLate
                    ? "bg-warning"
                    : "bg-success"
                : "";
              return (
                <button
                  key={i}
                  disabled={!inMonth}
                  onClick={() => setSelected(d)}
                  className={cn(
                    "aspect-square rounded-xl border border-transparent p-1 text-xs sm:text-sm transition min-h-[40px]",
                    inMonth ? "" : "opacity-30 pointer-events-none",
                    isToday && "border-primary font-black",
                    selected?.toDateString() === d.toDateString() && "ring-2 ring-primary bg-secondary/30",
                    tone && `ring-1 ${tone}`,
                  )}
                >
                  <div className="flex h-full flex-col items-center justify-between">
                    <span className="font-semibold">{d.getDate()}</span>
                    {s ? (
                      <span className={cn("size-1.5 sm:size-2 rounded-full", dotColor)} />
                    ) : (
                      <span className="h-2 w-2" />
                    )}
                  </div>
                </button>
              );
            })}
          </div>
          <Legend />
        </div>

        <aside className="rounded-3xl border border-border/60 bg-card p-4 sm:p-6 shadow-card">
          {!selected ? (
            <>
              <h3 className="text-base sm:text-lg font-black tracking-tight">Seleziona un giorno</h3>
              <p className="mt-2 text-sm text-muted-foreground">
                Clicca una data per vedere le assunzioni registrate.
              </p>
            </>
          ) : (
            <>
              <div className="flex items-center justify-between border-b border-border/40 pb-2">
                <h3 className="text-base sm:text-lg font-black capitalize tracking-tight">
                  {selected.toLocaleDateString("it-IT", {
                    weekday: "long",
                    day: "numeric",
                    month: "long",
                  })}
                </h3>
                <button 
                  onClick={() => setSelected(null)}
                  className="sm:hidden text-xs font-bold text-muted-foreground bg-secondary px-2 py-1 rounded-full"
                >
                  Chiudi
                </button>
              </div>
              <ul className="mt-4 space-y-2 max-h-[320px] overflow-y-auto pr-1">
                {dayDoses.length === 0 && (
                  <li className="text-sm text-muted-foreground">
                    Nessuna terapia programmata in questo giorno.
                  </li>
                )}
                {dayDoses.map((d) => {
                  const takenLate = wasTakenLate(d);
                  const delay = doseDelayMinutes(d);
                  return (
                  <li
                    key={d.id}
                    className="rounded-xl border border-border/50 p-3"
                  >
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="font-mono text-xs sm:text-sm font-bold text-primary">
                        {formatTime(d.scheduledAt)}
                      </span>
                      <span
                        className={cn(
                          "text-[9px] sm:text-[10px] font-bold uppercase tracking-widest rounded-full px-2 py-0.5",
                          takenLate ? "bg-accent-soft text-accent" : statusTone[d.status],
                        )}
                      >
                        {takenLate ? "In ritardo" : statusLabel[d.status]}
                      </span>
                    </div>
                    <p className="mt-1 truncate text-sm font-semibold">
                      {d.therapy.name}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {d.therapy.dosage} · {doseUnits(d.therapy.quantity)}
                    </p>
                    {d.event?.confirmedAt && (
                      <p
                        className={cn(
                          "mt-1 text-xs",
                          takenLate ? "text-accent" : "text-success",
                        )}
                      >
                        Confermata alle {formatTime(new Date(d.event.confirmedAt))}
                        {takenLate && delay !== null
                          ? ` (${Math.round(delay)} min di ritardo)`
                          : ""}
                      </p>
                    )}
                  </li>
                  );
                })}
              </ul>
            </>
          )}
        </aside>
      </div>

      {/* Breakdown per terapia */}
      {stats.perTherapy.length > 0 && (
        <div className="mt-6 rounded-3xl border border-border/60 bg-card p-4 sm:p-6 shadow-card">
          <h3 className="text-base sm:text-lg font-black tracking-tight">
            Dettaglio per terapia
          </h3>
          <p className="text-xs text-muted-foreground">
            Ultimi {period} giorni
          </p>
          <div className="mt-4 overflow-x-auto -mx-4 px-4 sm:mx-0 sm:px-0">
            <table className="w-[550px] text-sm md:w-full">
              <thead>
                <tr className="text-left text-[10px] sm:text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
                  <th className="pb-2">Terapia</th>
                  <th className="pb-2 text-right">Prese</th>
                  <th className="pb-2 text-right">Ritardo</th>
                  <th className="pb-2 text-right">Saltate</th>
                  <th className="pb-2 text-right">Aderenza</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {stats.perTherapy.map((t) => (
                  <tr key={t.therapyId}>
                    <td className="py-2.5 pr-3 font-semibold text-xs sm:text-sm max-w-[170px] truncate">{t.name}</td>
                    <td className="py-2.5 text-right font-mono text-success text-xs sm:text-sm">
                      {t.taken}
                    </td>
                    <td className="py-2.5 text-right font-mono text-warning-foreground text-xs sm:text-sm">
                      {t.late}
                    </td>
                    <td className="py-2.5 text-right font-mono text-accent text-xs sm:text-sm">
                      {t.skipped}
                    </td>
                    <td className="py-2.5 text-right font-mono font-bold text-primary text-xs sm:text-sm">
                      {t.adherence}%
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Andamento aderenza a lungo termine — dati permanenti, non soggetti
          alla cancellazione a 180gg del dettaglio giornaliero. */}
      {monthlyChartData.length > 0 && (
        <div className="mt-6 rounded-3xl border border-border/60 bg-card p-4 sm:p-6 shadow-card">
          <h3 className="text-base sm:text-lg font-black tracking-tight">
            Andamento aderenza nel tempo
          </h3>
          <p className="text-xs text-muted-foreground">
            Riepilogo mensile su tutta la storia disponibile — non si perde dopo 180 giorni.
          </p>
          <div className="mt-4 h-56 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={monthlyChartData} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} className="stroke-border/50" />
                <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                <YAxis domain={[0, 100]} tick={{ fontSize: 11 }} tickFormatter={(v) => `${v}%`} width={40} />
                <Tooltip formatter={(value: number) => [`${value}%`, "Aderenza"]} />
                <Bar dataKey="aderenza" radius={[6, 6, 0, 0]} className="fill-primary" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}
      {loadingMonthly && monthlyChartData.length === 0 && (
        <p className="mt-4 text-xs text-muted-foreground">Caricamento andamento storico…</p>
      )}

      <UpgradeModal
        open={upgradeModalOpen}
        onOpenChange={setUpgradeModalOpen}
        requiredPlan="pro"
        featureTitle="Esportazione PDF Riservata"
        featureDescription="La generazione ed esportazione di report PDF in formato medico per il medico curante o la famiglia è disponibile nei piani Pro e Max."
      />
    </RoleShell>
  );
}

function Stat({
  label,
  value,
  tone,
  className,
}: {
  label: string;
  value: string;
  tone: "primary" | "warning" | "accent" | "muted";
  className?: string;
}) {
  const styles = {
    primary: "text-primary",
    warning: "text-warning-foreground",
    accent: "text-accent",
    muted: "text-foreground",
  }[tone];
  return (
    <div className={cn("rounded-2xl border border-border/60 bg-card p-3.5 sm:p-5 shadow-card flex flex-col justify-between min-w-0", className)}>
      <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground truncate">
        {label}
      </p>
      <p className={cn("mt-1 text-xl sm:text-3xl font-black tracking-tight text-left", styles)}>
        {value}
      </p>
    </div>
  );
}

function Legend() {
  const items = [
    { label: "Tutte prese", color: "bg-success" },
    { label: "Qualche ritardo", color: "bg-warning" },
    { label: "Dimenticate", color: "bg-accent" },
  ];
  return (
    <div className="mt-4 flex flex-wrap gap-x-4 gap-y-2 text-[10px] sm:text-xs text-muted-foreground border-t border-border/40 pt-3">
      {items.map((i) => (
        <span key={i.label} className="flex items-center gap-2">
          <span className={cn("size-2 sm:size-2.5 rounded-full", i.color)} />
          {i.label}
        </span>
      ))}
    </div>
  );
}