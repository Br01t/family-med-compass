import { useCallback, useEffect, useState } from "react";
import { Copy, Loader2, Trash2, Users } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  createFamilyInvite,
  fetchFamilyGroupData,
  invalidateCaregiverCaches,
  promoteCaregiverToPrimary,
  removeCaregiverFromPatient,
  revokeFamilyInvite,
  type FamilyInvite,
  type PatientCaregiver,
} from "@/lib/supabase-service";
import { useFamilyMed } from "@/lib/store";
import type { Patient } from "@/lib/mock-data";
import { cn, errorText } from "@/lib/utils";

function formatExpiry(iso: string): string {
  const d = new Date(iso);
  const diffMs = d.getTime() - Date.now();
  if (diffMs <= 0) return "scaduto";
  const mins = Math.round(diffMs / 60000);
  if (mins < 60) return `scade fra ${mins} min`;
  const hrs = Math.round(mins / 60);
  if (hrs < 48) return `scade fra ${hrs} h`;
  return `scade il ${d.toLocaleDateString("it-IT")}`;
}

/** Il gruppo familiare visto dal paziente: chi lo segue, chi gestisce le terapie, i codici invito. */
export function FamilyInviteCard({ patient }: { patient: Patient }) {
  const { data, refreshPatients } = useFamilyMed();
  const [members, setMembers] = useState<PatientCaregiver[]>([]);
  const [invites, setInvites] = useState<FamilyInvite[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const primary = members.find((m) => m.isPrimary);
  const hasTherapies = data.therapies.some((t) => t.patientId === patient.id);
  const [choice, setChoice] = useState<boolean | null>(null);
  // Chi ha già inserito le sue terapie di solito vuole continuare a gestirle.
  const inviteAsPrimary = choice ?? !hasTherapies;

  const refresh = useCallback(async () => {
    invalidateCaregiverCaches(patient.id);
    const group = await fetchFamilyGroupData(patient.id, patient.primaryCaregiverId ?? null);
    setMembers(group.members);
    setInvites(group.invites);
    setLoading(false);
  }, [patient.id, patient.primaryCaregiverId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function run(action: () => Promise<unknown>, done: string, failed: string) {
    setBusy(true);
    try {
      await action();
      toast.success(done);
      await refreshPatients();
      await refresh();
    } catch (e) {
      toast.error(failed, { description: errorText(e, "Riprova.") });
    } finally {
      setBusy(false);
    }
  }

  const active = invites.filter((i) => i.uses < i.maxUses && new Date(i.expiresAt) > new Date());

  return (
    <section className="rounded-3xl border border-border/60 bg-card p-4 shadow-card sm:p-6">
      <div className="flex items-center gap-3">
        <div className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary-soft text-primary">
          <Users className="size-5" />
        </div>
        <div>
          <h2 className="text-lg font-black tracking-tight">Chi mi segue</h2>
          <p className="text-sm text-muted-foreground">
            {loading
              ? "Caricamento…"
              : primary
                ? `Le tue terapie le gestisce ${primary.name}.`
                : "Le tue terapie le gestisci tu."}
          </p>
        </div>
      </div>

      {members.length > 0 && (
        <ul className="mt-4 divide-y divide-border/60 overflow-hidden rounded-2xl border border-border/60">
          {members.map((m) => (
            <li key={m.id} className="p-3">
              <p className="font-bold">{m.name}</p>
              <p className="text-xs text-muted-foreground">
                {m.isPrimary
                  ? "Gestisce terapie e scorte"
                  : "Vede tutto, riceve gli avvisi e può confermare le dosi"}
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    if (m.isPrimary) {
                      if (!confirm(`Vuoi gestire tu le tue terapie? ${m.name} continuerà a seguirti.`)) return;
                      void run(
                        () => promoteCaregiverToPrimary(patient.id, null),
                        "Ora le terapie le gestisci tu",
                        "Modifica non riuscita",
                      );
                    } else {
                      if (
                        !confirm(
                          `Vuoi che sia ${m.name} a gestire le tue terapie? Tu continuerai a vederle e a confermare le dosi, ma non potrai modificarle.`,
                        )
                      )
                        return;
                      void run(
                        () => promoteCaregiverToPrimary(patient.id, m.id),
                        `Ora le terapie le gestisce ${m.name}`,
                        "Modifica non riuscita",
                      );
                    }
                  }}
                >
                  {m.isPrimary ? "Gestisco io" : "Fai gestire a lei/lui"}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-destructive hover:text-destructive"
                  disabled={busy}
                  onClick={() => {
                    if (!confirm(`Togliere l'accesso a ${m.name}? Non vedrà più i tuoi dati e non riceverà avvisi.`)) return;
                    void run(
                      () => removeCaregiverFromPatient(patient.id, m.id),
                      `${m.name} non ha più accesso`,
                      "Rimozione non riuscita",
                    );
                  }}
                >
                  Togli accesso
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <h3 className="mt-6 font-bold">Invita una persona</h3>
      <p className="text-sm text-muted-foreground">
        Genera un codice e dallo a chi vuole seguirti. Vale 24 ore e si usa una volta sola.
      </p>
      {!loading && !primary && (
        <fieldset className="mt-3 space-y-2">
          <legend className="text-sm font-semibold">Dopo, chi gestirà le terapie?</legend>
          {[
            { value: false, label: "Continuo io", hint: "Chi invito vede e riceve gli avvisi" },
            { value: true, label: "La persona che invito", hint: "Io confermo le dosi, ma non modifico le terapie" },
          ].map((o) => (
            <label
              key={o.label}
              className={cn(
                "flex cursor-pointer items-start gap-3 rounded-2xl border p-3",
                inviteAsPrimary === o.value ? "border-primary bg-primary-soft/40" : "border-border/60",
              )}
            >
              <input
                type="radio"
                name="invite-role"
                className="mt-1 accent-primary"
                checked={inviteAsPrimary === o.value}
                onChange={() => setChoice(o.value)}
              />
              <span>
                <span className="block text-sm font-bold">{o.label}</span>
                <span className="block text-xs text-muted-foreground">{o.hint}</span>
              </span>
            </label>
          ))}
        </fieldset>
      )}
      <Button
        className="mt-3 w-full"
        disabled={busy || loading}
        onClick={() =>
          run(
            () => createFamilyInvite(patient.id, 1440, 1, inviteAsPrimary),
            "Codice generato",
            "Impossibile generare il codice",
          )
        }
      >
        {busy && <Loader2 className="mr-2 size-4 animate-spin" />}
        Genera codice
      </Button>

      {active.length > 0 && (
        <ul className="mt-4 divide-y divide-border/60 overflow-hidden rounded-2xl border border-border/60">
          {active.map((inv) => (
            <li key={inv.id} className="flex items-center justify-between gap-3 p-3">
              <div className="min-w-0">
                <p className="font-mono text-lg font-black tracking-widest">{inv.code}</p>
                <p className="text-xs text-muted-foreground">{formatExpiry(inv.expiresAt)}</p>
              </div>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    navigator.clipboard.writeText(inv.code).then(
                      () => toast.success("Codice copiato"),
                      () => toast.error("Impossibile copiare"),
                    );
                  }}
                >
                  <Copy className="mr-1 size-4" /> Copia
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label="Revoca codice"
                  onClick={() => run(() => revokeFamilyInvite(inv.id), "Codice revocato", "Impossibile revocare")}
                >
                  <Trash2 className="size-4 text-destructive" />
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
