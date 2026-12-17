# Regatta-Tracker (iPhone)

Native iPhone-App (Swift/SwiftUI), Gegenstück zur Android-App in `tracker-app/`: sendet die GPS-Position des Boots im Hintergrund an den Regatta-Server. Keine Karte in der App – die Ansicht gibt es im Browser.

## Funktionen (wie Android)
- **Verbinden:** QR-Code scannen, Link einfügen oder antippen. Tracker-Link (`…/t/<id>?token=…`) oder Anmelde-Link eines Events (`…/anmelden.html?k=…`).
- **Anmeldung zu einem Event** direkt in der App (Segelnummer, Steuermann/-frau, Klasse, Mail freiwillig/Pflicht je nach Event, Zustimmung Datenschutz).
- **Boot registrieren / ändern**, „Ohne Registrierung weiter“ für Training.
- **Meine Events:** alle angemeldeten Events bleiben gespeichert und auswählbar (Wechsel nur, wenn gestoppt). Puffer je Tracker getrennt.
- **Event wechseln** mit demselben Tracker (Anmelde-Link oder Schlüssel).
- **START/STOPP**, Hintergrund-Ortung (blaue Anzeige in der Statusleiste), Offline-Puffer (max. 20 000 Positionen) mit Nachsenden alle 4 s.
- **Stopp der Wettfahrtleitung** wird befolgt (auch ohne GPS-Fix: Nachfrage beim Server jede Minute), mit Mitteilung.

Grenze von iOS: Wischt man die App in der App-Übersicht weg, beendet iOS die Ortung. Beim nächsten Öffnen läuft sie weiter, wenn vorher nicht STOPP gedrückt wurde.

## Aufbau
- `TrackerCore/` – reine Swift-Logik ohne iOS (Links, Fix, Puffer, Uploader, Registrierung, Meine Events, Auswertung der Server-Antworten). Gleiches Protokoll wie `tracker-app/core`. Test: `swift test --package-path TrackerCore` (läuft auch unter Linux).
- `App/` – iPhone-Teil: `TrackingManager` (CoreLocation, Senden), `AppModel` (Abläufe), `Http`, `Store`, Ansichten, QR-Scanner.
- `project.yml` – XcodeGen-Beschreibung; das `.xcodeproj` wird erzeugt (`brew install xcodegen && xcodegen generate`).

## Bauen ohne Mac (GitHub Actions)
Workflow `.github/workflows/ios-app.yml` (Runner macOS 15 Intel, Xcode 26):
- **Automatisch** bei jedem Push mit Änderungen in `ios-app/`: Kern-Tests, Build für Simulator und Gerät (unsigniert).
- **TestFlight von Hand:** GitHub › Actions › „iPhone-App“ › „Run workflow“ › Haken „TestFlight“. Baut ein signiertes Archiv und lädt es hoch. Die Build-Nummer ist die Laufnummer des Workflows. Geht erst, wenn der Workflow im Haupt-Branch liegt.

## Einmalig einrichten (nur der Kontoinhaber, nie Schlüssel in den Chat)
1. **Apple Developer Program** beitreten (developer.apple.com/programs, 99 USD/Jahr, Apple-ID mit Zwei-Faktor). Freischaltung dauert Stunden bis 2 Tage.
2. **Team-ID** notieren: developer.apple.com › Account › Membership details (10 Zeichen, kein Geheimnis).
3. **App-ID registrieren:** Certificates, Identifiers & Profiles › Identifiers › „+“ › App IDs › App › Bundle ID *explicit* `ch.regattazeit.tracker`, Beschreibung „Regatta-Tracker“. Capability **Associated Domains** anhaken.
4. **App in App Store Connect anlegen:** appstoreconnect.apple.com › Apps › „+“ › Neue App › iOS, Name (z. B. „Regatta-Tracker“ – falls vergeben, „Regattazeit Tracker“), Sprache Deutsch, Bundle-ID aus Schritt 3, SKU z. B. `regattatracker`.
5. **API-Schlüssel erzeugen:** App Store Connect › Benutzer und Zugriff › Integrationen › App Store Connect API › Team-Schlüssel › „+“, Name „GitHub“, Zugriff **Admin** (nötig, damit Apple das Verteilungszertifikat selbst anlegen darf). Die `.p8`-Datei herunterladen (geht nur einmal!), Key ID und Issuer ID notieren.
6. **GitHub-Secrets anlegen:** Repository › Settings › Secrets and variables › Actions › „New repository secret“:
   - `ASC_KEY_ID` – Key ID
   - `ASC_ISSUER_ID` – Issuer ID
   - `ASC_KEY_P8` – gesamter Inhalt der `.p8`-Datei (inkl. `-----BEGIN PRIVATE KEY-----`)
   - `APPLE_TEAM_ID` – Team-ID
7. **Workflow mit Haken „TestFlight“ starten.** Nach 5–30 Minuten erscheint der Build in App Store Connect › TestFlight. Beim ersten Mal: Exportkonformität ist in der App schon beantwortet (keine eigene Verschlüsselung).
8. **TestFlight:** Interne Gruppe anlegen, sich selbst hinzufügen, auf dem iPhone die App „TestFlight“ installieren. Für Segler ohne Konto: externe Gruppe mit öffentlichem Link (braucht einmal die Beta-Prüfung durch Apple, 1–2 Tage). Builds laufen nach 90 Tagen ab.
9. **Universal Links (Link antippen öffnet die App):** auf dem VPS in der `.env` `APPLE_TEAM_ID=<Team-ID>` setzen und in der dortigen `docker-compose.yml` unter `environment` die Zeile `APPLE_TEAM_ID: ${APPLE_TEAM_ID:-}` ergänzen, dann neu starten. Prüfen: `https://regattazeit.ch/.well-known/apple-app-site-association` zeigt die App-ID. Ohne diesen Schritt funktionieren Scannen und Einfügen trotzdem.

Für die Beta-Prüfung (Begründung Hintergrund-Ortung): „Die App sendet während einer Segelregatta die GPS-Position des Boots an den Server der Regatta (Live-Karte, Zeitmessung). Nur nach START durch den Nutzer bis STOPP, sichtbar durch die Statusanzeige. Test: QR-Code/Tracker-Link der Demo-Regatta …“ – dafür einen Test-Tracker-Link anlegen und im Feld „Hinweise zur Prüfung“ angeben.

**Stand:** Der Kern (`TrackerCore`) ist mit 13 Tests geprüft (Linux, Swift 6.0). Die App selbst wird nur im GitHub-Workflow kompiliert; auf einem iPhone und auf dem Wasser ist sie noch nicht getestet.
