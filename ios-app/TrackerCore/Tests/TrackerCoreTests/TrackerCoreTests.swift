import Foundation
import XCTest
@testable import TrackerCore

/// Gleiche Faelle wie tracker-app/core CoreSelfTest.kt, damit iPhone und Android dasselbe Protokoll sprechen.
final class TrackerCoreTests: XCTestCase {
    let t0: Int64 = 1_790_000_000_000

    func fix(_ i: Int) -> Fix {
        Fix(ts: t0 + Int64(i) * 1000, lat: 46.84 + Double(i) * 1e-5, lon: 10.51, accuracy: 4.2, speed: 3.5, heading: 90.0, battery: 0.8)
    }

    func tmp() -> URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("queue-\(UUID().uuidString).txt")
    }

    struct FakePoster: Poster {
        let handler: @Sendable (String, String, String) throws -> PostReply
        func post(url: String, token: String, json: String) async throws -> PostReply { try handler(url, token, json) }
    }

    final class Box<T>: @unchecked Sendable {
        var value: T
        init(_ v: T) { value = v }
    }

    func testLinkAusAdminLink() throws {
        let l = try XCTUnwrap(TrackerLink.parse("  https://regattazeit.ch/t/54qvek?token=AbC123xyz \n"))
        XCTAssertEqual(l.serverUrl, "https://regattazeit.ch")
        XCTAssertEqual(l.trackerId, "54qvek")
        XCTAssertEqual(l.token, "AbC123xyz")
        XCTAssertEqual(l.positionsUrl, "https://regattazeit.ch/api/trackers/54qvek/positions")
        XCTAssertEqual(l.mapUrl, "https://regattazeit.ch/index.html")
    }

    func testLinkVarianten() {
        XCTAssertEqual(TrackerLink.parse("http://192.168.0.46:3010/t/abc?token=zz")?.serverUrl, "http://192.168.0.46:3010")
        XCTAssertEqual(TrackerLink.parse("Mein Link: https://x.ch/t/id1/?foo=1&token=tok&bar=2 viel Spass")?.token, "tok")
        XCTAssertEqual(TrackerLink.parse("https://x.ch/t/id1?token=a%20b")?.token, "a b")
        XCTAssertEqual(TrackerLink.parse("HTTPS://X.ch/t/id1?token=t")?.serverUrl, "https://X.ch")
        XCTAssertNil(TrackerLink.parse("https://regattazeit.ch/t/54qvek"))
        XCTAssertNil(TrackerLink.parse("https://regattazeit.ch/t/54qvek?token="))
        XCTAssertNil(TrackerLink.parse("https://regattazeit.ch/index.html"))
        XCTAssertNil(TrackerLink.parse("ftp://x.ch/t/a?token=b"))
        XCTAssertNil(TrackerLink.parse("https://x.ch/t/a%b?token=b"))
        XCTAssertNil(TrackerLink.parse(nil))
    }

    func testEventLinkLesen() throws {
        let e = try XCTUnwrap(EventLink.parse("Anmeldung: https://regattazeit.ch/anmelden.html?k=AbC234xyZ789 bis Freitag"))
        XCTAssertEqual(e.serverUrl, "https://regattazeit.ch")
        XCTAssertEqual(e.key, "AbC234xyZ789")
        XCTAssertEqual(e.signupUrl, "https://regattazeit.ch/api/signup/AbC234xyZ789")
        XCTAssertEqual(EventLink.parse("http://192.168.0.46:3010/anmelden?x=1&k=AbC234xyZ789")?.key, "AbC234xyZ789")
        XCTAssertNil(EventLink.parse("https://regattazeit.ch/anmelden.html"))
        XCTAssertNil(EventLink.parse("https://regattazeit.ch/anmelden.html?k=ab/../x"))
        XCTAssertNil(EventLink.parse("https://regattazeit.ch/t/54qvek?token=abc"))
        XCTAssertNil(TrackerLink.parse("https://regattazeit.ch/anmelden.html?k=AbC234xyZ789"))
        let json = signupJson(Registration.of(sailNo: " SUI 7 ", helm: "Zoë \"Z\"", classId: "c1"), email: " a@b.ch ", consent: true)
        XCTAssertEqual(json, #"{"sailNo":"SUI 7","helm":"Zoë \"Z\"","classId":"c1","email":"a@b.ch","consent":true}"#)
        XCTAssertEqual(e.privacyUrl, "https://regattazeit.ch/impressum.html#datenschutz")
        XCTAssertTrue(looksLikeEmail("a.b@verein.ch"))
        XCTAssertFalse(looksLikeEmail("a@b"))
        XCTAssertFalse(looksLikeEmail("kein mail"))
    }

    func testEventSchluesselZumWechseln() {
        XCTAssertEqual(EventLink.parseKey("Anmeldung: https://regattazeit.ch/anmelden.html?k=AbC234xyZ789 bis Freitag"), "AbC234xyZ789")
        XCTAssertEqual(EventLink.parseKey("  AbC234xyZ789  "), "AbC234xyZ789")
        XCTAssertEqual(EventLink.parseKey("abc123"), "abc123")
        XCTAssertNil(EventLink.parseKey("abc12"))
        XCTAssertNil(EventLink.parseKey("ab c123"))
        XCTAssertNil(EventLink.parseKey("https://regattazeit.ch/t/54qvek?token=abc"))
        XCTAssertNil(EventLink.parseKey(""))
        XCTAssertNil(EventLink.parseKey(nil))
        XCTAssertEqual(Api.switchJson("AbC234xyZ789"), #"{"link":"AbC234xyZ789"}"#)
    }

    func testFixJsonUndZeile() {
        let f = fix(3)
        XCTAssertEqual(f.toJson(), "{\"lat\":46.8400300,\"lon\":10.5100000,\"ts\":\(t0 + 3000),\"accuracy\":4.2,\"speed\":3.50,\"heading\":90.0,\"battery\":0.800}")
        XCTAssertEqual(Fix.fromLine(f.toLine()), Fix(ts: f.ts, lat: 46.84003, lon: 10.51, accuracy: 4.2, speed: 3.5, heading: 90.0, battery: 0.8))
        XCTAssertEqual(Fix(ts: t0, lat: 1, lon: 2).toJson(), "{\"lat\":1.0000000,\"lon\":2.0000000,\"ts\":\(t0)}")
        XCTAssertEqual(Fix.batchJson([fix(0), fix(1)]), "{\"positions\":[\(fix(0).toJson()),\(fix(1).toJson())]}")
        XCTAssertEqual(Fix(ts: t0, lat: 1, lon: 2).toLine(), "\(t0),1.0000000,2.0000000,,,,")
        XCTAssertEqual(Fix.fromLine("\(t0),1.0000000,2.0000000,,,,"), Fix(ts: t0, lat: 1, lon: 2))
        XCTAssertFalse(Fix(ts: t0, lat: 0, lon: 0).isValid)
        XCTAssertFalse(Fix(ts: t0, lat: 91, lon: 0).isValid)
        XCTAssertFalse(Fix(ts: 5, lat: 46, lon: 10).isValid)
        XCTAssertFalse(Fix(ts: t0, lat: .nan, lon: 10).isValid)
        XCTAssertNil(Fix.fromLine("kaputt"))
        XCTAssertNil(Fix.fromLine("1,2,3"))
    }

    func testWarteschlangeUeberlebtNeustartUndDefekteZeile() throws {
        let file = tmp()
        let q = PositionQueue(file: file)
        for i in 0..<5 { XCTAssertTrue(q.add(fix(i))) }
        XCTAssertFalse(q.add(Fix(ts: t0, lat: 0, lon: 0)))
        XCTAssertEqual(q.count, 5)
        let h = try FileHandle(forWritingTo: file)
        h.seekToEndOfFile()
        h.write(Data("halbe zeile ohne zeilenende".utf8))
        try h.close()
        let q2 = PositionQueue(file: file)
        XCTAssertEqual(q2.count, 5)
        XCTAssertEqual(q2.peek(2).map { $0.ts }, [fix(0).ts, fix(1).ts])
        q2.drop(2)
        XCTAssertEqual(PositionQueue(file: file).count, 3)
        q2.clear()
        XCTAssertEqual(PositionQueue(file: file).count, 0)
    }

    func testWarteschlangeVerliertAelteste() {
        let q = PositionQueue(file: tmp(), maxEntries: 10)
        for i in 0..<25 { q.add(fix(i)) }
        XCTAssertEqual(q.count, 10)
        XCTAssertEqual(q.peek(1).first?.ts, t0 + 15_000)
        XCTAssertEqual(PositionQueue(file: tmp()).count, 0)
    }

    func testUploaderSendetStueckeUndEntferntErstNachBestaetigung() async {
        let q = PositionQueue(file: tmp())
        for i in 0..<1200 { q.add(fix(i)) }
        let link = TrackerLink(serverUrl: "https://x.ch", trackerId: "abc", token: "tok")
        let calls = Box<[(String, String, Int)]>([])
        let up = Uploader(queue: q, poster: FakePoster { url, token, json in
            calls.value.append((url, token, json.components(separatedBy: "\"lat\"").count - 1))
            return PostReply(code: 200)
        }, link: link, batchSize: 500)
        let (total, last) = await up.flushAll()
        XCTAssertEqual(total, 1200)
        XCTAssertEqual(last, .empty)
        XCTAssertEqual(q.count, 0)
        XCTAssertEqual(calls.value.map { $0.2 }, [500, 500, 200])
        XCTAssertEqual(calls.value[0].0, "https://x.ch/api/trackers/abc/positions")
        XCTAssertEqual(calls.value[0].1, "tok")
    }

    func testUploaderBehaeltBeiFehlernUndFuerLinkProbleme() async {
        let link = TrackerLink(serverUrl: "https://x.ch", trackerId: "abc", token: "tok")
        func run(_ code: Int?) async -> (FlushResult, Int) {
            let q = PositionQueue(file: tmp())
            for i in 0..<3 { q.add(fix(i)) }
            let r = await Uploader(queue: q, poster: FakePoster { _, _, _ in
                guard let c = code else { throw OfflineError() }
                return PostReply(code: c)
            }, link: link).flushOnce()
            return (r, q.count)
        }
        let off = await run(nil)
        XCTAssertEqual(off.0, .retry("keine Verbindung")); XCTAssertEqual(off.1, 3)
        for code in [500, 429] {
            let r = await run(code)
            if case .retry = r.0 {} else { XCTFail("\(code): \(r.0)") }
            XCTAssertEqual(r.1, 3)
        }
        for code in [401, 404] {
            let r = await run(code)
            if case .rejected = r.0 {} else { XCTFail("\(code): \(r.0)") }
            XCTAssertEqual(r.1, 3)
        }
        let bad = await run(400)
        if case .retry = bad.0 {} else { XCTFail("400: \(bad.0)") }
        XCTAssertEqual(bad.1, 0)
        let empty = await Uploader(queue: PositionQueue(file: tmp()), poster: FakePoster { _, _, _ in PostReply(code: 200) }, link: link).flushOnce()
        XCTAssertEqual(empty, .empty)
    }

    func testStoppAnweisungDerWettfahrtleitung() async throws {
        let link = TrackerLink(serverUrl: "https://x.ch", trackerId: "abc", token: "tok")
        let q = PositionQueue(file: tmp())
        for i in 0..<3 { q.add(fix(i)) }
        let body = Box(#"{"ok":true,"accepted":3,"stopAt":1790000500000,"stopReason":"Die Wettfahrtleitung hat die Tracker für «Vereinsregatta \"Reschen\"» gestoppt.\u00e4"}"#)
        let up = Uploader(queue: q, poster: FakePoster { _, _, _ in PostReply(code: 200, body: body.value) }, link: link)
        _ = await up.flushOnce()
        let s = try XCTUnwrap(up.stopOrder)
        XCTAssertEqual(s.stopAt, 1_790_000_500_000)
        XCTAssertEqual(s.reason, "Die Wettfahrtleitung hat die Tracker für «Vereinsregatta \"Reschen\"» gestoppt.ä")
        XCTAssertTrue(s.shouldStop(startedAt: 1_790_000_000_000))
        XCTAssertFalse(s.shouldStop(startedAt: 1_790_000_600_000))
        XCTAssertFalse(s.shouldStop(startedAt: 0))
        body.value = #"{"ok":true,"accepted":1}"#
        q.add(fix(10))
        _ = await up.flushOnce()
        XCTAssertNil(up.stopOrder)
        XCTAssertNil(StopOrder.parse(#"{"ok":true,"entry":{"ts":1}}"#))
        XCTAssertNil(StopOrder.parse(nil))
        let sent = Box<[String]>([])
        let empty = Uploader(queue: PositionQueue(file: tmp()), poster: FakePoster { _, _, json in
            sent.value.append(json)
            return PostReply(code: 200, body: #"{"ok":true,"accepted":0,"stopAt":1790000500000}"#)
        }, link: link)
        let r = await empty.flushOnce()
        XCTAssertEqual(r, .empty)
        XCTAssertNil(empty.stopOrder)
        let ok = await empty.checkIn()
        XCTAssertTrue(ok)
        XCTAssertEqual(sent.value, [#"{"positions":[]}"#])
        XCTAssertEqual(empty.stopOrder?.reason, "Die Wettfahrtleitung hat die Tracker gestoppt.")
    }

    func testKlassenUndRegistrierung() throws {
        let body = #"{"classes":[{"id":"laser","name":"Laser","yardstick":113},{"id":"j70","name":"J/70","yardstick":null},{"id":"opti","name":"Optimist","yardstick":168.5}],"boats":{"abc":{"sailNo":"SUI 12","helm":"Hans","classId":"laser","eventId":"e1"}},"events":[{"id":"e1","name":"Cup 2027"}]}"#
        let info = try Api.parseRegatta(body, trackerId: "abc")
        XCTAssertEqual(info.classes.map { $0.label }, ["J/70", "Laser (YS 113)", "Optimist (YS 168.5)"])
        XCTAssertEqual(info.mine, Registration(sailNo: "SUI 12", helm: "Hans", classId: "laser"))
        XCTAssertEqual(info.eventName, "Cup 2027")
        XCTAssertNil(try Api.parseRegatta(body, trackerId: "xyz").mine)
        XCTAssertEqual(info.mine?.summary(info.classes), "SUI 12 · Hans · Laser (YS 113)")
        XCTAssertTrue(BoatClass.matches("J/70", "j 70"))
        XCTAssertFalse(BoatClass.matches("Laser", "opti"))
        let (shown, total) = BoatClass.filter(info.classes, query: "opt", keepId: "laser")
        XCTAssertEqual(shown.map { $0.id }, ["laser", "opti"])
        XCTAssertEqual(total, 1)
        XCTAssertEqual(Registration.validate(sailNo: " ", classId: "laser", classes: info.classes), "Bitte die Segelnummer eintragen")
        XCTAssertEqual(Registration.validate(sailNo: "1", classId: "gibtsnicht", classes: info.classes), "Bitte die Klasse wählen")
        XCTAssertNil(Registration.validate(sailNo: "1", classId: "laser", classes: info.classes))
        XCTAssertEqual(Registration.of(sailNo: "SUI 12", helm: "Hans", classId: "laser").toJson(), #"{"sailNo":"SUI 12","helm":"Hans","classId":"laser"}"#)
    }

    func testEventAntworten() throws {
        let ev = try Api.parseEvent(#"{"event":{"name":"Cup","signupOpen":true,"allowNoEmail":false},"mailReady":true,"classes":[{"id":"a","name":"A"}]}"#)
        XCTAssertEqual(ev.name, "Cup")
        XCTAssertTrue(ev.open)
        XCTAssertFalse(ev.allowNoEmail)
        XCTAssertTrue(ev.mailReady)
        XCTAssertEqual(ev.classes.count, 1)
        XCTAssertEqual(Api.parseSignup(#"{"link":"https://x.ch/t/a?token=b","email":null}"#).link, "https://x.ch/t/a?token=b")
        XCTAssertNil(Api.parseSignup(#"{"link":"https://x.ch/t/a?token=b","email":null}"#).email)
        XCTAssertNil(Api.parseSignup(#"{"link":"","email":"a@b.ch"}"#).link)
        let sw = try Api.parseSwitch(#"{"event":{"name":"Neu"},"changed":true}"#)
        XCTAssertEqual(sw.eventName, "Neu")
        XCTAssertTrue(sw.changed)
        XCTAssertEqual(Api.errorText(500, #"{"error":"Klasse unbekannt"}"#), "Klasse unbekannt")
        XCTAssertEqual(Api.errorText(502, "<html>"), "Fehler vom Server (502)")
        XCTAssertEqual(Api.errorTextSwitch(403, ""), "Die Anmeldung für dieses Event ist geschlossen")
    }

    func testMeineEvents() throws {
        let a = SavedEvent(link: TrackerLink(serverUrl: "https://x.ch", trackerId: "a", token: "1"), eventKey: "KeyAAA111", eventName: "Cup", boatName: "Blitz", lastUsed: 10)
        let b = SavedEvent(link: TrackerLink(serverUrl: "https://x.ch", trackerId: "b", token: "2"), registration: Registration(sailNo: "SUI 7", helm: "", classId: "c"), lastUsed: 20)
        var list = SavedEvent.upsert([], a)
        list = SavedEvent.upsert(list, b)
        XCTAssertEqual(list.map { $0.link.trackerId }, ["b", "a"])
        XCTAssertEqual(a.label, "Cup · Blitz")
        XCTAssertEqual(b.label, "Tracker b · SUI 7")
        var a2 = a
        a2.link = TrackerLink(serverUrl: "HTTPS://X.CH", trackerId: "a", token: "neu")
        a2.lastUsed = 30
        list = SavedEvent.upsert(list, a2)
        XCTAssertEqual(list.count, 2)
        XCTAssertEqual(list.first?.link.token, "neu")
        XCTAssertEqual(SavedEvent.findByEvent(list, EventLink(serverUrl: "https://x.ch", key: "KeyAAA111"))?.link.trackerId, "a")
        XCTAssertNil(SavedEvent.findByEvent(list, EventLink(serverUrl: "https://y.ch", key: "KeyAAA111")))
        XCTAssertEqual(SavedEvent.remove(list, b.link).map { $0.link.trackerId }, ["a"])
        let data = try JSONEncoder().encode(list)
        XCTAssertEqual(try JSONDecoder().decode([SavedEvent].self, from: data), list)
        var many: [SavedEvent] = []
        for i in 0..<30 { many = SavedEvent.upsert(many, SavedEvent(link: TrackerLink(serverUrl: "https://x.ch", trackerId: "t\(i)", token: "x"), lastUsed: Int64(i))) }
        XCTAssertEqual(many.count, SavedEvent.max)
        XCTAssertEqual(many.first?.link.trackerId, "t29")
    }
}
