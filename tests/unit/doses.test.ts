import { describe, expect, it } from "vitest";
import type { FamilyMedData, MedicationEvent, Therapy } from "@/lib/mock-data";
import { getAdherenceForPatient, getDosesForPatientOnDate, getOpenDoses } from "@/lib/therapy";

const now = new Date(2026, 11, 23, 15, 0);
const at = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m);
const therapy = (over: Partial<Therapy> = {}): Therapy =>
  ({
    id: "t", patientId: "p", name: "Ramipril", dosage: "5 mg", quantity: 1, times: ["08:00", "20:00"],
    recurrence: { kind: "daily" }, startDate: "2026-12-01", timeoutMinutes: 60, reminderIntervals: [10],
    active: true, suspended: false, ...over,
  }) as Therapy;
const event = (d: Date, status: string): MedicationEvent =>
  ({ id: `e_${+d}`, therapyId: "t", patientId: "p", scheduledAt: d.toISOString(), status, timeline: [] }) as unknown as MedicationEvent;
const data = (t: Therapy, events: MedicationEvent[]) => ({ therapies: [t], events }) as unknown as FamilyMedData;
const list = (d: FamilyMedData, day: Date) => getDosesForPatientOnDate(d, "p", day, now).map((x) => [x.scheduledAt.getHours(), x.status]);

describe("Dosi del giorno", () => {
  it("terapia creata nel pomeriggio: la dose delle 8 non è 'dimenticata'", () => {
    expect(list(data(therapy({ startDate: "2026-12-23" }), []), now)).toEqual([[20, "scheduled"]]);
  });
  it("cambiare orario non riscrive il passato", () => {
    const d = data(therapy({ times: ["09:00", "20:00"] }), [event(at(22, 8), "taken"), event(at(22, 20), "taken")]);
    expect(list(d, at(22, 12))).toEqual([[8, "taken"], [20, "taken"]]);
  });
  it("sospendere non cancella ciò che è stato preso, e non aggiunge dosi", () => {
    const d = data(therapy({ suspended: true }), [event(at(23, 8), "taken"), event(at(23, 14), "scheduled")]);
    expect(list(d, now)).toEqual([[8, "taken"]]);
  });
  it("dose non confermata oltre il tempo massimo", () => {
    expect(list(data(therapy(), [event(at(23, 8), "scheduled")]), now)).toEqual([[8, "missed"], [20, "scheduled"]]);
  });
  it("aperte adesso: anche quella di ieri sera dopo mezzanotte", () => {
    const midnight = at(23, 0, 10);
    const d = data(therapy({ times: ["23:30"] }), [event(at(22, 23, 30), "scheduled")]);
    expect(getOpenDoses(d, ["p"], midnight)).toHaveLength(1);
    expect(getOpenDoses(d, ["p"], now)).toHaveLength(0);
  });
  it("senza dosi registrate non c'è una percentuale", () => {
    expect(getAdherenceForPatient(data(therapy(), []), "p")).toBeNull();
  });
});
