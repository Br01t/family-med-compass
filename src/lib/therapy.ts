import type { DoseStatus, FamilyMedData, MedicationEvent, Recurrence, Therapy } from "./mock-data";

/** Attesa minima prima di segnare una dose come dimenticata (process_dose_schedule nel database). */
export const MIN_TIMEOUT_MINUTES = 30;

export type ScheduledDose = {
  id: string; // stable id (therapyId + iso)
  therapy: Therapy;
  scheduledAt: Date;
  event?: MedicationEvent;
  status: DoseStatus;
};

function scheduledOnDate(recurrence: Recurrence, date: Date, startIso: string): boolean {
  const start = new Date(startIso + "T00:00:00");
  if (date < start) return false;
  const dow = date.getDay();
  switch (recurrence.kind) {
    case "daily":
      return true;
    case "weekdays":
      return dow >= 1 && dow <= 5;
    case "weekend":
      return dow === 0 || dow === 6;
    case "every_x_days": {
      const diffDays = Math.floor((date.getTime() - start.getTime()) / (1000 * 60 * 60 * 24));
      return diffDays % recurrence.x === 0;
    }
    case "specific_days":
      return recurrence.days.includes(dow);
  }
}

function makeDoseId(therapyId: string, scheduledAt: Date) {
  return `${therapyId}@${scheduledAt.toISOString()}`;
}

function computeStatus(
  scheduledAt: Date,
  timeoutMinutes: number,
  reminderIntervals: number[],
  event: MedicationEvent | undefined,
  now: Date,
): DoseStatus {
  if (event?.status === "taken") return "taken";
  if (event?.status === "skipped") return "skipped";
  if (event?.status === "missed") return "missed";
  if (event?.status === "snoozed") return "snoozed";
  const minutesFromScheduled = (now.getTime() - scheduledAt.getTime()) / 60000;
  if (minutesFromScheduled < 0) {
    const minutesUntilScheduled = Math.abs(minutesFromScheduled);
    const reminderBefore = Math.abs(reminderIntervals?.[0] ?? 10);
    return minutesUntilScheduled <= reminderBefore ? "reminder" : "scheduled";
  }
  // Superato il tempo massimo la dose è "dimenticata" (stesso minimo di 30 minuti del server).
  if (minutesFromScheduled >= Math.max(MIN_TIMEOUT_MINUTES, timeoutMinutes)) return "missed";
  return "due";
}

function buildEventMap(events: MedicationEvent[]): Map<string, MedicationEvent> {
  const map = new Map<string, MedicationEvent>();
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (!e.therapyId || !e.scheduledAt) continue;
    const ms = Math.round(new Date(e.scheduledAt).getTime() / 60_000) * 60_000;
    map.set(`${e.therapyId}@${ms}`, e);
  }
  return map;
}

/**
 * Dosi di un giorno. Per il passato contano solo quelle davvero registrate dal server: il piano di
 * OGGI non dice cosa era previsto ieri. Altrimenti cambiare un orario, sospendere una terapia o
 * crearla nel pomeriggio faceva comparire dosi "dimenticate" mai esistite e crollare l'aderenza.
 */
export function getDosesForPatientOnDate(
  data: FamilyMedData,
  patientId: string,
  date: Date,
  now: Date = new Date(),
  prebuiltEventMap?: Map<string, MedicationEvent>,
): ScheduledDose[] {
  const dayStart = new Date(date);
  dayStart.setHours(0, 0, 0, 0);
  const dayEnd = new Date(dayStart);
  dayEnd.setDate(dayEnd.getDate() + 1);

  const eventMap = prebuiltEventMap ?? buildEventMap(data.events);
  const doses = new Map<string, ScheduledDose>();
  const add = (therapy: Therapy, scheduledAt: Date, event?: MedicationEvent) => {
    const id = makeDoseId(therapy.id, scheduledAt);
    const status = computeStatus(scheduledAt, therapy.timeoutMinutes, therapy.reminderIntervals, event, now);
    doses.set(id, { id, therapy, scheduledAt, event, status });
  };

  for (const therapy of data.therapies) {
    if (therapy.patientId !== patientId || !therapy.active || therapy.suspended) continue;
    if (!scheduledOnDate(therapy.recurrence, dayStart, therapy.startDate)) continue;
    if (therapy.endDate && new Date(therapy.endDate + "T23:59:59") < dayStart) continue;
    for (const time of therapy.times) {
      const [h, m] = time.split(":").map(Number);
      const scheduledAt = new Date(dayStart);
      scheduledAt.setHours(h, m, 0, 0);
      const event = eventMap.get(`${therapy.id}@${scheduledAt.getTime()}`);
      // cinque minuti di margine: il tempo che il server registri la dose
      if (!event && scheduledAt.getTime() < now.getTime() - 5 * 60_000) continue;
      add(therapy, scheduledAt, event);
    }
  }

  // Dosi passate registrate con un piano diverso da quello attuale.
  for (const event of eventMap.values()) {
    if (event.patientId !== patientId) continue;
    const at = Math.round(new Date(event.scheduledAt).getTime() / 60_000) * 60_000;
    if (at < dayStart.getTime() || at >= dayEnd.getTime() || at > now.getTime()) continue;
    const therapy = data.therapies.find((t) => t.id === event.therapyId);
    if (!therapy || doses.has(makeDoseId(therapy.id, new Date(at)))) continue;
    // aperta su una terapia ferma: non è una dose da prendere né da contare
    if (event.status === "scheduled" && (!therapy.active || therapy.suspended)) continue;
    add(therapy, new Date(at), event);
  }
  return Array.from(doses.values()).sort((a, b) => a.scheduledAt.getTime() - b.scheduledAt.getTime());
}

/** Conta nell'aderenza: né futura né ancora in tempo per essere confermata. */
export function isSettled(dose: ScheduledDose, now: Date): boolean {
  return dose.scheduledAt <= now && dose.status !== "due" && dose.status !== "snoozed";
}

/** Dosi il cui orario è arrivato e che nessuno ha ancora confermato, di tutti i pazienti indicati. */
export function getOpenDoses(data: FamilyMedData, patientIds: string[], now: Date = new Date()): ScheduledDose[] {
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1); // una dose delle 23:30 è ancora aperta dopo mezzanotte
  const eventMap = buildEventMap(data.events);
  return patientIds
    .flatMap((id) => [yesterday, now].flatMap((d) => getDosesForPatientOnDate(data, id, d, now, eventMap)))
    .filter((d) => (d.status === "due" || d.status === "snoozed") && d.scheduledAt <= now)
    .sort((a, b) => a.scheduledAt.getTime() - b.scheduledAt.getTime());
}

// Ritardo (in minuti) tra orario programmato e conferma, se la dose è stata
// confermata. Restituisce null se la dose non ha ancora un evento con
// confirmedAt (es. non ancora presa).
export function doseDelayMinutes(dose: ScheduledDose): number | null {
  if (!dose.event?.confirmedAt) return null;
  return (new Date(dose.event.confirmedAt).getTime() - dose.scheduledAt.getTime()) / 60000;
}

// Una dose "taken" perde lo stato "late" appena viene confermata (vedi
// computeStatus, che ritorna "taken" prima di valutare il timeout). Questa
// funzione recupera l'informazione dal confronto tra confirmedAt e
// scheduledAt + timeoutMinutes, così il ritardo resta visibile nello storico
// anche dopo la conferma.
export function wasTakenLate(dose: ScheduledDose): boolean {
  if (dose.status !== "taken") return false;
  const delay = doseDelayMinutes(dose);
  if (delay === null) return false;
  return delay >= Math.max(MIN_TIMEOUT_MINUTES, dose.therapy.timeoutMinutes);
}

/** null = nel periodo non c'era nessuna dose da prendere. */
export function getAdherenceForPatient(data: FamilyMedData, patientId: string, days = 7): number | null {
  const now = new Date();
  const eventMap = buildEventMap(data.events);
  let total = 0;
  let taken = 0;
  for (let i = 0; i < days; i++) {
    const d = new Date(now);
    d.setDate(d.getDate() - i);
    const doses = getDosesForPatientOnDate(data, patientId, d, now, eventMap);
    for (let j = 0; j < doses.length; j++) {
      const dose = doses[j];
      if (!isSettled(dose, now)) continue;
      total++;
      if (dose.status === "taken") taken++;
    }
  }
  if (total === 0) return null;
  return Math.round((taken / total) * 100);
}

/** "82 anni", oppure niente se l'anno di nascita non è stato inserito. */
export const ageLabel = (birthYear?: number | null) =>
  birthYear ? `${new Date().getFullYear() - birthYear} anni` : "";

export function getNextDose(data: FamilyMedData, patientId: string): ScheduledDose | undefined {
  const now = new Date();
  // Look at today + tomorrow
  for (let i = 0; i < 2; i++) {
    const d = new Date(now);
    d.setDate(d.getDate() + i);
    const doses = getDosesForPatientOnDate(data, patientId, d, now);
    const upcoming = doses.find(
      (dose) =>
        (dose.status === "scheduled" || dose.status === "due" || dose.status === "reminder") &&
        dose.scheduledAt >= now,
    );
    if (upcoming) return upcoming;
  }
  return undefined;
}

export const statusLabel: Record<DoseStatus, string> = {
  scheduled: "Programmata",
  due: "Da prendere",
  reminder: "Reminder inviato",
  late: "In ritardo",
  snoozed: "Rimandata",
  missed: "Dimenticata",
  taken: "Confermata",
  skipped: "Saltata",
};

export const statusTone: Record<DoseStatus, string> = {
  scheduled: "bg-secondary text-muted-foreground",
  due: "bg-primary-soft text-primary",
  reminder: "bg-warning/15 text-warning-foreground",
  late: "bg-accent-soft text-accent",
  snoozed: "bg-warning/15 text-warning-foreground",
  missed: "bg-destructive/10 text-destructive",
  taken: "bg-success/15 text-success",
  skipped: "bg-destructive/10 text-destructive",
};

export const statusDot: Record<DoseStatus, string> = {
  scheduled: "bg-muted-foreground/40",
  due: "bg-primary",
  reminder: "bg-warning",
  late: "bg-accent",
  snoozed: "bg-warning",
  missed: "bg-destructive",
  taken: "bg-success",
  skipped: "bg-destructive",
};

/** "unità" va bene per compresse, gocce, fiale: la forma del farmaco non la conosciamo. */
export const doseUnits = (quantity: number) => `${formatUnits(quantity)} unità`;
/** 0.5 -> "0,5" */
export function formatUnits(n: number): string {
  return n.toLocaleString("it-IT", { maximumFractionDigits: 2 });
}

export function recurrenceLabel(r: Recurrence): string {
  switch (r.kind) {
    case "daily":
      return "Ogni giorno";
    case "weekdays":
      return "Lun–Ven";
    case "weekend":
      return "Sabato e domenica";
    case "every_x_days":
      return `Ogni ${r.x} giorni`;
    case "specific_days": {
      const names = ["Dom", "Lun", "Mar", "Mer", "Gio", "Ven", "Sab"];
      return r.days.map((d) => names[d]).join(", ");
    }
  }
}

// Tag usato dal caregiver per marcare una dose "missed"/"skipped" come
// gestita (es. dopo aver chiamato il paziente) senza cambiarne lo stato né
// toccare le scorte. Condiviso tra la pagina "Dose da confermare" e i
// contatori di alert (dashboard caregiver) così restano sempre allineati:
// un evento "gestito" non deve più contare come alert attivo.
export const CAREGIVER_ACK_TAG = "caregiver_ack";

export function isDoseAcknowledged(e: MedicationEvent): boolean {
  return typeof e.note === "string" && e.note.includes(CAREGIVER_ACK_TAG);
}

export function formatTime(d: Date) {
  return d.toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" });
}

export function formatDateLong(d: Date) {
  return d.toLocaleDateString("it-IT", {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
}

/**
 * Nome di chi ha compiuto un'azione (conferma dose, ecc.), a partire
 * dall'id salvato in `confirmedBy` — che può essere un caregiver
 * (`caregivers.id`, coincide con lo user id di auth) o il paziente stesso
 * (conferma da /paziente, `confirmedBy` = `patients.id`). Alla base del
 * concetto "chi ha fatto cosa": senza un nome leggibile la fiducia che la
 * famiglia ripone nell'app cala.
 */
export function actorName(data: FamilyMedData, id?: string | null): string | null {
  if (!id) return null;
  const caregiver = data.caregivers.find((c) => c.id === id);
  if (caregiver) return caregiver.name.split(" ")[0]; // primo nome: più naturale, meno "gestionale"
  const patient = data.patients.find((p) => p.id === id);
  if (patient) return `${patient.name.split(" ")[0]} (paziente)`;
  return null;
}

/** "oggi" / "ieri" / "12 set" — per etichette compatte in liste di attività. */
export function formatRelativeDay(d: Date, now: Date): string {
  const startOfDay = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diffDays = Math.round((startOfDay(now) - startOfDay(d)) / 86_400_000);
  if (diffDays === 0) return "oggi";
  if (diffDays === 1) return "ieri";
  return d.toLocaleDateString("it-IT", { day: "numeric", month: "short" });
}