'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');
const { WebSocketServer } = require('ws');
const QRCode = require('qrcode');
const store = require('./store');
const regatta = require('./regatta');
const crypto = require('crypto');
const { createAuthGuard } = require('./authguard');
const { createSessions } = require('./session');
const exporter = require('./export');
const apiVersion = require('./apiversion');
const signup = require('./signup');
const { runRetention } = require('./retention');
const { createMailer } = require('./mailer');

// Mailversand fuer die Selbst-Anmeldung (SMTP_* und MAIL_FROM in der .env); ohne Angaben bleibt der Versand aus.
const mailer = createMailer();
signup.setMailer(mailer);
if (mailer) console.log(`[mail] Versand ueber ${mailer.host} eingerichtet`);
else console.log('[mail] kein SMTP_HOST/MAIL_FROM gesetzt - Selbst-Anmeldung per Mail ist aus');

const PORT = parseInt(process.env.PORT || '3000', 10);
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';
// Optional: eigenes Token nur fuer das Gateway-Handy (darf nur Positionen melden, nichts verwalten).
const GATEWAY_TOKEN = process.env.GATEWAY_TOKEN || '';
// Optional: Zuschauer-Passwort. Gesetzt -> Live-Karte und Ergebnisse nur nach Login (/login.html); leer -> oeffentlich.
const VIEWER_PASSWORD = process.env.VIEWER_PASSWORD || '';
const sessions = createSessions({ adminToken: ADMIN_TOKEN, viewerPassword: VIEWER_PASSWORD, secret: process.env.SESSION_SECRET || '' });

if (!ADMIN_TOKEN) {
  console.warn(
    '[WARNUNG] Keine ADMIN_TOKEN Umgebungsvariable gesetzt - das Admin-Panel (neue Tracker anlegen) ist ' +
    'aktuell OHNE Passwort erreichbar. Bitte in .env / docker-compose.yml setzen!'
  );
}

const app = express();
// Hinter einem Reverse-Proxy (Traefik auf dem VPS): TRUST_PROXY=1 (Anzahl vertrauter Proxys) -> req.ip und req.secure kommen aus X-Forwarded-*
if (process.env.TRUST_PROXY) app.set('trust proxy', /^\d+$/.test(process.env.TRUST_PROXY) ? Number(process.env.TRUST_PROXY) : process.env.TRUST_PROXY);
// Jede API-Antwort nennt die Schnittstellenversion (Header), damit Clients Abweichungen bemerken.
app.use('/api', (req, res, next) => { res.set('X-API-Version', `${apiVersion.API_VERSION}.${apiVersion.API_MINOR}`); next(); });
app.disable('x-powered-by');
// Einfache Sicherheits-Header (keine Einbettung in fremde Seiten, kein Content-Sniffing).
// Referrer: nur die Herkunft (ohne Pfad) an fremde Server - die OSM-Kartenserver verlangen einen Referer und sperren sonst (403).
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'DENY');
  res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});
app.use(express.json({ limit: '500kb' }));

// Sperre nach wiederholten Fehlversuchen (Admin-, Gateway- und Tracker-Token)
const authGuard = createAuthGuard({
  maxFailures: parseInt(process.env.AUTH_MAX_FAILURES || '8', 10),
  blockMs: parseInt(process.env.AUTH_BLOCK_MINUTES || '15', 10) * 60 * 1000
});
app.use('/api/admin', authGuard.middleware);
app.use('/api/gateway', authGuard.middleware);

// Lese-Zugang fuer Analysen (ANALYSIS_TOKEN, Header x-analysis-token): darf ausschliesslich GET auf wenige Lese-Pfade (Wettfahrten, Ergebnisse, Spuren, Exporte).
// Alles andere (Schreiben, Tracker-Tokens, Admin-Verwaltung) bleibt gesperrt; ein falscher oder zu kurzer Token zaehlt wie jedes falsche Token fuer die Sperre.
const ANALYSIS_TOKEN = (process.env.ANALYSIS_TOKEN || '').length >= 24 ? process.env.ANALYSIS_TOKEN : '';
if (process.env.ANALYSIS_TOKEN && !ANALYSIS_TOKEN) console.warn('[WARNUNG] ANALYSIS_TOKEN ist kuerzer als 24 Zeichen und wird ignoriert.');
const ANALYSIS_READ_PATHS = [
  /^\/api\/regatta$/,
  /^\/api\/trackers$/,
  /^\/api\/trackers\/[^/]+(\/track)?$/,
  /^\/api\/races\/[^/]+\/(results|results\.csv|live|view|stats)$/,
  /^\/api\/admin\/export\/(tracks\.csv|tracks\.gpx|course\.gpx)$/,
  /^\/api\/admin\/history\/summary$/,
  /^\/api\/admin\/courses\/[^/]+\/export$/
];
app.use('/api', (req, res, next) => {
  const supplied = req.get('x-analysis-token');
  if (!supplied) return next();
  const ip = authGuard.clientIp(req);
  if (authGuard.blockedFor(ip) > 0) return res.status(429).json({ error: 'Zu viele Fehlversuche - bitte spaeter erneut versuchen' });
  if (!ANALYSIS_TOKEN || !safeEqual(supplied, ANALYSIS_TOKEN)) {
    authGuard.fail(ip);
    return res.status(401).json({ error: 'Ungueltiges Analyse-Token' });
  }
  if ((req.method !== 'GET' && req.method !== 'HEAD') || !ANALYSIS_READ_PATHS.some((re) => re.test(req.baseUrl + req.path))) {
    return res.status(403).json({ error: 'Der Analyse-Zugang darf nur lesen (Wettfahrten, Ergebnisse, Spuren, Exporte)' });
  }
  req.analysis = true;
  next();
});

// Seiten fuer Zuschauer nur mit Anmeldung (sonst Weiterleitung zur Login-Seite). Verwaltung, Gateway- und Tracker-Seiten
// sind nicht betroffen: dort schuetzen Tokens die Daten.
// '/' ist die oeffentliche Startseite (start.html, 29.11.2026) - die Live-Karte liegt unter /index.html
const VIEWER_PAGES = new Set(['/index.html', '/results.html', '/live.html']);
app.use((req, res, next) => {
  if (sessions.enabled && req.method === 'GET' && VIEWER_PAGES.has(req.path) && !sessions.fromRequest(req)) {
    return res.redirect(`/login.html?next=${encodeURIComponent(req.path)}`);
  }
  next();
});
// Startseite: oeffentlich, erklaert das Angebot und verlinkt Karte, Ergebnisse, Mitsegeln, Wettfahrtleitung, Impressum
app.get('/', (req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, '..', 'public', 'start.html'));
});
// Cup-Logik fuer das Segelspiel (cupspiel.html): dieselben Server-Dateien, fuer den Browser verpackt
app.get('/js/cuplogic.js', (req, res) => {
  res.set('Content-Type', 'application/javascript; charset=utf-8');
  res.set('Cache-Control', 'no-cache');
  res.send(require('./browserbundle').cupLogicBundle());
});
// Seiten, Skripte und Stile immer beim Server nachfragen (ETag): sonst zeigen Browser/Cloudflare nach einem Update teils tagelang den alten Stand.
app.use(express.static(path.join(__dirname, '..', 'public'), {
  setHeaders: (res, file) => { if (/\.(html|js|css|webmanifest)$/.test(file)) res.setHeader('Cache-Control', 'no-cache'); }
}));

// ---------- Hilfsfunktionen ----------

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function isSecure(req) {
  return req.secure || /https/i.test(req.get('x-forwarded-proto') || '') || /https/i.test(req.get('cf-visitor') || '');
}

// Das Token wird nur noch im Header akzeptiert (nicht in der URL, sonst landet es in Logs/Verlauf).
// Alternativ gilt eine Admin-Anmeldung per Cookie (POST /api/login mit dem Admin-Token).
function requireAdmin(req, res, next) {
  if (req.analysis) return next();          // nur auf den freigegebenen Lese-Pfaden (siehe ANALYSIS_READ_PATHS)
  const supplied = req.get('x-admin-token') || '';
  if (ADMIN_TOKEN && supplied && safeEqual(supplied, ADMIN_TOKEN)) return next();
  if (ADMIN_TOKEN && sessions.fromRequest(req) === 'admin') return next();
  return res.status(401).json({ error: 'Ungueltiges oder fehlendes Admin-Token' });
}

// Lesezugriff auf Karte/Ergebnisse: ohne VIEWER_PASSWORD offen; sonst Anmeldung (Cookie) ODER Admin-/Gateway-Token
// im Header ODER Token eines Trackers (fuer die Tracker-Seite im Handy).
function requireViewer(req, res, next) {
  if (req.analysis) return next();
  if (!sessions.enabled) return next();
  if (sessions.fromRequest(req)) return next();
  const admin = req.get('x-admin-token') || '';
  const gw = req.get('x-gateway-token') || '';
  if (ADMIN_TOKEN && admin && safeEqual(admin, ADMIN_TOKEN)) return next();
  if (GATEWAY_TOKEN && gw && safeEqual(gw, GATEWAY_TOKEN)) return next();
  const auth = req.get('authorization') || '';
  if (auth.startsWith('Bearer ') && store.findTrackerByToken(auth.slice(7))) return next();
  return res.status(401).json({ error: 'Anmeldung erforderlich' });
}

// ---------- Anmeldung (Cookie) ----------

// Zuschauer-Passwort oder Admin-Token -> Cookie. Falsche Eingaben zaehlen fuer die Sperre (authGuard).
app.post('/api/login', authGuard.middleware, (req, res) => {
  const role = sessions.checkPassword(req.body && req.body.password);
  if (!role) return res.status(401).json({ error: 'Passwort falsch' });
  res.set('Set-Cookie', sessions.cookieHeader(sessions.issue(role), isSecure(req)));
  res.json({ ok: true, role });
});

app.post('/api/logout', (req, res) => {
  res.set('Set-Cookie', sessions.clearCookieHeader(isSecure(req)));
  res.json({ ok: true });
});

// Oeffentlich und ohne Login: Clients (Segeluhr, Gateway) pruefen damit, ob die Schnittstelle zu ihnen passt.
// Oeffentlich: feste Regionen-Tags und Kursbibliothek (nur lesen) fuer den Kurs-Editor und die Kurssuche
app.get('/api/public/regions', (req, res) => {
  const counts = {};
  regatta.listCourses().forEach((c) => { if (c.region) counts[c.region] = (counts[c.region] || 0) + 1; });
  res.json({ regions: regatta.allRegions().map((r) => ({ ...r, courses: counts[r.id] || 0 })) });
});
app.get('/api/public/courses', (req, res) => {
  const region = String(req.query.region || '');
  const q = String(req.query.q || '').trim().toLowerCase();
  let list = regatta.listCourses().map(regatta.courseSummary);
  if (region) list = list.filter((c) => c.region === region);
  if (q) list = list.filter((c) => (c.name + ' ' + c.regionName + ' ' + c.description).toLowerCase().includes(q));
  list.sort((a, b) => (a.regionName || '~').localeCompare(b.regionName || '~', 'de') || a.name.localeCompare(b.name, 'de'));
  // activeCourseId: der in der Wettfahrtleitung gewaehlte Kurs (das Testspiel zeichnet ihn automatisch)
  res.json({ courses: list, activeCourseId: regatta.publicState().activeCourseId || null });
});
app.get('/api/public/courses/:id', (req, res) => res.json(regatta.exportCourse(req.params.id)));
app.get('/api/version', (req, res) => res.json(apiVersion.info()));

app.get('/api/session', (req, res) => {
  res.json({ enabled: sessions.enabled, role: sessions.fromRequest(req) });
});

function requireGateway(req, res, next) {
  const admin = req.get('x-admin-token') || '';
  const gw = req.get('x-gateway-token') || '';
  const ok = (ADMIN_TOKEN && safeEqual(admin, ADMIN_TOKEN)) || (GATEWAY_TOKEN && safeEqual(gw, GATEWAY_TOKEN));
  if (!ok) return res.status(401).json({ error: 'Ungueltiges Gateway-/Admin-Token' });
  next();
}

function isFiniteNumber(n) {
  return typeof n === 'number' && Number.isFinite(n);
}

// ---------- Oeffentliche API (Dashboard) ----------

// Alle Tracker inkl. letzter Position + Spur - fuer das Live-Dashboard.
app.get('/api/trackers', requireViewer, (req, res) => {
  res.json({ trackers: store.listPublicTrackers(), staleAfterMs: store.STALE_AFTER_MS });
});

// ---------- Tracker-API (vom Handy / DIY-Geraet aufgerufen) ----------

// Position eines einzelnen Trackers melden. Auth per Bearer-Token (pro Tracker einzigartig).
app.post('/api/trackers/:id/position', authGuard.middleware, (req, res) => {
  const { id } = req.params;
  const auth = req.get('authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : req.body.token;

  if (!store.getTracker(id)) return res.status(404).json({ error: 'Tracker unbekannt' });
  if (!store.verifyToken(id, token)) return res.status(401).json({ error: 'Ungueltiges Token' });

  const { lat, lon, accuracy, speed, heading, battery, ts } = req.body || {};
  if (!isFiniteNumber(lat) || !isFiniteNumber(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    return res.status(400).json({ error: 'lat/lon fehlen oder sind ungueltig' });
  }

  const entry = store.recordPosition(id, {
    lat,
    lon,
    accuracy: isFiniteNumber(accuracy) ? accuracy : null,
    speed: isFiniteNumber(speed) ? speed : null,
    heading: isFiniteNumber(heading) ? heading : null,
    battery: isFiniteNumber(battery) ? battery : null,
    ts: isFiniteNumber(ts) ? ts : Date.now(),
    src: 'own'
  });

  broadcast({ type: 'position', tracker: store.getPublicTracker(id, { trail: false }) });
  res.json({ ok: true, entry, ...regatta.trackerStop(id) });
});

// Segeluhr-Konfiguration (Wegpunkte, Boots-Profile, ...) pro Tracker ablegen/abrufen.
// Auth wie bei /position per Bearer-Token; das Admin-Token (Header) darf ebenfalls zugreifen.
function authTrackerConfig(req, res) {
  const { id } = req.params;
  const auth = req.get('authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!store.getTracker(id)) { res.status(404).json({ error: 'Tracker unbekannt' }); return false; }
  const adminHdr = req.get('x-admin-token') || '';
  const isAdmin = ADMIN_TOKEN && adminHdr && safeEqual(adminHdr, ADMIN_TOKEN);
  if (!isAdmin && !store.verifyToken(id, token)) { res.status(401).json({ error: 'Ungueltiges Token' }); return false; }
  return true;
}

app.get('/api/trackers/:id/config', authGuard.middleware, (req, res) => {
  if (!authTrackerConfig(req, res)) return;
  const cfg = store.getConfig(req.params.id);
  if (!cfg) return res.status(404).json({ error: 'Noch keine Konfiguration gespeichert' });
  res.json(cfg);
});

app.put('/api/trackers/:id/config', authGuard.middleware, (req, res) => {
  if (!authTrackerConfig(req, res)) return;
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({ error: 'Konfiguration muss ein JSON-Objekt sein' });
  }
  const cfg = store.setConfig(req.params.id, body);
  res.json({ ok: true, updatedAt: cfg.updatedAt });
});

// Mehrere (ggf. nachgesendete) Positionen auf einmal - der Handy-Client puffert bei Funkloch.
app.post('/api/trackers/:id/positions', authGuard.middleware, (req, res) => {
  const { id } = req.params;
  const auth = req.get('authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : req.body.token;
  if (!store.getTracker(id)) return res.status(404).json({ error: 'Tracker unbekannt' });
  if (!store.verifyToken(id, token)) return res.status(401).json({ error: 'Ungueltiges Token' });

  const list = Array.isArray(req.body && req.body.positions) ? req.body.positions.slice(0, 1000) : [];
  let accepted = 0;
  for (const p of list) {
    if (!p || !isFiniteNumber(p.lat) || !isFiniteNumber(p.lon) || !isFiniteNumber(p.ts)) continue;
    if (Math.abs(p.lat) > 90 || Math.abs(p.lon) > 180) continue;
    store.recordPosition(id, {
      lat: p.lat,
      lon: p.lon,
      accuracy: isFiniteNumber(p.accuracy) ? p.accuracy : null,
      speed: isFiniteNumber(p.speed) ? p.speed : null,
      heading: isFiniteNumber(p.heading) ? p.heading : null,
      battery: isFiniteNumber(p.battery) ? p.battery : null,
      ts: p.ts,
      src: 'own'
    });
    accepted += 1;
  }
  if (accepted) broadcast({ type: 'position', tracker: store.getPublicTracker(id, { trail: false }) });
  // stopAt/stopReason: die Wettfahrtleitung hat die Tracker des Events gestoppt (regatta.trackerStop)
  res.json({ ok: true, accepted, ...regatta.trackerStop(id) });
});

// Bootsregistrierung durch den Skipper selbst (Segelnummer, Steuermann, Yardstick-Klasse).
app.put('/api/trackers/:id/registration', authGuard.middleware, (req, res) => {
  const auth = req.get('authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!store.getTracker(req.params.id)) return res.status(404).json({ error: 'Tracker unbekannt' });
  if (!store.verifyToken(req.params.id, token)) return res.status(401).json({ error: 'Ungueltiges Token' });
  res.json({ boat: regatta.registerBoat(req.params.id, req.body || {}) });
});

// Event wechseln mit demselben Tracker: Anmelde-Link (oder -Schluessel) des neuen Events (Tracker-Seite und Apps).
app.post('/api/trackers/:id/switch-event', authGuard.middleware, (req, res, next) => {
  const auth = req.get('authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!store.getTracker(req.params.id)) return res.status(404).json({ error: 'Tracker unbekannt' });
  if (!store.verifyToken(req.params.id, token)) return res.status(401).json({ error: 'Ungueltiges Token' });
  try { res.json(signup.switchEvent(req.params.id, req.body && req.body.link)); } catch (e) { if (e.status === 401) authGuard.fail(authGuard.clientIp(req)); next(e); }
});

// Oeffentlich: Klassen, Registrierungen, Linie, Wettfahrten.
app.get('/api/regatta', requireViewer, (req, res) => res.json(regatta.publicState()));
app.get('/api/races/:id/results', requireViewer, (req, res) => res.json(regatta.computeResults(regatta.getRace(req.params.id))));
app.get('/api/races/:id/live', requireViewer, (req, res) => {
  // ?at=<ms>: Rangliste zu einem fruehren Zeitpunkt (Zeitleiste)
  res.json(req.query.at !== undefined ? regatta.getLiveAt(req.params.id, Number(req.query.at)) : regatta.getLive(req.params.id));
});
app.get('/api/races/:id/stats', requireViewer, (req, res) => res.json(regatta.raceStats(req.params.id)));
app.get('/api/races/:id/view', requireViewer, (req, res) => res.json(regatta.raceView(req.params.id, { max: Math.min(6000, Math.max(200, parseInt(req.query.max, 10) || 3000)) })));
app.get('/api/races/:id/results.csv', requireViewer, (req, res) => {
  const race = regatta.getRace(req.params.id);
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="ergebnis-${race.name.replace(/[^\w-]+/g, '_')}.csv"`);
  res.send(regatta.toCsv(regatta.computeResults(race)));
});

// Cup: Rangliste (Bestzeit je Boot, zwei Wertungen) und CSV
app.get('/api/cups/:id/results', requireViewer, (req, res) => res.json(regatta.computeCupResults(regatta.getCup(req.params.id))));
app.get('/api/cups/:id/view', requireViewer, (req, res) => res.json(regatta.cupView(req.params.id, String(req.query.runs || '').split(','), { max: Math.min(6000, Math.max(200, parseInt(req.query.max, 10) || 3000)) })));
// Geist (Ghost-Modus der Karte): schnellste Runde bzw. Cup-Bestzeit fuer ein verfolgtes Boot; ?at=<ms> fuer die Wiedergabe, ?have=<Kennung> ohne Spur
app.get('/api/trackers/:id/ghost', requireViewer, (req, res) => {
  const q = req.query;
  res.json(regatta.ghostFor({ trackerId: req.params.id, raceId: q.race ? String(q.race) : null, cupId: q.cup ? String(q.cup) : null,
    at: q.at !== undefined ? Number(q.at) : null, have: q.have ? String(q.have) : null }));
});
app.get('/api/cups/:id/results.csv', requireViewer, (req, res) => {
  const cup = regatta.getCup(req.params.id);
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="cup-${cup.name.replace(/[^\w-]+/g, '_')}.csv"`);
  res.send(regatta.cupCsv(regatta.computeCupResults(cup)));
});

// Import getrackter Logs in die Historie eines Trackers (Admin). Der Browser liest die Datei ein (public/js/importlog.js) und sendet
// sie in Stuecken von hoechstens 2000 Punkten: { trackerId, positions: [{ts, lat, lon, speed?, heading?, battery?, accuracy?}] }
app.post('/api/admin/import', requireAdmin, (req, res) => {
  const { trackerId, positions } = req.body || {};
  if (!store.getTracker(trackerId)) return res.status(404).json({ error: 'Tracker unbekannt' });
  if (!Array.isArray(positions) || !positions.length) return res.status(400).json({ error: 'Keine Positionen' });
  if (positions.length > 2000) return res.status(413).json({ error: 'Zu viele Positionen auf einmal (hoechstens 2000)' });
  const out = store.importPositions(trackerId, positions);
  if (out.error) return res.status(500).json(out);
  res.json({ ok: true, ...out });
});

// Ganze Spur eines Boots aus der Historie (fuer die Karte, "Ganze Spur anzeigen"). ?mode=segment|hours|all&hours=24&max=3000
app.get('/api/trackers/:id/track', requireViewer, (req, res) => {
  const mode = ['segment', 'hours', 'all'].includes(req.query.mode) ? req.query.mode : 'segment';
  const hours = Math.min(24 * 365, Math.max(1, parseFloat(req.query.hours) || 24));
  const out = store.getTrack(req.params.id, { mode, hours, max: parseInt(req.query.max, 10) || undefined });
  if (!out) return res.status(404).json({ error: 'Tracker unbekannt' });
  res.json(out);
});

// Metadaten eines Trackers oeffentlich abrufbar (z.B. fuer die Tracker-Seite selbst: Name/Farbe anzeigen).
app.get('/api/trackers/:id', requireViewer, (req, res) => {
  const t = store.getPublicTracker(req.params.id);
  if (!t) return res.status(404).json({ error: 'Tracker unbekannt' });
  res.json(t);
});

// ---------- Gateway-API (Handy mit LoRa-Master-ESP32) ----------

// Mehrere Positionen verschiedener Boote auf einmal. Jeder Eintrag identifiziert das Boot entweder
// ueber die LoRa-Nummer ("id") oder direkt ueber "trackerId" (z.B. Handy-GPS des eigenen Boots).
app.post('/api/gateway/positions', requireGateway, (req, res) => {
  const list = Array.isArray(req.body && req.body.positions) ? req.body.positions.slice(0, 2000) : [];
  const touched = new Set();
  const unknown = new Set();
  let accepted = 0;
  const maxTs = Date.now() + 5 * 60 * 1000;
  const heartbeats = new Set();
  for (const p of list) {
    // Lebenszeichen ohne GPS-Fix: Position nicht anruehren, nur Status (Akku, Empfang) merken
    if (p && p.fix === false) {
      const tr = p.trackerId ? store.getTracker(p.trackerId) : store.getTrackerByLoraId(p.id);
      if (!tr) { unknown.add(p.trackerId || p.id); continue; }
      const seen = isFiniteNumber(p.seenTs) && p.seenTs <= maxTs ? p.seenTs : Date.now();
      store.recordStatus(tr.id, { ts: seen, battery: p.battery, rssi: p.rssi, snr: p.snr, gpsState: p.gpsState, sats: p.sats });
      heartbeats.add(tr.id);
      continue;
    }
    if (!p || !isFiniteNumber(p.lat) || !isFiniteNumber(p.lon) || !isFiniteNumber(p.ts)) continue;
    if (Math.abs(p.lat) > 90 || Math.abs(p.lon) > 180 || p.ts > maxTs) continue;
    const tracker = p.trackerId ? store.getTracker(p.trackerId) : store.getTrackerByLoraId(p.id);
    if (!tracker) { unknown.add(p.trackerId || p.id); continue; }
    store.recordPosition(tracker.id, {
      lat: p.lat,
      lon: p.lon,
      accuracy: isFiniteNumber(p.accuracy) ? p.accuracy : null,
      speed: isFiniteNumber(p.speed) ? p.speed : null,
      heading: isFiniteNumber(p.heading) ? p.heading : null,
      battery: isFiniteNumber(p.battery) ? p.battery : null,
      ts: p.ts,
      src: 'gw'
    });
    touched.add(tracker.id);
    accepted += 1;
  }
  for (const id of touched) broadcast({ type: 'position', tracker: store.getPublicTracker(id, { trail: false }) });
  for (const id of heartbeats) if (!touched.has(id)) broadcast({ type: 'position', tracker: store.getPublicTracker(id, { trail: false }) });
  res.json({ ok: true, accepted, heartbeats: heartbeats.size, unknown: [...unknown] });
});

// ---------- Admin-API (Tracker anlegen/verwalten) ----------

app.get('/api/admin/trackers', requireAdmin, (req, res) => {
  res.json({ trackers: store.listTrackers() });
});

app.post('/api/admin/trackers', requireAdmin, (req, res) => {
  const tracker = store.createTracker((req.body && req.body.name) || '');
  broadcast({ type: 'tracker-created', tracker: store.getPublicTracker(tracker.id) });
  res.status(201).json({ tracker });
});

app.patch('/api/admin/trackers/:id', requireAdmin, (req, res) => {
  if (req.body && 'loraId' in req.body) {
    const n = req.body.loraId === null || req.body.loraId === '' ? null : Number(req.body.loraId);
    const err = store.setLoraId(req.params.id, n);
    if (err) return res.status(400).json({ error: err });
  }
  const t = store.renameTracker(req.params.id, req.body && req.body.name);
  if (!t) return res.status(404).json({ error: 'Tracker unbekannt' });
  broadcast({ type: 'tracker-updated', tracker: store.getPublicTracker(t.id) });
  res.json({ tracker: t });
});

app.delete('/api/admin/trackers/:id', requireAdmin, (req, res) => {
  const ok = store.deleteTracker(req.params.id);
  if (!ok) return res.status(404).json({ error: 'Tracker unbekannt' });
  broadcast({ type: 'tracker-deleted', id: req.params.id });
  res.json({ ok: true });
});

app.post('/api/admin/trackers/:id/reset-trail', requireAdmin, (req, res) => {
  const ok = store.clearTrail(req.params.id);
  if (!ok) return res.status(404).json({ error: 'Tracker unbekannt' });
  broadcast({ type: 'tracker-updated', tracker: store.getPublicTracker(req.params.id) });
  res.json({ ok: true });
});

// QR-Code (PNG) mit dem Link zur Tracker-Seite - zum Scannen mit dem Handy des Skippers.
app.get('/api/admin/trackers/:id/qrcode.png', requireAdmin, async (req, res) => {
  const tracker = store.getTracker(req.params.id);
  if (!tracker) return res.status(404).json({ error: 'Tracker unbekannt' });
  const base = `${req.protocol}://${req.get('host')}`;
  const url = `${base}/t/${tracker.id}?token=${tracker.token}`;
  try {
    const png = await QRCode.toBuffer(url, { width: 320, margin: 1 });
    res.set('Content-Type', 'image/png');
    res.send(png);
  } catch (err) {
    res.status(500).json({ error: 'QR-Code konnte nicht erzeugt werden' });
  }
});

// ---------- Admin-API Regatta (Wettfahrtleitung) ----------

// system = Yardstick-Liste ('dsv' Standard, 'oesv', 'ch'); ohne Angabe wie bisher DSV.
app.post('/api/admin/classes', requireAdmin, (req, res) => {
  res.status(201).json({ class: regatta.addClass(req.body.name, req.body.yardstick, req.body.system || 'dsv') });
});
app.post('/api/admin/classes/import', requireAdmin, (req, res) => {
  res.json(regatta.importClasses(req.body.text, !!req.body.replace, req.body.system || 'dsv'));
});
// Zahl einer Klasse in einer Liste setzen oder (yardstick leer/null) entfernen
app.patch('/api/admin/classes/:id', requireAdmin, (req, res) => {
  res.json({ class: regatta.setClassYardstick(req.params.id, (req.body && req.body.system) || 'dsv', req.body ? req.body.yardstick : null) });
});
// Klassen zusammenlegen: :id behaelt Namen, body.from = Liste der Klassen-Ids, die darin aufgehen
app.post('/api/admin/classes/:id/merge', requireAdmin, (req, res) => {
  res.json(regatta.mergeClasses(req.params.id, (req.body && req.body.from) || []));
});
app.delete('/api/admin/classes/:id', requireAdmin, (req, res) => {
  regatta.deleteClass(req.params.id);
  res.json({ ok: true });
});
app.put('/api/admin/trackers/:id/registration', requireAdmin, (req, res) => {
  const body = req.body || {};
  // Die Wettfahrtleitung darf das Event des Boots setzen (eventId, null = ohne Event); ohne Angabe bleibt es.
  res.json({ boat: regatta.registerBoat(req.params.id, body, { eventId: 'eventId' in body ? body.eventId : undefined }) });
});

// ---------- Events (Wettfahrtleitung) ----------
app.get('/api/admin/events', requireAdmin, (req, res) => {
  // purgeAt: wann die Daten des Events automatisch geloescht werden (null = kein Enddatum gesetzt)
  res.json({ events: regatta.state.events.map((e) => ({ ...e, kind: regatta.eventKind(e), purgeAt: regatta.purgeAt(e) })), mailReady: !!mailer, retentionDays: regatta.RETENTION_DAYS });
});
app.post('/api/admin/events', requireAdmin, (req, res) => {
  res.status(201).json({ event: regatta.createEvent(req.body || {}) });
});
app.patch('/api/admin/events/:id', requireAdmin, (req, res) => {
  res.json({ event: regatta.updateEvent(req.params.id, req.body || {}) });
});
app.delete('/api/admin/events/:id', requireAdmin, (req, res) => {
  regatta.deleteEvent(req.params.id);
  res.json({ ok: true });
});
// Uebersicht aller Boote des Events (mit Mail-Adresse, falls selbst angemeldet) und verschickte Rundmails
// QR-Code des Anmelde-Links (zum Ausdrucken / Aufhaengen am Steg): Scannen oeffnet die Anmeldeseite
app.get('/api/admin/events/:id/qrcode.png', requireAdmin, async (req, res, next) => {
  const ev = regatta.eventById(req.params.id);
  if (!ev) return res.status(404).json({ error: 'Event unbekannt' });
  try {
    const png = await QRCode.toBuffer(`${publicBaseUrl(req)}/anmelden.html?k=${encodeURIComponent(ev.signupKey)}`, { width: 640, margin: 2 });
    res.set('Content-Type', 'image/png');
    res.set('Cache-Control', 'no-store');
    res.send(png);
  } catch (e) { next(e); }
});
app.get('/api/admin/events/:id/signups', requireAdmin, (req, res) => {
  if (!regatta.eventById(req.params.id)) return res.status(404).json({ error: 'Event unbekannt' });
  res.json({ boats: signup.overview(req.params.id, { baseUrl: publicBaseUrl(req) }), messages: signup.messagesFor(req.params.id) });
});
app.post('/api/admin/events/:id/signups/:trackerId/resend', requireAdmin, async (req, res, next) => {
  try { res.json(await signup.resendLink(req.params.id, req.params.trackerId, { baseUrl: publicBaseUrl(req) })); } catch (e) { next(e); }
});
// Rundmail an alle angemeldeten Teilnehmer des Events: { subject, text, attachLinks }
app.post('/api/admin/events/:id/message', requireAdmin, async (req, res, next) => {
  try { res.json(await signup.broadcast(req.params.id, req.body || {}, { baseUrl: publicBaseUrl(req) })); } catch (e) { next(e); }
});
app.delete('/api/admin/trackers/:id/registration', requireAdmin, (req, res) => {
  regatta.unregisterBoat(req.params.id);
  res.json({ ok: true });
});
app.put('/api/admin/line', requireAdmin, (req, res) => {
  res.json({ line: regatta.setLine(req.body) });
});
// Kurse (Vorlagen: Geometrie + Zaehlregeln)
app.post('/api/admin/courses', requireAdmin, (req, res) => {
  res.status(201).json({ course: regatta.createCourse(req.body || {}) });
});
app.patch('/api/admin/courses/:id', requireAdmin, (req, res) => {
  res.json({ course: regatta.updateCourse(req.params.id, req.body || {}) });
});
app.get('/api/admin/courses/:id/export', requireAdmin, (req, res) => {
  const out = regatta.exportCourse(req.params.id);
  res.set('Content-Type', 'application/json; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="kurs-${String(out.course.name).replace(/[^\w-]+/g, '_')}.json"`);
  res.send(JSON.stringify(out, null, 2));
});
app.post('/api/admin/courses/import', requireAdmin, (req, res) => {
  res.status(201).json({ course: regatta.importCourse(req.body) });
});
// Kurs-Editor: speichern (neu oder bestehenden Kurs ersetzen: { replaceId, ...Kurs-Datei })
app.post('/api/admin/courses/save', requireAdmin, (req, res) => {
  const b = req.body || {};
  const { replaceId, ...file } = b;
  const reg = file.course && file.course.region;
  if (!reg || !regatta.allRegions().some((r) => r.id === reg)) return res.status(400).json({ error: 'Bitte eine Region aus der Liste waehlen (so findet die Wettfahrtleitung den Kurs).' });
  res.status(replaceId ? 200 : 201).json({ course: regatta.importCourse(file, replaceId || undefined) });
});
app.post('/api/admin/regions', requireAdmin, (req, res) => {
  res.status(201).json({ region: regatta.addRegion(req.body || {}) });
});
app.post('/api/admin/courses/:id/activate', requireAdmin, (req, res) => {
  res.json({ course: regatta.activateCourse(req.params.id) });
});
app.delete('/api/admin/courses/:id', requireAdmin, (req, res) => {
  regatta.deleteCourse(req.params.id);
  res.json({ ok: true });
});

// Ziellinie der Langstrecke (eigene Linie, getrennt vom Start). { a, b, mark? } setzen oder { clear: true } = Ziel ueber die Start-Linie.
app.put('/api/admin/finish-line', requireAdmin, (req, res) => {
  const b = req.body || {};
  res.json({ finishLine: b.clear === true ? regatta.setFinishLine(null) : regatta.setFinishLine(b) });
});

// Kurs (grobe Bojen-Strecke) setzen oder loeschen (marks: null)
app.put('/api/admin/course', requireAdmin, (req, res) => {
  res.json({ course: regatta.setCourse(req.body && req.body.marks, req.body && req.body.radiusM, req.body && req.body.exact) });
});
app.post('/api/admin/races/:id/apply-geometry', requireAdmin, (req, res) => {
  res.json({ race: regatta.applyGeometry(req.params.id, req.body || {}) });
});

// Aufzeichnungs-Uebersicht und Rohdaten-Export (Admin)
app.get('/api/admin/history/summary', requireAdmin, (req, res) => res.json({ trackers: store.historySummary() }));
function sendExport(kind) {
  return (req, res) => {
    const sel = regatta.exportSelection(req.query);
    const stamp = new Date().toISOString().slice(0, 10);
    const base = `positionen-${String(sel.name).replace(/[^\w-]+/g, '_')}-${stamp}`;
    if (kind === 'csv') {
      res.set('Content-Type', 'text/csv; charset=utf-8');
      res.set('Content-Disposition', `attachment; filename="${base}.csv"`);
      res.send(exporter.tracksCsv(sel.entries, sel));
    } else {
      res.set('Content-Type', 'application/gpx+xml; charset=utf-8');
      res.set('Content-Disposition', `attachment; filename="${base}.gpx"`);
      res.send(exporter.tracksGpx(sel.entries, sel));
    }
  };
}
app.get('/api/admin/export/tracks.csv', requireAdmin, sendExport('csv'));
app.get('/api/admin/export/tracks.gpx', requireAdmin, sendExport('gpx'));
// Nur der Kurs (Linien, Bojen, Route), ohne Logdaten
app.get('/api/admin/export/course.gpx', requireAdmin, (req, res) => {
  const sel = regatta.exportSelection({ ...req.query, trackers: 'none' });
  res.set('Content-Type', 'application/gpx+xml; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="kurs-${String(sel.name).replace(/[^\w-]+/g, '_')}-${new Date().toISOString().slice(0, 10)}.gpx"`);
  res.send(exporter.tracksGpx([], sel));
});

app.put('/api/admin/live-course', requireAdmin, (req, res) => {
  // Mit eventId: Kurs dieses Events; ohne: wie frueher global (gilt fuer Events ohne eigenen Kurs)
  if (req.body && req.body.eventId) { regatta.setEventCourse(req.body.eventId, req.body.courseId); return res.json({ eventId: req.body.eventId, courseId: req.body.courseId || null }); }
  regatta.setLiveCourse(req.body ? req.body.courseId : null);
  res.json({ liveCourseId: regatta.publicState().liveCourseId });
});

app.post('/api/admin/races', requireAdmin, (req, res) => {
  res.status(201).json({ race: regatta.createRace(req.body || {}) });
});
app.patch('/api/admin/races/:id', requireAdmin, (req, res) => {
  res.json({ race: regatta.updateRace(req.params.id, req.body || {}) });
});
app.delete('/api/admin/races/:id', requireAdmin, (req, res) => {
  regatta.deleteRace(req.params.id);
  res.json({ ok: true });
});
app.post('/api/admin/races/:id/start', requireAdmin, (req, res) => {
  res.json({ race: regatta.startRace(req.params.id, req.body && req.body.ts) });
});
app.post('/api/admin/races/:id/clear-start', requireAdmin, (req, res) => {
  res.json({ race: regatta.clearStart(req.params.id) });
});
app.put('/api/admin/races/:id/override/:trackerId', requireAdmin, (req, res) => {
  res.json({ race: regatta.setOverride(req.params.id, req.params.trackerId, req.body || {}) });
});
// Datenschutz: Namen der Steuerperson aus den Ergebnissen entfernen (body.trackerId = Eintrag)
app.post('/api/admin/races/:id/remove-name', requireAdmin, (req, res) => {
  res.json({ ok: true, races: regatta.removeName(req.params.id, String((req.body && req.body.trackerId) || '')) });
});
app.post('/api/admin/races/:id/official', requireAdmin, (req, res) => {
  res.json({ race: regatta.setOfficial(req.params.id, !!(req.body && req.body.official)) });
});

// Cup verwalten (Wettfahrtleitung)
app.post('/api/admin/cups', requireAdmin, (req, res) => res.status(201).json({ cup: regatta.createCup(req.body || {}) }));
app.patch('/api/admin/cups/:id', requireAdmin, (req, res) => res.json({ cup: regatta.updateCup(req.params.id, req.body || {}) }));
app.delete('/api/admin/cups/:id', requireAdmin, (req, res) => { regatta.deleteCup(req.params.id); res.json({ ok: true }); });
app.put('/api/admin/cups/:id/runs/:runId', requireAdmin, (req, res) => {
  res.json({ cup: regatta.strikeCupRun(req.params.id, req.params.runId, req.body || {}) });
});
app.put('/api/admin/cups/:id/override/:trackerId', requireAdmin, (req, res) => {
  res.json({ cup: regatta.setCupOverride(req.params.id, req.params.trackerId, req.body || {}) });
});
app.post('/api/admin/cups/:id/official', requireAdmin, (req, res) => {
  res.json({ cup: regatta.setCupOfficial(req.params.id, !!(req.body && req.body.official)) });
});
app.post('/api/admin/cups/:id/remove-name', requireAdmin, (req, res) => {
  res.json({ ok: true, changed: regatta.removeName(null, String((req.body && req.body.trackerId) || ''), { cupId: req.params.id }) });
});

// ---------- Seiten ----------

// ---------- Selbst-Anmeldung zu einem Event (oeffentlich, geschuetzt durch den Anmelde-Schluessel des Events) ----------
// Falsche Schluessel antworten mit 401 und zaehlen fuer die Sperre nach Fehlversuchen (Raten bremsen).
// Adresse fuer die Links in der Mail: PUBLIC_URL, sonst https://REGATTA_DOMAIN, sonst die Adresse der Anfrage.
function publicBaseUrl(req) {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL;
  if (process.env.REGATTA_DOMAIN) return `https://${process.env.REGATTA_DOMAIN}`;
  return `${isSecure(req) ? 'https' : req.protocol}://${req.get('host')}`;
}
app.get('/api/signup/:key', authGuard.middleware, (req, res) => {
  res.json(signup.info(req.params.key));
});
app.post('/api/signup/:key', authGuard.middleware, async (req, res, next) => {
  try {
    const r = await signup.signup(req.params.key, req.body || {}, { baseUrl: publicBaseUrl(req), ip: authGuard.clientIp(req) });
    if (r.created) broadcast({ type: 'tracker-created', tracker: store.getPublicTracker(r.trackerId) });
    // link nur bei Anmeldung ohne Mail (dann oeffnet die Anmeldeseite den Tracker direkt); mit Mail kommt er nur per Mail
    res.status(r.created ? 201 : 200).json({ ok: true, email: r.email, resent: r.resent, ...(r.link ? { trackerId: r.trackerId, link: r.link } : {}) });
  } catch (e) { next(e); }
});

app.get('/t/:id', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'tracker.html'));
});

// Android-Tracker-App: die APK liegt NICHT im Repository, sondern wird nach data/app/regatta-tracker.apk kopiert (siehe tracker-app/README.md).
// Bewusst oeffentlich (keine Anmeldung): enthaelt keine Daten, und das Handy laedt sie ueber den Browser.
const APK_PATH = path.join(store.DATA_DIR, 'app', 'regatta-tracker.apk');
app.get('/tracker.apk', (req, res) => {
  if (!fs.existsSync(APK_PATH)) return res.status(404).type('text').send('Die App ist auf diesem Server noch nicht hinterlegt.');
  res.download(APK_PATH, 'regatta-tracker.apk');
});
app.get('/api/app', (req, res) => res.json({ available: fs.existsSync(APK_PATH) }));

// Android App Links: bestaetigt Android, dass die Tracker-App Links auf /t/... oeffnen darf (Antippen des Links in WhatsApp/Mail oeffnet
// direkt die App statt des Browsers). Fingerabdruck = oeffentliches Zertifikat des Release-Schluessels (kein Geheimnis; steht in jeder APK).
// Andere Server/Schluessel: ANDROID_CERT_SHA256 (mehrere durch Komma getrennt).
const APP_CERTS = (process.env.ANDROID_CERT_SHA256 || '84:C6:21:EF:9E:73:09:6D:97:2C:97:3F:1A:D8:58:A1:54:02:23:3E:DF:71:37:09:18:70:D0:58:E3:7D:DF:7D').split(',').map((s) => s.trim()).filter(Boolean);
app.get('/.well-known/assetlinks.json', (req, res) => {
  res.json([{ relation: ['delegate_permission/common.handle_all_urls'], target: { namespace: 'android_app', package_name: 'ch.regattazeit.tracker', sha256_cert_fingerprints: APP_CERTS } }]);
});

// iPhone-App (Universal Links): bestaetigt iOS, dass die Tracker-App Links auf /t/... und /anmelden... oeffnen darf.
// APPLE_TEAM_ID = Team-ID des Apple-Entwicklerkontos (10 Zeichen, kein Geheimnis; steht in jeder App). Ohne sie: 404, Links oeffnen im Browser.
const APPLE_APP_IDS = (process.env.APPLE_TEAM_ID || '').split(',').map((s) => s.trim()).filter((s) => /^[A-Z0-9]{10}$/.test(s)).map((t) => `${t}.ch.regattazeit.tracker`);
app.get(['/.well-known/apple-app-site-association', '/apple-app-site-association'], (req, res) => {
  if (!APPLE_APP_IDS.length) return res.status(404).json({ error: 'iPhone-App nicht eingerichtet' });
  res.type('application/json').send(JSON.stringify({ applinks: { details: [{ appIDs: APPLE_APP_IDS, components: [{ '/': '/t/*' }, { '/': '/anmelden*' }] }] } }));
});

app.get('/healthz', (req, res) => res.json({ ok: true }));


// Fehler aus der Regatta-Logik (mit .status) als JSON zurueckgeben.
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  res.status(err.status || 500).json({ error: err.message || 'Serverfehler' });
});

// ---------- HTTP + WebSocket Server ----------

// Automatische Wettfahrten: Start und Ende der Klassen regelmaessig erkennen (auch wenn niemand die Seite offen hat)
setInterval(() => { try { regatta.tickAuto(); } catch (e) { console.error('Auto-Erkennung:', e.message); } }, 10000).unref();
// Datenschutz: Daten abgelaufener Events loeschen (beim Start und stuendlich, siehe server/retention.js)
const retention = () => { try { runRetention(); } catch (e) { console.error('Datenschutz-Loeschung:', e.message); } };
setTimeout(retention, 5000).unref();
setInterval(retention, 3600000).unref();

const server = http.createServer(app);
const wss = new WebSocketServer({
  server,
  path: '/ws',
  // Live-Verbindung nur mit gueltiger Anmeldung (Cookie wird vom Browser beim Verbinden mitgeschickt)
  verifyClient: (info, done) => {
    if (!sessions.enabled || sessions.fromRequest(info.req)) return done(true);
    done(false, 401, 'Anmeldung erforderlich');
  }
});

function broadcast(message) {
  const data = JSON.stringify(message);
  for (const client of wss.clients) {
    if (client.readyState === 1 /* OPEN */) client.send(data);
  }
}

wss.on('connection', (ws) => {
  ws.send(JSON.stringify({ type: 'snapshot', trackers: store.listPublicTrackers() }));
});

// Periodisch pruefen, ob Tracker "stale" (offline) geworden sind, damit die Karte das auch
// ohne neues Positions-Update aktualisiert (z.B. Handy hat Netz verloren).
// Live-Rangliste: alle 5 s fuer laufende Wettfahrten neu berechnen und an alle Zuschauer schicken
setInterval(() => {
  if (!wss.clients.size) return;
  for (const race of regatta.runningRaces()) {
    try { broadcast({ type: 'ranking', raceId: race.id, ranking: regatta.getLive(race.id) }); } catch (err) { console.error('[live]', err.message); }
  }
}, 5000);

setInterval(() => {
  broadcast({ type: 'status', stale: store.staleMap(), online: store.onlineMap() }); // klein (nur Online/Offline) und haelt die Verbindung offen
}, 15000);

server.listen(PORT, () => {
  console.log(`Roemis Regatta Tracker laeuft auf http://localhost:${PORT}`);
  console.log(`Dashboard: http://localhost:${PORT}/`);
  console.log(`Admin:     http://localhost:${PORT}/admin.html`);
});

// Sauber beenden (docker stop / Neustart): ausstehende Daten speichern, dann Schluss. Als Hauptprozess im Container
// reagiert Node sonst nicht auf SIGTERM, und Docker muss nach Ablauf der Wartezeit hart beenden.
function shutdown(signal) {
  console.log(`[${signal}] beende ...`);
  try { store.flush(); regatta.flush(); } catch (err) { console.error('Speichern beim Beenden fehlgeschlagen:', err.message); }
  for (const client of wss.clients) client.terminate();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
