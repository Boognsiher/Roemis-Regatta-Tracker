import Foundation
import TrackerCore

/// Sendet Positionen (fuer den Uploader im Kern).
struct HttpPoster: Poster {
    func post(url: String, token: String, json: String) async throws -> PostReply {
        let (code, body) = try await Http.send(url, method: "POST", token: token, json: json, timeout: 15)
        return PostReply(code: code, body: body)
    }
}

/// HTTP-Zugriffe auf den Regatta-Server, gleiche Aufrufe wie Net.kt der Android-App. Meldungen sind fuer den Nutzer lesbar.
enum Http {
    static let session: URLSession = {
        let c = URLSessionConfiguration.default
        c.timeoutIntervalForRequest = 15
        c.timeoutIntervalForResource = 40
        c.waitsForConnectivity = false
        c.requestCachePolicy = .reloadIgnoringLocalCacheData
        return URLSession(configuration: c)
    }()

    /// Roher Aufruf: Statuscode und Text (hoechstens 64 kB). Wirft bei fehlender Verbindung.
    static func send(_ url: String, method: String, token: String? = nil, json: String? = nil, timeout: TimeInterval = 15) async throws -> (Int, String) {
        guard let u = URL(string: url) else { throw Api.ApiError("Ungültige Adresse") }
        var r = URLRequest(url: u, timeoutInterval: timeout)
        r.httpMethod = method
        if let t = token { r.setValue("Bearer \(t)", forHTTPHeaderField: "Authorization") }
        if let j = json {
            r.setValue("application/json; charset=utf-8", forHTTPHeaderField: "Content-Type")
            r.httpBody = Data(j.utf8)
        }
        let (data, resp) = try await session.data(for: r)
        let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
        return (code, String(decoding: data.prefix(65_536), as: UTF8.self))
    }

    /// Wie send, aber eine fehlende Verbindung wird zur lesbaren Meldung.
    private static func call(_ url: String, method: String, token: String? = nil, json: String? = nil, timeout: TimeInterval = 15) async throws -> (Int, String) {
        do {
            return try await send(url, method: method, token: token, json: json, timeout: timeout)
        } catch let e as Api.ApiError {
            throw e
        } catch {
            throw Api.ApiError(Api.offline)
        }
    }

    /// GET /api/regatta: Klassen, eigene Registrierung, Event-Name.
    static func fetchRegatta(_ link: TrackerLink) async throws -> Api.RegattaInfo {
        let (code, body) = try await call(link.regattaUrl, method: "GET", token: link.token)
        guard code == 200 else { throw Api.ApiError(Api.errorText(code, body), code: code) }
        return try Api.parseRegatta(body, trackerId: link.trackerId)
    }

    /// GET /api/signup/<k> (ohne Token: der Schluessel ist die Berechtigung).
    static func fetchEvent(_ ev: EventLink) async throws -> Api.EventInfo {
        let (code, body) = try await call(ev.signupUrl, method: "GET")
        guard code == 200 else { throw Api.ApiError(Api.errorTextSignup(code, body), code: code) }
        return try Api.parseEvent(body)
    }

    /// POST /api/signup/<k>: Boot im Event anmelden (email leer = ohne Mail).
    static func signupEvent(_ ev: EventLink, _ r: Registration, email: String, consent: Bool) async throws -> Api.SignupResult {
        let (code, body) = try await call(ev.signupUrl, method: "POST", json: signupJson(r, email: email, consent: consent), timeout: 30)
        guard (200...299).contains(code) else { throw Api.ApiError(Api.errorTextSignup(code, body), code: code) }
        return Api.parseSignup(body)
    }

    /// POST /api/trackers/:id/switch-event: gleicher Tracker, anderes Event.
    static func switchEvent(_ link: TrackerLink, key: String) async throws -> Api.SwitchResult {
        let (code, body) = try await call(link.switchEventUrl, method: "POST", token: link.token, json: Api.switchJson(key))
        guard (200...299).contains(code) else { throw Api.ApiError(Api.errorTextSwitch(code, body), code: code) }
        return try Api.parseSwitch(body)
    }

    /// PUT /api/trackers/:id/registration.
    static func saveRegistration(_ link: TrackerLink, _ r: Registration) async throws {
        let (code, body) = try await call(link.registrationUrl, method: "PUT", token: link.token, json: r.toJson())
        guard (200...299).contains(code) else { throw Api.ApiError(Api.errorText(code, body), code: code) }
    }

    /// Name des Boots (nur zur Anzeige). nil bei jedem Fehler.
    static func fetchBoatName(_ link: TrackerLink) async -> String? {
        guard let res = try? await send(link.infoUrl, method: "GET", token: link.token, timeout: 8), res.0 == 200 else { return nil }
        return Api.parseBoatName(res.1)
    }
}
