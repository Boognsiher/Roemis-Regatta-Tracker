import Foundation

/// Erste Fundstelle eines regulaeren Ausdrucks; Gruppen als Strings (nicht gefundene Gruppe = "").
func firstMatch(_ pattern: String, in text: String, caseInsensitive: Bool = true) -> [String]? {
    guard let re = try? NSRegularExpression(pattern: pattern, options: caseInsensitive ? [.caseInsensitive] : []) else { return nil }
    let ns = text as NSString
    guard let m = re.firstMatch(in: text, options: [], range: NSRange(location: 0, length: ns.length)) else { return nil }
    return (0..<m.numberOfRanges).map { i in
        let r = m.range(at: i)
        return r.location == NSNotFound ? "" : ns.substring(with: r)
    }
}

/// Ganzer Text passt auf den Ausdruck.
func fullMatch(_ pattern: String, _ text: String) -> Bool {
    firstMatch("^(?:\(pattern))$", in: text, caseInsensitive: false) != nil
}

/// Wert eines Parameters aus einem Query-String (URL-dekodiert wie java.net.URLDecoder: "+" = Leerzeichen), sonst nil.
func queryParam(_ query: String, _ name: String) -> String? {
    for part in query.split(separator: "&", omittingEmptySubsequences: false) {
        guard let eq = part.firstIndex(of: "="), eq != part.startIndex else { continue }
        if part[part.startIndex..<eq] == Substring(name) {
            let raw = String(part[part.index(after: eq)...]).replacingOccurrences(of: "+", with: " ")
            return raw.removingPercentEncoding
        }
    }
    return nil
}

/// Zugangsdaten aus dem Tracker-Link der Wettfahrtleitung (QR-Code oder Link): `https://regattazeit.ch/t/<id>?token=<token>`.
/// Gleiche Regeln wie tracker-app/core TrackerLink.kt.
public struct TrackerLink: Codable, Hashable, Sendable {
    public let serverUrl: String
    public let trackerId: String
    public let token: String

    public init(serverUrl: String, trackerId: String, token: String) {
        self.serverUrl = serverUrl
        self.trackerId = trackerId
        self.token = token
    }

    /// Liest einen Link (auch mitten in eingefuegtem Text). nil, wenn er unvollstaendig ist. http ist fuer Tests im lokalen Netz erlaubt.
    public static func parse(_ text: String?) -> TrackerLink? {
        let t = (text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard let g = firstMatch(#"(https?)://([^/\s?#]+)/t/([^/\s?#]+)(?:/)?(?:\?([^#\s]*))?"#, in: t) else { return nil }
        let id = g[3]
        guard fullMatch("[A-Za-z0-9_-]{1,64}", id) else { return nil }
        guard let token = queryParam(g[4], "token"), !token.trimmingCharacters(in: .whitespaces).isEmpty else { return nil }
        return TrackerLink(serverUrl: "\(g[1].lowercased())://\(g[2])", trackerId: id, token: token)
    }

    /// POST /api/trackers/:id/positions (Authorization: Bearer <token>)
    public var positionsUrl: String { "\(serverUrl)/api/trackers/\(trackerId)/positions" }
    /// Tracker-Daten (Name usw.)
    public var infoUrl: String { "\(serverUrl)/api/trackers/\(trackerId)" }
    /// Klassen und Registrierungen der Regatta (GET)
    public var regattaUrl: String { "\(serverUrl)/api/regatta" }
    /// Boots-Registrierung (PUT)
    public var registrationUrl: String { "\(serverUrl)/api/trackers/\(trackerId)/registration" }
    /// Event wechseln (POST {"link": ...})
    public var switchEventUrl: String { "\(serverUrl)/api/trackers/\(trackerId)/switch-event" }
    /// Live-Karte im Browser
    public var mapUrl: String { "\(serverUrl)/index.html" }

    /// Gleicher Tracker (Server und ID), unabhaengig vom Token.
    public func sameTracker(_ other: TrackerLink) -> Bool {
        trackerId == other.trackerId && serverUrl.caseInsensitiveCompare(other.serverUrl) == .orderedSame
    }
}

/// Anmelde-Link eines Events (QR-Code am Steg): `https://regattazeit.ch/anmelden.html?k=<Schluessel>`.
public struct EventLink: Codable, Hashable, Sendable {
    public let serverUrl: String
    public let key: String

    public init(serverUrl: String, key: String) {
        self.serverUrl = serverUrl
        self.key = key
    }

    static let keyPattern = "[A-Za-z0-9]{6,64}"

    /// Liest einen Anmelde-Link (auch mitten in eingefuegtem Text). nil, wenn es keiner ist.
    public static func parse(_ text: String?) -> EventLink? {
        let t = (text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard let g = firstMatch(#"(https?)://([^/\s?#]+)/anmelden(?:\.html)?/?\?([^#\s]*)"#, in: t) else { return nil }
        guard let key = queryParam(g[3], "k"), fullMatch(keyPattern, key) else { return nil }
        return EventLink(serverUrl: "\(g[1].lowercased())://\(g[2])", key: key)
    }

    /// Schluessel aus einem Anmelde-Link ODER ein nackter Schluessel (von der Wettfahrtleitung durchgesagt). Fuer den Event-Wechsel.
    public static func parseKey(_ text: String?) -> String? {
        if let ev = parse(text) { return ev.key }
        let t = (text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return fullMatch(keyPattern, t) ? t : nil
    }

    /// GET (Event, Klassen) und POST (Anmeldung)
    public var signupUrl: String { "\(serverUrl)/api/signup/\(key)" }
    public var privacyUrl: String { "\(serverUrl)/impressum.html#datenschutz" }
    public var pageUrl: String { "\(serverUrl)/anmelden.html?k=\(key)" }
}

/// Grobe Pruefung der Mail-Adresse (der Server prueft genauer).
public func looksLikeEmail(_ s: String) -> Bool {
    fullMatch(#"[^\s@]+@[^\s@]+\.[A-Za-z]{2,}"#, s.trimmingCharacters(in: .whitespacesAndNewlines))
}

/// JSON-String mit Escaping (wie jsonString im Kotlin-Kern).
public func jsonString(_ s: String) -> String {
    var out = "\""
    for u in s.unicodeScalars {
        switch u {
        case "\"": out += "\\\""
        case "\\": out += "\\\\"
        case "\n": out += "\\n"
        case "\r": out += "\\r"
        case "\t": out += "\\t"
        default:
            if u.value < 0x20 { out += String(format: "\\u%04x", u.value) } else { out.unicodeScalars.append(u) }
        }
    }
    return out + "\""
}
