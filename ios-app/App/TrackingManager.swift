import CoreLocation
import Foundation
import TrackerCore
import UIKit
import UserNotifications

/// Misst die Position (GPS, so oft das iPhone liefert, meist 1x pro Sekunde), legt sie in den dauerhaften Puffer und sendet alle ~4 s.
/// Laeuft im Hintergrund und bei gesperrtem Bildschirm weiter (Hintergrundmodus "location", blaue Anzeige in der Statusleiste).
/// Gegenstueck zu TrackingService.kt. Grenze von iOS: Wischt man die App in der App-Uebersicht weg, beendet iOS die Ortung.
@MainActor
final class TrackingManager: NSObject, ObservableObject {
    @Published private(set) var running = false
    @Published private(set) var lastFixLocal: Date?
    @Published private(set) var accuracyM: Double?
    @Published private(set) var queueSize = 0
    @Published private(set) var sentTotal = 0
    @Published private(set) var lastSentLocal: Date?
    @Published var message = ""
    @Published private(set) var authStatus: CLAuthorizationStatus = .notDetermined

    /// Ungenauere Positionen (Funkzelle/WLAN statt GPS) werden verworfen.
    nonisolated static let maxAccuracyM = 100.0
    static let sendEvery: TimeInterval = 4
    /// Ohne Positionen so oft beim Server nach einem Stopp der Wettfahrtleitung fragen.
    static let checkInEvery: TimeInterval = 60

    private let lm = CLLocationManager()
    private var queue: PositionQueue?
    private var uploader: Uploader?
    private var sendTimer: Timer?
    private var sending = false
    private var stopping = false
    private var lastTs: Int64 = 0
    private var lastCheckIn = Date.distantPast
    private var backgroundSession: AnyObject?   // CLBackgroundActivitySession ab iOS 17
    private var pendingLink: TrackerLink?
    private var pendingResumed = false

    override init() {
        super.init()
        lm.delegate = self
        lm.desiredAccuracy = kCLLocationAccuracyBestForNavigation
        lm.distanceFilter = kCLDistanceFilterNone
        lm.activityType = .otherNavigation
        lm.pausesLocationUpdatesAutomatically = false
        authStatus = lm.authorizationStatus
        UIDevice.current.isBatteryMonitoringEnabled = true
    }

    /// Puffergroesse eines Trackers anzeigen, ohne zu starten.
    func showQueue(for link: TrackerLink?) {
        guard !running else { return }
        queueSize = link.map { PositionQueue(file: Store.queueFile(for: $0)).count } ?? 0
    }

    // MARK: - Start / Stopp

    /// resumed = Neustart der App waehrend der Tracker laufen sollte (Startzeit bleibt).
    func start(link: TrackerLink, resumed: Bool = false) {
        guard !running else { return }
        switch lm.authorizationStatus {
        case .notDetermined:
            pendingLink = link
            pendingResumed = resumed
            lm.requestWhenInUseAuthorization()
            return
        case .denied, .restricted:
            message = "Standort ist für diese App nicht erlaubt – bitte in Einstellungen › Regatta-Tracker › Standort „Beim Verwenden der App“ oder „Immer“ wählen."
            Store.running = false
            return
        default:
            break
        }
        let q = PositionQueue(file: Store.queueFile(for: link))
        queue = q
        queueSize = q.count
        uploader = Uploader(queue: q, poster: HttpPoster(), link: link)
        stopping = false
        lastTs = 0
        lastCheckIn = .distantPast
        message = ""
        if !resumed || Store.startedAt == 0 { Store.startedAt = .nowMs }
        Store.running = true
        running = true

        lm.allowsBackgroundLocationUpdates = true
        lm.showsBackgroundLocationIndicator = true
        lm.startUpdatingLocation()
        if #available(iOS 17.0, *) { backgroundSession = CLBackgroundActivitySession() }

        sendTimer?.invalidate()
        sendTimer = Timer.scheduledTimer(withTimeInterval: Self.sendEvery, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.sendNow() }
        }
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in }
    }

    /// STOPP (Knopf, Stopp der Wettfahrtleitung oder ungueltiger Link). note = bleibende Meldung in der App.
    func stop(note: String? = nil) {
        guard running else { return }
        stopping = true
        running = false
        Store.running = false
        lm.stopUpdatingLocation()
        lm.allowsBackgroundLocationUpdates = false
        if #available(iOS 17.0, *) { (backgroundSession as? CLBackgroundActivitySession)?.invalidate() }
        backgroundSession = nil
        sendTimer?.invalidate()
        sendTimer = nil
        if let n = note { message = n }
        // Letzter Sendeversuch, damit moeglichst nichts im Puffer liegen bleibt
        guard let up = uploader, let q = queue else { return }
        Task { @MainActor in
            let bg = UIApplication.shared.beginBackgroundTask(withName: "letztes-senden", expirationHandler: nil)
            let (n, result) = await up.flushAll()
            self.queueSize = q.count
            if n > 0 {
                self.sentTotal += n
                self.lastSentLocal = Date()
            }
            if note == nil {
                if case let .retry(reason) = result {
                    self.message = "Senden nicht möglich: \(reason). Die Positionen werden beim nächsten Start gesendet."
                } else if case let .rejected(reason) = result {
                    self.message = reason
                } else {
                    self.message = ""
                }
            }
            if bg != .invalid { UIApplication.shared.endBackgroundTask(bg) }
        }
    }

    // MARK: - Senden

    private func sendNow() {
        guard running, !sending, let up = uploader, let q = queue else { return }
        sending = true
        Task { @MainActor in
            defer { self.sending = false }
            let bg = UIApplication.shared.beginBackgroundTask(withName: "senden", expirationHandler: nil)
            defer { if bg != .invalid { UIApplication.shared.endBackgroundTask(bg) } }
            let (n, result) = await up.flushAll()
            self.queueSize = q.count
            if n > 0 {
                self.sentTotal += n
                self.lastSentLocal = Date()
            }
            guard self.running, !self.stopping else { return }
            switch result {
            case let .retry(reason):
                self.message = "Senden nicht möglich: \(reason). Die Positionen werden gespeichert und später gesendet."
            case let .rejected(reason):
                // Link ungueltig: Weitermessen hat keinen Sinn (der Puffer bleibt, bis ein gueltiger Link eingelesen ist)
                self.stop(note: reason)
                return
            default:
                self.message = ""
            }
            if result == .empty, Date().timeIntervalSince(self.lastCheckIn) >= Self.checkInEvery {
                self.lastCheckIn = Date()
                await up.checkIn()
            }
            if let order = up.stopOrder, order.shouldStop(startedAt: Store.startedAt) {
                self.notifyStopped(order.reason)
                self.stop(note: "\(order.reason) Der Tracker wurde beendet.")
            }
        }
    }

    private func notifyStopped(_ reason: String) {
        let c = UNMutableNotificationContent()
        c.title = "Regatta-Tracker gestoppt"
        c.body = "\(reason) Zum erneuten Senden die App öffnen und START drücken."
        c.sound = .default
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "stopp", content: c, trigger: nil))
    }

    // MARK: - Positionen

    fileprivate func handle(_ fixes: [Fix]) {
        guard running, let q = queue else { return }
        let level = UIDevice.current.batteryLevel
        let battery: Double? = level >= 0 ? Double(level) : nil
        for f in fixes where f.ts > lastTs {
            lastTs = f.ts
            let fix = Fix(ts: f.ts, lat: f.lat, lon: f.lon, accuracy: f.accuracy, speed: f.speed, heading: f.heading, battery: battery)
            if q.add(fix) {
                lastFixLocal = Date()
                accuracyM = f.accuracy
            }
        }
        queueSize = q.count
    }

    fileprivate func authChanged(_ status: CLAuthorizationStatus) {
        authStatus = status
        guard let link = pendingLink, status != .notDetermined else { return }
        pendingLink = nil
        start(link: link, resumed: pendingResumed)
    }

    fileprivate func failed(_ error: Error) {
        if (error as? CLError)?.code == .denied {
            message = "Standort ist für diese App nicht erlaubt – bitte in den Einstellungen erlauben."
            stop(note: message)
        }
    }
}

extension TrackingManager: CLLocationManagerDelegate {
    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        let fixes: [Fix] = locations.compactMap { loc in
            let acc = loc.horizontalAccuracy
            guard acc >= 0, acc <= TrackingManager.maxAccuracyM else { return nil }
            let speed: Double? = loc.speed >= 0 ? loc.speed : nil
            let heading: Double? = (loc.course >= 0 && (speed ?? 0) > 0.5) ? loc.course : nil
            let fix = Fix(ts: Int64(loc.timestamp.timeIntervalSince1970 * 1000), lat: loc.coordinate.latitude, lon: loc.coordinate.longitude,
                          accuracy: acc, speed: speed, heading: heading)
            return fix.isValid ? fix : nil
        }
        guard !fixes.isEmpty else { return }
        Task { @MainActor in self.handle(fixes) }
    }

    nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        let status = manager.authorizationStatus
        Task { @MainActor in self.authChanged(status) }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        Task { @MainActor in self.failed(error) }
    }
}
