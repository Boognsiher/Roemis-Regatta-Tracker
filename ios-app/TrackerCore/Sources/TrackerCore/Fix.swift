import Foundation

/// Eine gemessene Position. ts = Zeit der Messung in ms seit 1970, speed m/s, heading Grad, battery 0..1, accuracy Meter. Unbekannt = nil.
/// Gleiches Zeilen- und JSON-Format wie tracker-app/core Fix.kt.
public struct Fix: Equatable, Sendable {
    public let ts: Int64
    public let lat: Double
    public let lon: Double
    public let accuracy: Double?
    public let speed: Double?
    public let heading: Double?
    public let battery: Double?

    /// Frueher als 2020 ist keine echte Zeit (Uhr noch nicht gesetzt).
    public static let minTs: Int64 = 1_577_836_800_000

    public init(ts: Int64, lat: Double, lon: Double, accuracy: Double? = nil, speed: Double? = nil, heading: Double? = nil, battery: Double? = nil) {
        self.ts = ts
        self.lat = lat
        self.lon = lon
        self.accuracy = accuracy
        self.speed = speed
        self.heading = heading
        self.battery = battery
    }

    /// Gueltig fuer den Server: endliche Koordinaten im Bereich, nicht (0,0), Zeit nach 2020.
    public var isValid: Bool {
        lat.isFinite && lon.isFinite && abs(lat) <= 90 && abs(lon) <= 180 &&
            !(abs(lat) < 1e-6 && abs(lon) < 1e-6) && ts >= Fix.minTs
    }

    static func fmt(_ v: Double, _ digits: Int) -> String { String(format: "%.\(digits)f", v) }
    static func opt(_ v: Double?, _ digits: Int) -> String { guard let v = v, v.isFinite else { return "" }; return fmt(v, digits) }

    /// Zeile fuer die Puffer-Datei: ts,lat,lon,accuracy,speed,heading,battery (leer = unbekannt).
    public func toLine() -> String {
        [String(ts), Fix.fmt(lat, 7), Fix.fmt(lon, 7), Fix.opt(accuracy, 1), Fix.opt(speed, 2), Fix.opt(heading, 1), Fix.opt(battery, 3)]
            .joined(separator: ",")
    }

    /// Eintrag fuer den Sendeauftrag (unbekannte Felder weggelassen).
    public func toJson() -> String {
        var s = "{\"lat\":\(Fix.fmt(lat, 7)),\"lon\":\(Fix.fmt(lon, 7)),\"ts\":\(ts)"
        if let v = accuracy, v.isFinite { s += ",\"accuracy\":\(Fix.fmt(v, 1))" }
        if let v = speed, v.isFinite { s += ",\"speed\":\(Fix.fmt(v, 2))" }
        if let v = heading, v.isFinite { s += ",\"heading\":\(Fix.fmt(v, 1))" }
        if let v = battery, v.isFinite { s += ",\"battery\":\(Fix.fmt(v, 3))" }
        return s + "}"
    }

    /// Gegenstueck zu toLine; nil bei einer defekten Zeile.
    public static func fromLine(_ line: String) -> Fix? {
        let p = line.trimmingCharacters(in: .whitespacesAndNewlines).split(separator: ",", omittingEmptySubsequences: false).map(String.init)
        guard p.count == 7, let ts = Int64(p[0]), let lat = Double(p[1]), let lon = Double(p[2]) else { return nil }
        let fix = Fix(ts: ts, lat: lat, lon: lon, accuracy: Double(p[3]), speed: Double(p[4]), heading: Double(p[5]), battery: Double(p[6]))
        return fix.isValid ? fix : nil
    }

    /// Sendeauftrag fuer POST /api/trackers/:id/positions.
    public static func batchJson(_ fixes: [Fix]) -> String {
        "{\"positions\":[" + fixes.map { $0.toJson() }.joined(separator: ",") + "]}"
    }
}

/// Warteschlange der noch nicht gesendeten Positionen in einer Datei (eine Zeile pro Position). Ueberlebt Funkloch, Neustart und Absturz;
/// Eintraege fallen erst nach erfolgreichem Senden weg. Zu gross (lange kein Netz): die AELTESTEN fallen weg. Thread-sicher.
public final class PositionQueue: @unchecked Sendable {
    /// 20000 Positionen = rund 5,5 Stunden bei 1 Position pro Sekunde.
    public static let defaultMax = 20_000

    private let file: URL
    private let maxEntries: Int
    private var entries: [Fix] = []
    private let lock = NSLock()

    public init(file: URL, maxEntries: Int = PositionQueue.defaultMax) {
        self.file = file
        self.maxEntries = maxEntries
        load()
    }

    private func load() {
        lock.lock(); defer { lock.unlock() }
        entries = []
        guard let text = try? String(contentsOf: file, encoding: .utf8) else { return }
        for l in text.split(separator: "\n") { if let f = Fix.fromLine(String(l)) { entries.append(f) } }
        if entries.count > maxEntries {
            entries = Array(entries.suffix(maxEntries))
            rewrite()
        }
    }

    public var count: Int { lock.lock(); defer { lock.unlock() }; return entries.count }

    /// Haengt eine Position an. Ungueltige werden verworfen (false).
    @discardableResult
    public func add(_ fix: Fix) -> Bool {
        guard fix.isValid else { return false }
        lock.lock(); defer { lock.unlock() }
        entries.append(fix)
        if entries.count > maxEntries {
            entries = Array(entries.suffix(maxEntries))
            rewrite()
        } else {
            append(fix.toLine() + "\n")
        }
        return true
    }

    /// Die aeltesten bis zu n Eintraege, ohne sie zu entfernen.
    public func peek(_ n: Int) -> [Fix] {
        lock.lock(); defer { lock.unlock() }
        return Array(entries.prefix(max(0, n)))
    }

    /// Entfernt die aeltesten n Eintraege (nach erfolgreichem Senden).
    public func drop(_ n: Int) {
        guard n > 0 else { return }
        lock.lock(); defer { lock.unlock() }
        entries.removeFirst(min(n, entries.count))
        rewrite()
    }

    public func clear() {
        lock.lock(); defer { lock.unlock() }
        entries = []
        try? FileManager.default.removeItem(at: file)
    }

    private func ensureDir() {
        try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
    }

    private func append(_ s: String) {
        ensureDir()
        let data = Data(s.utf8)
        if let h = try? FileHandle(forWritingTo: file) {
            defer { try? h.close() }
            h.seekToEndOfFile()
            h.write(data)
        } else {
            try? data.write(to: file, options: .atomic)
        }
    }

    private func rewrite() {
        ensureDir()
        let text = entries.map { $0.toLine() }.joined(separator: "\n") + (entries.isEmpty ? "" : "\n")
        try? Data(text.utf8).write(to: file, options: .atomic)
    }
}
