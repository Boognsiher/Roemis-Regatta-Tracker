# Roemis Regatta Tracker

Selbst gehosteter Live-Positions-Tracker fuer Regatten. Zeigt beliebig viele Boote gleichzeitig
live auf einer Karte an. Jeder "Tracker" ist einfach ein Smartphone im Boot mit einer Web-Seite
offen (kein App-Store, kein Loeten noetig) - Hardware-Tracker (ESP32 etc.) koennen spaeter
genauso an dieselbe API angebunden werden (siehe unten).

## Architektur

```
Handy im Boot (Browser/PWA)  --HTTPS POST alle ~5s-->  Server (Node.js)  --WebSocket-->  Live-Karte (Browser)
```

- **Server** (`server/`): Express + WebSocket. Speichert Tracker + Positionen als einfache
  JSON-Dateien unter `data/` (keine Datenbank noetig).
- **Live-Karte** (`public/index.html`): Leaflet-Karte, zeigt alle Tracker live inkl. Spur (Track)
  und Alter der letzten Meldung. Aktualisiert sich per WebSocket automatisch.
- **Tracker-Seite** (`public/tracker.html`, erreichbar unter `/t/<id>?token=<token>`): Mini-PWA,
  die per `navigator.geolocation.watchPosition` die Position holt und alle 5 Sekunden an den
  Server sendet. Ein Start/Stop-Knopf, Status-Anzeige, haelt den Bildschirm wach (Wake Lock),
  installierbar auf dem Homescreen.
- **Admin** (`public/admin.html`): Neue Tracker anlegen (erzeugt eindeutige ID + Secret-Token),
  Link/QR-Code zum Teilen an den Skipper, Tracker umbenennen/loeschen, Spur zuruecksetzen.

Neue Boote hinzufuegen heisst nur: im Admin-Bereich einen Tracker anlegen und den QR-Code an das
Handy im Boot schicken - keine Server-Konfiguration noetig, beliebig skalierbar.

## Schnellstart (lokal, mit Docker)

```bash
cp .env.example .env
# .env oeffnen und ADMIN_TOKEN auf ein eigenes, langes Passwort setzen

docker compose up -d --build
```

Danach:

- Live-Karte: http://localhost:3000/
- Admin-Bereich: http://localhost:3000/admin.html (Login mit dem `ADMIN_TOKEN` aus der `.env`)

Ohne Docker geht es genauso mit reinem Node.js (>= 18):

```bash
npm install
ADMIN_TOKEN=mein-geheimes-token npm start
```

## Events und Selbst-Anmeldung (Tracker-Link per Mail)

Ein **Event** (z. B. „Herbstregatta 2026“) bündelt Boote und Wettfahrten: Eine Wettfahrt wertet nur die Boote ihres Events, und Zuschauer
wählen das Event auf der Live-Karte, in der Live-Rangliste und bei den Ergebnissen (Adresse mit `?event=<id>` wählt es direkt).
Boote und Wettfahrten von vor den Events bilden die Gruppe „Ohne Event“; ohne Events sieht alles aus wie bisher.

1. Wettfahrtleitung → Karte „Event“: Namen eingeben, **Event eröffnen**. Boote-Liste und Wettfahrten zeigen danach nur dieses Event,
   neue Wettfahrten kommen in dieses Event.
2. **Anmelde-Link kopieren** und in die Gruppe der Teilnehmer schicken (`/anmelden.html?k=…`).
3. Skipper geben Mail-Adresse, Segelnummer, Steuermann und Klasse ein. Der Server legt den Tracker an, registriert das Boot im Event und
   schickt den persönlichen Tracker-Link mit der Anleitung (App installieren, Link antippen, START) per Mail. Der Link erscheint nie im Browser.
4. Mail verloren? Mit gleicher Mail-Adresse und Segelnummer noch einmal anmelden: Es gibt keinen neuen Tracker, der bestehende Link kommt
   noch einmal (frühestens nach 2 Minuten).

Schutz: Wer den Anmelde-Link hat, kann sich anmelden. „Anmeldung schliessen“ sperrt ihn, „Neuen Anmelde-Link erzeugen“ macht den alten
ungültig (verschickte Tracker-Links bleiben gültig). Falsche Schlüssel zählen für die Sperre nach Fehlversuchen; höchstens 10 Mails pro
Stunde und Gerät, 3 Boote pro Mail-Adresse und Event; eine Segelnummer nur einmal pro Event. Mail-Adressen sieht nur die Wettfahrtleitung
(Liste unter dem Anmelde-Link); sie liegen in `data/signup.json`, nicht in den öffentlichen Regatta-Daten, und verschwinden mit dem Tracker.
Ein Event lässt sich nur löschen, wenn es keine Boote und Wettfahrten mehr hat. Boote verschiebt man in der Boote-Liste über „Event“.

**Ohne Mail-Adresse (Event-QR-Code):** Neben dem Anmelde-Link zeigt die Wettfahrtleitung einen QR-Code (als Bild speicherbar, z. B. zum
Aushängen am Steg). Skipper scannen ihn mit dem Handy, das mit an Bord ist, und lassen das Mail-Feld leer: Der Tracker wird angelegt und
„Tracker öffnen“ öffnet ihn direkt (Android mit App: in der App). Ohne Mail lässt sich der Link nicht erneut schicken – eine schon vergebene
Segelnummer wird abgelehnt, und die Wettfahrtleitung kann den Link in der Übersicht kopieren („Link kopieren“). Rundmails erreichen diese
Boote nicht. Der Haken „Anmeldung auch ohne Mail-Adresse erlauben“ (Standard an) schaltet das je Event ab; ohne eingerichteten
Mailversand geht nur die Anmeldung ohne Mail.

**Tracker stoppen:** In der Event-Karte „Alle Tracker jetzt stoppen“ oder einen Zeitpunkt für den automatischen Stopp planen. Ab dann bekommen
die Tracker des Events bei ihrer nächsten Positionsmeldung die Anweisung zum Stoppen (die App fragt ohne GPS-Fix einmal pro Minute nach); die Tracker-App (ab 1.5) und die Tracker-Webseite beenden sich
und zeigen den Grund. Es stoppen nur Tracker, die vor dem Stopp gestartet wurden: Wer danach neu START drückt (z. B. am nächsten Regattatag),
sendet normal. Ältere App-Versionen und LoRa-Tracker ignorieren den Stopp. „Stopp aufheben“ nimmt ihn zurück.

**Datenschutz:** Impressum und Datenschutzerklärung stehen unter `/impressum.html` (verlinkt auf allen öffentlichen Seiten und in der App).
Die Anmeldung (Webseite und App) verlangt ein Häkchen zur Zustimmung. Jedes Event hat ein Start- und ein Enddatum; **90 Tage nach dem Enddatum**
löscht der Server automatisch alle Tracker des Events samt Positionen und die Anmeldungen mit Mail-Adressen (stündliche Prüfung, Eintrag im Log).
Vorher speichert er die Ergebnisse jeder Wettfahrt dauerhaft (Rang, Segelnummer, Name, Klasse, Zeiten) und die Spuren **ohne Namen**: je Boot
nur Start bis 1 min nach dem Ziel, beschriftet „<Klasse> <Zufallsnummer>“, nur Zeit/Ort/Tempo (`data/archive/<Wettfahrt>.json`). Die
Wiedergabe auf der Live-Karte zeigt danach diese anonymen Spuren. Achtung: über die Ergebnisse mit Namen bleibt eine Spur zuordenbar
(pseudonym, nicht anonym) - so steht es auch in der Datenschutzerklärung. Ohne Enddatum wird nichts automatisch gelöscht (die Event-Karte warnt). Boote und Wettfahrten ohne Event
löscht die Wettfahrtleitung von Hand. Frist: `PRIVACY_RETENTION_DAYS` (dann auch die Datenschutzerklärung anpassen). Die Kartenbibliothek
Leaflet liegt unter `public/vendor/` (keine Anfragen an cdnjs); Kartenbilder kommen weiter von OpenStreetMap.

**Übersicht und Nachrichten:** Unter dem Anmelde-Link stehen alle Boote des Events (auch die von der Wettfahrtleitung eingetragenen) mit
Steuermann, Klasse, Mail-Adresse, Anmeldezeit und ob der Tracker gerade sendet; „Link erneut senden“ schickt einem Boot seinen
Tracker-Link noch einmal, „Liste als CSV“ lädt die Übersicht herunter. **Nachricht an alle Teilnehmer** schickt Betreff und Text an jede
Mail-Adresse des Events einzeln (niemand sieht die anderen Adressen; eine Adresse mit mehreren Booten bekommt die Nachricht einmal), auf
Wunsch mit dem persönlichen Tracker-Link als Erinnerung. Verschickte Nachrichten und nicht zugestellte Adressen werden protokolliert.
Boote ohne Mail-Adresse erreicht die Nachricht nicht.

**Mailversand einrichten:** Postfach (z. B. `noreply@regattazeit.ch`) beim Domain-Anbieter anlegen und in der `.env` eintragen:
`SMTP_HOST`, `SMTP_PORT` (587 = STARTTLS, 465 = TLS), `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` (z. B. `"Regattazeit <noreply@regattazeit.ch>"`),
optional `MAIL_REPLY_TO`. Danach Container neu bauen. Ohne diese Werte bleibt der Versand aus und die Anmeldeseite sagt das.
Damit die Mails nicht im Spam landen, beim Domain-Anbieter SPF und DKIM für den Absender einrichten.

## Einen Tracker anlegen und benutzen

1. Im Admin-Bereich Namen eingeben (z.B. Bootsname/Segelnummer) -> "Tracker anlegen".
2. QR-Code mit dem Handy scannen, das im Boot mitfaehrt (oder Link per Nachricht schicken).
3. Auf dem Handy oeffnet sich die Tracker-Seite. Standortzugriff erlauben, "Start" druecken.
4. Idealerweise die Seite per "Zum Home-Bildschirm hinzufuegen" installieren (PWA) und das Handy
   waehrend des Rennens eingeschaltet/im Boot befestigt lassen. GPS + mobile Daten muessen aktiv
   sein, da die Position ueber das Internet an den Server gesendet wird.
5. Auf der Live-Karte (`/`) erscheint das Boot automatisch, sobald die erste Position eintrifft.

**Ganze Spur auf der Karte (Testfunktion):** Die Live-Karte haelt pro Boot nur die letzten `MAX_TRAIL_POINTS` Punkte (Standard 1000, in der
`docker-compose.yml`), und beim Oeffnen kommen davon nur `PUBLIC_TRAIL_POINTS` (150) ausgeduennte an. Mit dem Haken **"Ganze Spur anzeigen"** oberhalb der
Bootliste laedt der Browser die Strecke aus der vollstaendigen Aufzeichnung: "letzte Fahrt" (ab der letzten Pause von mehr als 30 min), "letzte 24 Stunden"
oder "alles", auf hoechstens 3000 Punkte ausgeduennt (`GET /api/trackers/<id>/track?mode=segment|hours|all&max=3000`). Neue Live-Punkte werden angehaengt.
Die Aufzeichnung selbst ist immer vollstaendig; fuer den Dauerbetrieb mit vielen Zuschauern ist die Funktion noch nicht ausgelegt (Abfrage liest die ganze Historie).

**Langstrecke (Start - Bojen - Ziel):** Neben Rundkurs (`loop`) und hin und zurueck (`bounce`) gibt es den Zaehlmodus `distance` fuer Langstrecken-Regatten, ohne Runden.
In `/regatta.html`, Bereich 3: "Neu: Langstrecke". Es zaehlt EINE Zeit vom Startsignal bis zum Ziel-Durchgang (dann wie sonst nach Yardstick umgerechnet).
- **Start:** erster Durchgang durch die Start-Linie von der Vorstartseite auf die Kursseite (zwischen den Marken; auf Wunsch der erste Start auch in der Verlaengerung).
- **Ziel:** entweder eine **eigene Ziellinie** (Zielboot und Zielboje, getrennt vom Start) oder, ohne Eintrag, dieselbe Linie wie der Start (das Boot kommt von der
  Kursseite zurueck). Die Kursseite der Ziellinie ist die Seite der **letzten Boje**, falls keine Referenz eingegeben wird. Ziel-Durchgaenge neben den Marken zaehlen nicht (Warnung).
- **Bojen** (1 bis 20, auch Tore) werden jede einzeln geprueft: gerundet (Kursaenderung ab 25 Grad innerhalb des Suchradius) oder knapp passiert (bis 0,6 x Radius).
  Eine fehlende Boje oder eine falsche Reihenfolge erscheint als Warnung bei der Wertung, ohne diese zu aendern: die Wettfahrtleitung entscheidet (Strafe/DSQ per Korrektur).
  In den Ergebnissen steht je Boot "Bojen: 1 ✓ 2 ✗". Die Bojen sind exakt einzugeben (Haken "Positionen sind exakt"), der Suchradius gilt fuer jede Boje.
- **Umrundungsrichtung pro Boje** (in der Bojenliste neben jeder Boje): *beliebig* (Standard), *an Backbord lassen* (gegen den Uhrzeigersinn) oder *an Steuerbord lassen*
  (im Uhrzeigersinn); in der Sammel-Eingabe mit `@P` bzw. `@S` am Zeilenende. Bei einer Rundung entscheidet die Drehrichtung des Boots (Rechtskurve = Steuerbord), bei einer
  blossen Vorbeifahrt die Seite, auf der die Boje liegt. Weicht sie ab, steht in der Wertung die Warnung "Boje 2 an Steuerbord gelassen, verlangt ist an Backbord", die Wertung
  bleibt unveraendert (Ergebnisse: "Bojen: 1 ✓ 2 ⚠"). Liegt die Boje auf weniger als 5 m an der Fahrlinie, ist die Seite nicht sicher bestimmbar und es gibt keine Warnung.
  Tore brauchen keine Richtung (die Durchfahrt zaehlt). Die Pruefung gilt bisher nur fuer die Langstrecke, nicht fuer Rundkurse.
- Die Live-Rangliste rechnet die Strecke von der Mitte der Start-Linie ueber die Bojen bis zur Mitte der Ziellinie.
- Nicht geprueft auf echten Daten; getestet mit simulierten Fahrten (`test/distance.test.js`). Der Zeitverlauf (GPS-Zeit) und die Linienlogik sind wie bei den anderen Modi.

**Logs importieren** (`/regatta.html`, Bereich 6): Getrackte Logs nachtraeglich in die Aufzeichnung einfuegen. Erkannt werden das Flash-Log eines Trackers
(CSV aus dem Befehl `d`), der Server-Export (`positionen-*.csv`), die Segeluhr-Logs (`trackerlog_*.csv`, `diagnose_*.csv`) und GPX. Der Browser liest die
Datei ein, zeigt je erkannter Strecke Punkte und Zeitraum, und du ordnest sie einem Tracker zu (Vorauswahl ueber die LoRa-Nr oder den Namen). Importiert
wird in Stuecken zu 2000 Punkten ueber `POST /api/admin/import` (nur Admin). Zeitstempel, die schon in der Historie stehen, werden uebersprungen; Zeilen ohne
Position (Lebenszeichen ohne Fix) ebenso. Die Live-Position wird nur ersetzt, wenn ein importierter Punkt neuer ist.

## Zeitmessung und Yardstick-Auswertung

Seiten: **Wettfahrtleitung** `/regatta.html` (Admin-Login wie `/admin.html`), oeffentliche Ergebnisse `/results.html`.

Ablauf:

1. **Yardstick-Liste** einlesen (Text/CSV, eine Klasse pro Zeile `Name;Zahl`) oder Klassen einzeln anlegen.
2. **Boote registrieren:** Segelnummer, Steuermann, Klasse - durch die Wettfahrtleitung oder vom Skipper selbst
   auf seiner Tracker-Seite ("Boot registrieren").
3. **Start-/Ziellinie** setzen (Start = Ziel): Punkt A/B per Kartenklick oder per Tracker-Position
   (z.B. Startschiff + Pin-Boot) plus Referenz-Tonne (Luv-Tonne), die die Kursseite festlegt.
4. **Wettfahrt anlegen** (Rundenzahl, Standard 2) und **Startsignal** setzen ("JETZT" oder sekundengenau).
5. Ergebnis erscheint laufend, ist **vorlaeufig**, bis die Wettfahrtleitung es **offiziell freigibt** (dann gesperrt).

### Segeluhr-App (Android) als Tracker und Konfigurations-Ablage

Die Android-App "Segeluhr" nutzt dieselbe Tracker-API wie die Handy-Seite: Tracker-Link aus dem Admin einfuegen, dann sendet sie ihre
Position an `POST /api/trackers/<id>/position` (`Authorization: Bearer <token>`, Felder `lat`, `lon`, `speed`, `heading`, `battery`, `ts`
in ms; `ts` = GPS-Zeit, damit die Zeitmessung stimmt). Der Server meldet seine Schnittstellenversion unter `GET /api/version` (Details: `docs/GATEWAY_PROTOCOL.md`, Abschnitt Versionierung); die App prueft sie vor dem Senden. Zusaetzlich legt der Server pro Tracker die Konfiguration der App ab
(Wegpunkte, Seegrenze, Boots-Profile; beliebiges JSON-Objekt, max. 500 KB):

```
GET /api/trackers/<id>/config   Authorization: Bearer <token>   -> { updatedAt, data }
PUT /api/trackers/<id>/config   Authorization: Bearer <token>   Body: JSON-Objekt
```

Das Admin-Token (Header `x-admin-token`) darf ebenfalls lesen und schreiben. Die Daten liegen in `data/configs.json`
(mit dem Tracker geloescht).

### Kurs, Live-Rangliste, nachtraegliche Wettfahrten und Export

**Mehrere Kurse zur Auswahl:** Ein *Kurs* buendelt Linie, Bahnmarken und die Zaehllogik (Linie pro Runde `loop`/`bounce`,
Runden, minimale Rundenzeit, Zielschluss, Start in der Verlaengerung). In `/regatta.html`, Bereich 3, waehlst du den aktiven Kurs,
legst neue an (Rundkurs / hin und zurueck / Kopie des aktuellen), benennst und loeschst sie. Der Editor darunter bearbeitet immer den
aktiven Kurs. Beim Anlegen einer Wettfahrt waehlst du den Kurs; Runden, Zielschluss und Modus werden vorbelegt und die Wettfahrt
behaelt ihre eigene Kopie (spaetere Aenderungen am Kurs aendern bestehende Wettfahrten nicht). Vorinstalliert ist der Kurs
"Rundkurs, Linie in der Mitte (Boje 1 oben, Boje 2 unten)" - Koordinaten eintragen und testen.

**Kurs (Bahnmarken) und Linie eingeben** (`/regatta.html`, Bereich 3): Linie (A, B, Referenz) und Bojen einer Runde **in Fahrtreihenfolge**
lassen sich per **Koordinaten** eingeben, per Klick auf die Karte setzen oder als GPX/GeoJSON importieren (Strecken werden auf die
Eckpunkte vereinfacht). Koordinaten werden in den ueblichen Schreibweisen verstanden: `46.8419, 10.5130`, `46,8419; 10,5130`,
`N 46.8419 E 10.5130`, `46°50.514' N, 10°30.780' E`, `46°50'30.5"N 10°30'46.8"E` (ohne Buchstaben: Breite, Laenge wie bei Google Maps).
Mehrere Bojen koennen zeilenweise eingefuegt, verschoben und geloescht werden; ohne eigene Referenz-Tonne bestimmt die erste Boje die
Kursseite der Linie.

- **"Positionen sind exakt" (Standard bei eingegebenen Koordinaten):** Die Positionen werden genau so verwendet. Das System erkennt nur noch,
  wann welches Boot welche Boje rundet.
- **Ohne dieses Haekchen** gelten die Punkte als grobe Hinweise: Das System sucht die genauen Positionen selbst aus den Aufzeichnungen der Boote
  (pro Boot der Punkt mit der staerksten Kursaenderung in der Naehe, Median ueber alle Boote und Runden; auf der Karte blau). Die Punkte sollten dann
  unter ca. 100 m von der Boje entfernt und mindestens ca. 300 m voneinander entfernt sein; sonst bleibt die gezeichnete Position stehen.
  Aus einem Bild geschaetzte Positionen sind dafuer zu ungenau - besser echte Koordinaten oder eine GPX-Datei.
- **"Erkannte Bojen uebernehmen"** setzt die aus den Logs gefundenen Positionen als exakte Koordinaten (zum Nachpruefen und Korrigieren).

**Tor (zwei Marken):** Neben einzelnen Bojen kann der Kurs Tore enthalten (zwei Koordinaten A und B; in der Sammel-Eingabe `A | B`).
Gezaehlt wird die Durchfahrt: die erste Kreuzung der Verbindungslinie A-B von der Anfahrtsseite her (Seite des vorherigen Kurspunkts) zwischen
den Marken, mit 15 m Toleranz fuer GPS-Fehler. Fuer den Fortschritt gilt die Mitte des Tores; Tore werden nie aus den Logs verschoben.
Der Kurs steht **einmal** fuer eine Runde; die Wettfahrt faehrt ihn so oft ab, wie Runden eingestellt sind (Standard 2).

**Wichtig - Start, Ziel und Runden haengen nur an der Linie**, nicht an den Bojen: Die offizielle Zeit (Start, Ende der letzten Runde) wird
ausschliesslich aus den Durchgaengen durch die Start-/Ziellinie bestimmt. Bojen und Tore beeinflussen nur die Live-Rangliste (Schaetzung);
eine nicht erkannte Boje aendert das Ergebnis nicht. Wie die Linie pro Runde gezaehlt wird, stellst du pro Wettfahrt ein. **Start und Ziel zaehlen nur, wenn das Boot zwischen Zielboot und
Zielboje durchfaehrt** (3 m Toleranz fuer GPS-Fehler); sonst zaehlt der Durchgang nicht, und im Ergebnis steht eine Warnung mit Runde und Abstand.
- **Immer in dieselbe Richtung (Rundkurs, Standard):** Die Boote fahren in jeder Runde durch die Linie Richtung Boje 1 und kommen von Boje 1
  ueber die Seite (ausserhalb der Marken) zu Boje 2 und von dort wieder zur Linie. Der erste Durchgang ist der Start, jeder weitere beendet eine
  Runde, der letzte (bei 2 Runden der 3.) ist das Ziel. Die Referenz-Tonne der Linie muss auf der Seite von Boje 1 liegen.
  **Runden-Anzeiger:** Der Abstieg ausserhalb der Marken (Kreuzen der Verlaengerung der Linie) zeigt, auf welcher Runde das Boot ist. Folgen zwei
  solche Abstiege ohne gueltigen Durchgang dazwischen, fehlt ein Durchgang zwischen den Marken: Die Live-Rangliste nutzt dann die Runde aus den
  Abstiegen (mit Warnzeichen), und im Ergebnis steht eine Warnung.
- **Hin und zurueck (gegenlaeufig):** Start = Durchgang auf die Kursseite, Ende der Runde = Durchgang zurueck.
- Optional pro Wettfahrt: **"Erster Start darf in der Verlaengerung der Linie liegen"** (bis ca. 400 m hinter den Marken; nur der erste Start,
  nie ein weiterer Start oder das Ziel).
- GPS-Zittern direkt nach einem Durchgang zaehlt nicht (Mindestrundenzeit). Einzelne Zeiten und Status lassen sich im Ergebnis von Hand korrigieren.

Der Kurs wird beim Anlegen/Starten einer Wettfahrt in diese kopiert; fuer bestehende Wettfahrten "Linie & Kurs aktuell uebernehmen".

**Live-Rangliste** (`/live.html`, aktualisiert sich alle 5 s): Fortschritt = Strecke entlang Linie -> Bojen -> Linie (je Runde).
Rang nach geschaetzter berechneter Zeit = (verstrichene Zeit x Gesamtstrecke / Fortschritt) x 100 / Yardstick; nach dem Ziel zaehlt die
gemessene Zeit. Rueckstand (korrigiert) bezieht sich auf das Boot mit der besten berechneten Zeit, "Abstand" auf das vorderste Boot
(groesster Fortschritt). Das ist eine **Schaetzung** (nimmt konstantes Tempo an; Kreuzen/Vorwind schwanken) und erst nach ca. 3 % der
Strecke bzw. 60 s sinnvoll. Offiziell ist nur das freigegebene Ergebnis.

**Nachtraeglich eine Wettfahrt eintragen**: Bereich 4 "Wettfahrt anlegen" mit **Startzeit** (auch in der Vergangenheit) und Zielschluss
(Minuten nach dem Start; Durchgaenge danach zaehlen nicht - wichtig, wenn mehrere Laeufe in derselben Aufzeichnung stehen). Die
Wettfahrt wird sofort aus den gespeicherten Positionen ausgewertet. Aenderungen an Runden/Zielschluss/Boote/Yardstick rechnen alles neu.
Bereich 5 zeigt, fuer welche Zeitraeume Aufzeichnungen vorhanden sind.

**Export**: Positionen als CSV (Excel, ';') oder GPX (Karten-Apps) - ganze Historie, Zeitfenster (Von/Bis) oder eine Wettfahrt
(Links in der Wettfahrt-Karte, inkl. Linie und Bojen als Wegpunkte). API (Admin): `/api/admin/export/tracks.csv|gpx?race=ID` oder
`?from=...&to=...&trackers=id1,id2` (Zeit als ms oder ISO).

Berechnung:

- Gruppenstart: gesegelte Zeit = Zieldurchgang - Startsignal. Ein Boot startet mit dem Durchqueren der Linie
  Richtung Kursseite; jede Rueckkehr durch die Linie zaehlt eine Runde, die letzte ist das Ziel.
- Durchgangszeit = lineare Interpolation zwischen den zwei GPS-Fixes beidseits der Linie. Zeitstempel sind
  GPS-Zeit (nicht die Handy-Uhr). Typische Genauigkeit bei 2s-Takt: unter 1-2 s; ausgewiesen als `±`.
- Berechnete Zeit = gesegelte Zeit * Faktor / Yardstick (Faktor je Wertungssystem, Standard DSV 100; siehe "Yardstick-Systeme"), Rang nach auf ganze Sekunden gerundeter Zeit
  (gleiche Zeit = gleicher Rang).
- Wettfahrtleitung kann pro Boot korrigieren: Status (DNS/DNF/DSQ/OCS/RET/DNC), Zielzeit manuell,
  Zeitstrafe (Sekunden auf die berechnete Zeit), Bemerkung. Auffaelligkeiten (OCS-Verdacht, GPS-Luecke am
  Ziel, ignoriertes GPS-Zittern) werden als Warnung angezeigt.
- Das Handy zeichnet alle 2 s auf und puffert bei Funkloch (bis ~3 h), Nachsenden ist korrekt zeitgestempelt.
  Der Server speichert alle Fixes dauerhaft in `data/history/<tracker>.jsonl` (unabhaengig von der Karten-Spur).
- Export: CSV pro Wettfahrt.

Tests der Rechenlogik: `npm test`.

### Yardstick-Systeme (Deutschland, Österreich, Schweiz, eigener Faktor)

Berechnete Zeit = gesegelte Zeit × **Faktor** / Yardstickzahl. Pro Wettfahrt gilt **ein** Wertungssystem (nicht gemischt), gewählt beim Anlegen oder in der Wettfahrt-Karte (`/regatta.html`, Bereich 4):

| System | Faktor (Vorbelegung) | Zahlenliste | Stand |
|---|---|---|---|
| DSV | 100 | Liste „DSV“ | [DSV-Yardstickregeln 2026](https://www.dsv.org/app/uploads/2026/03/Yardstickregeln_2026.pdf): „Berechnete Zeit = gesegelte Zeit x 100 : Yardstickzahl“ (geprüft). Revierlisten haben Vorrang vor der DSV-Liste. |
| Österreich (ÖSV) | 600 | Revier wählbar: „Österreich Tiefwasser“ (Standard) oder „Österreich Neusiedlersee“ | [Yardstickregulativ des OeSV 2026](https://www.segelverband.at/fileadmin/user_upload/oesv-web/Dokumente-Website/Dokumente_Breitensport_alt/Dokumente_-_Yardstick_Zahlen_und_Regulativ/Yardstick/ys-regulativ_2026_fin.pdf), B.1: „Gesegelte Zeit mal 600 gebrochen durch die Yardstickzahl“, ganze Sekunden kaufmännisch gerundet, Gleichstand = gleicher Platz (geprüft; beides macht die Rangberechnung bereits). Tiefwasser gilt auf allen österreichischen Revieren inkl. Donau, **nicht** am Bodensee und Neusiedler See; Neusiedlersee (Flachwasser) nur am Neusiedler See; Bodensee: Zahlen des Bodensee-Segler-Verbands (nicht enthalten). Die Listen sind **Stand 2025** und **nicht gegen die Quelle geprüft**. |
| Schweiz | 100 | Liste „Schweiz“ | **vorläufig**: Das [Swiss-Sailing-Reglement Yardstick](https://swiss-sailing.ch/_Resources/Persistent/b/6/8/9/b689aed3bd89d348e4c25fa5cab093539eeb112c/Reglement%20Yardstick_DE_2021.pdf) (Ausgabe Dezember 2021) **enthält keine Formel für die berechnete Zeit**; Faktor 100 ist eine Annahme. Zahlenliste 2026 liegt vor (nicht gegen die Quelle geprüft). Überall als „vorläufig“ gekennzeichnet. |
| Eigener Faktor | frei (> 0) | jede Liste wählbar (Standard DSV) | – |

- Ein fester Faktor ändert die **Rangfolge nicht**, nur die angezeigte berechnete Zeit. Unterschiedlich sind die Zahlenlisten.
- **Fehlt einer Klasse die Zahl** des gewählten Systems, bekommt das Boot **keine berechnete Zeit und keinen Rang**, und im Ergebnis steht „Klasse X hat keine Yardstickzahl für …“. Es wird bewusst **nicht** auf eine andere Liste zurückgegriffen.
- Ergebnisse, Live-Rangliste, Ranglisten-Feld auf der Karte, Best-of und CSV nennen das System (z. B. „Yardstick DSV, Faktor 100“). Eine Änderung des Systems rechnet alles neu.
- Bestehende Wettfahrten ohne Angabe rechnen unverändert mit DSV / 100; bestehende Klassen (nur `yardstick`) gelten als Liste DSV.
- **Freigeben friert ein:** ÖSV („Diese Zahl bleibt nach Festlegung ab dem Zeitpunkt der Registrierung für die gesamte Wettfahrtserie unverändert“) und Schweiz („Es gilt die ganze Saison dieselbe Yardstickzahl“) verlangen feste Zahlen. Beim offiziellen Freigeben werden deshalb je Boot Segelnummer, Steuermann, Klasse und Yardstickzahl der Wettfahrt eingefroren. Spätere Änderungen an der Klassen-Liste, ein neuer Import, Umregistrieren oder Zusammenlegen ändern das freigegebene Ergebnis nicht mehr; weicht die heutige Zahl ab, steht das als Hinweis beim Boot. Freigabe zurücknehmen verwirft die eingefrorenen Werte. Vorher freigegebene Wettfahrten werden beim ersten Serverstart mit dem damaligen Stand nachträglich eingefroren. Eine Serie über mehrere Wettfahrten kennt das System nicht: Zahlen während einer Serie deshalb nicht ändern, solange deren Wettfahrten noch nicht freigegeben sind.
- **Klassen zusammenlegen:** Dieselbe Klasse heisst in den Listen oft verschieden („J 70 OD“ DSV, „J/70“ ÖSV, „J70“ Schweiz). In der Klassen-Tabelle Klassen markieren, den Namen wählen, der bleibt, und „Zusammenlegen“ drücken. Die anderen Namen bleiben als Alias erhalten (Suche und erneuter Import treffen sie), Zahlen und Boote wandern mit. Zahlen derselben Liste müssen gleich sein, sonst bricht es ab. Bewusst nicht automatisch nach ähnlichen Namen.

**Klassen mit mehreren Listen:** Jede Klasse kann eine Zahl je Liste haben (`yardsticks: { dsv, oesv, oesv_ns, ch }`, `oesv` = ÖSV Tiefwasser, `oesv_ns` = ÖSV Neusiedlersee; `yardstick` bleibt die DSV-Zahl für ältere Clients). In Bereich 1 die **Liste** wählen und importieren; Klassen mit gleichem Namen (Groß/Klein egal) werden ergänzt, nicht verdoppelt. Die Tabelle zeigt je Liste eine Spalte, Zahlen lassen sich dort direkt ändern (leer = entfernen). DSV-Zahlen werden wie bisher auf 30–400 geprüft; für die anderen Listen ist der Wertebereich nicht bekannt, dort gilt nur „> 0“.

**DSV-Liste 2026 importieren:** Im Projekt liegen `docs/yardstick/yardstick-dsv-2026-auswahl.txt` (42 gängige Klassen) und `docs/yardstick/yardstick-dsv-2026-komplett.txt` (1985 Einträge), Format `Name;Zahl`. Inhalt der Datei in Bereich 1 einfügen, Liste „DSV“ wählen, „Liste importieren“.
Quelle: DSV „Yardstickzahlen“ 2026 (PDF). Alle 1985 Zahlen wurden am 28.11.2026 gegen das PDF abgeglichen (keine Abweichung). Die Zusatzkennzeichen **A/B** hinter manchen Zahlen im PDF wurden **nicht** übernommen – ihre Bedeutung ist nicht bekannt (das PDF erklärt sie nicht). Bootstypen, die im PDF mehrfach vorkommen, tragen die Zusatzkennung (Kiel/Segel/Motor) in Klammern im Namen. **Revierlisten haben Vorrang** vor der DSV-Liste: wer eine Revierliste hat, importiert diese (oder ändert die betroffenen Zahlen in der Tabelle).

**Listen Schweiz und Österreich importieren:** Im Projekt liegen außerdem `docs/yardstick/yardstick-ch-2026.txt` (1033 Klassen, Liste „Schweiz“), `docs/yardstick/yardstick-oesv-tiefwasser-2025.txt` (981, Liste „Österreich Tiefwasser“) und `docs/yardstick/yardstick-oesv-neusiedlersee-2025.txt` (658, Liste „Österreich Neusiedlersee“) – Import wie oben, jeweils die passende Liste wählen.
Diese drei Listen kamen **ohne Quell-PDF** und sind **nicht gegen die Quelle geprüft**. Plausibilitätsprüfung (28.11.2026) über gleichnamige Klassen in der DSV-Liste: Schweiz im Median gleich groß wie DSV (Verhältnis 1,00; 31 Klassen), ÖSV Tiefwasser im Median das 6-Fache (6,00; 154 Klassen), Neusiedlersee 6,15 (67 Klassen) – passend zu Faktor 100 bzw. 600, aber **kein Beleg** für die Formeln. Ein automatischer Test importiert alle vier Listen und prüft, dass jede Zeile mit genau ihrer Zahl ankommt.

**Testklassen bereinigen:** Auf dem Server stehen Testklassen („Laser SB3“ 85, „Musto“ 78, „Soling“ 100) – das sind **keine** offiziellen Werte. Bereinigen: Boote, die sie verwenden, auf die richtige Klasse umstellen (Bereich 2), dann die DSV-Liste mit Häkchen „Zahlen dieser Liste ersetzen“ importieren – unbenutzte Klassen ohne Zahl verschwinden dabei; übrige Testklassen mit ✕ löschen. Es gibt bewusst keine automatische Umbenennung.

API: `POST /api/admin/classes/import` `{ text, replace, system }` (system = Liste `dsv` | `oesv` | `oesv_ns` | `ch`, Standard `dsv`); `POST /api/admin/classes` `{ name, yardstick, system }`; `PATCH /api/admin/classes/:id` `{ system, yardstick }` (leer = entfernen); Wettfahrt `POST/PATCH /api/admin/races` mit `handicap: { system: 'dsv'|'oesv'|'ch'|'custom', factor, list }` (`list` bei `oesv`: Revier `oesv` oder `oesv_ns`; bei `custom`: jede Liste; sonst ignoriert). `GET /api/regatta` liefert je Wettfahrt `handicap` (mit `label`, `provisional`, `note`) sowie `handicapSystems` und `yardstickLists`.

### Datenqualität

Je Boot und Wettfahrt beurteilt der Server, ob die Spur gut genug für eine faire Wertung ist (`server/quality.js`, im Ergebnis als `entry.quality`). **Das ist nur eine Warnung, keine automatische Streichung:** Status, Zeiten und Rangfolge bleiben unverändert, die Wettfahrtleitung entscheidet (wie bei der Warnung für die falsche Bojenseite).

Beurteilt wird das Zeitfenster vom Start-Durchgang bis zum Ziel (ohne Ziel: bis Zielschluss, bei laufender Wettfahrt bis jetzt), auf den Positionen **nach** den bestehenden Filtern (Genauigkeit > 50 m, Rauschen im Stillstand, Zweitquelle).

| Kennzahl | Bedeutung | Gelb ab | Rot ab |
|---|---|---|---|
| `rateSec` | mittleres Intervall zwischen den Punkten | > 5 s | > 10 s |
| `maxGapSec` | größte Lücke im Zeitfenster (auch ein leerer Rand, z. B. Tracker vor dem Zielschluss ausgefallen) | > 15 s | > 30 s |
| `gapAtEventsSec` | größte Lücke im Umfeld von ±30 s um Start, Ziel, Rundenenden und jede erkannte Boje | > 10 s | > 20 s |
| `medianAccuracyM` | Median der gemeldeten Genauigkeit (nur Punkte mit Angabe) | > 10 m | > 20 m |
| `droppedShare` | Anteil der von den Filtern verworfenen Punkte | > 10 % | > 30 % |

- Ergebnis: `level` `ok` / `warn` / `bad` (der schlechteste Einzelwert zählt), `reasons` als Sätze mit Zahlen (z. B. "Lücke von 28 s am Ziel", "Genauigkeit im Mittel 22 m", "34 % der Punkte verworfen (schlechte Genauigkeit)") und `source`: `tracker`, `handy` oder `gemischt` (nach abgedeckter Zeit, nicht nach Punktzahl).
- Bei Gelb/Rot steht zusätzlich ein Satz in den Warnungen ("Datenqualität gelb/rot: ... - bitte prüfen").
- `droppedShare` enthält alle drei Filter; die Aufschlüsselung steht in `metrics.dropped`. **Für die Ampel zählen nur Genauigkeit und Rauschen**, nicht die Zweitquelle: Beim Master werden die Handy-Punkte neben dem 1-Hz-T-Beam absichtlich verworfen (rund 17 %); das ist Redundanz, kein Datenmangel.
- Anzeige: Ampel neben dem Boot in `/results.html` (Gründe im Tooltip), Ampel mit Kennzahlen in der Ergebnis-Tabelle von `/regatta.html`, Zeile "Datenqualität" in den Boots-Details der Rangliste auf der Live-Karte.
- Grenzwerte stehen in **einem** Objekt `QUALITY` in `server/quality.js` (später einstellbar). Mit simulierten Spuren getestet (`test/quality.test.js`); auf dem Wasser noch nicht geprüft.

### Automatischer Start und automatisches Ende (ohne Startsignal)

Beim Anlegen einer Wettfahrt "Start und Ende automatisch erkennen" ankreuzen. Dann braucht es keinen Knopfdruck zum Start:

- **Start je Klasse:** Pro Klasse zaehlen die Durchgaenge Vorstartseite -> Kursseite durch die Startlinie. Wer sofort wieder zurueckfaehrt (Probe-Querung, abgebrochener Start), zaehlt nicht. Das Zeitfenster (2 Minuten) mit den meisten verschiedenen Booten ist der Start-Pulk; die **Startzeit der Klasse ist die fruehste Querung im Pulk**. Alle anderen Boote verlieren die Zeit bis zu ihrer eigenen Querung. Klassen koennen versetzt starten, jede hat ihre eigene Startzeit; die Zeit laeuft pro Klasse ab ihrem Start.
- **Endgueltig:** Eine erkannte Startzeit kann sich aendern, bis 3 Minuten nach dem Pulk vergangen sind (weitere Boote queren noch). Danach bleibt sie fest.
- **Ende je Klasse:** sobald alle gestarteten Boote der Klasse im Ziel sind (Ende = Zeit des letzten), spaetestens zum Zielschluss. Wer bis dahin nicht im Ziel ist, wird wie bisher als DNF gewertet; wer die Linie nie gequert hat, als DNS.
- **Nachtraeglich:** `autoFrom`/`autoTo` (ms) legen das Zeitfenster fest, in dem Positionen fuer die Erkennung zaehlen (Standard: ab Anlegen der Wettfahrt, laufend). Liegt `autoTo` in der Vergangenheit, sind Startzeiten sofort endgueltig.
- Der Server wertet automatische Wettfahrten alle 10 Sekunden aus (bis 24 Stunden nach dem Scharfstellen), die Wettfahrt erscheint also von selbst als "gestartet". Ein manuelles "Startsignal" schaltet die Automatik fuer diese Wettfahrt ab.

**Grenzen:** Ohne Startsignal laesst sich ein Fruehstart (OCS) der ganzen Klasse nicht erkennen, und eine einzelne Fruehquerung im Pulk setzt die Startzeit leicht nach vorn. Bei einer Klasse mit nur einem Boot gilt dessen erste gueltige Querung. Auf dem Wasser noch nicht getestet (nur mit simulierten Fahrten).

## Damit das auch auf dem Wasser funktioniert (wichtig!)

Der Server muss aus dem Mobilfunknetz heraus erreichbar sein, sonst kommen keine Positionen an.
Optionen, sortiert nach Aufwand:

- **Am einfachsten:** Server auf einem echten VPS/Server mit eigener Domain + HTTPS betreiben
  (z.B. per Reverse Proxy wie Caddy/Traefik/nginx vor diesem Container). `docker-compose.yml`
  bleibt gleich, nur Port 3000 hinter den Proxy haengen.
- **Ohne eigenen Server im Internet:** Ein Tool wie [Tailscale](https://tailscale.com) oder
  [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/)
  auf dem Raspberry Pi/Rechner installieren, der die App hostet - macht sie ohne Portfreigabe von
  ueberall erreichbar.
- Rein lokal im Vereinsheim-WLAN reicht es auch, wenn alle Boote in WLAN-Reichweite bleiben
  (z.B. Uebungsregatta auf einem See mit Hotspot am Ufer).

Fuer HTTPS: `navigator.geolocation` und Wake Lock funktionieren im mobilen Chrome/Safari nur
zuverlaessig ueber **https://** (oder `http://localhost`). Ein Reverse Proxy mit Let's Encrypt
(z.B. Caddy - macht das automatisch) wird daher fuer den echten Einsatz empfohlen.

## Betrieb auf dem NAS (Docker) + Cloudflare Tunnel

Die App laeuft als Docker-Container (Synology "Container Manager", QNAP "Container Station", Unraid/TrueNAS usw.).

1. Repo auf das NAS holen (`git clone`) oder Ordner kopieren, `cp .env.example .env`, `ADMIN_TOKEN` (und
   `GATEWAY_TOKEN`) auf lange Zufallswerte setzen.
2. `docker compose up -d --build` - die App ist im LAN unter `http://<nas-ip>:3000` erreichbar.
3. Daten liegen in `./data` (Tracker, Wettfahrten, volle Positions-Historie) - **diesen Ordner ins NAS-Backup aufnehmen**.
4. Von aussen: HTTPS ist Pflicht (Handy-GPS, Web Bluetooth und der ESP32-Upload brauchen es). Am einfachsten per
   Cloudflare Tunnel, ohne Portfreigabe und auch hinter CGNAT: Domain bei Cloudflare, Tunnel im Zero-Trust-Dashboard
   anlegen, Ziel `http://regatta-tracker:3000`, Token als `CLOUDFLARE_TUNNEL_TOKEN` in `.env`, dann
   `docker compose --profile tunnel up -d`.

### Cloudflare-Tunnel einrichten (Beispiel: `regattazeit.ch`, App direkt unter `https://regattazeit.ch`)

1. **Domain zu Cloudflare:** Auf cloudflare.com kostenlosen Account anlegen -> *Add a domain* -> `regattazeit.ch` -> Tarif
   *Free*. Cloudflare nennt zwei Nameserver. Diese beim Registrar der Domain eintragen (Nameserver ersetzen).
   Ist beim Registrar **DNSSEC** aktiv, vorher abschalten (sonst ist die Domain nach der Umstellung nicht erreichbar).
   Warten, bis Cloudflare "Active" anzeigt (Minuten bis wenige Stunden).
2. **Tunnel anlegen:** Cloudflare-Dashboard -> *Zero Trust* -> *Networks* -> *Tunnels* -> *Create a tunnel* -> Typ
   *Cloudflared* -> Name `regatta-nas` -> Umgebung *Docker* -> den **Token** aus dem angezeigten Befehl kopieren
   (der lange Text nach `--token`).
3. **Public Hostname** im Tunnel hinzufuegen: Subdomain leer (Hauptadresse) oder z.B. `live`, Domain `regattazeit.ch`, Service Typ `HTTP`,
   URL `regatta-tracker:3000` (Name des Containers im selben Compose-Projekt).
4. In `.env` auf dem NAS: `CLOUDFLARE_TUNNEL_TOKEN=<Token>`, dann `docker compose --profile tunnel up -d`
   (Synology Container Manager: Projekt neu bauen/starten; das Profil `tunnel` aktivieren bzw. den Service
   `cloudflared` im Projekt starten).
5. Test mit dem Handy ueber Mobilfunk: `https://regattazeit.ch`. Admin: `https://regattazeit.ch/admin.html`.
6. Firmware: `SERVER_URL "https://regattazeit.ch"`. Root-Zertifikate fuer `SERVER_CA_PEM`: vorher mit
   `openssl s_client -connect regattazeit.ch:443 -showcerts </dev/null` die aktuelle Kette ansehen und mehrere
   Roots hintereinander einfuegen (mindestens ISRG Root X1, ISRG Root X2, GTS Root R1, GTS Root R4), weil Cloudflare
   die Zertifizierungsstelle wechseln kann.
7. Cloudflare -> *SSL/TLS* -> Modus *Full* belassen; *Always Use HTTPS* einschalten. **Keine** Access-Anmeldung auf `/api/*`.

Hinweise zum Tunnel:
- **Keine Cloudflare-Access-Login-Pflicht auf `/api/*`** legen: Handys und ESP32-Geraete koennen sich dort nicht einloggen.
  Der Admin-Bereich ist ueber das `ADMIN_TOKEN` geschuetzt; zusaetzlicher Zugriffsschutz nur fuer `/admin.html` und
  `/regatta.html` ist moeglich, aber der Gateway/Tracker brauchen `/api/*` offen.
- WebSocket (Live-Karte) funktioniert durch den Tunnel.
- **ESP32 und TLS-Zertifikat:** Cloudflare wechselt gelegentlich die Zertifizierungsstelle. In `secrets.h` bei
  `SERVER_CA_PEM` darum mehrere Root-Zertifikate hintereinander einfuegen (z.B. ISRG Root X1 *und* Google Trust
  Services GTS Root R1), oder vorab mit `openssl s_client -connect <domain>:443 -showcerts` pruefen, welche Kette aktuell ist.
- Ohne eigene Domain gibt es nur temporaere Quick-Tunnel-Adressen (aendern sich) - fuer Geraete ungeeignet.

### Synology-Anleitung (DSM 7.2+, ohne eigene Domain: `*.synology.me`)

Voraussetzung: Dein Internetanschluss hat eine **oeffentliche IPv4-Adresse** (Test: WAN-IP im Router = die IP, die
eine "Wie ist meine IP"-Seite anzeigt, und nicht im Bereich 100.64.x.x - sonst CGNAT, dann Cloudflare Tunnel s.o.).

**1. App starten**
1. Paketzentrum -> **Container Manager** installieren.
2. Repo als ZIP laden, mit File Station nach z.B. `/docker/regatta-tracker` kopieren (Ordner enthaelt `docker-compose.yml`).
3. In diesem Ordner eine Datei `.env` anlegen (Vorlage `.env.example`), mindestens `ADMIN_TOKEN=<langer Zufallswert>`
   und `GATEWAY_TOKEN=<langer Zufallswert>`.
4. Container Manager -> **Projekt** -> Erstellen -> Pfad dieses Ordners waehlen -> Bauen/Starten.
   Test im LAN: `http://<nas-ip>:3000`.

**2. Adresse + Zertifikat**
1. Systemsteuerung -> Externer Zugriff -> **DDNS** -> Hinzufuegen: Anbieter *Synology*, Hostname z.B. `meine-regatta`
   (ergibt `meine-regatta.synology.me`).
2. Router: **Port 443** (und fuer die Zertifikatsausstellung kurz **Port 80**) auf die NAS-IP weiterleiten.
   Den DSM-Port 5001 **nicht** weiterleiten.
3. Systemsteuerung -> Sicherheit -> **Zertifikat** -> Hinzufuegen -> *Zertifikat von Let's Encrypt holen* fuer den Hostnamen.

**3. Reverse Proxy**
1. Systemsteuerung -> Anmeldeportal -> Erweitert -> **Reverse-Proxy** -> Erstellen.
2. Quelle: Protokoll HTTPS, Hostname `meine-regatta.synology.me`, Port 443. Ziel: HTTP, `localhost`, Port 3000.
3. Reiter *Benutzerdefinierte Kopfzeile* -> Erstellen -> **WebSocket** (ohne das bleibt die Live-Karte leer).
4. Systemsteuerung -> Sicherheit -> Zertifikat -> Einstellungen: dem Reverse-Proxy-Eintrag das Let's-Encrypt-Zertifikat zuweisen.
5. Test von aussen (Handy mit Mobilfunk, nicht im WLAN): `https://meine-regatta.synology.me`.

**4. Geraete eintragen**
- In `firmware/include/secrets.h`: `SERVER_URL "https://meine-regatta.synology.me"` und als `SERVER_CA_PEM`
  das Root-Zertifikat **ISRG Root X1** (`curl -O https://letsencrypt.org/certs/isrgrootx1.pem`).
- Handy-Gateway: `https://meine-regatta.synology.me/gateway.html`, Tracker-/Admin-Seiten genauso.

**5. Betrieb**
- `data/` in Hyper Backup aufnehmen. Update: neuen Code in den Ordner kopieren, im Container Manager das Projekt neu bauen.
- DSM: Zwei-Faktor-Anmeldung aktivieren, Auto-Block einschalten, automatische DSM-Updates aktiv lassen - das NAS ist jetzt
  (nur ueber den Reverse-Proxy) aus dem Internet erreichbar.
- Die Regatta-App hat bewusst keine Benutzerverwaltung: Admin ist per `ADMIN_TOKEN` geschuetzt, die Live-Karte ist oeffentlich.

### Update per Skript (NAS holt sich den Stand selbst)

`scripts/update-nas.sh` laedt den neuesten Stand von GitHub, ersetzt `server`, `public`, `scripts`, `docs`, README und die Docker-Build-Dateien, baut den Container neu und prueft `/healthz`. `.env`, `data/` und `docker-compose.yml` bleiben unberuehrt; die bisherigen Dateien liegen danach in `.update-backup/`.

Einmalig `scripts/update-nas.sh` in den Projektordner des NAS legen (wie `server`/`public`). Danach aus Windows PowerShell:

    ssh -t BENUTZER@NAS-IP "cd /PFAD/ZUM/PROJEKT && sudo sh scripts/update-nas.sh"

Ist das Repository privat, legt man ein GitHub-Token mit reinem Lese-Recht (Contents: Read) in die Datei `.github-token` im Projektordner (wird nie hochgeladen, steht in `.gitignore`).

### GPS-Zeit nach dem Einschalten (u-blox NEO-6M)

Messungen vom 25./26.11.: Direkt nach einem Kaltstart war die Zeit des GPS-Moduls (NMEA) bis ca. 12 Minuten lang um genau 3 Sekunden falsch, obwohl die Position stimmte (das Modul kennt die Schaltsekunden noch nicht). Bei einer Regatta zaehlen Sekunden. Die Firmware liest deshalb die u-blox-Meldung `UBX-NAV-TIMEGPS` mit (`firmware/include/ubxtime.h`, `gpstime.h`) und sendet/zeichnet **keine Position auf, solange `leapSValid` fehlt**. Der Tracker sendet dann nur ein Lebenszeichen mit GPS-Zustand 3 (Dashboard: "Fix da, GPS-Zeit wird noch abgeglichen"). Im Monitor (`s`) steht die Zeile `GPS-Zeit: ...`. Module ohne UBX (nicht u-blox) werden nach 90 s als "nicht pruefbar" behandelt und senden normal. Praxis: Tracker trotzdem 15 Minuten vor dem Start einschalten, draussen mit freier Sicht. Parser-Test: `npm run test:firmware` (braucht g++). Die Firmware selbst ist noch nicht auf dem Geraet getestet.

### Live-Karte: Wettfahrt wählen, Zeitleiste, Best-of

Oben auf der Live-Karte (im Ranglisten-Feld und in der Seitenleiste) wählt man die **Wettfahrt**: "Live (aktuell)" oder eine bestimmte, laufende zuerst. Dann zeigt die Karte nur diese Wettfahrt: die **Spuren** der in ihr registrierten Boote im Zeitfenster der Wettfahrt (15 min vor dem Klassenstart bis Zielschluss), den **Kurs-Stand** dieser Wettfahrt und die **Rangliste** (Yardstick) samt Boots-Details. Die Zuordnung ergibt sich aus Zeitfenster und Registrierung, es werden keine Daten kopiert oder gelöscht (`GET /api/races/:id/view`).

Die **Zeitleiste** unten spielt die Wettfahrt ab (Schieber, Play/Pause, 5x bis 200x, "Ende"). Zu jedem Zeitpunkt zeigen Karte, Bootsliste (Tempo) und Rangliste den Stand von damals (`GET /api/races/:id/live?at=<ms>`). Bei laufender Wettfahrt laedt die Ansicht alle 10 s nach; steht die Zeitleiste am Ende, laeuft sie live mit.

**Best-of** (aufklappbar im Ranglisten-Feld, `GET /api/races/:id/stats`): schnellstes Boot (gesegelt und nach Yardstick), Hoechstgeschwindigkeit, hoechste Durchschnittsgeschwindigkeit, kuerzeste und laengste Strecke. Gezaehlt wird vom Start- bis zum Zieldurchgang, nur Boote im Ziel; das Tempo kommt aus den Positionen (10-s-Fenster), weil LoRa-Tracker keine Geschwindigkeit mitschicken.

### Lese-Zugang fuer Analysen (ANALYSIS_TOKEN)

Fuer Auswertungen (zum Beispiel durch Claude) gibt es einen **reinen Lese-Zugang**, getrennt vom Admin-Token. In der `.env` auf dem Server `ANALYSIS_TOKEN` setzen (mindestens 24 Zeichen, erzeugen mit `openssl rand -hex 24`); leer = aus. Wer ihn als Header `x-analysis-token` mitschickt, darf **nur GET** auf diese Pfade:
`/api/regatta`, `/api/trackers`, `/api/trackers/:id` und `/track`, `/api/races/:id/results|results.csv|live|view|stats`, `/api/admin/export/tracks.csv|tracks.gpx|course.gpx`, `/api/admin/history/summary`, `/api/admin/courses/:id/export`.
Alles andere (Schreiben, die Admin-Verwaltung mit den Tracker-Tokens, Gateway) antwortet mit 403; ein falscher oder zu kurzer Token mit 401 und zaehlt fuer die Sperre nach Fehlversuchen. Zum Entziehen den Wert in der `.env` leeren oder aendern und den Container neu starten (`docker compose up -d`).

## Konfiguration (Umgebungsvariablen)

| Variable | Standard | Beschreibung |
|---|---|---|
| `ADMIN_TOKEN` | - (Pflicht) | Passwort fuer den Admin-Bereich |
| `PORT` | `3000` | HTTP-Port |
| `STALE_AFTER_SECONDS` | `90` | Ab wann ein Tracker als "offline" markiert wird |
| `MAX_TRAIL_POINTS` | `1000` | Wie viele Punkte Spur pro Tracker auf der Karte gehalten werden (Zeitmessung nutzt die volle Historie) |
| `DATA_DIR` | `./data` | Ordner fuer die JSON-Datenablage |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS` | - | Mailversand fuer die Selbst-Anmeldung (siehe „Events und Selbst-Anmeldung“) |
| `MAIL_FROM`, `MAIL_REPLY_TO` | - | Absender bzw. Antwortadresse der Anmelde-Mails |
| `PUBLIC_URL` | `https://REGATTA_DOMAIN` | Adresse in den Links der Anmelde-Mails |
| `PRIVACY_RETENTION_DAYS` | `90` | Tage nach dem Enddatum eines Events bis zur automatischen Löschung von Spuren, Trackern und Mail-Adressen |

## Hardware: Logger mit Hotspot-Upload (Start-Variante)

Guenstigste Variante: ESP32 + GPS + Akku pro Boot, kein LoRa. Das Geraet zeichnet jede Sekunde Position und
GPS-Zeit auf und laedt das Log ueber den Hotspot des Master-Handys hoch, sobald es in Reichweite ist. Anleitung:
[`firmware/README.md`](firmware/README.md). LoRa fuer die Live-Karte kann spaeter nachgeruestet werden.

## LoRa-Funk-Tracker (ESP32) + Master-Handy (optional, spaeter)

Fuer ~20 Boote ohne Handy im Boot: Funk-Tracker (ESP32 + GPS + LoRa) senden an einen Master-ESP32 in deinem Boot,
dein Android-Handy holt die Daten per Bluetooth (`/gateway.html`) und leitet sie an den Server weiter. Firmware,
Hardwareliste, Verdrahtung und Ablauf: siehe [`firmware/README.md`](firmware/README.md). Server-Endpunkt:
`POST /api/gateway/positions` (Header `x-gateway-token`, optional `GATEWAY_TOKEN` in `.env`).

## Guenstige DIY-Hardware-Tracker statt Smartphone

Die Server-API ist bewusst simpel gehalten (ein HTTP-POST mit Bearer-Token), damit spaeter auch
eigene Mini-Hardware-Tracker angebunden werden koennen, ohne den Server zu aendern:

```
POST /api/trackers/<id>/position
Authorization: Bearer <token>
Content-Type: application/json

{ "lat": 47.123, "lon": 8.456, "speed": 3.1, "heading": 210, "battery": 0.82 }
```

Guenstige Optionen fuer spaeter (grob nach Aufwand/Preis):

1. **ESP32 + GPS-Modul (z.B. NEO-6M) + WLAN** (~10-15 EUR/Stueck): sendet per WLAN direkt an
   diesen Server. Braucht WLAN-Empfang am Kurs (z.B. Hotspot auf einem Begleitboot).
2. **ESP32 + GPS + LoRa** (~15-20 EUR/Tracker + einmalig ~15 EUR fuer eine LoRa-Basisstation am
   Ufer): groessere Reichweite auf offenem Wasser (oft mehrere km), keine laufenden Kosten, die
   Basisstation leitet die Daten dann per WLAN/LAN an diesen Server weiter.
3. **ESP32 + GPS + Mobilfunk-Modul (SIM800L/A7670)** (~20-25 EUR/Tracker + SIM-Karte mit
   Datenvolumen): funktioniert ueberall mit Mobilfunknetz, unabhaengig von WLAN-Reichweite.

Jede dieser Varianten muss letztlich nur regelmaessig obigen HTTP-POST absetzen - der Rest der
App (Karte, Admin, Speicherung) bleibt unveraendert.

## Sicherheit

- **Login fuer Zuschauer:** Ist `VIEWER_PASSWORD` gesetzt, sind Live-Karte (`/`), Ergebnisse und deren Daten
  (`/api/trackers`, `/api/regatta`, `/api/races/...`, WebSocket) nur nach Anmeldung auf `/login.html` erreichbar. Das
  Passwort gibst du an die Zuschauer weiter (z.B. als QR-Code am See). Die Anmeldung gilt 14 Tage (signiertes,
  HttpOnly-Cookie ohne Passwort darin). Das Admin-Token meldet ebenfalls an (mit Admin-Rechten). Ohne `VIEWER_PASSWORD`
  bleibt alles oeffentlich wie bisher. Die Geraete sind davon **nicht** betroffen: Tracker-Upload, Gateway und die
  Tracker-Seite im Handy laufen weiter mit ihren eigenen Tokens. Falsche Passwoerter zaehlen fuer die Sperre unten.
- **Sperre bei Fehlversuchen:** Nach 8 falschen Tokens (Admin, Gateway, Tracker) innerhalb von 15 Minuten wird die
  absendende IP 15 Minuten gesperrt (HTTP 429; hinter dem Cloudflare Tunnel zaehlt die echte Besucher-IP aus
  `CF-Connecting-IP`). Einstellbar mit `AUTH_MAX_FAILURES` und `AUTH_BLOCK_MINUTES`. Die oeffentliche Live-Karte ist
  nie betroffen. Ein Neustart des Containers hebt Sperren auf.
- **Viele Zuschauer:** Live-Updates enthalten nur die letzte Position (ca. 200 Byte), die Spur wird beim Laden ausgeduennt
  (`PUBLIC_TRAIL_POINTS`, Standard 150) und vom Browser selbst fortgeschrieben; alle 15 s kommt nur eine kleine Statusmeldung.
  Gemessen: 100 gleichzeitige Zuschauer bei 10 Trackern mit je 1 Update/s ergeben ca. 1.6 Mbit/s Upload am NAS.
- Tokens werden nur noch im Header akzeptiert (nicht in der URL), Vergleich zeitkonstant; Antworten enthalten
  Schutz-Header (`X-Frame-Options`, `nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`).
- Das Admin-Token wird im Browser (localStorage) gespeichert: auf geteilten Rechnern nach Gebrauch abmelden bzw. den
  Browser-Speicher leeren.
- Der Admin-Bereich ist nur ueber das `ADMIN_TOKEN` geschuetzt - unbedingt ein langes, zufaelliges
  Token setzen und nicht committen (`.env` ist in `.gitignore`).
- Jeder Tracker hat sein eigenes Secret-Token im Link/QR-Code - wer den Link nicht hat, kann keine
  Fake-Positionen fuer dieses Boot senden.
- Die Live-Karte (`/`) selbst ist bewusst oeffentlich/ohne Login, da sie fuer Zuschauer gedacht ist.
  Falls das nicht gewuenscht ist, z.B. per Reverse-Proxy mit Basic-Auth davorschalten.
