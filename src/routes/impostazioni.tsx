import { useEffect, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { toast } from "sonner";
import { BookOpen, ShieldCheck, FileText, Cookie, Mail, ChevronRight, Shield, Download, Trash2, AlertTriangle, PieChart, Activity, Package, NotebookPen, Wrench, Sliders, Sparkles } from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { PatientShell } from "@/components/PatientShell";
import { FamilyInviteCard } from "@/components/FamilyInviteCard";
import { MedicalProfileCard } from "@/components/MedicalProfileCard";
import { AccountDataCard } from "@/components/AccountDataCard";
import { CaregiverProfileCard } from "@/components/CaregiverProfileCard";
import { PushCard } from "@/components/PushCard";
import { MfaSecurityCard } from "@/components/MfaSecurityCard";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useFamilyMed, useFamilyMedAuth } from "@/lib/store";
import { useFeatureToggles, type FeatureKey } from "@/lib/feature-toggles";
import { PLAN_LIMITS } from "@/lib/subscription";
import { LEGAL_CONTACT } from "@/lib/legal-contact";
import {
  activeConsent,
  CONSENTS_CHANGED_EVENT,
  fetchMyConsents,
  revokeHealthConsent,
  type ConsentRow,
} from "@/lib/consents";
import { logger } from "@/lib/logger";

export const Route = createFileRoute("/impostazioni")({
  head: () => ({ meta: [{ title: "Impostazioni — FamilyMed" }] }),
  component: SettingsPage,
});

function SettingsPage() {
  const { data, user, userProfile, loadingAuth, logout, isPrimaryCaregiverOf } = useFamilyMed();
  const isPatient = userProfile?.role === "paziente";

  if (loadingAuth) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background">
        <p className="text-sm text-muted-foreground">Caricamento…</p>
      </div>
    );
  }

  // Vista paziente: profilo + inviti famiglia + installazione app.
  if (isPatient && user && userProfile) {
    const myPatient = data.patients.find((p) => p.userId === user.id) ?? data.patients[0];
    return (
      <PatientShell title="Impostazioni" subtitle="Il tuo account e l'app">
        <div className="space-y-4">
          <section className="rounded-3xl border border-border/60 bg-card p-4 shadow-card sm:p-6">
            <h2 className="text-lg font-black tracking-tight">Il tuo account</h2>
            <div className="mt-4 space-y-4">
              <Field label="Nome" value={userProfile.name} />
              <Field label="Email" value={userProfile.email} />
              <Button
                variant="destructive"
                className="w-full mt-2"
                onClick={async () => { await logout(); toast.info("Sessione chiusa."); }}
              >
                Disconnetti
              </Button>
            </div>
          </section>
          {myPatient && <FamilyInviteCard patient={myPatient} />}
          {myPatient && (
            <MedicalProfileCard patientId={myPatient.id} isPrimary={isPrimaryCaregiverOf(myPatient.id)} />
          )}
          <SubscriptionCard isPatient />
          <GdprConsentCard userId={user?.id} />
          <PushCard />
          <InstallCard />
          <AccountDataCard />
          <MfaSecurityCard />
          <InfoAssistenzaCard />
        </div>
      </PatientShell>
    );
  }

  return (
    <AppShell title="Impostazioni" subtitle="Account e installazione">
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="rounded-3xl border border-border/60 bg-card p-4 shadow-card sm:p-6">
          <h2 className="text-lg font-black tracking-tight">Profilo & Account</h2>
          {loadingAuth ? (
            <div className="py-8 text-center text-sm text-muted-foreground">Caricamento account...</div>
          ) : user && userProfile ? (
            <div className="mt-4 space-y-4">
              <Field label="Nome" value={userProfile.name} />
              <Field label="Email" value={userProfile.email} />
              <Field label="Ruolo" value={userProfile.role} capitalize />
              <Button
                variant="destructive"
                className="w-full mt-2"
                onClick={async () => { await logout(); toast.info("Sessione chiusa."); }}
              >
                Disconnetti
              </Button>
            </div>
          ) : (
            <div className="mt-4 grid gap-2">
              <p className="text-sm text-muted-foreground">
                Accedi o crea un account per salvare i dati e condividerli con la famiglia.
              </p>
              <Button asChild>
                <Link to="/login">Accedi</Link>
              </Button>
              <Button asChild variant="outline">
                <Link to="/registrati">Registrati</Link>
              </Button>
            </div>
          )}
        </section>

        <SubscriptionCard />

        {user && userProfile && <CaregiverProfileCard />}

        <FeatureTogglesCard />

        <PushCard />

        <InstallCard />

        {user && userProfile && <GdprConsentCard userId={user.id} />}

        <AccountDataCard />

        <MfaSecurityCard />

        <InfoAssistenzaCard />

        <section className="rounded-3xl border border-border/60 bg-card p-4 shadow-card sm:p-6">
          <h2 className="text-lg font-black tracking-tight">Sincronizzazione</h2>
          <p className="mt-3 text-sm text-muted-foreground">
            {user
              ? "✓ Dati sincronizzati sul cloud in tempo reale. Ogni azione è condivisa istantaneamente tra paziente e caregiver."
              : "Accedi per sincronizzare i tuoi dati sul cloud."}
          </p>
          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-border/50 p-3">
              <p className="text-[10px] uppercase tracking-widest text-muted-foreground">
                Stato
              </p>
              <p className="mt-1 font-bold text-success">
                Online
              </p>
            </div>

            <div className="rounded-xl border border-border/50 p-3">
              <p className="text-[10px] uppercase tracking-widest text-muted-foreground">
                Aggiornamenti
              </p>
              <p className="mt-1 font-bold">
                In tempo reale
              </p>
            </div>
          </div>
        </section>

        <section className="rounded-3xl border border-border/60 bg-card p-4 shadow-card sm:p-6">
          <h2 className="text-lg font-black tracking-tight">Uno strumento in più per la famiglia</h2>
          <p className="mt-3 text-sm text-muted-foreground">
            FamilyMed nasce per aiutare paziente e familiari a rimanere sincronizzati
            nella gestione delle terapie. <b>Continua sempre a seguire la normale procedura
            prevista per l'assunzione delle cure</b> e utilizza questa app come <b>supporto
            aggiuntivo</b> per avere più ordine, promemoria e <b>condivisione</b> delle informazioni.
          </p>
          <div className="mt-4 rounded-2xl border border-primary/20 bg-primary-soft/40 p-4">
            <p className="text-sm font-semibold text-primary">
              L'app è in continua evoluzione
            </p>
            <p className="mt-1 text-sm text-muted-foreground">
              Nuove idee, funzioni o miglioramenti possono essere aggiunti nel tempo per
              renderla sempre più utile alle esigenze della famiglia. Se noti errori o
              comportamenti imprevisti, verranno analizzati e risolti per migliorare
              continuamente l'esperienza.
            </p>
          </div>
        </section>
      </div>
    </AppShell>
  );
}

/* ---------------- Privacy & Consensi (GDPR) ---------------- */

function GdprConsentCard({ userId }: { userId?: string }) {
  const [consents, setConsents] = useState<ConsentRow[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [confirming, setConfirming] = useState(false);
  const [revoking, setRevoking] = useState(false);

  useEffect(() => {
    if (!userId) return;
    const load = async () => {
      try {
        setConsents(await fetchMyConsents(userId));
        setStatus("ready");
      } catch (e) {
        logger.warn("Consensi non disponibili:", e);
        setStatus("error");
      }
    };
    void load();
    window.addEventListener(CONSENTS_CHANGED_EVENT, load);
    return () => window.removeEventListener(CONSENTS_CHANGED_EVENT, load);
  }, [userId]);

  const terms = activeConsent(consents, "terms_privacy");
  const health = activeConsent(consents, "health_data");
  const date = (row: ConsentRow) => new Date(row.granted_at).toLocaleDateString("it-IT");

  async function handleRevoke() {
    setRevoking(true);
    try {
      await revokeHealthConsent();
      setConfirming(false);
      toast.success("Consenso revocato", {
        description: "Le funzioni sulle terapie restano bloccate finché non lo presti di nuovo.",
      });
    } catch {
      toast.error("Revoca non riuscita", { description: "Controlla la connessione e riprova." });
    } finally {
      setRevoking(false);
    }
  }

  return (
    <section className="rounded-3xl border border-border/60 bg-card p-4 shadow-card sm:p-6">
      <div className="flex items-center gap-2">
        <ShieldCheck className="size-5 text-primary" />
        <h2 className="text-lg font-black tracking-tight">Privacy & Consensi (GDPR)</h2>
      </div>
      <p className="mt-2 text-sm text-muted-foreground">
        Stato dei consensi prestati ai sensi del Regolamento UE 2016/679.
      </p>

      {status === "loading" && (
        <p className="mt-4 text-xs text-muted-foreground">Caricamento consensi...</p>
      )}
      {status === "error" && (
        <p className="mt-4 text-xs text-destructive">
          Non è stato possibile leggere i consensi. Riprova più tardi.
        </p>
      )}
      {status === "ready" && (
        <div className="mt-4 space-y-3">
          {[
            { label: "Termini & Informativa Privacy", row: terms },
            { label: "Consenso Dati Sanitari (Art. 9.2.a)", row: health },
          ].map(({ label, row }) => (
            <div
              key={label}
              className="flex items-center justify-between gap-3 rounded-2xl border border-border/50 bg-surface p-3 text-xs"
            >
              <div>
                <p className="font-bold text-foreground">{label}</p>
                <p className="text-muted-foreground">
                  {row ? `Prestato il ${date(row)}` : "Nessun consenso attivo registrato"}
                </p>
              </div>
              <span className={`font-semibold ${row ? "text-success" : "text-destructive"}`}>
                {row ? "✓ Attivo" : "Mancante"}
              </span>
            </div>
          ))}

          {health && !confirming && (
            <Button variant="outline" size="sm" onClick={() => setConfirming(true)}>
              Revoca il consenso ai dati sanitari
            </Button>
          )}
          {health && confirming && (
            <div className="rounded-2xl border border-destructive/40 p-3 text-xs">
              <p>
                Non potrai più usare terapie, dosi e parametri finché non presti di nuovo il consenso.
                Smetti di ricevere promemoria e avvisi. I dati già salvati restano finché non li elimini: per
                cancellarli usa "Gestione dati account" qui sotto.
              </p>
              <div className="mt-3 flex gap-2">
                <Button size="sm" variant="destructive" onClick={handleRevoke} disabled={revoking}>
                  {revoking ? "Revoca…" : "Conferma revoca"}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
                  Annulla
                </Button>
              </div>
            </div>
          )}

          <div className="mt-4 rounded-2xl border border-primary/20 bg-primary-soft/30 p-3 text-xs text-muted-foreground">
            <p>
              Puoi esercitare in ogni momento il <strong>Diritto alla Portabilità (Art. 20)</strong>{" "}
              o il <strong>Diritto all'Oblio (Art. 17)</strong> dal pannello "Gestione dati account"
              qui sotto.
            </p>
          </div>
        </div>
      )}
    </section>
  );
}

/* ---------------- Informazioni & assistenza ---------------- */

const INFO_LINKS = [
  { to: "/guida", label: "Guida all'app", icon: BookOpen },
  { to: "/privacy", label: "Privacy", icon: ShieldCheck },
  { to: "/termini", label: "Termini di Servizio", icon: FileText },
  { to: "/cookie", label: "Cookie Policy", icon: Cookie },
] as const;

function InfoAssistenzaCard() {
  return (
    <section className="rounded-3xl border border-border/60 bg-card p-4 shadow-card sm:p-6">
      <h2 className="text-lg font-black tracking-tight">Informazioni & assistenza</h2>
      <p className="mt-2 text-sm text-muted-foreground">
        Guida all'app e documenti legali di FamilyMed.
      </p>
      <ul className="mt-4 divide-y divide-border/50 overflow-hidden rounded-2xl border border-border/50">
        {INFO_LINKS.map(({ to, label, icon: Icon }) => (
          <li key={to}>
            <Link
              to={to}
              className="flex items-center gap-3 px-4 py-3 text-sm font-semibold hover:bg-muted/50 transition-colors"
            >
              <Icon className="size-4 shrink-0 text-muted-foreground" />
              <span className="flex-1">{label}</span>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
            </Link>
          </li>
        ))}
        <li>
          <a
            href={`mailto:${LEGAL_CONTACT.privacyEmail}`}
            className="flex items-center gap-3 px-4 py-3 text-sm font-semibold hover:bg-muted/50 transition-colors"
          >
            <Mail className="size-4 shrink-0 text-muted-foreground" />
            <span className="flex-1">Contattaci</span>
            <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
          </a>
        </li>
      </ul>
    </section>
  );
}

/* ---------------- Installa app ---------------- */

function InstallCard() {
  const [installed, setInstalled] = useState(false);
  const [deferred, setDeferred] = useState<any>(null);
  const [isIOS, setIsIOS] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const standalone =
      window.matchMedia?.("(display-mode: standalone)").matches ||
      (window.navigator as any).standalone === true;
    setInstalled(standalone);
    const ua = window.navigator.userAgent;
    setIsIOS(/iPad|iPhone|iPod/.test(ua) && !(window as any).MSStream);

    const onPrompt = (e: Event) => { e.preventDefault(); setDeferred(e); };
    const onInstalled = () => { setInstalled(true); setDeferred(null); };
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  async function install() {
    if (!deferred) return;
    deferred.prompt();
    const { outcome } = await deferred.userChoice;
    if (outcome === "accepted") toast.success("App installata!");
    setDeferred(null);
  }

  return (
    <section className="rounded-3xl border border-border/60 bg-card p-4 shadow-card sm:p-6">
      <h2 className="text-lg font-black tracking-tight">Installa app</h2>
      <p className="mt-2 text-sm text-muted-foreground">
        Installa FamilyMed sul telefono per usarla come una vera app, sempre disponibile in home.
      </p>
      <div className="mt-4">
        {installed ? (
          <div className="rounded-xl border border-green-500/40 bg-green-500/10 p-3 text-sm font-semibold text-green-700 dark:text-green-400">
            ✓ App installata su questo dispositivo
          </div>
        ) : deferred ? (
          <Button onClick={install} className="w-full">Installa FamilyMed</Button>
        ) : isIOS ? (
          <div className="rounded-xl border border-border/50 bg-muted/40 p-3 text-sm">
            <p className="font-semibold">Su iPhone/iPad:</p>
            <ol className="mt-2 list-decimal pl-5 text-muted-foreground space-y-1">
              <li>Tocca <b>Condividi</b> nella barra di Safari</li>
              <li>Scegli <b>Aggiungi alla schermata Home</b></li>
              <li>Conferma con <b>Aggiungi</b></li>
            </ol>
          </div>
        ) : (
          <div className="rounded-xl border border-border/50 bg-muted/40 p-3 text-sm text-muted-foreground">
            Apri questa pagina dal browser del telefono e usa il menu <b>"Installa app"</b> o <b>"Aggiungi a schermata Home"</b>.
          </div>
        )}
      </div>
    </section>
  );
}

function Field({ label, value, capitalize }: { label: string; value: string; capitalize?: boolean }) {
  return (
    <div className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-3 border-b border-border/50 pb-2 last:border-0">
      <span className="text-xs font-bold uppercase tracking-widest text-muted-foreground">{label}</span>
      <span className={`truncate text-right text-sm font-semibold ${capitalize ? "capitalize" : ""}`}>{value}</span>
    </div>
  );
}

/* ---------------- Moduli & Funzionalità App ---------------- */

function FeatureTogglesCard() {
  const { toggles, toggleFeature } = useFeatureToggles();

  const items: {
    key: FeatureKey;
    title: string;
    description: string;
    icon: typeof PieChart;
  }[] = [
    {
      key: "storico",
      title: "Storico & Report",
      description: "Grafico aderenza, storico giornaliero e download report PDF per il medico.",
      icon: PieChart,
    },
    {
      key: "parametri",
      title: "Parametri vitali",
      description: "Monitoraggio e registrazione di pressione, glicemia, peso e saturazione.",
      icon: Activity,
    },
    {
      key: "scorte",
      title: "Scorte farmaci",
      description: "Conteggio pillole rimanenti, confezioni disponibili e avvisi di scorta bassa.",
      icon: Package,
    },
    {
      key: "diario",
      title: "Diario benessere",
      description: "Annotazioni e storico giornaliero su sintomatologia e stato generale.",
      icon: NotebookPen,
    },
    {
      key: "eccezioni",
      title: "Eccezioni & Imprevisti",
      description: "Gestione variazioni temporanee di orario e sospensioni straordinarie.",
      icon: Wrench,
    },
  ];

  return (
    <section className="rounded-3xl border border-border/60 bg-card p-4 shadow-card sm:p-6">
      <div className="flex items-center gap-2">
        <Sliders className="size-5 text-primary" />
        <h2 className="text-lg font-black tracking-tight">Moduli & Funzionalità App</h2>
      </div>
      <p className="mt-2 text-sm text-muted-foreground">
        Attiva o disattiva i vari moduli dell'app in base alle esigenze della famiglia. I moduli disattivati verranno nascosti dal menu di navigazione.
      </p>

      <div className="mt-4 space-y-3">
        {items.map(({ key, title, description, icon: Icon }) => (
          <div
            key={key}
            className="flex items-center justify-between gap-3 rounded-2xl border border-border/50 bg-surface p-3.5"
          >
            <div className="flex items-start gap-3 min-w-0 flex-1">
              <div className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-xl bg-primary-soft text-primary">
                <Icon className="size-4" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-bold text-foreground leading-tight">{title}</p>
                <p className="mt-0.5 text-xs text-muted-foreground leading-snug">{description}</p>
              </div>
            </div>
            <Switch
              checked={toggles[key]}
              onCheckedChange={(val) => {
                toggleFeature(key, val);
                toast.success(val ? `Modulo "${title}" attivato` : `Modulo "${title}" disattivato`);
              }}
              aria-label={`Toggle ${title}`}
            />
          </div>
        ))}
      </div>
    </section>
  );
}

function SubscriptionCard({ isPatient = false }: { isPatient?: boolean }) {
  const { subscriptionPlan } = useFamilyMedAuth();
  const plan = PLAN_LIMITS[subscriptionPlan];

  return (
    <section className="rounded-3xl border border-border/60 bg-card p-4 shadow-card sm:p-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Sparkles className="size-5 text-primary" />
          <h2 className="text-lg font-black tracking-tight">Piano & Abbonamento</h2>
        </div>
        <span className="font-extrabold text-xs text-primary px-3 py-1 bg-primary/10 rounded-full border border-primary/20">
          Piano {plan.name}
        </span>
      </div>
      <p className="mt-2 text-sm text-muted-foreground">
        {isPatient ? "Puoi essere seguito da" : <>Gestisci fino a <strong className="text-foreground">{plan.maxPatients} {plan.maxPatients === 1 ? "paziente" : "pazienti"}</strong> e</>} fino a <strong className="text-foreground">{plan.maxCaregiversPerPatient} {plan.maxCaregiversPerPatient === 1 ? "persona" : "persone"}</strong>{isPatient ? "." : " per paziente."}
      </p>
      <div className="mt-4">
        <Button asChild className="w-full font-bold rounded-xl gap-2">
          <Link to={"/abbonamento" as any}>
            <span>Gestisci o Cambia Piano</span>
            <ChevronRight className="size-4" />
          </Link>
        </Button>
      </div>
    </section>
  );
}