import Foundation

/// Antwort des Servers: Statuscode und Text (JSON).
public struct PostReply: Sendable {
    public let code: Int
    public let body: String
    public init(code: Int, body: String = "") {
        self.code = code
        self.body = body
    }
}

/// Fehlende Verbindung (Funkloch, Zeitueberschreitung).
public struct OfflineError: Error {
    public init() {}
}

/// Schickt JSON per POST mit dem Tracker-Token. Ohne Verbindung wirft es (beliebiger Fehler = offline).
public protocol Poster: Sendable {
    func post(url: String, token: String, json: String) async throws -> PostReply
}

/// Stopp-Anweisung der Wettfahrtleitung aus der Antwort auf eine Positionsmeldung: { "stopAt": <ms>, "stopReason": "..." }.
/// Der Tracker stoppt, wenn er VOR stopAt gestartet wurde.
public struct StopOrder: Equatable, Sendable {
    public let stopAt: Int64
    public let reason: String

    public init(stopAt: Int64, reason: String) {
        self.stopAt = stopAt
        self.reason = reason
    }

    public func shouldStop(startedAt: Int64) -> Bool { startedAt >= 1 && startedAt < stopAt }

    public static func parse(_ body: String?) -> StopOrder? {
        guard let obj = jsonObject(body), let at = int64(obj["stopAt"]) else { return nil }
        let reason = (obj["stopReason"] as? String) ?? "Die Wettfahrtleitung hat die Tracker gestoppt."
        return StopOrder(stopAt: at, reason: reason)
    }
}

/// Ergebnis eines Sendeversuchs.
public enum FlushResult: Equatable, Sendable {
    /// Nichts zu senden.
    case empty
    /// n Positionen angenommen und entfernt.
    case sent(Int)
    /// Keine Verbindung oder Serverfehler: alles bleibt im Puffer.
    case retry(String)
    /// Token (401) oder Tracker (404) abgelehnt: der Link ist ungueltig.
    case rejected(String)
}

/// Sendet den Puffer in Stuecken (Server nimmt bis 1000 pro Aufruf). Ein Stueck faellt erst nach Bestaetigung des Servers weg.
/// Andere 4xx als 401/404/429 (Inhalt abgelehnt) werden verworfen, damit der Puffer nicht ewig haengt. Gleiche Regeln wie Uploader.kt.
/// Nur aus EINER Aufgabe nacheinander aufrufen (die App sendet seriell).
public final class Uploader: @unchecked Sendable {
    private let queue: PositionQueue
    private let poster: Poster
    private let link: TrackerLink
    private let batchSize: Int

    /// Letzte Stopp-Anweisung (nil = keine), bei jeder angenommenen Meldung neu gesetzt.
    public private(set) var stopOrder: StopOrder?

    public init(queue: PositionQueue, poster: Poster, link: TrackerLink, batchSize: Int = 500) {
        self.queue = queue
        self.poster = poster
        self.link = link
        self.batchSize = batchSize
    }

    /// Ohne Positionen beim Server melden, nur um eine Stopp-Anweisung zu erfahren. true = Server hat geantwortet.
    @discardableResult
    public func checkIn() async -> Bool {
        guard let reply = try? await poster.post(url: link.positionsUrl, token: link.token, json: Fix.batchJson([])) else { return false }
        guard (200...299).contains(reply.code) else { return false }
        stopOrder = StopOrder.parse(reply.body)
        return true
    }

    /// Ein Stueck senden.
    public func flushOnce() async -> FlushResult {
        let batch = queue.peek(batchSize)
        if batch.isEmpty { return .empty }
        let reply: PostReply
        do {
            reply = try await poster.post(url: link.positionsUrl, token: link.token, json: Fix.batchJson(batch))
        } catch {
            return .retry("keine Verbindung")
        }
        let code = reply.code
        switch code {
        case 200...299:
            queue.drop(batch.count)
            stopOrder = StopOrder.parse(reply.body)
            return .sent(batch.count)
        case 401: return .rejected("Token ungültig - bitte den Link neu einlesen")
        case 404: return .rejected("Tracker unbekannt - bitte den Link neu einlesen")
        case 429, 500...: return .retry("Server antwortet mit \(code)")
        case 400...499:
            queue.drop(batch.count)
            return .retry("Stück vom Server abgelehnt (\(code)), verworfen")
        default: return .retry("unerwartete Antwort \(code)")
        }
    }

    /// Senden, bis der Puffer leer ist oder ein Fehler auftritt. Gesamtzahl gesendet und letztes Ergebnis.
    public func flushAll(maxBatches: Int = 40) async -> (Int, FlushResult) {
        var total = 0
        var last = FlushResult.empty
        for _ in 0..<maxBatches {
            last = await flushOnce()
            guard case let .sent(n) = last else { return (total, last) }
            total += n
        }
        return (total, last)
    }
}

// MARK: - JSON-Hilfen

func jsonObject(_ body: String?) -> [String: Any]? {
    guard let body = body, let data = body.data(using: .utf8) else { return nil }
    return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
}

func int64(_ v: Any?) -> Int64? {
    switch v {
    case let n as Int: return Int64(n)
    case let n as Int64: return n
    case let d as Double: return d.isFinite ? Int64(d) : nil
    case let n as NSNumber: return n.int64Value
    case let s as String: return Int64(s)
    default: return nil
    }
}

func double(_ v: Any?) -> Double? {
    switch v {
    case is NSNull, nil: return nil
    case let d as Double: return d
    case let n as Int: return Double(n)
    case let n as Int64: return Double(n)
    case let n as NSNumber: return n.doubleValue
    default: return nil
    }
}

func bool(_ v: Any?) -> Bool {
    if let b = v as? Bool { return b }
    return (v as? NSNumber)?.boolValue ?? false
}
