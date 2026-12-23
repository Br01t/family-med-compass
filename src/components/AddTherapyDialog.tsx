import { errorText } from "@/lib/utils";
import { useEffect, useRef, useState } from "react";
import { useForm, useFieldArray } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Camera, Plus, Trash2, PillIcon, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { fileToCompressedDataUrl } from "@/lib/image-utils";
import { ensureTherapyPhotoUrl, deleteTherapyPhotoObject } from "@/lib/supabase-service";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useFamilyMed, usePatientPlan } from "@/lib/store";
import type { Therapy } from "@/lib/mock-data";
import { ScrollArea } from "@/components/ui/scroll-area";
import { MIN_TIMEOUT_MINUTES } from "@/lib/therapy";
import { getPlanLimits } from "@/lib/subscription";
import { UpgradeModal } from "@/components/UpgradeModal";
import { TherapyPhotoImg } from "@/components/TherapyPhotoImg";
import { logger } from "@/lib/logger";

const CATEGORIES = [
  "Cardiologia",
  "Diabete",
  "Gastro",
  "Integratori",
  "Tiroide",
  "Neurologia",
  "Reumatologia",
  "Altro",
];

const RECURRENCE_OPTIONS = [
  { value: "daily", label: "Ogni giorno" },
  { value: "weekdays", label: "Giorni feriali (lun-ven)" },
  { value: "weekend", label: "Fine settimana (sab-dom)" },
  { value: "specific_days", label: "Giorni scelti" },
  { value: "every_x_days", label: "Ogni X giorni" },
];

const WEEKDAYS = [
  { value: 1, label: "Lun" },
  { value: 2, label: "Mar" },
  { value: 3, label: "Mer" },
  { value: 4, label: "Gio" },
  { value: 5, label: "Ven" },
  { value: 6, label: "Sab" },
  { value: 0, label: "Dom" },
];

const schema = z.object({
  patientId: z.string().min(1, "Seleziona un paziente"),
  name: z.string().min(2, "Nome farmaco obbligatorio"),
  dosage: z.string().min(1, "Inserisci il dosaggio (es. 100mg)"),
  quantity: z
    .number({ message: "Quantità obbligatoria" })
    .min(0.25, "Almeno un quarto di unità")
    .max(200)
    .refine((n) => Number.isInteger(n * 4), "Usa numeri interi, metà o quarti (0,5 oppure 0,25)"),
  category: z.string().min(1, "Seleziona una categoria"),
  times: z
    .array(z.object({ value: z.string().regex(/^\d{2}:\d{2}$/, "Formato HH:MM") }))
    .min(1, "Aggiungi almeno un orario"),
  recurrenceKind: z.enum(["daily", "weekdays", "weekend", "specific_days", "every_x_days"]),
  everyXDays: z.number().optional(),
  weekdays: z.array(z.number()),
  startDate: z.string().min(1, "Data inizio obbligatoria"),
  endDate: z.string().optional(),
  noEndDate: z.boolean().optional(),
  reminderBeforeMinutes: z.number().min(1).max(1440),
  timeoutMinutes: z.number().min(MIN_TIMEOUT_MINUTES, "Almeno 30 minuti").max(480),
  pillsPerPack: z.number().min(1),
  packs: z.number().min(1),
  pillsRemaining: z.number().min(0),
  lowStockThreshold: z.number().min(1),
  notes: z.string(),
})
  .refine((v) => v.recurrenceKind !== "specific_days" || v.weekdays.length > 0, {
    message: "Scegli almeno un giorno",
    path: ["weekdays"],
  })
  .refine((v) => v.noEndDate || !v.endDate || v.endDate >= v.startDate, {
    message: "La fine non può precedere l'inizio",
    path: ["endDate"],
  })
  .refine((v) => new Set(v.times.map((t) => t.value)).size === v.times.length, {
    message: "Orario ripetuto",
    path: ["times", 0, "value"],
  });

type FormValues = z.infer<typeof schema>;

interface AddTherapyDialogProps {
  trigger?: React.ReactNode;
  initialPatientId?: string;
  /** If provided, opens in edit mode pre-filled with this therapy */
  editTherapy?: Therapy;
  onClose?: () => void;
}

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

export function AddTherapyDialog({
  trigger,
  initialPatientId,
  editTherapy,
  onClose,
}: AddTherapyDialogProps) {
  const [open, setOpen] = useState(false);
  const [upgradeModalOpen, setUpgradeModalOpen] = useState(false);
  const [upgradeReason, setUpgradeReason] = useState<{ title: string; desc: string }>({
    title: "",
    desc: "",
  });
  const { data, addTherapy, updateTherapy, isPrimaryCaregiverOf } = useFamilyMed();
  const isEdit = Boolean(editTherapy);
  const manageable = data.patients.filter((p) => isPrimaryCaregiverOf(p.id));
  const [photoDrug, setPhotoDrug] = useState<string | undefined>(editTherapy?.photoDrug);
  const [photoPackage, setPhotoPackage] = useState<string | undefined>(editTherapy?.photoPackage);

  const defaultValues: FormValues = editTherapy
    ? {
        patientId: editTherapy.patientId,
        name: editTherapy.name,
        dosage: editTherapy.dosage ?? "",
        quantity: editTherapy.quantity,
        category: editTherapy.category ?? "Altro",
        times: editTherapy.times.map((t) => ({ value: t })),
        recurrenceKind: editTherapy.recurrence.kind,
        weekdays: editTherapy.recurrence.kind === "specific_days" ? editTherapy.recurrence.days : [],
        everyXDays:
          editTherapy.recurrence.kind === "every_x_days" ? editTherapy.recurrence.x : undefined,
        startDate: editTherapy.startDate,
        endDate: editTherapy.endDate ?? "",
        noEndDate: !editTherapy.endDate,
        reminderBeforeMinutes: Math.abs(editTherapy.reminderIntervals?.[0] ?? 10),
        timeoutMinutes: Math.max(MIN_TIMEOUT_MINUTES, editTherapy.timeoutMinutes),
        pillsRemaining: editTherapy.pillsRemaining,
        pillsPerPack: editTherapy.pillsPerPack,
        packs: Math.max(1, editTherapy.packs),
        lowStockThreshold: editTherapy.lowStockThreshold,
        notes: editTherapy.notes ?? "",
      }
    : {
        patientId: initialPatientId ?? data.patients.find((p) => isPrimaryCaregiverOf(p.id))?.id ?? "",
        name: "",
        dosage: "",
        quantity: 1,
        category: "Cardiologia",
        times: [{ value: "08:00" }],
        recurrenceKind: "daily",
        weekdays: [],
        pillsRemaining: 0,
        startDate: todayIso(),
        endDate: "",
        noEndDate: true,
        reminderBeforeMinutes: 10,
        timeoutMinutes: 60,
        pillsPerPack: 30,
        packs: 1,
        lowStockThreshold: 10,
        notes: "",
      };

  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues,
  });

  const {
    fields: timeFields,
    append: appendTime,
    remove: removeTime,
  } = useFieldArray({
    control: form.control,
    name: "times",
  });

  const recurrenceKind = form.watch("recurrenceKind");
  const limits = getPlanLimits(usePatientPlan(form.watch("patientId")));

  // Reset form when editTherapy changes
  useEffect(() => {
    if (open) {
      form.reset(defaultValues);
      setPhotoDrug(editTherapy?.photoDrug);
      setPhotoPackage(editTherapy?.photoPackage);
    }
  }, [open]);

  async function onSubmit(values: FormValues) {
    if (data.patients.length === 0) {
      toast.error("Nessun paziente assegnato", {
        description: "Prima collega o crea un paziente, poi assegna la terapia.",
      });
      return;
    }

    // Verifica limite terapie attive per il piano Free (max 3 per paziente)
    if (!isEdit) {
      const activeCount = data.therapies.filter(
        (t) => t.patientId === values.patientId && t.active,
      ).length;
      if (activeCount >= limits.maxActiveTherapiesPerPatient) {
        setUpgradeReason({
          title: "Limite Terapie Attive Raggiunto",
          desc: `Il piano Free permette un massimo di 3 terapie attive per paziente. Passa a Pro o Max per inserire terapie illimitate.`,
        });
        setUpgradeModalOpen(true);
        return;
      }
    }

    const pillsRemaining = values.pillsPerPack * values.packs;
    const recurrence =
      values.recurrenceKind === "every_x_days"
        ? { kind: "every_x_days" as const, x: values.everyXDays ?? 2 }
        : values.recurrenceKind === "specific_days"
          ? { kind: "specific_days" as const, days: values.weekdays }
        : { kind: values.recurrenceKind as "daily" | "weekdays" | "weekend" };

    try {
      if (isEdit && editTherapy) {
        // Se le foto sono dataURL nuovi, caricali su Storage prima del save
        // (le foto già-URL vengono lasciate invariate).
        const [uploadedDrug, uploadedPackage] = await Promise.all([
          ensureTherapyPhotoUrl(editTherapy.patientId, editTherapy.id, "drug", photoDrug),
          ensureTherapyPhotoUrl(editTherapy.patientId, editTherapy.id, "package", photoPackage),
        ]);
        await updateTherapy(editTherapy.id, {
          name: values.name,
          dosage: values.dosage,
          quantity: values.quantity,
          category: values.category,
          times: values.times.map((t) => t.value),
          recurrence,
          startDate: values.startDate,
          endDate: values.noEndDate ? undefined : values.endDate || undefined,
          timeoutMinutes: values.timeoutMinutes,
          snoozeMinutes: editTherapy.snoozeMinutes ?? 10,
          postReminderMinutes: editTherapy.postReminderMinutes ?? 5,
          pillsPerPack: values.pillsPerPack,
          // la scorta si tocca solo se qualcuno l'ha corretta a mano
          ...(values.pillsRemaining !== editTherapy.pillsRemaining && {
            pillsRemaining: values.pillsRemaining,
          }),
          lowStockThreshold: values.lowStockThreshold,
          notes: values.notes.trim(),
          reminderIntervals: [values.reminderBeforeMinutes],
          photoDrug: uploadedDrug,
          photoPackage: uploadedPackage,
        });

        // Pulizia: se la foto è stata sostituita o rimossa, elimina il file
        // vecchio dal bucket (altrimenti resta orfano per sempre — vedi
        // compliance/storage-privacy-migration.md). Best-effort, non
        // bloccante: eseguito dopo l'update per non rischiare di perdere la
        // foto precedente se il salvataggio della terapia fallisse.
        const photoCleanups: Promise<void>[] = [];
        if (editTherapy.photoDrug && editTherapy.photoDrug !== uploadedDrug) {
          photoCleanups.push(deleteTherapyPhotoObject(editTherapy.photoDrug));
        }
        if (editTherapy.photoPackage && editTherapy.photoPackage !== uploadedPackage) {
          photoCleanups.push(deleteTherapyPhotoObject(editTherapy.photoPackage));
        }
        if (photoCleanups.length > 0) void Promise.all(photoCleanups);
        toast.success("Terapia aggiornata", { description: values.name });
      } else {
        // UUID invece di timestamp: evita ID prevedibili/enumerabili (GDPR - minimizzazione rischio IDOR)
        const newId = `t_${crypto.randomUUID()}`;
        const [uploadedDrug, uploadedPackage] = await Promise.all([
          ensureTherapyPhotoUrl(values.patientId, newId, "drug", photoDrug),
          ensureTherapyPhotoUrl(values.patientId, newId, "package", photoPackage),
        ]);
        await addTherapy({
          id: newId,
          patientId: values.patientId,
          name: values.name,
          dosage: values.dosage,
          quantity: values.quantity,
          category: values.category,
          color: "primary",
          icon: "pill",
          times: values.times.map((t) => t.value),
          recurrence,
          startDate: values.startDate,
          endDate: values.noEndDate ? undefined : values.endDate || undefined,
          timeoutMinutes: values.timeoutMinutes,
          snoozeMinutes: 10,
          postReminderMinutes: 5,
          pillsPerPack: values.pillsPerPack,
          packs: values.packs,
          pillsRemaining,
          lowStockThreshold: values.lowStockThreshold,
          notes: values.notes.trim(),
          reminderIntervals: [values.reminderBeforeMinutes],
          active: true,
          suspended: false,
          photoDrug: uploadedDrug,
          photoPackage: uploadedPackage,
        });
        toast.success("Terapia aggiunta", { description: values.name });
      }

      form.reset();
      setOpen(false);
      onClose?.();
    } catch (err) {
      const msg = errorText(err, "Errore sconosciuto");
      logger.error("[AddTherapyDialog] salvataggio fallito:", err);
      toast.error("Impossibile salvare la terapia", {
        description: msg.includes("row-level security")
          ? "Non sei più tu a gestire le terapie di questo paziente: aggiorna la pagina."
          : msg,
      });
    }
  }

  const handleOpenChange = (v: boolean) => {
    setOpen(v);
    if (!v) onClose?.();
  };

  return (
    <>
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogTrigger asChild>
          {trigger ?? (
            <Button size="sm" id="add-therapy-btn">
              <PillIcon className="mr-2 size-4" />
              {isEdit ? "Modifica terapia" : "Nuova terapia"}
            </Button>
          )}
        </DialogTrigger>

        <DialogContent
          aria-describedby="therapy-dialog-description"
          className="flex max-h-[90vh] w-full max-w-[calc(100vw-2rem)] flex-col sm:max-w-2xl"
        >
          <DialogHeader className="shrink-0">
            <DialogTitle className="text-xl font-black tracking-tight">
              {isEdit ? `Modifica: ${editTherapy?.name}` : "Nuova terapia"}
            </DialogTitle>
            <DialogDescription id="therapy-dialog-description">
              Farmaco, orari, durata, scorta e avvisi.
            </DialogDescription>
          </DialogHeader>

          <ScrollArea className="flex-1 overflow-auto pr-3">
            <Form {...form}>
              <form
                id="therapy-form"
                onSubmit={form.handleSubmit(onSubmit)}
                className="mt-2 space-y-5 pb-4"
              >
                {/* Patient */}
                {data.patients.length === 0 && (
                  <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                    Non hai ancora pazienti assegnati: collega un paziente prima di creare una
                    terapia.
                  </div>
                )}
                {(isEdit || manageable.length !== 1) && (
                <FormField
                  control={form.control}
                  name="patientId"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Paziente</FormLabel>
                      <Select
                        onValueChange={field.onChange}
                        value={field.value}
                        disabled={isEdit || data.patients.length === 0}
                      >
                        <FormControl>
                          <SelectTrigger data-testid="therapy-patient-select">
                            <SelectValue placeholder="Seleziona paziente" />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          {(isEdit ? data.patients : manageable).map((p) => (
                            <SelectItem key={p.id} value={p.id}>
                              {p.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                )}

                {/* Name + Dosage */}
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <FormField
                    control={form.control}
                    name="name"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Nome farmaco</FormLabel>
                        <FormControl>
                          <Input
                            data-testid="therapy-name-input"
                            placeholder="es. Cardioaspirina"
                            maxLength={120}
                            {...field}
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name="dosage"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Dosaggio</FormLabel>
                        <FormControl>
                          <Input
                            data-testid="therapy-dosage-input"
                            placeholder="es. 100mg"
                            maxLength={60}
                            {...field}
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>

                {/* Category + Quantity */}
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <FormField
                    control={form.control}
                    name="category"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Categoria</FormLabel>
                        <Select onValueChange={field.onChange} value={field.value}>
                          <FormControl>
                            <SelectTrigger data-testid="therapy-category-select">
                              <SelectValue />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            {CATEGORIES.map((c) => (
                              <SelectItem key={c} value={c}>
                                {c}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name="quantity"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Unità per dose (0,5 = mezza)</FormLabel>
                        <FormControl>
                          <Input
                            data-testid="therapy-quantity-input"
                            type="number"
                            min={0.25}
                            max={200}
                            step={0.25}
                            {...field}
                            onChange={(e) => field.onChange(Number(e.target.value))}
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>

                {/* Times */}
                <FormItem>
                  <p className="text-sm font-medium text-foreground">Orari di assunzione</p>
                  <div className="space-y-2">
                    {timeFields.map((timeField, index) => (
                      <div key={timeField.id} className="flex items-center gap-2">
                        <FormField
                          control={form.control}
                          name={`times.${index}.value`}
                          render={({ field }) => (
                            <FormItem className="flex-1">
                              <FormControl>
                                <Input id={`therapy-time-${index}`} type="time" {...field} />
                              </FormControl>
                              <FormMessage />
                            </FormItem>
                          )}
                        />
                        {timeFields.length > 1 && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="shrink-0 text-muted-foreground hover:text-destructive"
                            onClick={() => removeTime(index)}
                          >
                            <Trash2 className="size-4" />
                          </Button>
                        )}
                      </div>
                    ))}
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="w-full"
                      onClick={() => appendTime({ value: "12:00" })}
                      id="add-time-btn"
                    >
                      <Plus className="mr-1.5 size-3.5" /> Aggiungi orario
                    </Button>
                  </div>
                </FormItem>

                {/* Recurrence */}
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <FormField
                    control={form.control}
                    name="recurrenceKind"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Ricorrenza</FormLabel>
                        <Select onValueChange={field.onChange} value={field.value}>
                          <FormControl>
                            <SelectTrigger data-testid="therapy-recurrence-select">
                              <SelectValue />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            {RECURRENCE_OPTIONS.map((r) => (
                              <SelectItem key={r.value} value={r.value}>
                                {r.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  {recurrenceKind === "every_x_days" && (
                    <FormField
                      control={form.control}
                      name="everyXDays"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Ogni quanti giorni</FormLabel>
                          <FormControl>
                            <Input
                              data-testid="therapy-every-x-days-input"
                              type="number"
                              min={2}
                              max={365}
                              placeholder="2"
                              {...field}
                              onChange={(e) => field.onChange(Number(e.target.value))}
                              value={field.value ?? ""}
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  )}

                  {recurrenceKind === "specific_days" && (
                    <FormField
                      control={form.control}
                      name="weekdays"
                      render={({ field }) => (
                        <FormItem className="sm:col-span-2">
                          <FormLabel>Giorni</FormLabel>
                          <div className="flex flex-wrap gap-2">
                            {WEEKDAYS.map(({ value, label }) => {
                              const on = field.value.includes(value);
                              return (
                                <Button
                                  key={value}
                                  type="button"
                                  size="sm"
                                  variant={on ? "default" : "outline"}
                                  aria-pressed={on}
                                  onClick={() =>
                                    field.onChange(
                                      on ? field.value.filter((d) => d !== value) : [...field.value, value],
                                    )
                                  }
                                >
                                  {label}
                                </Button>
                              );
                            })}
                          </div>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  )}

                  <FormField
                    control={form.control}
                    name="timeoutMinutes"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Dimenticata dopo (minuti)</FormLabel>
                        <FormControl>
                          <Input
                            data-testid="therapy-timeout-input"
                            type="number"
                            min={MIN_TIMEOUT_MINUTES}
                            max={480}
                            placeholder="60"
                            {...field}
                            onChange={(e) => field.onChange(Number(e.target.value))}
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  <FormField
                    control={form.control}
                    name="reminderBeforeMinutes"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Avviso prima della dose</FormLabel>
                        <Select
                          onValueChange={(value) => field.onChange(Number(value))}
                          value={String(field.value)}
                        >
                          <FormControl>
                            <SelectTrigger data-testid="therapy-reminder-before-select">
                              <SelectValue />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            <SelectItem value="5">5 minuti prima</SelectItem>
                            <SelectItem value="10">10 minuti prima</SelectItem>
                            <SelectItem value="15">15 minuti prima</SelectItem>
                            <SelectItem value="30">30 minuti prima</SelectItem>
                            <SelectItem value="60">1 ora prima</SelectItem>
                          </SelectContent>
                        </Select>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>

                {/* Dates */}
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <FormField
                    control={form.control}
                    name="startDate"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Data inizio</FormLabel>
                        <FormControl>
                          <Input data-testid="therapy-start-date-input" type="date" {...field} />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name="endDate"
                    render={({ field }) => {
                      const noEnd = form.watch("noEndDate");
                      return (
                        <FormItem>
                          <FormLabel>Data fine (opzionale)</FormLabel>
                          <FormControl>
                            <Input
                              data-testid="therapy-end-date-input"
                              type="date"
                              {...field}
                              value={field.value ?? ""}
                              disabled={noEnd}
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      );
                    }}
                  />
                </div>
                <FormField
                  control={form.control}
                  name="noEndDate"
                  render={({ field }) => (
                    <label className="flex cursor-pointer items-center gap-2 text-sm">
                      <input
                        id="therapy-no-end-date"
                        type="checkbox"
                        className="size-4 accent-primary"
                        checked={!!field.value}
                        onChange={(e) => {
                          field.onChange(e.target.checked);
                          if (e.target.checked) form.setValue("endDate", "");
                        }}
                      />
                      <span className="font-medium">
                        Terapia senza scadenza (a tempo indeterminato)
                      </span>
                    </label>
                  )}
                />

                {/* Stock */}
                <div className="rounded-xl border border-border/60 bg-surface-muted p-4">
                  <p className="mb-3 text-xs font-bold uppercase tracking-widest text-muted-foreground">
                    Scorte
                  </p>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <FormField
                      control={form.control}
                      name="pillsPerPack"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Pillole/confezione</FormLabel>
                          <FormControl>
                            <Input
                              data-testid="therapy-pills-per-pack-input"
                              type="number"
                              min={1}
                              {...field}
                              onChange={(e) => field.onChange(Number(e.target.value))}
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      key={isEdit ? "rimaste" : "confezioni"}
                      name={isEdit ? "pillsRemaining" : "packs"}
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>{isEdit ? "Unità rimaste ora" : "N° confezioni"}</FormLabel>
                          <FormControl>
                            <Input
                              data-testid="therapy-packs-input"
                              type="number"
                              min={isEdit ? 0 : 1}
                              step={isEdit ? 0.25 : 1}
                              {...field}
                              onChange={(e) => field.onChange(Number(e.target.value))}
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name="lowStockThreshold"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Soglia allerta</FormLabel>
                          <FormControl>
                            <Input
                              data-testid="therapy-low-stock-input"
                              type="number"
                              min={1}
                              {...field}
                              onChange={(e) => field.onChange(Number(e.target.value))}
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>
                </div>

                {/* Foto farmaco + confezione — solo Pro/Max (upload e visualizzazione) */}
                {limits.medicationPhoto ? (
                  <>
                    <PhotoField
                      label="Foto del farmaco (facoltativa)"
                      value={photoDrug}
                      onChange={setPhotoDrug}
                      inputId="therapy-photo-drug"
                    />
                    <PhotoField
                      label="Foto della confezione (facoltativa)"
                      value={photoPackage}
                      onChange={setPhotoPackage}
                      inputId="therapy-photo-package"
                    />
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setUpgradeReason({
                        title: "Foto dei farmaci",
                        desc: "Carica la foto del farmaco e della confezione passando a un piano Pro o Max: aiuta chi assiste il paziente a riconoscere subito la terapia giusta.",
                      });
                      setUpgradeModalOpen(true);
                    }}
                    className="flex w-full items-center gap-3 rounded-2xl border border-dashed border-border bg-surface-muted p-4 text-left transition hover:border-primary/50"
                  >
                    <div className="grid size-11 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
                      <Camera className="size-5" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-bold">Foto del farmaco e della confezione</p>
                      <p className="text-xs text-muted-foreground">
                        Disponibile con piano Pro o Max — tocca per scoprire di più.
                      </p>
                    </div>
                  </button>
                )}

                {/* Notes */}
                <FormField
                  control={form.control}
                  name="notes"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Istruzioni (facoltative)</FormLabel>
                      <FormControl>
                        <Textarea
                          data-testid="therapy-notes-input"
                          placeholder="es. Assumere dopo i pasti, non con il caffè..."
                          className="resize-none"
                          rows={3}
                          maxLength={5000}
                          {...field}
                          value={field.value ?? ""}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </form>
            </Form>
          </ScrollArea>

          {/* Footer actions outside scroll */}
          <div className="mt-4 flex shrink-0 flex-col-reverse gap-3 border-t border-border/60 pt-4 sm:flex-row sm:justify-end">
            <Button
              type="button"
              variant="outline"
              className="w-full sm:w-auto"
              onClick={() => handleOpenChange(false)}
            >
              Annulla
            </Button>
            <Button
              type="submit"
              form="therapy-form"
              id="save-therapy-btn"
              className="w-full sm:w-auto"
              loading={form.formState.isSubmitting}
              disabled={data.patients.length === 0}
            >
              {form.formState.isSubmitting
                ? "Salvataggio…"
                : isEdit
                  ? "Salva modifiche"
                  : "Aggiungi terapia"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <UpgradeModal
        open={upgradeModalOpen}
        onOpenChange={setUpgradeModalOpen}
        requiredPlan="pro"
        featureTitle={upgradeReason.title}
        featureDescription={upgradeReason.desc}
      />
    </>
  );
}

function PhotoField({
  label,
  value,
  onChange,
  inputId,
}: {
  label: string;
  value?: string;
  onChange: (v: string | undefined) => void;
  inputId: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  async function handleFile(f: File | undefined) {
    if (!f) return;
    setBusy(true);
    try {
      const dataUrl = await fileToCompressedDataUrl(f);
      onChange(dataUrl);
    } catch (e) {
      logger.warn("[AddTherapyDialog] Compressione/caricamento foto fallito", e);
      toast.custom(() => (
        <div className="flex items-start gap-3 rounded-2xl border border-border/60 bg-card px-4 py-3 shadow-lg">
          <div>
            <p className="text-sm font-bold">La foto non è stata caricata</p>
            <p className="text-xs text-muted-foreground">
              Nessun problema: riprova con un'altra immagine o continua senza foto, puoi aggiungerla
              più tardi.
            </p>
          </div>
        </div>
      ));
    } finally {
      setBusy(false);
      if (ref.current) ref.current.value = "";
    }
  }

  return (
    <div>
      <p className="mb-2 text-sm font-medium text-foreground">{label}</p>
      <div className="flex flex-wrap items-center gap-3">
        {value ? (
          <div className="relative">
            {value.startsWith("data:") ? (
              <img
                src={value}
                alt={label}
                className="size-20 rounded-xl border border-border/60 object-cover"
              />
            ) : (
              <TherapyPhotoImg
                path={value}
                alt={label}
                className="size-20 rounded-xl border border-border/60 object-cover"
              />
            )}
            <button
              type="button"
              onClick={() => onChange(undefined)}
              className="absolute -right-2 -top-2 grid size-6 place-items-center rounded-full bg-destructive text-white shadow"
              aria-label="Rimuovi immagine"
            >
              <X className="size-3.5" />
            </button>
          </div>
        ) : (
          <div className="grid size-20 place-items-center rounded-xl border border-dashed border-border bg-surface-muted text-muted-foreground">
            <Camera className="size-6" />
          </div>
        )}
        <div className="flex-1">
          <input
            ref={ref}
            id={inputId}
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            onChange={(e) => handleFile(e.target.files?.[0])}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => ref.current?.click()}
          >
            <Camera className="mr-1.5 size-3.5" />
            {busy ? "Elaborazione…" : value ? "Sostituisci" : "Scatta / carica"}
          </Button>
          <p className="mt-1.5 text-xs text-muted-foreground">
            JPG/PNG, ridimensionata a 800px per stare nel dispositivo.
          </p>
        </div>
      </div>
    </div>
  );
}