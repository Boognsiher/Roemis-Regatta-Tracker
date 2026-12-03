# Prompt für Claude Code (Desktop): Mobile Apps vorbereiten

Diesen Text komplett in Claude Code einfügen, gestartet im Ordner des Repos
`Roemis-Regatta-Tracker` (vorher `git pull`, Branch `claude/mobile-apps` anlegen).

---

Du arbeitest im Repo Roemis-Regatta-Tracker. Lies zuerst `docs/MOBILE_APPS_PLAN.md`
und `tracker-app/README.md`. Antworte auf Deutsch.

## Regeln

- Keine Passwörter, Tokens, Schlüssel, `.env`-Inhalte oder Keystores im Chat, in
  Befehlen, in Dateien oder im Repo ausgeben oder committen. Schlüssel gibt die
  Betreiberin / der Betreiber nur direkt in Apple, Google oder Codemagic ein.
- Arbeite auf dem Branch `claude/mobile-apps`. Pull Request und Merge nur nach
  ausdrücklichem Ja.
- Sag ehrlich, was erledigt ist in drei Stufen: kompiliert, auf dem Gerät getestet,
  auf dem Wasser getestet. Nichts als getestet melden, was du nicht ausgeführt hast.
- Nichts am Server (Traefik, VPS) ändern.
- Commit-Nachrichten enden mit
  `Co-Authored-By: Claude <noreply@anthropic.com>`.

## Aufgabe A – Android (native App in `tracker-app/`)

1. Prüfe, ob die App baut: `./gradlew :app:assembleDebug` und die Unit-Tests.
2. Release-Konfiguration für Play Store ergänzen:
   - `bundleRelease` (AAB), `versionCode` und `versionName` aus einer Stelle.
   - Signierung aus Umgebungsvariablen oder `keystore.properties` (steht in
     `.gitignore`), niemals Schlüssel im Repo.
   - Mindest-/Ziel-SDK gemäss aktuellen Play-Vorgaben prüfen.
3. Berechtigungen und Hintergrund-Standort prüfen (Vordergrunddienst mit Benachrichtigung,
   Text für die Play-Konsole als `docs/PLAY_STORE_TEXTE.md`: Kurz-/Langbeschreibung,
   Begründung Hintergrund-Standort, Datensicherheit-Antworten).
4. `docs/ANDROID_RELEASE.md`: Schritt-für-Schritt, wie ich den Upload-Schlüssel erzeuge
   (`keytool`), sichere und die AAB in der Play Console hochlade.

## Aufgabe B – iPhone (neu, Capacitor)

1. Ordner `ios-app/` mit Capacitor-Projekt. Web-Teil: bestehende `public/tracker.html`
   und `public/js/tracker.js` wiederverwenden (Build-Skript kopiert sie, keine zweite
   Kopie pflegen). App-ID `ch.regattazeit.tracker` (nachfragen, falls anders gewünscht).
2. Hintergrund-Ortung mit passendem Capacitor-Plugin. Plugin-Wahl kurz begründen,
   Lizenz prüfen. `Info.plist`: Texte für "Standort immer", Background Mode
   "Location updates" (deutsch und englisch).
3. Server-Anbindung wie bei der Web-App (gleiche Schnittstelle, Token aus Link oder
   Eingabe). Funkloch-Warteschlange muss im Hintergrund funktionieren.
4. `codemagic.yaml`: Build auf macOS, automatische Signierung über
   App-Store-Connect-API-Schlüssel (nur als geheime Variablen in Codemagic), Upload
   zu TestFlight. Ohne Schlüssel soll der Build trotzdem bis zum Kompilieren laufen.
5. `docs/IOS_RELEASE.md`: Schritt-für-Schritt für mich ohne Mac: Apple-Developer-Konto,
   App in App Store Connect anlegen, API-Schlüssel erzeugen, in Codemagic eintragen,
   TestFlight-Gruppe und öffentlichen Link anlegen, Review-Texte (Begründung
   Hintergrund-Ortung), Ablauf nach 90 Tagen.

## Aufgabe C – Website

1. `public/app.html` erweitern: zwei Knöpfe "iPhone (TestFlight)" und "Android (Google
   Play)", Links aus einer Konfiguration (leer = Knopf ausgeblendet), APK als
   Reserve-Link darunter.
2. Kurze Anleitung auf der Seite: Standort "Immer" erlauben, Energiesparmodus aus.
3. Keine externen Skripte, keine Cookies, kein Cookie-Banner nötig lassen.
4. Tests ergänzen/anpassen, `npm test` muss grün sein.

## Abschluss

- Alle Tests laufen lassen, Ergebnis ehrlich berichten.
- `docs/MOBILE_APPS_PLAN.md` auf den Stand bringen (erledigt / offen).
- Liste "Was ich jetzt selbst tun muss" ausgeben (Konten, Schlüssel, Store-Einträge,
  Test auf iPhone und Android, Test auf dem Wasser).
