import Foundation

/// Yardstick-Klasse vom Server. yardstick = DSV-Zahl oder nil (keine erfundene 100).
public struct BoatClass: Codable, Hashable, Identifiable, Sendable {
    public let id: String
    public let name: String
    public let yardstick: Double?

    public init(id: String, name: String, yardstick: Double?) {
        self.id = id
        self.name = name
        self.yardstick = yardstick
    }

    /// Anzeige, z. B. "Laser (YS 113)" oder nur "J/70".
    public var label: String {
        guard let ys = yardstick else { return name }
        let num = ys.truncatingRemainder(dividingBy: 1) == 0 ? String(Int64(ys)) : String(ys)
        return "\(name) (YS \(num))"
    }

    /// Hoechstens so viele Treffer in der Auswahl.
    public static let maxShown = 200

    static func norm(_ s: String) -> String {
        s.lowercased().replacingOccurrences(of: #"[\s\-/_.]+"#, with: "", options: .regularExpression)
    }

    /// Wie die Suche der Webseite: Gross/Klein, Leer-/Bindestriche egal, alle Woerter muessen vorkommen.
    public static func matches(_ name: String, _ query: String) -> Bool {
        let words = query.lowercased().split(whereSeparator: { $0.isWhitespace }).map { norm(String($0)) }.filter { !$0.isEmpty }
        let n = norm(name)
        return words.allSatisfy { n.contains($0) }
    }

    /// Treffer der Suche (hoechstens maxShown), die gewaehlte Klasse bleibt vorne dabei. Rueckgabe: angezeigt, Gesamtzahl Treffer.
    public static func filter(_ classes: [BoatClass], query: String, keepId: String?) -> ([BoatClass], Int) {
        let hits = classes.filter { matches($0.name, query) }
        var shown = Array(hits.prefix(maxShown))
        if let keep = classes.first(where: { $0.id == keepId }), !shown.contains(keep) { shown.insert(keep, at: 0) }
        return (shown, hits.count)
    }
}

/// Boots-Registrierung (Segelnummer, Steuermann/-frau, Klasse).
public struct Registration: Codable, Hashable, Sendable {
    public let sailNo: String
    public let helm: String
    public let classId: String

    public static let maxSail = 20
    public static let maxHelm = 60

    public init(sailNo: String, helm: String, classId: String) {
        self.sailNo = sailNo
        self.helm = helm
        self.classId = classId
    }

    /// Fehlermeldung fuer den Nutzer oder nil, wenn alles passt.
    public static func validate(sailNo: String, classId: String?, classes: [BoatClass]) -> String? {
        if sailNo.trimmingCharacters(in: .whitespaces).isEmpty { return "Bitte die Segelnummer eintragen" }
        if classes.isEmpty { return "Die Wettfahrtleitung hat noch keine Klassen angelegt - bitte dort melden" }
        guard let cid = classId, !cid.isEmpty, classes.contains(where: { $0.id == cid }) else { return "Bitte die Klasse wählen" }
        return nil
    }

    /// Saubere Werte wie der Server sie speichert (getrimmt, gekuerzt).
    public static func of(sailNo: String, helm: String, classId: String) -> Registration {
        Registration(sailNo: String(sailNo.trimmingCharacters(in: .whitespacesAndNewlines).prefix(maxSail)),
                     helm: String(helm.trimmingCharacters(in: .whitespacesAndNewlines).prefix(maxHelm)),
                     classId: classId)
    }

    /// Body fuer PUT /api/trackers/:id/registration.
    public func toJson() -> String {
        "{\"sailNo\":\(jsonString(sailNo)),\"helm\":\(jsonString(helm)),\"classId\":\(jsonString(classId))}"
    }

    /// Kurzanzeige, z. B. "SUI 12 · Hans Muster · Laser (YS 113)".
    public func summary(_ classes: [BoatClass]) -> String {
        let cls = classes.first(where: { $0.id == classId })?.label ?? "Klasse ?"
        return [sailNo, helm, cls].filter { !$0.isEmpty }.joined(separator: " · ")
    }
}

/// Body fuer POST /api/signup/<k>: Registrierung plus Mail (leer = ohne) und Zustimmung zur Datenschutzerklaerung.
public func signupJson(_ r: Registration, email: String, consent: Bool) -> String {
    "{\"sailNo\":\(jsonString(r.sailNo)),\"helm\":\(jsonString(r.helm)),\"classId\":\(jsonString(r.classId)),\"email\":\(jsonString(email.trimmingCharacters(in: .whitespacesAndNewlines))),\"consent\":\(consent)}"
}

/// Eine auf diesem Handy gespeicherte Anmeldung ("Meine Events"): Tracker-Link plus letzter bekannter Stand fuer die Anzeige.
/// Je Event ein eigener Tracker; alle bleiben auswaehlbar. Die Wahrheit liegt auf dem Server. Gegenstueck zu SavedEvent.kt.
public struct SavedEvent: Codable, Hashable, Identifiable, Sendable {
    public var link: TrackerLink
    public var eventKey: String?
    public var eventName: String?
    public var boatName: String?
    public var registration: Registration?
    public var regSummary: String?
    public var regSkipped: Bool
    public var lastUsed: Int64

    public var id: String { "\(link.serverUrl.lowercased())|\(link.trackerId)" }

    public init(link: TrackerLink, eventKey: String? = nil, eventName: String? = nil, boatName: String? = nil,
                registration: Registration? = nil, regSummary: String? = nil, regSkipped: Bool = false, lastUsed: Int64 = 0) {
        self.link = link
        self.eventKey = eventKey
        self.eventName = eventName
        self.boatName = boatName
        self.registration = registration
        self.regSummary = regSummary
        self.regSkipped = regSkipped
        self.lastUsed = lastUsed
    }

    /// Kurztext fuer die Auswahl: "Cup Zürichsee 2027 · SUI 12"
    public var label: String {
        let ev = (eventName?.isEmpty == false ? eventName : nil) ?? "Tracker \(link.trackerId)"
        let boat = (boatName?.isEmpty == false ? boatName : nil) ?? registration?.sailNo
        guard let b = boat, !b.isEmpty else { return ev }
        return "\(ev) · \(b)"
    }

    public static let max = 20

    /// Fuegt e ein oder ersetzt den Eintrag desselben Trackers; zuletzt benutzte zuerst, hoechstens max.
    public static func upsert(_ list: [SavedEvent], _ e: SavedEvent) -> [SavedEvent] {
        let rest = list.filter { !$0.link.sameTracker(e.link) }
        let sorted = ([e] + rest).enumerated().sorted { a, b in
            a.element.lastUsed != b.element.lastUsed ? a.element.lastUsed > b.element.lastUsed : a.offset < b.offset
        }.map { $0.element }
        return Array(sorted.prefix(max))
    }

    public static func remove(_ list: [SavedEvent], _ link: TrackerLink) -> [SavedEvent] {
        list.filter { !$0.link.sameTracker(link) }
    }

    public static func find(_ list: [SavedEvent], _ link: TrackerLink) -> SavedEvent? {
        list.first { $0.link.sameTracker(link) }
    }

    /// Eintrag zu einem Anmelde-Link (gleicher Server, gleicher Schluessel).
    public static func findByEvent(_ list: [SavedEvent], _ ev: EventLink) -> SavedEvent? {
        list.first { $0.eventKey == ev.key && $0.link.serverUrl.caseInsensitiveCompare(ev.serverUrl) == .orderedSame }
    }
}
