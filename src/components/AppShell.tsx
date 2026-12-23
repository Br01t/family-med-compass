import { useIsMobile } from "@/hooks/use-mobile";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { useEffect, useState, type ReactNode } from "react";
import {
  Activity,
  AlertTriangle,
  Bell,
  BookOpen,
  LayoutDashboard,
  LogOut,
  NotebookPen,
  Package,
  PieChart,
  Pill,
  Settings,
  Sparkles,
  Users,
  Wrench,
} from "lucide-react";

import { cn } from "@/lib/utils";
import { useFamilyMed } from "@/lib/store";
import { useFeatureToggles } from "@/lib/feature-toggles";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import { Button } from "@/components/ui/button";
import { AppFooter } from "@/components/AppFooter";
import { PrivatePhotoImg } from "@/components/PrivatePhotoImg";
import { extractCaregiverAvatarPath } from "@/lib/caregiver-avatar-url";

const nav = [
  { title: "Dashboard", url: "/caregiver", icon: LayoutDashboard },
  { title: "Pazienti", url: "/pazienti", icon: Users },
  { title: "Terapie", url: "/terapie", icon: Pill },
  { title: "Dosi da confermare", url: "/dose-da-confermare", icon: AlertTriangle },
  { title: "Storico & Report", url: "/storico-report", icon: PieChart },
  { title: "Parametri vitali", url: "/parametri", icon: Activity },
  { title: "Diario benessere", url: "/diario", icon: NotebookPen },
  { title: "Scorte", url: "/scorte", icon: Package },

  { title: "Notifiche", url: "/notifiche", icon: Bell },
  { title: "Eccezioni & Imprevisti", url: "/eccezioni", icon: Wrench },
  { title: "Piani e Abbonamenti", url: "/abbonamento", icon: Sparkles },
  { title: "Guida", url: "/guida", icon: BookOpen },
  { title: "Impostazioni", url: "/impostazioni", icon: Settings },
];

function AppSidebar() {
  const navigate = useNavigate();
  const path = useRouterState({ select: (r) => r.location.pathname });
  const { data, user, logout } = useFamilyMed();
  const { toggles } = useFeatureToggles();
  const isActive = (url: string) =>
    url === "/caregiver" ? path === "/caregiver" : path.startsWith(url);

  const unreadCount = data.notifications.filter(
    (n) => !n.read && (!n.targetUserId || n.targetUserId === user?.id),
  ).length;

  const handleLogout = async () => {
    try {
      await logout();
    } finally {
      navigate({ to: "/login", replace: true });
    }
  };

  const filteredNav = nav.filter((item) => {
    if (item.url === "/storico-report") return toggles.storico;
    if (item.url === "/parametri") return toggles.parametri;
    if (item.url === "/diario") return toggles.diario;
    if (item.url === "/scorte") return toggles.scorte;
    if (item.url === "/eccezioni") return toggles.eccezioni;
    return true;
  });

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader className="border-b border-sidebar-border/60">
        <Link to="/" className="flex items-center gap-3 px-2 py-2">
          <div className="grid size-10 shrink-0 place-items-center rounded-2xl bg-primary text-primary-foreground shadow-lift">
            <Pill className="size-5" />
          </div>
          <div className="min-w-0 group-data-[collapsible=icon]:hidden">
            <p className="truncate text-base font-black tracking-tight">FamilyMed</p>
            <p className="truncate text-[11px] uppercase tracking-widest text-muted-foreground">
              Caregiver
            </p>
          </div>
        </Link>
      </SidebarHeader>

      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel>Navigazione</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {filteredNav.map((item) => {
                const showBadge = item.url === "/notifiche" && unreadCount > 0;
                return (
                  <SidebarMenuItem key={item.url}>
                    <SidebarMenuButton asChild isActive={isActive(item.url)} tooltip={item.title}>
                      <Link to={item.url} className="relative flex items-center gap-3">
                        <item.icon className="size-4" />
                        <span>{item.title}</span>
                        {showBadge && (
                          <span className="ml-auto grid min-w-5 h-5 place-items-center rounded-full bg-destructive px-1.5 text-[10px] font-bold text-destructive-foreground group-data-[collapsible=icon]:absolute group-data-[collapsible=icon]:right-1 group-data-[collapsible=icon]:top-1 group-data-[collapsible=icon]:ml-0">
                            {unreadCount > 9 ? "9+" : unreadCount}
                          </span>
                        )}
                      </Link>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter className="border-t border-sidebar-border/60">
        {(() => {
          const currentCaregiver = data.caregivers.find((c) => c.id === user?.id);
          const currentPatient = data.patients.find((p) => p.id === user?.id);

          const currentProfile = currentCaregiver
            ? {
                photo: currentCaregiver.photo,
                name: currentCaregiver.name,
                caregiver: true,
              }
            : currentPatient
              ? {
                  photo: currentPatient.photo,
                  name: currentPatient.name,
                  caregiver: false,
                }
              : null;

          return (
            <div className="space-y-1">
              {currentProfile && (
                <div className="flex items-center gap-3 rounded-xl px-2 py-2 group-data-[collapsible=icon]:hidden">
                  <SidebarProfileAvatar
                    photo={currentProfile.photo}
                    name={currentProfile.name}
                    caregiver={currentProfile.caregiver}
                  />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold">{currentProfile.name}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {currentProfile.caregiver ? "Caregiver" : "Paziente"}
                    </p>
                  </div>
                </div>
              )}
            </div>
          );
        })()}
        <div className="space-y-2">
          <Button
            variant="ghost"
            size="sm"
            className="w-full justify-start group-data-[collapsible=icon]:hidden"
            onClick={handleLogout}
          >
            <LogOut className="mr-2 size-4" />
            Esci
          </Button>
        </div>
      </SidebarFooter>
    </Sidebar>
  );
}

function SidebarProfileAvatar({
  photo,
  name,
  caregiver = false,
}: {
  photo?: string | null;
  name: string;
  caregiver?: boolean;
}) {
  const initials =
    name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase())
      .join("") || (caregiver ? "C" : "P");

  const fallback = (
    <div className="grid size-9 shrink-0 place-items-center rounded-full bg-primary-soft text-sm font-bold text-primary">
      {initials}
    </div>
  );

  if (caregiver) {
    const path = extractCaregiverAvatarPath(photo);
    if (path) {
      return (
        <div className="relative size-9 shrink-0">
          <div className="absolute inset-0">{fallback}</div>
          <PrivatePhotoImg
            bucket="caregiver-avatars"
            path={path}
            alt=""
            className="relative size-9 rounded-full border border-sidebar-border/60 object-cover"
          />
        </div>
      );
    }
  }

  if (photo?.startsWith("data:") || photo?.startsWith("http://") || photo?.startsWith("https://")) {
    return (
      <img
        src={photo}
        alt=""
        className="size-9 shrink-0 rounded-full border border-sidebar-border/60 object-cover"
      />
    );
  }

  return fallback;
}

export function AppShell({
  title,
  subtitle,
  actions,
  children,
}: {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const { dataLoadError, retryDataLoad } = useFamilyMed();
  const isMobile = useIsMobile();
  // Ora e data solo nel browser: il server lavora in UTC e React scartava la pagina
  // ricevuta a ogni apertura per la differenza. Si aggiorna ogni 30 secondi.
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const id = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(id);
  }, []);
  const dateStr = now?.toLocaleDateString("it-IT", {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
  const timeStr = now?.toLocaleTimeString("it-IT", {
    hour: "2-digit",
    minute: "2-digit",
  });

  return (
    <SidebarProvider>
      <div className="flex min-h-screen w-full bg-background overflow-x-hidden">
        <AppSidebar />
        <div className="flex flex-1 flex-col min-w-0 max-w-full w-full overflow-x-hidden">
          <header className="sticky top-0 z-10 flex min-h-16 items-center gap-3 border-b border-border/60 bg-background/85 px-4 pt-[env(safe-area-inset-top)] backdrop-blur-md md:px-8 w-full max-w-full shrink-0">
            <SidebarTrigger className="-ml-1" />
            <div className="min-w-0 flex-1">
              <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4">
                <div className="min-w-0">
                  <h1
                    className={cn(
                      "truncate font-display text-lg font-semibold tracking-tight md:text-xl",
                    )}
                  >
                    {title}
                  </h1>
                  {subtitle && (
                    <p className="truncate text-xs text-muted-foreground md:text-sm">{subtitle}</p>
                  )}
                </div>
                <div className="hidden shrink-0 items-center gap-4 md:flex">
                  <div className="text-right">
                    <p className="text-xs font-medium capitalize text-muted-foreground">
                      {dateStr}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {timeStr} · <span className="text-success">Live</span>
                    </p>
                  </div>
                  {!isMobile && actions}
                </div>
              </div>
            </div>
          </header>
          {/* Corretto qui: impedisce l'overflow orizzontale ed espansioni anomale su mobile */}
          <main
            key={title}
            className="fm-page flex-1 w-full max-w-full min-w-0 px-4 py-6 md:px-8 md:py-8 overflow-x-hidden block"
          >
            {dataLoadError && (
              <div className="mb-5 flex flex-col items-start justify-between gap-3 rounded-2xl border border-accent/30 bg-accent-soft px-4 py-3 sm:flex-row sm:items-center">
                <div className="flex items-center gap-2 text-sm font-semibold text-accent">
                  <AlertTriangle className="size-4 shrink-0" />
                  Non riusciamo a caricare i tuoi dati. Quelli mostrati potrebbero non essere
                  aggiornati.
                </div>
                <Button variant="outline" size="sm" onClick={retryDataLoad} className="shrink-0">
                  Riprova
                </Button>
              </div>
            )}
            {/* su telefono l'intestazione non ha spazio: le azioni della pagina stanno qui */}
            {isMobile && actions && <div className="mb-5 [&_button]:w-full [&_a]:w-full">{actions}</div>}
            {children}
          </main>
          <AppFooter />
        </div>
      </div>
    </SidebarProvider>
  );
}