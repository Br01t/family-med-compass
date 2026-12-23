import type { ReactNode } from "react";
import { AppShell } from "@/components/AppShell";
import { PatientShell } from "@/components/PatientShell";
import { useFamilyMedAuth } from "@/lib/store";

/** Pagine comuni ai due ruoli: il paziente resta nel suo menu, senza le voci da caregiver. */
export function RoleShell(props: { title: string; subtitle?: string; children: ReactNode }) {
  const { userProfile } = useFamilyMedAuth();
  return userProfile?.role === "paziente" ? <PatientShell wide {...props} /> : <AppShell {...props} />;
}
