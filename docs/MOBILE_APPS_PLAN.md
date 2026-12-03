# Plan: Tracker-App für iPhone und Android verteilen

Stand: 2026-12-03. Entwurf, noch nichts umgesetzt. Rechtliches und Gebühren bitte
bei Apple und Google selbst gegenprüfen, sie ändern sich.

## Ziel

- Tracker-App läuft **im Hintergrund** (Bildschirm gesperrt) auf iPhone und Android.
- Verteilung über **TestFlight** (iPhone) und **Google Play Test-Track** (Android),
  per Link auf der Website. Keine "unbekannte App"-Meldung, automatische Updates.
- Keine Zugangsdaten, Schlüssel oder Tokens im Chat. Sie werden nur direkt im
  jeweiligen Dienst (Apple, Google, Codemagic) eingegeben.

## Ausgangslage

| | Stand heute |
|---|---|
| Android | Native Kotlin-App in `tracker-app/`, APK-Download von der Website (Meldung "unbekannte App") |
| iPhone | Nur Web-App `tracker.html` (Safari stoppt GPS bei gesperrtem Bildschirm) |
| Mac | Keiner vorhanden, iOS wird in der Cloud gebaut |
| Testgeräte | 1 iPhone vorhanden |

## Kosten

| Posten | Betrag |
|---|---|
| Apple Developer Program | 99 USD / Jahr |
| Google Play Console | 25 USD einmalig |
| Cloud-Build (Codemagic, GitHub Actions) | Gratis-Kontingent, danach nach Verbrauch |

## Phase 0 – Konten (nur die Betreiberin / der Betreiber selbst)

1. Apple Developer Program anmelden (developer.apple.com/programs), Privatperson.
2. Google Play Console anmelden, Identitätsprüfung abschliessen.
3. Bei Play: Regeln für neue Privatkonten prüfen (geschlossener Test mit
   Mindestzahl Testern über 14 Tage vor "Produktion"). Für offene und interne Tests
   gilt das nicht in gleicher Weise, aber vor Anmeldung nachlesen.
4. Codemagic-Konto anlegen und Repository verbinden.

## Phase 1 – iPhone-App

Technik: **Capacitor** um die bestehende `public/tracker.html`, mit Plugin für
Hintergrund-Ortung. Kein zweites Tracker-Skript schreiben, `public/js/tracker.js`
wiederverwenden.

1. Capacitor-Projekt (`ios-app/`), App-ID z. B. `ch.regattazeit.tracker`.
2. Hintergrund-Ortung: Plugin einbinden, `Info.plist` mit Texten für
   "Standort immer", Background Mode "Location updates".
3. Senden im Hintergrund: Warteschlange (localStorage heute) auf Plugin-Speicher
   oder native Warteschlange umstellen und im Hintergrund testen.
4. `codemagic.yaml`: Build, Signierung (automatisch über App-Store-Connect-API-Schlüssel),
   Upload zu TestFlight.
5. App Store Connect: App anlegen, API-Schlüssel erzeugen (Schlüssel nur direkt in
   Codemagic eintragen).
6. TestFlight: interne Tests auf eigenem iPhone, dann öffentliche Testgruppe und
   Link `testflight.apple.com/join/…` (Beta-Review durch Apple, meist 1–2 Tage).
7. Testversionen laufen nach **90 Tagen** ab: alle ~3 Monate neue Version hochladen.

Hinweise für den Apple-Review (Begründung Hintergrund-Ortung): "GPS-Position wird
während einer Regatta an den Server der Regatta übertragen, nur nach Start durch
die Nutzerin / den Nutzer, sichtbar durch Statusanzeige."

## Phase 2 – Android über Google Play

1. `tracker-app`: Release-Build als **AAB** (`bundleRelease`), Versionscode hochzählbar.
2. **Upload-Schlüssel** selbst erzeugen und sicher aufbewahren (Backup!), nie ins Repo
   oder in den Chat. Play App Signing aktivieren.
3. Store-Eintrag: Name, Kurzbeschreibung, Screenshots, Datenschutzerklärung-URL,
   Formular "Datensicherheit", Begründung für Hintergrund-Standort.
4. Test-Track: zuerst intern (bis 100 Tester per E-Mail), danach offen oder
   geschlossen. Link auf die Website.
5. APK auf der Website als Reserve behalten, aber nach hinten stellen.

## Phase 3 – Website

- Seite `app.html`: zwei Knöpfe "iPhone (TestFlight)" und "Android (Google Play)",
  APK-Link als kleiner Reserve-Link.
- Kurze Anleitung: Standort "Immer" erlauben, Energiesparmodus aus, Tracker starten.
- Datenschutzerklärung um Apple, Google und TestFlight ergänzen.

## Tests (drei Stufen)

1. **Kompiliert:** Cloud-Build ist grün (hier in der Cloud-Umgebung nicht prüfbar).
2. **Auf dem Gerät:** Position kommt bei gesperrtem Bildschirm mindestens 30 Minuten
   lang durch, Funkloch-Warteschlange wird nachgesendet.
3. **Auf dem Wasser:** komplette Regatta mit Akkuverbrauch und GPS-Genauigkeit,
   Vergleich mit T-Beam-Tracker (Genauigkeitsfilter siehe Datenqualitäts-Standard).

## Risiken

- iOS-Build ist hier nicht testbar, erste Fassung braucht mehrere Cloud-Durchläufe.
- Apple prüft Hintergrund-Ortung genau, Begründung muss klar sein.
- Play-Regel für neue Privatkonten kann die Veröffentlichung verzögern.
- Akku und Genauigkeit des iPhone-GPS im Hintergrund sind unbekannt, bis auf dem
  Wasser getestet.
- TestFlight-Builds laufen nach 90 Tagen ab.

## Offene Entscheidungen

1. Kontoinhaber: Privatperson oder Verein (Name erscheint im Store)?
2. Store-Name der App und App-ID.
3. Android: nur Test-Track oder später öffentliche Veröffentlichung?
4. Soll der Server eine Mindestversion der App erzwingen können?

## Reihenfolge

Phase 0 parallel zu Phase 1 und 2 starten. Pull Requests und Merges nur nach
ausdrücklichem Ja.
