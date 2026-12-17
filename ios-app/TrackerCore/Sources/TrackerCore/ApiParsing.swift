import Foundation

/// Auswertung der Server-Antworten (ohne Netz, damit testbar). Gleiche Felder und Meldungen wie Net.kt der Android-App.
public enum Api {

    /// Klassen der Regatta, eigene Registrierung (nil = nicht registriert) und Name des Events (nil = keinem zugeordnet).
    public struct RegattaInfo: Sendable {
        public let classes: [BoatClass]
        public let mine: Registration?
        public let eventName: String?
    }

    /// Event fuer die Anmeldung.
    public struct EventInfo: Sendable {
        public let name: String
        public let open: Bool
        public let allowNoEmail: Bool
        public let mailReady: Bool
        public let classes: [BoatClass]
    }

    /// link = Tracker-Link (sofort verbinden) oder nil (kommt nur per Mail an email).
    public struct SignupResult: Sendable {
        public let link: String?
        public let email: String?
    }

    public struct SwitchResult: Sendable {
        public let eventName: String
        public let changed: Bool
    }

    /// Fehler mit einer Meldung fuer den Nutzer. code 0 = keine Verbindung; 401/403/404 = Link gilt nicht mehr.
    public struct ApiError: Error, LocalizedError, Sendable {
        public let message: String
        public let code: Int
        public init(_ message: String, code: Int = 0) {
            self.message = message
            self.code = code
        }
        public var errorDescription: String? { message }
        public var linkRejected: Bool { code == 401 || code == 403 || code == 404 }
    }

    public static let offline = "Server nicht erreichbar - Internet prüfen"

    /// Klassen, sortiert nach Name.
    public static func parseClasses(_ arr: Any?) -> [BoatClass] {
        guard let arr = arr as? [Any] else { return [] }
        return arr.compactMap { item -> BoatClass? in
            guard let o = item as? [String: Any], let id = o["id"] as? String, !id.isEmpty else { return nil }
            var ys = double(o["yardstick"])
            if let y = ys, y.isNaN { ys = nil }
            return BoatClass(id: id, name: (o["name"] as? String) ?? id, yardstick: ys)
        }.sorted { $0.name.lowercased() < $1.name.lowercased() }
    }

    /// GET /api/regatta
    public static func parseRegatta(_ body: String, trackerId: String) throws -> RegattaInfo {
        guard let json = jsonObject(body) else { throw ApiError("Unerwartete Antwort vom Server") }
        let classes = parseClasses(json["classes"])
        let boat = (json["boats"] as? [String: Any])?[trackerId] as? [String: Any]
        let mine = boat.map { Registration(sailNo: ($0["sailNo"] as? String) ?? "", helm: ($0["helm"] as? String) ?? "", classId: ($0["classId"] as? String) ?? "") }
        var eventName: String?
        if let eid = boat?["eventId"] as? String, !eid.isEmpty, let events = json["events"] as? [[String: Any]] {
            eventName = events.first { ($0["id"] as? String) == eid }?["name"] as? String
        }
        return RegattaInfo(classes: classes, mine: mine, eventName: eventName)
    }

    /// GET /api/signup/<k>
    public static func parseEvent(_ body: String) throws -> EventInfo {
        guard let json = jsonObject(body), let e = json["event"] as? [String: Any] else { throw ApiError("Unerwartete Antwort vom Server") }
        return EventInfo(name: (e["name"] as? String) ?? "", open: bool(e["signupOpen"]), allowNoEmail: bool(e["allowNoEmail"]),
                         mailReady: bool(json["mailReady"]), classes: parseClasses(json["classes"]))
    }

    /// POST /api/signup/<k>
    public static func parseSignup(_ body: String) -> SignupResult {
        let json = jsonObject(body) ?? [:]
        let link = (json["link"] as? String).flatMap { $0.isEmpty ? nil : $0 }
        let email = (json["email"] as? String).flatMap { $0.isEmpty ? nil : $0 }
        return SignupResult(link: link, email: email)
    }

    /// POST /api/trackers/:id/switch-event
    public static func parseSwitch(_ body: String) throws -> SwitchResult {
        guard let json = jsonObject(body), let ev = json["event"] as? [String: Any] else { throw ApiError("Unerwartete Antwort vom Server") }
        return SwitchResult(eventName: (ev["name"] as? String) ?? "", changed: bool(json["changed"]))
    }

    /// GET /api/trackers/:id -> Bootsname
    public static func parseBoatName(_ body: String) -> String? {
        guard let n = jsonObject(body)?["name"] as? String, !n.isEmpty else { return nil }
        return n
    }

    static func serverError(_ body: String) -> String? {
        guard let e = jsonObject(body)?["error"] as? String, !e.isEmpty else { return nil }
        return e
    }

    /// Fehlertext fuer Tracker-Aufrufe (Regatta laden, Registrierung speichern).
    public static func errorText(_ code: Int, _ body: String) -> String {
        switch code {
        case 401, 403: return "Der Link ist ungültig (Zugang abgelehnt) - bitte den Link der Wettfahrtleitung neu einlesen"
        case 404: return "Dieser Tracker existiert auf dem Server nicht mehr - bitte bei der Wettfahrtleitung melden"
        default: return serverError(body) ?? "Fehler vom Server (\(code))"
        }
    }

    /// Fehlertext fuer die Anmeldung zu einem Event.
    public static func errorTextSignup(_ code: Int, _ body: String) -> String {
        switch code {
        case 401: return "Dieser Anmelde-Link gilt nicht (mehr) - bitte den aktuellen QR-Code der Wettfahrtleitung scannen"
        case 429: return serverError(body) ?? "Zu viele Versuche - bitte später nochmal"
        default: return serverError(body) ?? "Fehler vom Server (\(code))"
        }
    }

    /// Fehlertext fuer den Event-Wechsel.
    public static func errorTextSwitch(_ code: Int, _ body: String) -> String {
        switch code {
        case 400: return "Bitte zuerst das Boot registrieren (Segelnummer und Klasse speichern)"
        case 401: return "Der Link ist ungültig (Zugang abgelehnt) - bitte den Link der Wettfahrtleitung neu einlesen"
        case 403: return "Die Anmeldung für dieses Event ist geschlossen"
        case 404: return "Dieser Anmelde-Link oder Schlüssel ist unbekannt - bitte den aktuellen QR-Code der Wettfahrtleitung scannen"
        default: return serverError(body) ?? "Fehler vom Server (\(code))"
        }
    }

    /// Body fuer den Event-Wechsel.
    public static func switchJson(_ eventKey: String) -> String { "{\"link\":\(jsonString(eventKey))}" }
}
