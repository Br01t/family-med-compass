import { errorText } from "@/lib/utils";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import {
  Check,
  X,
  Sparkles,
  ShieldCheck,
  Zap,
  Users,
  Pill,
  Clock,
  FileText,
  Lock,
  ArrowLeft,
} from "lucide-react";
import { RoleShell } from "@/components/RoleShell";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useFamilyMed } from "@/lib/store";
import { PLAN_LIMITS, formatPrice, type SubscriptionPlan } from "@/lib/subscription";
import { toast } from "sonner";
import { DowngradeConfirmDialog } from "@/components/DowngradeConfirmDialog";
import { CheckoutDialog, WithdrawDialog } from "@/components/BillingDialogs";
import {
  billingRequest,
  canWithdraw,
  fetchAppConfig,
  goToStripe,
  isLive,
  useMySubscription,
} from "@/lib/billing-client";
import {
  checkDowngradeImpact,
  performDowngrade,
  type DowngradeImpact,
} from "@/lib/supabase-service";

const PLAN_ORDER: Record<SubscriptionPlan, number> = {
  free: 0,
  pro: 1,
  max: 2,
};

export const Route = createFileRoute("/abbonamento")({
  component: AbbonamentoPage,
});

/** Allo scadere della disdetta o al cambio piano il server applica queste scelte. */
type Choices = {
  patients: string[];
  therapies: Record<string, string[]>;
  caregivers: Record<string, string[]>;
};

function AbbonamentoPage() {
  const { user, subscriptionPlan, ownPlan, updateSubscriptionPlan, retryDataLoad } = useFamilyMed();
  const { subscription, receipt, loading, reload } = useMySubscription(user?.id);
  const [isAnnual, setIsAnnual] = useState(false);
  const [busy, setBusy] = useState(false);
  const [checkoutPlan, setCheckoutPlan] = useState<"pro" | "max" | null>(null);
  const [withdrawing, setWithdrawing] = useState(false);
  const [downgradeImpact, setDowngradeImpact] = useState<DowngradeImpact | null>(null);
  const [targetDowngradePlan, setTargetDowngradePlan] = useState<SubscriptionPlan | null>(null);
  const live = isLive(subscription);
  const interval = isAnnual ? "year" : "month";

  /** Esegue un'operazione mostrando l'errore reale del server. */
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } catch (error) {
      toast.error("Operazione non riuscita", {
        description: errorText(error, "Riprova tra poco."),
      });
    } finally {
      setBusy(false);
    }
  };

  const refresh = async () => {
    const row = await reload();
    await updateSubscriptionPlan("free"); // rilegge dal database il piano reale
    retryDataLoad();
    return row;
  };

  // Ritorno da Stripe: il webhook di solito è già arrivato, altrimenti si chiede al server di
  // rileggere lo stato. L'indirizzo da solo non attiva nulla.
  const userId = user?.id;
  useEffect(() => {
    const outcome = new URLSearchParams(window.location.search).get("esito");
    if (!userId || !outcome) return;
    window.history.replaceState(null, "", window.location.pathname);
    if (outcome === "annullato") {
      toast.info("Pagamento annullato", { description: "Non ti è stato addebitato nulla." });
      return;
    }
    let stopped = false;
    void (async () => {
      for (let attempt = 0; attempt < 8 && !stopped; attempt++) {
        await billingRequest("sync").catch(() => undefined);
        const row = await refresh();
        if (outcome === "gestione" || isLive(row)) {
          if (outcome === "ok") toast.success(`Piano ${PLAN_LIMITS[row!.plan].name} attivo`);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 3500));
      }
      if (!stopped) {
        toast.info("Pagamento in elaborazione", {
          description: "Il piano si attiverà appena la banca conferma. Puoi chiudere questa pagina.",
        });
      }
    })();
    return () => {
      stopped = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  const handleSwitchPlan = (plan: SubscriptionPlan) =>
    run(async () => {
      if (!user) throw new Error("Accedi per scegliere un piano.");
      if (PLAN_ORDER[plan] < PLAN_ORDER[ownPlan]) {
        const impact = await checkDowngradeImpact(plan);
        if (!impact) throw new Error("Impossibile verificare cosa cambia. Riprova più tardi.");
        setDowngradeImpact(impact);
        setTargetDowngradePlan(plan);
        return;
      }
      if (plan === "free") return;
      if (live) {
        await goToStripe("change", { plan, interval });
        return;
      }
      if (!(await fetchAppConfig()).payments) {
        toast.info("Pagamenti in arrivo", {
          description: `Il piano ${PLAN_LIMITS[plan].name} sarà acquistabile a breve. Per ora il tuo piano resta invariato.`,
        });
        return;
      }
      setCheckoutPlan(plan);
    });

  const handleConfirmDowngrade = (
    patients: string[],
    therapies: Record<string, string[]>,
    caregivers: Record<string, string[]>,
  ) =>
    run(async () => {
      const target = targetDowngradePlan;
      if (!target) return;
      const choices: Choices = { patients, therapies, caregivers };
      if (live && target !== "free") {
        await goToStripe("change", { plan: target, interval: subscription!.billing_interval, choices });
        return;
      }
      if (live) {
        await billingRequest("cancel", { choices });
        toast.success("Abbonamento disdetto", {
          description: "Il piano resta attivo fino alla fine del periodo già pagato.",
        });
      } else {
        const res = await performDowngrade(target, patients, therapies, caregivers);
        if (!res.ok) throw new Error(res.error ?? "Cambio di piano non riuscito.");
        toast.success(`Piano modificato in ${PLAN_LIMITS[target].name}`, {
          description: "I dati in eccesso restano sospesi per 30 giorni.",
        });
      }
      setDowngradeImpact(null);
      setTargetDowngradePlan(null);
      await refresh();
    });

  const handleWithdraw = () =>
    run(async () => {
      const result = await billingRequest<{ receipt: string; emailed: boolean }>("withdraw");
      setWithdrawing(false);
      toast.success("Recesso registrato", {
        description: result.emailed
          ? "Ti abbiamo inviato la ricevuta via email."
          : "Scarica la ricevuta da questa pagina.",
      });
      await refresh();
    });

  const downloadReceipt = () => {
    if (!receipt) return;
    const url = URL.createObjectURL(new Blob([receipt], { type: "text/plain;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "familymed-ricevuta-recesso.txt";
    link.click();
    URL.revokeObjectURL(url);
  };

  const periodEnd = subscription?.current_period_end
    ? new Date(subscription.current_period_end).toLocaleDateString("it-IT", { dateStyle: "long" })
    : null;

  return (
    <RoleShell title="Piani e Abbonamenti" subtitle="Scegli il piano ideale per le esigenze della tua famiglia o del tuo gruppo di cura.">
      <div className="max-w-6xl mx-auto space-y-8 pb-12">
        <Button variant="ghost" size="sm" asChild className="rounded-xl">
          <Link to="/impostazioni">
            <ArrowLeft className="mr-2 size-4" /> Impostazioni
          </Link>
        </Button>

        {/* Situazione attuale */}
        <section className="rounded-3xl border border-primary/20 bg-primary/5 p-6">
          <div className="flex items-center gap-3">
            <div className="grid size-12 shrink-0 place-items-center rounded-2xl bg-primary text-primary-foreground shadow-lift">
              <Sparkles className="size-6" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-xs uppercase tracking-widest text-muted-foreground font-semibold">
                  Il tuo piano
                </span>
                <Badge variant="secondary" className="bg-primary/10 text-primary font-bold">
                  {PLAN_LIMITS[ownPlan].name}
                </Badge>
              </div>
              <p className="mt-0.5 text-sm text-foreground">
                {live && subscription
                  ? subscription.cancel_at_period_end
                    ? `Disdetto: resta attivo fino al ${periodEnd}, poi passi a Free.`
                    : subscription.status === "past_due"
                      ? "L'ultimo pagamento non è riuscito: aggiorna la carta per non perdere il piano."
                      : `${formatPrice(
                          subscription.billing_interval === "year"
                            ? PLAN_LIMITS[subscription.plan].priceYear
                            : PLAN_LIMITS[subscription.plan].priceMonth,
                        )} ${subscription.billing_interval === "year" ? "all'anno" : "al mese"}. Prossimo rinnovo il ${periodEnd}.`
                  : `Fino a ${PLAN_LIMITS[ownPlan].maxPatients} ${ownPlan === "free" ? "paziente" : "pazienti"} e ${PLAN_LIMITS[ownPlan].maxCaregiversPerPatient} ${ownPlan === "free" ? "persona" : "persone"} per paziente.`}
              </p>
              {PLAN_ORDER[subscriptionPlan] > PLAN_ORDER[ownPlan] && (
                <p className="mt-1 text-xs text-muted-foreground">
                  Per i pazienti del gruppo in cui sei stato invitato usi le funzioni{" "}
                  {PLAN_LIMITS[subscriptionPlan].name}.
                </p>
              )}
            </div>
          </div>
          {(live || receipt) && (
            <div className="mt-4 flex flex-wrap items-center gap-2">
              {live && (
                <Button size="sm" disabled={busy} onClick={() => run(() => goToStripe("portal"))}>
                  Carta e ricevute
                </Button>
              )}
              {live && !subscription?.cancel_at_period_end && (
                <Button size="sm" variant="outline" disabled={busy} onClick={() => handleSwitchPlan("free")}>
                  Disdici
                </Button>
              )}
              {live && subscription?.cancel_at_period_end && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      await billingRequest("resume");
                      toast.success("Disdetta annullata: l'abbonamento si rinnoverà.");
                      await refresh();
                    })
                  }
                >
                  Annulla la disdetta
                </Button>
              )}
              {canWithdraw(subscription) && (
                <Button size="sm" variant="outline" disabled={busy} onClick={() => setWithdrawing(true)}>
                  Recedi dal contratto qui
                </Button>
              )}
              {receipt && (
                <Button size="sm" variant="ghost" onClick={downloadReceipt}>
                  Scarica la ricevuta di recesso
                </Button>
              )}
            </div>
          )}
        </section>

        {/* Monthly / Annual Toggle */}
        <div className="flex justify-center items-center gap-3 pt-2">
          <span className={`text-sm font-semibold ${!isAnnual ? "text-foreground" : "text-muted-foreground"}`}>
            Fatturazione Mensile
          </span>
          <button
            onClick={() => setIsAnnual(!isAnnual)}
            className={`relative inline-flex h-7 w-14 items-center rounded-full transition-colors ${
              isAnnual ? "bg-primary" : "bg-muted"
            }`}
          >
            <span
              className={`inline-block size-5 transform rounded-full bg-white transition-transform ${
                isAnnual ? "translate-x-8" : "translate-x-1"
              }`}
            />
          </button>
          <div className="flex items-center gap-1.5">
            <span className={`text-sm font-semibold ${isAnnual ? "text-foreground" : "text-muted-foreground"}`}>
              Fatturazione Annuale
            </span>
            <Badge className="bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 font-bold border-emerald-500/20 text-[10px]">
              -33% sconto
            </Badge>
          </div>
        </div>

        {/* Pricing Cards Grid */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 items-stretch">
          {/* FREE PLAN */}
          <PlanCard
            planKey="free"
            isCurrent={ownPlan === "free"}
            isAnnual={isAnnual}
            updating={busy || loading}
            onSelect={() => handleSwitchPlan("free")}
            features={[
              { label: "1 Paziente gestibile", check: true },
              { label: "1 persona per paziente", check: true },
              { label: "Max 3 terapie attive per paziente", check: true },
              { label: "Promemoria per ogni orario", check: true },
              { label: "Storico ultimi 7 giorni", check: true },
              { label: "Export Dati GDPR", check: true },
              { label: "Foto farmaco/confezione", check: false },
              { label: "Statistiche aderenza & Parametri vitali", check: false },
              { label: "Storico movimenti & Previsione scorte", check: false },
              { label: "Report PDF", check: false },
              { label: "Ruoli e Permessi caregiver", check: false },
              { label: "Audit log", check: false },
            ]}
          />

          {/* PRO PLAN */}
          <PlanCard
            planKey="pro"
            isCurrent={ownPlan === "pro" && (!live || subscription?.billing_interval === interval)}
            isAnnual={isAnnual}
            highlighted={true}
            updating={busy || loading}
            onSelect={() => handleSwitchPlan("pro")}
            features={[
              { label: "Fino a 2 Pazienti gestibili", check: true },
              { label: "Titolare + fino a 4 caregiver invitati (tot 5)", check: true },
              { label: "Terapie attive illimitate", check: true },
              { label: "Promemoria per ogni orario", check: true },
              { label: "Foto farmaco/confezione", check: true },
              { label: "Storico assunzioni 6 mesi, diario 24 mesi", check: true },
              { label: "Statistiche aderenza & Parametri vitali", check: true },
              { label: "Storico movimenti & Previsione scorte", check: true },
              { label: "Report PDF (7/30/90 giorni)", check: true },
              { label: "Ruoli e Permessi caregiver", check: true },
              { label: "Export Dati GDPR", check: true },
              { label: "Audit log", check: false },
            ]}
          />

          {/* MAX PLAN */}
          <PlanCard
            planKey="max"
            isCurrent={ownPlan === "max" && (!live || subscription?.billing_interval === interval)}
            isAnnual={isAnnual}
            updating={busy || loading}
            onSelect={() => handleSwitchPlan("max")}
            features={[
              { label: "Fino a 10 Pazienti gestibili", check: true },
              { label: "Titolare + fino a 9 caregiver (tot 10 per paziente)", check: true },
              { label: "Terapie attive illimitate", check: true },
              { label: "Promemoria per ogni orario", check: true },
              { label: "Foto farmaco/confezione", check: true },
              { label: "Storico assunzioni 6 mesi, diario 24 mesi", check: true },
              { label: "Statistiche aderenza & Parametri vitali", check: true },
              { label: "Storico movimenti & Previsione scorte", check: true },
              { label: "Report PDF singoli + Aggregato multi-paziente", check: true },
              { label: "Ruoli e Permessi caregiver", check: true },
              { label: "Audit log completo attività del gruppo", check: true },
              { label: "Supporto prioritario & Export GDPR", check: true },
            ]}
          />
        </div>

        {/* GDPR Notice Banner */}
        <div className="rounded-2xl border border-border/60 bg-card p-6 flex flex-col sm:flex-row items-center gap-4 text-center sm:text-left">
          <div className="grid size-12 shrink-0 place-items-center rounded-2xl bg-emerald-500/10 text-emerald-600">
            <ShieldCheck className="size-6" />
          </div>
          <div>
            <h4 className="font-bold text-base text-foreground">Diritto alla Privacy e Portabilità dei Dati (GDPR)</h4>
            <p className="text-xs text-muted-foreground mt-0.5">
              L'esportazione completa dei dati personali (art. 20 GDPR) e la cancellazione dell'account (art. 17 GDPR) sono sempre disponibili gratuitamente su tutti i piani. Nessun dato medico viene mai condiviso a fini commerciali.
            </p>
          </div>
        </div>
      </div>

      {checkoutPlan && (
        <CheckoutDialog
          plan={checkoutPlan}
          interval={interval}
          busy={busy}
          onClose={() => setCheckoutPlan(null)}
          onConfirm={() =>
            run(() =>
              goToStripe("checkout", { plan: checkoutPlan, interval, acceptTerms: true, startNow: true }),
            )
          }
        />
      )}
      {withdrawing && subscription && (
        <WithdrawDialog
          subscription={subscription}
          email={user?.email ?? ""}
          busy={busy}
          onClose={() => setWithdrawing(false)}
          onConfirm={handleWithdraw}
        />
      )}
      {downgradeImpact && targetDowngradePlan && (
        <DowngradeConfirmDialog
          impact={downgradeImpact}
          targetPlan={targetDowngradePlan}
          loading={busy}
          effectiveFrom={live && targetDowngradePlan === "free" ? periodEnd : null}
          onConfirm={handleConfirmDowngrade}
          onCancel={() => {
            setDowngradeImpact(null);
            setTargetDowngradePlan(null);
          }}
        />
      )}
    </RoleShell>
  );
}

function PlanCard({
  planKey,
  isCurrent,
  isAnnual,
  highlighted = false,
  updating,
  onSelect,
  features,
}: {
  planKey: SubscriptionPlan;
  isCurrent: boolean;
  isAnnual: boolean;
  highlighted?: boolean;
  updating: boolean;
  onSelect: () => void;
  features: { label: string; check: boolean }[];
}) {
  const plan = PLAN_LIMITS[planKey];
  const price = isAnnual ? plan.priceYear / 12 : plan.priceMonth;

  return (
    <div
      className={`relative flex flex-col justify-between rounded-3xl p-6 transition-all ${
        highlighted
          ? "bg-card border-2 border-primary shadow-xl ring-4 ring-primary/10"
          : "bg-card border border-border/60 shadow-sm hover:shadow-md"
      }`}
    >
      {highlighted && (
        <div className="absolute -top-3.5 left-1/2 -translate-x-1/2 rounded-full bg-primary px-4 py-1 text-xs font-bold text-primary-foreground shadow-sm">
          Più Popolare
        </div>
      )}

      <div>
        {/* Header */}
        <div className="flex items-center justify-between">
          <h3 className="text-xl font-extrabold text-foreground">{plan.name}</h3>
          {isCurrent && (
            <Badge className="bg-primary/10 text-primary border-primary/20 font-bold">
              In Uso
            </Badge>
          )}
        </div>
        <p className="text-xs text-muted-foreground mt-1 min-h-[32px]">{plan.badge}</p>

        {/* Pricing */}
        <div className="mt-4 mb-6">
          {plan.priceMonth === 0 ? (
            <div className="text-3xl font-black text-foreground">0 €</div>
          ) : (
            <div className="flex items-baseline gap-1">
              <span className="text-3xl font-black text-foreground">
                {formatPrice(price)}
              </span>
              <span className="text-xs text-muted-foreground font-medium">/mese</span>
              <span className="text-[10px] text-muted-foreground block">
                {isAnnual ? `(${formatPrice(plan.priceYear)} una volta all'anno)` : "imposte incluse"}
              </span>
            </div>
          )}
        </div>

        {/* Feature List */}
        <div className="space-y-2.5 border-t border-border/40 pt-4">
          {features.map((item, idx) => (
            <div key={idx} className="flex items-start gap-2.5 text-xs">
              {item.check ? (
                <Check className="size-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
              ) : (
                <X className="size-4 text-muted-foreground/40 shrink-0 mt-0.5" />
              )}
              <span className={item.check ? "text-foreground font-medium" : "text-muted-foreground/60 line-through"}>
                {item.label}
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* CTA Button */}
      <div className="mt-8 pt-4 border-t border-border/40">
        <Button
          onClick={onSelect}
          disabled={isCurrent || updating}
          variant={isCurrent ? "outline" : highlighted ? "default" : "secondary"}
          className={`w-full font-bold rounded-xl py-2.5 ${
            isCurrent
              ? "opacity-60 cursor-default"
              : highlighted
              ? "bg-primary text-primary-foreground shadow-md hover:bg-primary/90"
              : ""
          }`}
        >
          {isCurrent ? "Piano Corrente" : `Seleziona ${plan.name}`}
        </Button>
      </div>
    </div>
  );
}
