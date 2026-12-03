# Prompt für Claude Code (Desktop): Event-Wechsel in der nativen Tracker-App

Diesen Text komplett in Claude Code einfügen, gestartet im Ordner des Repos
`Roemis-Regatta-Tracker` (vorher `git pull`, danach Branch `claude/event-wechsel-app` anlegen).

---

Du arbeitest im Repo Roemis-Regatta-Tracker. Lies zuerst `tracker-app/README.md` und
`docs/PROMPT_INTERFACE.md`. Antworte auf Deutsch.

## Ausgangslage

Ein Boot gehört zu genau einem Event. Wer mit einem bereits registrierten Tracker an einer
neuen Regatta (anderes Event) teilnehmen will, muss das Event wechseln können, ohne den
Tracker neu einzurichten. Der Server kann das bereits (und die Web-Seite `public/tracker.html`
mit `public/js/tracker.js` auch). Es fehlt die native Android-App; die iOS-App
(Capacitor) übernimmt die Web-Seite automatisch.

### Server-Schnittstelle (fertig, nicht ändern)

`POST {server}/api/trackers/{trackerId}/switch-event`

- Header: `Authorization: Bearer <Tracker-Token>`, `Content-Type: application/json`
- Body: `{"link": "<Anmelde-Link oder nur der Schlüssel>"}`, z. B.
  `https://regattazeit.ch/anmelden.html?k=ABC123xyz`
- Erfolg 200: `{"boat": {...}, "event": {"id": "...", "name": "..."}, "changed": true|false}`
  (`changed:false` = Boot war schon in diesem Event)
- Fehler mit `{"error": "<deutscher Text>"}`:
  - 400: Boot noch nicht registriert (Segelnummer und Klasse zuerst speichern)
  - 401: Token ungültig
  - 403: Anmeldung des Events geschlossen
  - 404: Tracker unbekannt oder Event-Schlüssel unbekannt
  - 409: Segelnummer im Ziel-Event schon vergeben (Wettfahrtleitung melden)
- Aktuelles Event des Boots: `GET {server}/api/regatta` enthält `events` und
  `boats[trackerId].eventId`. Referenz-Umsetzung: `public/js/tracker.js` (`showEvent`, Handler
  von `#ev-btn`) und `server/signup.js` (`switchEvent`).

## Regeln

- Keine Passwörter, Tokens, Schlüssel, `.env`-Inhalte oder Keystores im Chat, in Befehlen,
  Dateien oder im Repo ausgeben oder committen.
- Arbeite auf dem Branch `claude/event-wechsel-app`. Pull Request und Merge nur nach
  ausdrücklichem Ja.
- Sag ehrlich, was erledigt ist in drei Stufen: kompiliert, auf dem Gerät getestet, auf dem
  Wasser getestet. Nichts als getestet melden, was du nicht ausgeführt hast.
- Nichts am Server (Traefik, VPS) und nichts an der Server-Schnittstelle ändern.
- Commit-Nachrichten enden mit `Co-Authored-By: Claude <noreply@anthropic.com>`.

## Aufgabe A – Android (`tracker-app/`)

1. Baustand prüfen: `./gradlew :app:assembleDebug` und die Unit-Tests von `core`.
2. `core`: Neue Funktion in `EventLink.kt` oder eigener Datei, die aus einem eingefügten Text
   oder gescannten QR-Code den Schlüssel liest (vorhandenes `EventLink.parse` nutzen, zusätzlich
   nackten Schlüssel akzeptieren, `^[A-Za-z0-9]{6,64}$`). Unit-Tests dazu.
3. `Net.kt`: `switchEvent(link: TrackerLink, eventKey: String): SwitchResult` nach dem Muster von
   `saveRegistration` (Bearer-Token, JSON, Timeouts). Antwort parsen (Eventname, `changed`),
   Fehlertexte aus `error` anzeigen; Netzfehler: "Server nicht erreichbar - Internet prüfen".
   `serverUrl` und Tracker-ID kommen aus dem gespeicherten `TrackerLink`.
4. `MainActivity.kt`: Im bereits eingerichteten Zustand (Tracker konfiguriert, Registrierung
   vorhanden) einen Abschnitt "Event wechseln" anzeigen:
   - aktuelles Event (Name, per `GET /api/regatta` geladen, bei Fehler ausblenden),
   - Eingabefeld für Anmelde-Link oder Schlüssel (Einfügen), falls die App schon einen
     QR-Scanner hat, auch Scannen,
   - Button "Wechseln", Statusmeldung, Button während der Anfrage gesperrt,
   - nur wechseln, wenn nicht gerade eine Aufzeichnung läuft (sonst Hinweis "Erst Aufzeichnung
     beenden").
   Bestehende Event-Anmeldung (`pendingEvent`) nicht verändern.
5. Texte auf Deutsch, passend zum Rest der App.
6. Tests: Unit-Tests für das Parsen und für die Antwort-/Fehlerauswertung (ohne Netz, mit
   gefälschten Antworten, falls das Projekt dafür schon ein Muster hat).

## Aufgabe B – iPhone (Capacitor, nur falls `ios-app/` schon existiert)

`public/tracker.html` und `public/js/tracker.js` enthalten den Event-Wechsel bereits. Nur
prüfen, dass die Web-Assets in `ios-app/` neu synchronisiert werden (`npx cap sync`) und der
Abschnitt "Event wechseln" im Simulator erscheint. Keine eigene Logik duplizieren.

## Abschluss

- Kurzer Bericht auf Deutsch: Änderungen, Testergebnisse in den drei Stufen, offene Punkte.
- Dann auf mein Ja für Pull Request und Merge warten.
