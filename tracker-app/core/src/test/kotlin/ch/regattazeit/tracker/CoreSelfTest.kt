package ch.regattazeit.tracker

import java.io.File
import java.io.IOException

// Kleine Pruef-Hilfen statt einer Test-Bibliothek (siehe build.gradle.kts)
private fun <T> assertEquals(expected: T, actual: T) = check(expected == actual) { "erwartet <$expected>, erhalten <$actual>" }
private fun assertTrue(v: Boolean) = check(v) { "erwartet true" }
private fun assertFalse(v: Boolean) = check(!v) { "erwartet false" }
private fun assertNull(v: Any?) = check(v == null) { "erwartet null, erhalten <$v>" }
private fun <T : Any> assertNotNull(v: T?): T = checkNotNull(v) { "erwartet nicht null" }

class CoreTest {
    private val t0 = 1_790_000_000_000L
    private fun fix(i: Int) = Fix(t0 + i * 1000L, 46.84 + i * 1e-5, 10.51, accuracy = 4.2, speed = 3.5, heading = 90.0, battery = 0.8)
    private fun tmp(): File = File.createTempFile("queue", ".txt").also { it.delete(); it.deleteOnExit() }

    fun linkAusAdminLink() {
        val l = assertNotNull(TrackerLink.parse("  https://regattazeit.ch/t/54qvek?token=AbC123xyz \n"))
        assertEquals("https://regattazeit.ch", l.serverUrl)
        assertEquals("54qvek", l.trackerId)
        assertEquals("AbC123xyz", l.token)
        assertEquals("https://regattazeit.ch/api/trackers/54qvek/positions", l.positionsUrl)
        assertEquals("https://regattazeit.ch/index.html", l.mapUrl)
    }

    fun linkVarianten() {
        assertEquals("http://192.168.0.46:3010", TrackerLink.parse("http://192.168.0.46:3010/t/abc?token=zz")!!.serverUrl)
        assertEquals("tok", TrackerLink.parse("Mein Link: https://x.ch/t/id1/?foo=1&token=tok&bar=2 viel Spass")!!.token)
        assertEquals("a b", TrackerLink.parse("https://x.ch/t/id1?token=a%20b")!!.token)
        assertNull(TrackerLink.parse("https://regattazeit.ch/t/54qvek"))            // kein Token
        assertNull(TrackerLink.parse("https://regattazeit.ch/t/54qvek?token="))     // leeres Token
        assertNull(TrackerLink.parse("https://regattazeit.ch/index.html"))          // kein Tracker-Link
        assertNull(TrackerLink.parse("ftp://x.ch/t/a?token=b"))
        assertNull(TrackerLink.parse("https://x.ch/t/a%b?token=b"))                  // ungueltige ID
        assertNull(TrackerLink.parse(null))
    }

    fun eventLinkLesen() {
        val e = assertNotNull(EventLink.parse("Anmeldung: https://regattazeit.ch/anmelden.html?k=AbC234xyZ789 bis Freitag"))
        assertEquals("https://regattazeit.ch", e.serverUrl)
        assertEquals("AbC234xyZ789", e.key)
        assertEquals("https://regattazeit.ch/api/signup/AbC234xyZ789", e.signupUrl)
        assertEquals("AbC234xyZ789", EventLink.parse("http://192.168.0.46:3010/anmelden?x=1&k=AbC234xyZ789")!!.key)
        assertNull(EventLink.parse("https://regattazeit.ch/anmelden.html"))                 // kein Schluessel
        assertNull(EventLink.parse("https://regattazeit.ch/anmelden.html?k=ab/../x"))       // ungueltige Zeichen
        assertNull(EventLink.parse("https://regattazeit.ch/t/54qvek?token=abc"))            // Tracker-Link, kein Event
        assertNull(TrackerLink.parse("https://regattazeit.ch/anmelden.html?k=AbC234xyZ789"))
        val json = signupJson(Registration.of(" SUI 7 ", "Zoë \"Z\"", "c1"), " a@b.ch ", consent = true)
        assertEquals("""{"sailNo":"SUI 7","helm":"Zoë \"Z\"","classId":"c1","email":"a@b.ch","consent":true}""", json)
        assertEquals("https://regattazeit.ch/impressum.html#datenschutz", e.privacyUrl)
        assertTrue(looksLikeEmail("a.b@verein.ch"))
        assertFalse(looksLikeEmail("a@b"))
        assertFalse(looksLikeEmail("kein mail"))
    }

    fun eventSchluesselZumWechseln() {
        // Event wechseln (03.12.2026): Anmelde-Link ODER nackter Schluessel wird akzeptiert
        assertEquals("AbC234xyZ789", EventLink.parseKey("Anmeldung: https://regattazeit.ch/anmelden.html?k=AbC234xyZ789 bis Freitag"))
        assertEquals("AbC234xyZ789", EventLink.parseKey("  AbC234xyZ789  "))   // nur der Schluessel, abgetippt
        assertEquals("abc123", EventLink.parseKey("abc123"))                  // kuerzester gueltiger Schluessel (6 Zeichen)
        assertNull(EventLink.parseKey("abc12"))                               // zu kurz
        assertNull(EventLink.parseKey("ab c123"))                             // Leerzeichen nicht erlaubt
        assertNull(EventLink.parseKey("https://regattazeit.ch/t/54qvek?token=abc"))   // Tracker-Link, kein Event
        assertNull(EventLink.parseKey(""))
        assertNull(EventLink.parseKey(null))
    }

    fun fixJsonUndZeile() {
        val f = fix(3)
        assertEquals("{\"lat\":46.8400300,\"lon\":10.5100000,\"ts\":${t0 + 3000},\"accuracy\":4.2,\"speed\":3.50,\"heading\":90.0,\"battery\":0.800}", f.toJson())
        assertEquals(f.copy(lat = 46.84003, lon = 10.51), Fix.fromLine(f.toLine()))
        assertEquals("{\"lat\":1.0000000,\"lon\":2.0000000,\"ts\":$t0}", Fix(t0, 1.0, 2.0).toJson())              // unbekannte Felder fehlen
        assertEquals("{\"positions\":[${fix(0).toJson()},${fix(1).toJson()}]}", Fix.batchJson(listOf(fix(0), fix(1))))
        assertFalse(Fix(t0, 0.0, 0.0).isValid())                  // Null Island
        assertFalse(Fix(t0, 91.0, 0.0).isValid())
        assertFalse(Fix(5, 46.0, 10.0).isValid())                 // Uhr nicht gesetzt
        assertFalse(Fix(t0, Double.NaN, 10.0).isValid())
        assertNull(Fix.fromLine("kaputt"))
        assertNull(Fix.fromLine("1,2,3"))
    }

    fun warteschlangeUeberlebtNeustartUndDefekteZeile() {
        val file = tmp()
        val q = PositionQueue(file)
        repeat(5) { assertTrue(q.add(fix(it))) }
        assertFalse(q.add(Fix(t0, 0.0, 0.0)))
        assertEquals(5, q.size())
        file.appendText("halbe zeile ohne zeilenende")                       // Absturz mitten im Schreiben
        val q2 = PositionQueue(file)
        assertEquals(5, q2.size())
        assertEquals(listOf(fix(0).ts, fix(1).ts), q2.peek(2).map { it.ts })
        q2.drop(2)
        assertEquals(3, PositionQueue(file).size())
        q2.clear()
        assertEquals(0, PositionQueue(file).size())
    }

    fun warteschlangeVerliertAelteste() {
        val q = PositionQueue(tmp(), maxEntries = 10)
        repeat(25) { q.add(fix(it)) }
        assertEquals(10, q.size())
        assertEquals(t0 + 15_000L, q.peek(1).first().ts)                      // die 15 aeltesten sind weg
        assertEquals(0, PositionQueue(tmp()).size())         // frische Datei: leer
    }

    fun uploaderSendetStueckeUndEntferntErstNachBestaetigung() {
        val q = PositionQueue(tmp())
        repeat(1200) { q.add(fix(it)) }
        val link = TrackerLink("https://x.ch", "abc", "tok")
        val calls = ArrayList<Triple<String, String, Int>>()
        val up = Uploader(q, { url, token, json -> calls.add(Triple(url, token, json.split("\"lat\"").size - 1)); PostReply(200) }, link, batchSize = 500)
        val (total, last) = up.flushAll()
        assertEquals(1200, total)
        assertEquals(FlushResult.Empty, last)
        assertEquals(0, q.size())
        assertEquals(listOf(500, 500, 200), calls.map { it.third })
        assertEquals("https://x.ch/api/trackers/abc/positions", calls[0].first)
        assertEquals("tok", calls[0].second)
    }

    fun uploaderBehaeltBeiFehlernUndFuerLinkProbleme() {
        val link = TrackerLink("https://x.ch", "abc", "tok")
        fun run(code: Int?): Pair<FlushResult, Int> {
            val q = PositionQueue(tmp()); repeat(3) { q.add(fix(it)) }
            val r = Uploader(q, { _, _, _ -> PostReply(code ?: throw IOException("offline")) }, link).flushOnce()
            return r to q.size()
        }
        assertEquals(FlushResult.Retry("keine Verbindung") to 3, run(null))             // Funkloch: alles bleibt
        assertTrue(run(500).first is FlushResult.Retry && run(500).second == 3)
        assertTrue(run(429).first is FlushResult.Retry && run(429).second == 3)
        assertTrue(run(401).first is FlushResult.Rejected && run(401).second == 3)       // Link ungueltig: nichts loeschen
        assertTrue(run(404).first is FlushResult.Rejected && run(404).second == 3)
        val bad = run(400)
        assertTrue(bad.first is FlushResult.Retry && bad.second == 0)                   // fehlerhaftes Stueck wird verworfen
        assertEquals(FlushResult.Empty, Uploader(PositionQueue(tmp()), { _, _, _ -> PostReply(200) }, link).flushOnce())
    }

    fun stoppAnweisungDerWettfahrtleitung() {
        val link = TrackerLink("https://x.ch", "abc", "tok")
        val q = PositionQueue(tmp()); repeat(3) { q.add(fix(it)) }
        var body = """{"ok":true,"accepted":3,"stopAt":1790000500000,"stopReason":"Die Wettfahrtleitung hat die Tracker für «Vereinsregatta \"Reschen\"» gestoppt.\u00e4"}"""
        val up = Uploader(q, { _, _, _ -> PostReply(200, body) }, link)
        up.flushOnce()
        val s = assertNotNull(up.stopOrder)
        assertEquals(1790000500000L, s.stopAt)
        assertEquals("Die Wettfahrtleitung hat die Tracker für «Vereinsregatta \"Reschen\"» gestoppt.ä", s.reason)
        assertTrue(s.shouldStop(1790000000000L))       // vor dem Stopp gestartet: stoppen
        assertFalse(s.shouldStop(1790000600000L))      // nach dem Stopp neu gestartet (naechster Tag): weiter senden
        assertFalse(s.shouldStop(0L))                  // Startzeit unbekannt: nicht stoppen
        // Stopp aufgehoben: naechste Antwort ohne stopAt
        body = """{"ok":true,"accepted":1}"""
        q.add(fix(10)); up.flushOnce()
        assertNull(up.stopOrder)
        assertNull(StopOrder.parse("""{"ok":true,"entry":{"ts":1}}"""))
        assertNull(StopOrder.parse(null))
        // Ohne Positionen (kein GPS-Fix): checkIn meldet sich mit leerer Liste und erfaehrt den Stopp trotzdem
        val sentBodies = ArrayList<String>()
        val empty = Uploader(PositionQueue(tmp()), { _, _, json -> sentBodies.add(json); PostReply(200, """{"ok":true,"accepted":0,"stopAt":1790000500000}""") }, link)
        assertEquals(FlushResult.Empty, empty.flushOnce())
        assertNull(empty.stopOrder)
        assertTrue(empty.checkIn())
        assertEquals(listOf("""{"positions":[]}"""), sentBodies)
        assertEquals(1790000500000L, empty.stopOrder!!.stopAt)
        assertFalse(Uploader(PositionQueue(tmp()), { _, _, _ -> throw IOException("offline") }, link).checkIn())
    }

    fun registrierungPruefenUndJson() {
        val classes = listOf(BoatClass("k1", "Laser", 113.0), BoatClass("k2", "J/70", 92.5))
        assertEquals("Laser (YS 113)", classes[0].label)
        assertEquals("J/70 (YS 92.5)", classes[1].label)
        assertEquals("Bitte die Segelnummer eintragen", Registration.validate("  ", "k1", classes))
        assertEquals("Bitte die Klasse wählen", Registration.validate("SUI 12", null, classes))
        assertEquals("Bitte die Klasse wählen", Registration.validate("SUI 12", "geloescht", classes))     // Klasse inzwischen entfernt
        assertTrue(Registration.validate("SUI 12", "k1", emptyList())!!.contains("keine Klassen"))
        assertNull(Registration.validate("SUI 12", "k1", classes))
        val r = Registration.of("  SUI 12  ", " Hans \"Hansi\" Muster ", "k1")
        assertEquals("SUI 12", r.sailNo)
        assertEquals("""{"sailNo":"SUI 12","helm":"Hans \"Hansi\" Muster","classId":"k1"}""", r.toJson())
        assertEquals("SUI 12 · Hans \"Hansi\" Muster · Laser (YS 113)", r.summary(classes))
        assertEquals("SUI 12 · Laser (YS 113)", Registration.of("SUI 12", "", "k1").summary(classes))   // ohne Name keine leere Stelle
        assertEquals(Registration.MAX_SAIL, Registration.of("X".repeat(50), "", "k1").sailNo.length)
        val l = TrackerLink.parse("https://regattazeit.ch/t/54qvek?token=t")!!
        assertEquals("https://regattazeit.ch/api/regatta", l.regattaUrl)
        assertEquals("https://regattazeit.ch/api/trackers/54qvek/registration", l.registrationUrl)
    }

    fun klassenOhneDsvZahlUndSuche() {
        // Klasse nur in einer anderen Liste (z. B. ÖSV): keine erfundene "YS 100" mehr
        assertEquals("J/70", BoatClass("j", "J/70", null).label)
        assertEquals("J 70 OD (YS 93)", BoatClass("d", "J 70 OD", 93.0).label)
        // Suche wie auf der Webseite
        assertTrue(BoatClass.matches("Laser Standard ILCA 7", "ilca7"))
        assertTrue(BoatClass.matches("Laser Standard ILCA 7", "LASER 7"))
        assertTrue(BoatClass.matches("J 70 OD", "j70"))
        assertFalse(BoatClass.matches("Laser Pico", "laser 7"))
        val many = (0 until 500).map { BoatClass("k$it", "Boot $it", 100.0) } + BoatClass("opt", "Optimist", 173.0)
        val (shown1, total1) = BoatClass.filter(many, "optim", null)
        assertEquals(1, total1)
        assertEquals("opt", shown1.single().id)
        val (shown2, total2) = BoatClass.filter(many, "", "opt")
        assertEquals(501, total2)
        assertEquals(BoatClass.MAX_SHOWN + 1, shown2.size)                 // 200 Treffer + die gewaehlte Klasse
        assertEquals("opt", shown2.first().id)
        assertEquals("opt", BoatClass.filter(many, "boot 4", "opt").first.first().id)   // gewaehlte bleibt, auch wenn sie nicht passt
    }

    fun mehrereEventsGespeichert() {
        val cup = SavedEvent(TrackerLink("https://regattazeit.ch", "cup1", "t1"), "CupKey123", "Cup Zürichsee", "SUI 12 Hans",
            Registration("SUI 12", "Hans Müller", "laser"), "SUI 12 · Hans · Laser", false, 100L)
        val reg = SavedEvent(TrackerLink("https://regattazeit.ch", "reg2", "t2&x=1"), "RegKey456", "Herbstregatta\tmit Tab", null, null, null, true, 200L)
        var list = SavedEvent.upsert(SavedEvent.upsert(emptyList(), cup), reg)
        assertEquals(listOf("reg2", "cup1"), list.map { it.link.trackerId })          // zuletzt benutzt zuerst
        val back = SavedEvent.parseList(SavedEvent.formatList(list))
        assertEquals(list, back)                                                     // Sonderzeichen, null und Tab ueberleben
        assertEquals("Cup Zürichsee · SUI 12 Hans", back[1].label)
        assertEquals("Herbstregatta\tmit Tab", back[0].label)
        // Gleicher Tracker ersetzt den Eintrag, kein Doppel
        list = SavedEvent.upsert(list, cup.copy(eventName = "Cup 2027", lastUsed = 300L))
        assertEquals(2, list.size)
        assertEquals("Cup 2027", list[0].eventName)
        assertEquals("cup1", SavedEvent.findByEvent(list, EventLink("https://regattazeit.ch", "CupKey123"))!!.link.trackerId)
        assertNull(SavedEvent.findByEvent(list, EventLink("https://anderer.ch", "CupKey123")))
        assertEquals(listOf("cup1"), SavedEvent.remove(list, TrackerLink("https://regattazeit.ch", "reg2", "egal")).map { it.link.trackerId })
        assertEquals(1, SavedEvent.parseList("kaputt\n\n" + cup.toLine()).size)        // defekte Zeile wird uebersprungen
        // Hoechstens MAX Eintraege, die aeltesten fallen weg
        var many = emptyList<SavedEvent>()
        for (i in 1..SavedEvent.MAX + 3) many = SavedEvent.upsert(many, SavedEvent(TrackerLink("https://x.ch", "t$i", "k"), lastUsed = i.toLong()))
        assertEquals(SavedEvent.MAX, many.size)
        assertEquals("t${SavedEvent.MAX + 3}", many[0].link.trackerId)
    }
}

/** Startet alle Tests; bei einem Fehler Abbruch mit Meldung und Exit-Code 1. */
fun main() {
    val t = CoreTest()
    val tests = listOf<Pair<String, () -> Unit>>(
        "linkAusAdminLink" to t::linkAusAdminLink,
        "linkVarianten" to t::linkVarianten,
        "eventLinkLesen" to t::eventLinkLesen,
        "eventSchluesselZumWechseln" to t::eventSchluesselZumWechseln,
        "fixJsonUndZeile" to t::fixJsonUndZeile,
        "warteschlangeUeberlebtNeustartUndDefekteZeile" to t::warteschlangeUeberlebtNeustartUndDefekteZeile,
        "warteschlangeVerliertAelteste" to t::warteschlangeVerliertAelteste,
        "uploaderSendetStueckeUndEntferntErstNachBestaetigung" to t::uploaderSendetStueckeUndEntferntErstNachBestaetigung,
        "uploaderBehaeltBeiFehlernUndFuerLinkProbleme" to t::uploaderBehaeltBeiFehlernUndFuerLinkProbleme,
        "stoppAnweisungDerWettfahrtleitung" to t::stoppAnweisungDerWettfahrtleitung,
        "registrierungPruefenUndJson" to t::registrierungPruefenUndJson,
        "klassenOhneDsvZahlUndSuche" to t::klassenOhneDsvZahlUndSuche,
        "mehrereEventsGespeichert" to t::mehrereEventsGespeichert,
    )
    var failed = 0
    for ((name, test) in tests) {
        try { test(); println("ok   $name") } catch (e: Throwable) { failed += 1; println("FAIL $name: ${e.message}") }
    }
    println(if (failed == 0) "alle ${tests.size} Tests ok" else "$failed von ${tests.size} Tests fehlgeschlagen")
    if (failed > 0) kotlin.system.exitProcess(1)
}
