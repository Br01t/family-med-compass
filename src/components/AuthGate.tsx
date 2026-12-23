import { useEffect } from "react";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useFamilyMedAuth } from "@/lib/store";
import { rememberInvite } from "@/lib/pending-invite";

const SHARED = ["/parametri", "/diario", "/notifiche", "/impostazioni", "/guida", "/abbonamento", "/storico-report"];
const PATIENT_ONLY = ["/paziente", "/le-mie-terapie"];
const CAREGIVER_ONLY = [
  "/caregiver", "/pazienti", "/terapie", "/dose-da-confermare", "/scorte", "/eccezioni",
];
const matches = (path: string, list: string[]) => list.some((p) => path === p || path.startsWith(`${p}/`));

/**
 * Porta al login chi non è connesso e tiene il paziente nelle sue pagine. È solo comodità:
 * chi può leggere o scrivere cosa lo decide il database.
 */
export function AuthGate() {
  const { user, userProfile, loadingAuth } = useFamilyMedAuth();
  const navigate = useNavigate();
  const path = useRouterState({ select: (r) => r.location.pathname });

  useEffect(() => {
    const invite = new URLSearchParams(window.location.search).get("invite");
    if (invite) rememberInvite(invite);
    if (loadingAuth) return;
    if (!user) {
      if (matches(path, [...SHARED.filter((p) => p !== "/guida"), ...PATIENT_ONLY, ...CAREGIVER_ONLY])) {
        void navigate({ to: "/login", replace: true });
      }
    } else if (userProfile?.role === "paziente" && matches(path, CAREGIVER_ONLY)) {
      void navigate({ to: "/paziente", replace: true });
    }
  }, [user, userProfile, loadingAuth, path, navigate]);

  return null;
}
