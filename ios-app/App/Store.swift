import Foundation
import TrackerCore

/// Gespeicherte Einstellungen (UserDefaults, nur in dieser App lesbar): "Meine Events", das aktive Event und ob der Tracker laufen soll.
enum Store {
    private static var d: UserDefaults { .standard }

    static var savedEvents: [SavedEvent] {
        get {
            guard let data = d.data(forKey: "savedEvents"), let list = try? JSONDecoder().decode([SavedEvent].self, from: data) else { return [] }
            return list
        }
        set { d.set(try? JSONEncoder().encode(newValue), forKey: "savedEvents") }
    }

    /// SavedEvent.id des aktiven Events (nil = noch nichts eingerichtet).
    static var activeId: String? {
        get { d.string(forKey: "activeId") }
        set { d.set(newValue, forKey: "activeId") }
    }

    /// Der Tracker soll laufen (START gedrueckt, noch kein STOPP). Nach einem Neustart der App wird dann weiter aufgezeichnet.
    static var running: Bool {
        get { d.bool(forKey: "running") }
        set { d.set(newValue, forKey: "running") }
    }

    /// Zeitpunkt von START in ms (fuer die Stopp-Anweisung der Wettfahrtleitung).
    static var startedAt: Int64 {
        get { (d.object(forKey: "startedAt") as? NSNumber)?.int64Value ?? 0 }
        set { d.set(NSNumber(value: newValue), forKey: "startedAt") }
    }

    /// Puffer-Datei je Tracker (wie Android queue_<id>.txt), damit ein Event-Wechsel keine ungesendeten Positionen vermischt.
    static func queueFile(for link: TrackerLink) -> URL {
        let base = (try? FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true))
            ?? FileManager.default.temporaryDirectory
        return base.appendingPathComponent("queues", isDirectory: true).appendingPathComponent("queue_\(link.trackerId).txt")
    }
}

extension Int64 {
    static var nowMs: Int64 { Int64(Date().timeIntervalSince1970 * 1000) }
}
