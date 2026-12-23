import { toast } from "sonner";
import { AddTherapyDialog } from "@/components/AddTherapyDialog";
import { Button } from "@/components/ui/button";
import { useFamilyMed } from "@/lib/store";
import type { Therapy } from "@/lib/mock-data";
import { errorText } from "@/lib/utils";

/** Il messaggio di successo arriva solo dopo che il database ha accettato. */
export async function saveWithToast(action: () => Promise<unknown>, done: string, name: string) {
  try {
    await action();
    toast.success(done, { description: name });
  } catch (error) {
    toast.error("Modifica non riuscita", {
      description: errorText(error, "Controlla la connessione e riprova."),
    });
  }
}

/** Modifica, interrompi ed elimina: per chi gestisce la terapia (principale o paziente da solo). */
export function TherapyActions({ therapy: t }: { therapy: Therapy }) {
  const { updateTherapy, deleteTherapy } = useFamilyMed();
  return (
    <>
      <AddTherapyDialog
        editTherapy={t}
        trigger={
          <Button variant="outline" size="sm" className="w-full sm:w-auto sm:flex-1">
            Modifica
          </Button>
        }
      />
      <Button
        variant="outline"
        size="sm"
        className="w-full sm:w-auto"
        onClick={() =>
          saveWithToast(
            () => updateTherapy(t.id, { active: !t.active, suspended: false }),
            t.active ? "Terapia interrotta: lo storico resta" : "Terapia riattivata",
            t.name,
          )
        }
      >
        {t.active ? "Interrompi" : "Riattiva"}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        className="w-full text-destructive hover:bg-destructive/10 hover:text-destructive sm:w-auto"
        onClick={() => {
          if (
            confirm(
              `Eliminare "${t.name}" con tutto il suo storico? Se vuoi solo smettere di usarla, scegli "Interrompi".`,
            )
          ) {
            void saveWithToast(() => deleteTherapy(t.id), "Terapia eliminata", t.name);
          }
        }}
      >
        Elimina
      </Button>
    </>
  );
}
