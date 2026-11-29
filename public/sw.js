// Minimaler Service Worker: erlaubt "Zum Homescreen hinzufuegen" und haelt die App-Huelle der Tracker-Seite als Reserve bereit,
// damit sie auch bei kurzzeitig fehlendem Netz startet. Die Positions-Uebertragung selbst braucht trotzdem eine Verbindung.
//
// (29.11.2026) Vorher "Cache zuerst": Wer einmal einen Tracker-Link geoeffnet hatte, bekam style.css (und tracker.js) fuer IMMER
// aus dem Cache - auf der ganzen Seite, auch auf der Live-Karte. Auf dem Handy fehlten so das Handy-Layout und die Kopfzeile
// (winzige Karte, ueberlappende Knoepfe), obwohl der Server laengst die neue Fassung lieferte. Jetzt: immer zuerst das Netz,
// der Cache nur, wenn keine Verbindung besteht. Neuer Cache-Name, damit der alte beim Aktivieren geloescht wird.

const CACHE = 'regatta-tracker-shell-v4';
const SHELL_FILES = ['/tracker.html', '/css/style.css', '/js/tracker.js', '/manifest.webmanifest'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(SHELL_FILES)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;              // Kartenkacheln, Bibliotheken: Browser wie ohne Service Worker
  // Nie die API/WebSocket-Aufrufe aus dem Cache bedienen - immer live.
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/ws')) return;
  if (event.request.method !== 'GET') return;

  event.respondWith(
    fetch(event.request)
      .then((res) => {
        // Huelle aktuell halten (fuer den naechsten Start ohne Netz)
        if (res.ok && SHELL_FILES.includes(url.pathname)) {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put(url.pathname, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(url.pathname.startsWith('/t/') ? '/tracker.html' : event.request, { ignoreSearch: true })
        .then((cached) => cached || Response.error()))
  );
});
