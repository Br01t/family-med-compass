/** Consumo e autonomia delle scorte, secondo orari e ricorrenza della terapia. */
export type TherapyLike = {
  id: string;
  patientId: string;
  name: string;
  dosage: string;
  quantity: number;
  times: string[];
  recurrence:
    | { kind: "daily" }
    | { kind: "weekdays" }
    | { kind: "weekend" }
    | { kind: "every_x_days"; x: number }
    | { kind: "specific_days"; days: number[] };
  startDate: string;
  endDate?: string;
  pillsRemaining: number;
  pillsPerPack: number;
  lowStockThreshold: number;
  active: boolean;
  suspended: boolean;
};

function scheduledOnDate(t: TherapyLike, date: Date): boolean {
  // Difensivo: terapie con dati incompleti/legacy (start date mancante o non
  // valida, recurrence assente) non devono far crashare l'intera card delle
  // previsioni — vengono semplicemente considerate "non programmabili" quel giorno.
  if (!t.startDate) return false;
  const start = new Date(t.startDate + "T00:00:00");
  if (Number.isNaN(start.getTime())) return false;

  const day = new Date(date);
  day.setHours(0, 0, 0, 0);
  if (day < start) return false;
  if (t.endDate && day > new Date(t.endDate + "T23:59:59")) return false;

  if (!t.recurrence || !t.recurrence.kind) return false;

  const dow = day.getDay();
  switch (t.recurrence.kind) {
    case "daily":
      return true;
    case "weekdays":
      return dow >= 1 && dow <= 5;
    case "weekend":
      return dow === 0 || dow === 6;
    case "every_x_days": {
      const x = t.recurrence.x;
      if (!x || x <= 0) return false;
      const diff = Math.floor((day.getTime() - start.getTime()) / 86_400_000);
      return diff % x === 0;
    }
    case "specific_days":
      return Array.isArray(t.recurrence.days) && t.recurrence.days.includes(dow);
    default:
      return false;
  }
}

/** Compresse consumate in media al giorno, stimata sui prossimi 30 giorni di calendario. */
export function avgDailyConsumption(t: TherapyLike): number {
  const timesCount = Array.isArray(t.times) ? t.times.length : 0;
  const quantity = Number(t.quantity) || 0;
  const perDoseDay = quantity * Math.max(timesCount, 1);
  if (perDoseDay <= 0) return 0;
  let doseDays = 0;
  const today = new Date();
  for (let i = 0; i < 30; i++) {
    const d = new Date(today);
    d.setDate(d.getDate() + i);
    if (scheduledOnDate(t, d)) doseDays++;
  }
  return (doseDays * perDoseDay) / 30;
}

/** Giorni interi coperti dalla scorta; null se nei prossimi 30 giorni non sono previste dosi. */
export function stockDaysLeft(t: TherapyLike): number | null {
  const perDay = avgDailyConsumption(t);
  return perDay > 0 ? Math.floor(t.pillsRemaining / perDay) : null;
}

export const daysLeftLabel = (days: number | null) =>
  days === null ? "nessuna dose prevista" : days === 1 ? "circa 1 giorno" : `circa ${days} giorni`;

/** Livello in base ai giorni che restano, non alle confezioni comprate in passato. */
export function stockLevel(t: TherapyLike): { label: string; pct: number; tone: "bad" | "warn" | "ok" } {
  const days = stockDaysLeft(t);
  if (t.pillsRemaining <= 0) return { label: "Finita", pct: 0, tone: "bad" };
  const pct = days === null ? 100 : Math.min(100, Math.max(3, Math.round((days / 30) * 100)));
  if (t.pillsRemaining <= t.lowStockThreshold || (days !== null && days <= 3)) return { label: "Bassa", pct, tone: "bad" };
  if (days !== null && days <= 10) return { label: "Media", pct, tone: "warn" };
  return { label: "Buona", pct, tone: "ok" };
}
