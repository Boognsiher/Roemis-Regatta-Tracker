# Prompt für Claude Code (Desktop): Oberfläche überarbeiten

Reihenfolge für heute Abend: **zuerst diese Oberfläche**, danach `docs/PROMPT_MOBILE_APPS.md`
(beides ändert `public/`, deshalb nacheinander, nicht parallel).

Vorbereitung in der PowerShell im Repo-Ordner:

```
git fetch origin
git checkout -b claude/interface origin/claude/diy-position-tracker-km1g1v
claude
```

Wichtig: Als Basis **`claude/diy-position-tracker-km1g1v`** nehmen, nicht den Branch
`ccr-5b6ecea6-wxqv38`. Nur auf der Basis gibt es das Event-Konzept (Event-Auswahl,
`ev-sel`, Event pro Wettfahrt), das die Wünsche unten voraussetzen.

---

Du arbeitest im Repo Roemis-Regatta-Tracker auf dem Branch `claude/interface`. Antworte
auf Deutsch. Lies zuerst `README.md`, `public/index.html`, `public/regatta.html`,
`public/live.html`, `public/results.html`, `public/css/style.css`, `public/js/regatta.js`
und `public/js/dashboard.js`.

## Regeln

- Keine Passwörter, Tokens, `.env`-Inhalte ausgeben oder committen.
- Pull Request und Merge nur nach ausdrücklichem Ja. Commit-Nachrichten enden mit
  `Co-Authored-By: Claude <noreply@anthropic.com>`.
- Keine externen Skripte, keine Cookies, kein Tracking. Keine neuen Abhängigkeiten.
- Bestehende Funktionen und IDs, auf die Tests oder JavaScript zugreifen, nicht kaputt
  machen. `npm test` muss grün bleiben, neue Logik bekommt Tests.
- Prüfe jede Änderung in der **Handy-Ansicht** (Playwright mit Viewport 390×844, Screenshot
  ansehen). Berichte ehrlich, was du gesehen hast und was nicht.
- Die App-Texte bleiben Deutsch. Bestehende Schweizer Schreibweise beibehalten.

## Wünsche (vom Betreiber, Handy-Ansicht)

### 1. Navigation auf der Startseite (`index.html`, Kopfzeile)

- Aktuell ist "Live-Karte" blau hinterlegt, die anderen zwei ("Live-Rangliste", "Ergebnisse")
  sehen nicht wie Knöpfe aus. Unklar, wo man ist und was klickbar ist.
- Umsetzen: alle Einträge **einheitlich als Knöpfe** darstellen (Rahmen/Fläche), die
  **aktuelle Seite** klar anders (zum Beispiel unterstrichen/fett, nicht klickbar,
  `aria-current="page"`). Gleiches Muster auf `live.html`, `results.html`, `regatta.html`,
  `admin.html`, damit es überall gleich aussieht. Eine gemeinsame Navigation (eine Datei
  oder ein kleines Skript), keine fünf Kopien.
- Auf dem Handy: Leiste bleibt kompakt, wenig Platz, Touch-Ziele mind. 40 px hoch, kein
  seitliches Überlaufen.

### 2. Events als Einstieg

- Die Startseite (`/`) soll die **Events als Karten oder Knöpfe** zeigen (Name, Datum,
  Zahl Boote/Wettfahrten, laufend/beendet). Ein Klick führt direkt in die **Karte dieses
  Events**.
- Danach ist man **in diesem Event** und bleibt es: Karte, Live-Rangliste, Ergebnisse und
  Wettfahrtleitung zeigen automatisch dasselbe Event (Event in der URL, zum Beispiel
  `?event=<id>`, und in allen Navigationslinks mitgeben). Die Event-Auswahl oben bleibt als
  Wechsel möglich, aber der Normalfall ist: einmal wählen, dann alles in diesem Event.
- Gibt es nur ein Event, geht man direkt hinein (keine Auswahlseite). Gibt es keins: freundlicher
  Hinweis.
- Ein bestehender Link ohne `event` muss weiter funktionieren (letztes Event oder Auswahl).
- Zuschauer sehen nur freigegebene Events, wie es heute schon gelöst ist. Keine neue
  Berechtigung einführen.

### 3. Wettfahrtleitung (`regatta.html`) – Übersicht

- **Yardstick:** Nicht alle Klassen anzeigen. Die ganze Sektion einklappbar
  (`<details>`), zugeklappt als Standard, mit Zusammenfassung (zum Beispiel "Yardstick –
  23 Klassen verwendet"). Die lange Tabelle nur auf Wunsch aufklappen, Suche behalten.
- **Event-Auswahl:** Das Auswahlmenü ragt über den Rand hinaus. Auf Handy volle Breite,
  `max-width: 100%`, Text mit Ellipsis. Prüfe alle `select`, `input` und Knöpfe auf
  Überlauf (auch Zeilen mit mehreren Knöpfen: umbrechen lassen).
- **"Neues Event erstellen"** ist an der falschen Stelle: eigener, klar abgegrenzter
  Bereich **getrennt vom laufenden Event** (eigene Karte oder ein aufklappbarer Block
  "Neues Event anlegen" unter oder neben dem Event-Block, optisch anders).
- **Tracker** und **Boote registrieren** trennen: eigene Abschnitte, jeder einklappbar,
  mit Zusammenfassung in der Titelzeile (zum Beispiel "Boote – 12 registriert, 3 offen").
  Prüfe, ob "Tracker" im Admin-Bereich (`admin.html`) oder in der Wettfahrtleitung liegt, und
  lege sie dorthin, wo es für die Bedienung sinnvoll ist, ohne Funktionen zu verlieren.
- Generell: Abschnitte als einklappbare Karten mit klarer Reihenfolge: Event → Boote →
  Tracker → Yardstick → Kurs → Wettfahrten → Export → Import. Zustand (auf/zu) pro Abschnitt
  im `localStorage` merken (nur als Komfort, Seite muss ohne funktionieren).

### 4. Kurse

- Gespeicherte Kurse als **kleine Datenbank** ("Kursbibliothek"): Kurse mit Name,
  Gesamtdistanz, Zahl der Bojen, Radius, Typ (Bahn, Langstrecke) speichern und aus einer
  Liste **mit einem Klick auswählen** (Auswahl übernimmt Linie/Bojen in den Entwurf oder
  setzt den Kurs für die Wettfahrt). Prüfe zuerst, was es schon gibt (`cs-select`,
  Kurs-Export/-Import, `data/regatta.json`) und baue darauf auf statt etwas Neues
  daneben zu setzen.
- Anzeige in der Liste: Name, Distanz (km/sm), Anzahl Bojen. Sortierbar nach Name.
- Löschen und Umbenennen mit Rückfrage.
- Serverseitig nur das Nötige ergänzen, mit Tests (Speichern, Laden, Löschen, Validierung).

### 5. Bojen-Bereich

- Die Knöpfe seitlich ragen über den Rand hinaus. Zeilen mit mehreren Knöpfen müssen
  umbrechen (`flex-wrap`), Knöpfe nicht breiter als der Bildschirm, auf dem Handy jede
  Boje als **eigene Karte** (Name, Radius, Seite, Aktionen) statt einer breiten Tabellenzeile.
- Auswahlfelder (Rundung, Reihenfolge) gut bedienbar, genug Abstand.

## Abschluss

- Alle Tests laufen lassen (`npm test`) und die Screenshots (Handy 390×844 und Desktop)
  für jede geänderte Seite prüfen.
- Kurze Liste: was erledigt ist, was bewusst nicht, offene Fragen.
- Keine Pull Request ohne Ja. Danach `vpsupdate` laufen lassen (Betreiber), nicht selbst
  am Server ändern.
