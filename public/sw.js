// FamilyMed Service Worker — cache dell'app shell e avvisi ad app chiusa.
const CACHE_NAME = "familymed-v5";
const STATIC_CACHE = "familymed-static-v5";

const PAGES_TO_CACHE = [
  "/", "/caregiver", "/paziente", "/pazienti", "/terapie", "/scorte",
  "/storico-report", "/notifiche", "/impostazioni", "/guida", "/le-mie-terapie",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((c) => c.addAll(PAGES_TO_CACHE).catch(() => {}))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((k) => k !== CACHE_NAME && k !== STATIC_CACHE).map((k) => caches.delete(k)),
      ),
    ).then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET") return;
  if (url.origin !== self.location.origin &&
      !url.hostname.includes("fonts.googleapis.com") &&
      !url.hostname.includes("fonts.gstatic.com")) return;

  const isStaticAsset =
    url.pathname.match(/\.(js|css|woff2?|ttf|otf|png|jpg|jpeg|svg|ico|webp)$/) ||
    url.hostname.includes("fonts.");
  if (isStaticAsset) {
    event.respondWith(
      caches.match(request).then((cached) => cached || fetch(request).then((response) => {
        if (!response || response.status !== 200) return response;
        const clone = response.clone();
        caches.open(STATIC_CACHE).then((c) => c.put(request, clone));
        return response;
      })),
    );
    return;
  }
  if (request.mode === "navigate" || request.headers.get("accept")?.includes("text/html")) {
    event.respondWith(
      fetch(request).then((response) => {
        if (response && response.status === 200) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((c) => c.put(request, clone));
        }
        return response;
      }).catch(() => caches.match(request).then((cached) => cached || caches.match("/"))),
    );
  }
});

// Avviso inviato dal server (src/lib/server/push-dispatch.server.ts). Va SEMPRE mostrata una
// notifica: i browser revocano l'iscrizione a chi riceve messaggi senza mostrarli.
self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    // messaggio illeggibile: si mostra il testo generico
  }
  event.waitUntil(
    self.registration.showNotification(data.title || "FamilyMed", {
      body: data.body || "Hai una nuova notifica.",
      icon: "/icons/icon-192.png",
      badge: "/icons/icon-192.png",
      tag: data.tag || "familymed", // stessa dose = un solo avviso, che si aggiorna
      renotify: true,
      requireInteraction: Boolean(data.sticky),
      vibrate: [400, 200, 400, 200, 400],
      lang: "it",
      data: { url: data.url || "/" },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  // solo pagine di questo sito
  const target = new URL(event.notification.data?.url || "/", self.location.origin);
  const url = target.origin === self.location.origin ? target.href : self.location.origin;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(async (windows) => {
      const open = windows[0];
      if (!open) return self.clients.openWindow(url);
      await open.focus();
      return open.navigate(url).catch(() => self.clients.openWindow(url));
    }),
  );
});
