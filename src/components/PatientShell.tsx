import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { Activity, Bell, Home, LogOut, Pill, Settings } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AppFooter } from "@/components/AppFooter";
import { useFamilyMed } from "@/lib/store";
import { cn } from "@/lib/utils";

/**
 * Shell mobile-first dedicato al paziente.
 * Header semplice + bottom nav con SOLO le sezioni destinate al paziente
 * (nessuna voce del caregiver). Nessuna sidebar.
 */
const PATIENT_NAV = [
  { to: "/paziente", label: "Home", icon: Home },
  { to: "/le-mie-terapie", label: "Terapie", icon: Pill },
  { to: "/parametri", label: "Parametri", icon: Activity },
  { to: "/notifiche", label: "Notifiche", icon: Bell },
  { to: "/impostazioni", label: "Account", icon: Settings },
] as const;


export function PatientShell({
  title,
  subtitle,
  children,
  wide = false,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
  /** Per le pagine con tabelle o più colonne. */
  wide?: boolean;
}) {
  const navigate = useNavigate();
  const { data, user, logout } = useFamilyMed();
  const pathname = useRouterState({ select: (r) => r.location.pathname });

  const patient =
    (user && data?.patients?.find((p) => p.userId === user.id)) ??
    data?.patients?.find((p) => p.id === data.currentPatientId) ??
    data?.patients?.[0];

  const unreadCount = data.notifications.filter(
    (n) =>
      !n.read &&
      (!n.targetUserId || n.targetUserId === user?.id) &&
      (!n.patientId || !patient || n.patientId === patient.id),
  ).length;

  const handleLogout = async () => {
    await logout();
    navigate({ to: "/login" });
  };

  return (
    <div className="min-h-screen bg-background pb-24">
      <header className="mx-auto flex max-w-xl sm:max-w-2xl items-center justify-between px-4 sm:px-5 pt-5">
        <Link to="/paziente" className="flex items-center gap-2 font-black tracking-tight">
          <span className="grid size-8 place-items-center rounded-xl bg-primary text-primary-foreground">
            <Pill className="size-4" />
          </span>
          FamilyMed
        </Link>
        <Button variant="ghost" size="icon" onClick={handleLogout} aria-label="Esci">
          <LogOut className="size-5" />
        </Button>
      </header>

      <main key={title} className={cn("fm-page mx-auto px-4 pt-6 sm:px-5", wide ? "max-w-6xl" : "max-w-xl sm:max-w-2xl")}>
        <div className="mb-6">
          <h1 className="font-display text-3xl font-semibold tracking-tight sm:text-4xl">
            {title}
          </h1>
          {subtitle && <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p>}
        </div>
        {children}

        <AppFooter />
      </main>

      {/* Bottom nav: solo sezioni per il paziente */}
      <nav className="fixed bottom-0 left-0 right-0 z-20 border-t border-border/60 bg-background/95 backdrop-blur pb-[env(safe-area-inset-bottom)]">
        <ul className="mx-auto grid max-w-xl sm:max-w-2xl grid-cols-5">
          {PATIENT_NAV.map((item) => {
            const active =
              item.to === "/paziente"
                ? pathname === "/paziente"
                : pathname.startsWith(item.to);
            const Icon = item.icon;
            const showBadge = item.to === "/notifiche" && unreadCount > 0;
            return (
              <li key={item.to}>
                <Link
                  to={item.to}
                  className={cn(
                    "relative flex flex-col items-center gap-1 py-3 text-[11px] font-semibold transition",
                    active ? "text-primary" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <Icon className="size-5" />
                  <span>{item.label}</span>
                  {showBadge && (
                    <span className="absolute right-[calc(50%-18px)] top-2 grid size-4 place-items-center rounded-full bg-accent text-[9px] font-bold text-accent-foreground">
                      {unreadCount > 9 ? "9+" : unreadCount}
                    </span>
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </div>
  );
}