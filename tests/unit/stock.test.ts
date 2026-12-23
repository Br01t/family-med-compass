import { expect, it } from "vitest";
import { daysLeftLabel, stockDaysLeft, stockLevel, type TherapyLike } from "@/lib/stock";

const base: TherapyLike = {
  id: "t", patientId: "p", name: "Ramipril", dosage: "5 mg", quantity: 1, times: ["08:00"],
  recurrence: { kind: "daily" }, startDate: "2020-01-01", pillsRemaining: 30, pillsPerPack: 30,
  lowStockThreshold: 5, active: true, suspended: false,
};

it("autonomia: conta orari, mezze dosi e giorni di cura", () => {
  expect(stockDaysLeft(base)).toBe(30);
  expect(stockDaysLeft({ ...base, times: ["08:00", "20:00"] })).toBe(15);
  expect(stockDaysLeft({ ...base, quantity: 0.5 })).toBe(60);
  expect(stockDaysLeft({ ...base, recurrence: { kind: "every_x_days", x: 2 } })).toBe(60);
  expect(daysLeftLabel(stockDaysLeft({ ...base, endDate: "2021-01-01" }))).toBe("nessuna dose prevista");
});

it("livello: dipende dai giorni rimasti, non dalle confezioni comprate in passato", () => {
  expect(stockLevel(base).label).toBe("Buona");
  expect(stockLevel({ ...base, pillsRemaining: 8 }).label).toBe("Media");
  expect(stockLevel({ ...base, pillsRemaining: 5 }).label).toBe("Bassa");
  expect(stockLevel({ ...base, pillsRemaining: 0 }).label).toBe("Finita");
});
