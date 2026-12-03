package ch.regattazeit.tracker.app

import ch.regattazeit.tracker.BoatClass
import ch.regattazeit.tracker.EventLink
import ch.regattazeit.tracker.PostReply
import ch.regattazeit.tracker.Poster
import ch.regattazeit.tracker.Registration
import ch.regattazeit.tracker.TrackerLink
import ch.regattazeit.tracker.jsonString
import ch.regattazeit.tracker.signupJson
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/** HTTP-Zugriff ohne zusaetzliche Bibliothek (HttpURLConnection). */
object Net {

    /** Sendet JSON per POST mit dem Tracker-Token (Authorization: Bearer). Gibt Statuscode und Antwort zurueck (Antwort z. B. mit der Stopp-Anweisung der Wettfahrtleitung); ohne Verbindung wirft es eine IOException. */
    val poster = Poster { url, token, json ->
        val c = URL(url).openConnection() as HttpURLConnection
        try {
            c.requestMethod = "POST"
            c.connectTimeout = 10_000
            c.readTimeout = 15_000
            c.doOutput = true
            c.setRequestProperty("Content-Type", "application/json; charset=utf-8")
            c.setRequestProperty("Authorization", "Bearer $token")
            c.outputStream.use { it.write(json.toByteArray(Charsets.UTF_8)) }
            val code = c.responseCode
            // Antwort lesen (auch damit die Verbindung sauber schliesst); hoechstens 64 kB
            val body = (if (code >= 400) c.errorStream else c.inputStream)?.use { s -> String(s.readBytes().let { if (it.size > 65536) it.copyOf(65536) else it }, Charsets.UTF_8) } ?: ""
            PostReply(code, body)
        } finally {
            c.disconnect()
        }
    }

    /** Klassen der Regatta, die Registrierung dieses Trackers (mine = null: noch nicht registriert) und das Event, dem er zugeordnet ist (eventName = null: keinem Event zugeordnet). */
    class RegattaInfo(val classes: List<BoatClass>, val mine: Registration?, val eventName: String?)

    /** Fehler mit einer Meldung, die man dem Nutzer direkt zeigen kann. */
    /** code = HTTP-Status (0 = keine Verbindung). 401/403/404 heisst: der Link gilt nicht mehr - anders als "nur offline". */
    class NetError(msg: String, val code: Int = 0) : Exception(msg) {
        val linkRejected: Boolean get() = code == 401 || code == 403 || code == 404
    }

    private fun open(url: String, token: String, method: String): HttpURLConnection =
        (URL(url).openConnection() as HttpURLConnection).apply {
            requestMethod = method
            connectTimeout = 10_000
            readTimeout = 15_000
            setRequestProperty("Authorization", "Bearer $token")
        }

    private fun HttpURLConnection.body(): String =
        ((if (responseCode >= 400) errorStream else inputStream)?.bufferedReader()?.use { it.readText() }) ?: ""

    private fun errorText(code: Int, body: String): String = when (code) {
        401, 403 -> "Der Link ist ungültig (Zugang abgelehnt) - bitte den Link der Wettfahrtleitung neu einlesen"
        404 -> "Dieser Tracker existiert auf dem Server nicht mehr - bitte bei der Wettfahrtleitung melden"
        else -> (try { JSONObject(body).optString("error") } catch (e: Exception) { "" }).ifBlank { "Fehler vom Server ($code)" }
    }

    /** Laedt Klassen und eigene Registrierung (GET /api/regatta mit dem Tracker-Token). Wirft NetError mit lesbarer Meldung. */
    fun fetchRegatta(link: TrackerLink): RegattaInfo {
        val c = try { open(link.regattaUrl, link.token, "GET") } catch (e: Exception) { throw NetError("Server nicht erreichbar") }
        try {
            val code = try { c.responseCode } catch (e: Exception) { throw NetError("Server nicht erreichbar - Internet prüfen") }
            val body = c.body()
            if (code != 200) throw NetError(errorText(code, body), code)
            val json = JSONObject(body)
            val classes = parseClasses(json.optJSONArray("classes"))
            val boatJson = json.optJSONObject("boats")?.optJSONObject(link.trackerId)
            val mine = boatJson?.let { Registration(it.optString("sailNo"), it.optString("helm"), it.optString("classId")) }
            val eventId = boatJson?.optString("eventId")?.ifBlank { null }
            val events = json.optJSONArray("events")
            val eventName = eventId?.let { id -> (0 until (events?.length() ?: 0)).asSequence().mapNotNull { events!!.optJSONObject(it) }.firstOrNull { it.optString("id") == id }?.optString("name") }
            return RegattaInfo(classes, mine, eventName)
        } finally {
            c.disconnect()
        }
    }

    /** Klassen aus der Server-Antwort; ohne DSV-Zahl (Klasse nur in ÖSV- oder Schweizer Liste) null statt einer erfundenen 100. */
    private fun parseClasses(arr: JSONArray?): List<BoatClass> = (0 until (arr?.length() ?: 0)).mapNotNull { i ->
        val o = arr!!.optJSONObject(i) ?: return@mapNotNull null
        val id = o.optString("id")
        val ys = if (o.has("yardstick") && !o.isNull("yardstick")) o.optDouble("yardstick").takeIf { !it.isNaN() } else null
        if (id.isBlank()) null else BoatClass(id, o.optString("name", id), ys)
    }.sortedBy { it.name.lowercase() }

    // ---- (29.11.2026) Anmeldung zu einem Event (Event-QR-Code / Anmelde-Link) ----

    /** Event fuer die Anmeldung: Name, offen?, ohne Mail erlaubt?, Mailversand eingerichtet?, Klassen. */
    class EventInfo(val name: String, val open: Boolean, val allowNoEmail: Boolean, val mailReady: Boolean, val classes: List<BoatClass>)

    /** Ergebnis der Anmeldung: link = Tracker-Link (sofort verbinden) oder null (Link kommt nur per Mail an email). */
    class SignupResult(val link: String?, val email: String?)

    private fun errorTextSignup(code: Int, body: String): String = when (code) {
        401 -> "Dieser Anmelde-Link gilt nicht (mehr) - bitte den aktuellen QR-Code der Wettfahrtleitung scannen"
        429 -> (try { JSONObject(body).optString("error") } catch (e: Exception) { "" }).ifBlank { "Zu viele Versuche - bitte später nochmal" }
        else -> (try { JSONObject(body).optString("error") } catch (e: Exception) { "" }).ifBlank { "Fehler vom Server ($code)" }
    }

    private fun plain(url: String, method: String): HttpURLConnection =
        (URL(url).openConnection() as HttpURLConnection).apply { requestMethod = method; connectTimeout = 10_000; readTimeout = 30_000 }

    /** GET /api/signup/<k> (ohne Token: der Schluessel im Link ist die Berechtigung). Wirft NetError mit lesbarer Meldung. */
    fun fetchEvent(ev: EventLink): EventInfo {
        val c = try { plain(ev.signupUrl, "GET") } catch (e: Exception) { throw NetError("Server nicht erreichbar") }
        try {
            val code = try { c.responseCode } catch (e: Exception) { throw NetError("Server nicht erreichbar - Internet prüfen") }
            val body = c.body()
            if (code != 200) throw NetError(errorTextSignup(code, body), code)
            val json = JSONObject(body)
            val e = json.optJSONObject("event") ?: throw NetError("Unerwartete Antwort vom Server")
            return EventInfo(e.optString("name"), e.optBoolean("signupOpen"), e.optBoolean("allowNoEmail"), json.optBoolean("mailReady"), parseClasses(json.optJSONArray("classes")))
        } finally {
            c.disconnect()
        }
    }

    /** POST /api/signup/<k>: Boot im Event anmelden (email leer = ohne Mail). Wirft NetError mit lesbarer Meldung. */
    fun signupEvent(ev: EventLink, r: Registration, email: String, consent: Boolean): SignupResult {
        val c = try { plain(ev.signupUrl, "POST") } catch (e: Exception) { throw NetError("Server nicht erreichbar") }
        try {
            c.doOutput = true
            c.setRequestProperty("Content-Type", "application/json; charset=utf-8")
            try { c.outputStream.use { it.write(signupJson(r, email, consent).toByteArray(Charsets.UTF_8)) } } catch (e: Exception) { throw NetError("Server nicht erreichbar - Internet prüfen") }
            val code = try { c.responseCode } catch (e: Exception) { throw NetError("Server nicht erreichbar - Internet prüfen") }
            val body = c.body()
            if (code !in 200..299) throw NetError(errorTextSignup(code, body), code)
            val json = JSONObject(body)
            return SignupResult(json.optString("link").ifBlank { null }, json.optString("email").ifBlank { null }.takeIf { !json.isNull("email") })
        } finally {
            c.disconnect()
        }
    }

    // ---- (03.12.2026) Event wechseln: ein bereits eingerichteter und registrierter Tracker nimmt an einem anderen Event teil ----

    /** Ergebnis des Wechsels: Name des Events (neu oder unveraendert) und ob tatsaechlich gewechselt wurde. */
    class SwitchResult(val eventName: String, val changed: Boolean)

    private fun errorTextSwitch(code: Int, body: String): String = when (code) {
        400 -> "Bitte zuerst das Boot registrieren (Segelnummer und Klasse speichern)"
        401 -> "Der Link ist ungültig (Zugang abgelehnt) - bitte den Link der Wettfahrtleitung neu einlesen"
        403 -> "Die Anmeldung für dieses Event ist geschlossen"
        404 -> "Dieser Anmelde-Link oder Schlüssel ist unbekannt - bitte den aktuellen QR-Code der Wettfahrtleitung scannen"
        else -> (try { JSONObject(body).optString("error") } catch (e: Exception) { "" }).ifBlank { "Fehler vom Server ($code)" }
    }

    /**
     * Wechselt das Event dieses Trackers (POST /api/trackers/:id/switch-event, Body {"link": "&lt;Anmelde-Link oder Schluessel&gt;"}).
     * Der Tracker-Link bleibt gleich, nur das Boot wandert ins neue Event. Wirft NetError mit lesbarer Meldung.
     */
    fun switchEvent(link: TrackerLink, eventKey: String): SwitchResult {
        val c = try { open(link.switchEventUrl, link.token, "POST") } catch (e: Exception) { throw NetError("Server nicht erreichbar") }
        try {
            c.doOutput = true
            c.setRequestProperty("Content-Type", "application/json; charset=utf-8")
            val json = """{"link":${jsonString(eventKey)}}"""
            try { c.outputStream.use { it.write(json.toByteArray(Charsets.UTF_8)) } } catch (e: Exception) { throw NetError("Server nicht erreichbar - Internet prüfen") }
            val code = try { c.responseCode } catch (e: Exception) { throw NetError("Server nicht erreichbar - Internet prüfen") }
            val body = c.body()
            if (code !in 200..299) throw NetError(errorTextSwitch(code, body), code)
            val j = JSONObject(body)
            val ev = j.optJSONObject("event") ?: throw NetError("Unerwartete Antwort vom Server")
            return SwitchResult(ev.optString("name"), j.optBoolean("changed"))
        } finally {
            c.disconnect()
        }
    }

    /** Speichert die Registrierung (PUT /api/trackers/:id/registration). Rueckgabe: null bei Erfolg, sonst eine lesbare Meldung. */
    fun saveRegistration(link: TrackerLink, r: Registration): String? = try {
        val c = open(link.registrationUrl, link.token, "PUT")
        try {
            c.doOutput = true
            c.setRequestProperty("Content-Type", "application/json; charset=utf-8")
            c.outputStream.use { it.write(r.toJson().toByteArray(Charsets.UTF_8)) }
            val code = c.responseCode
            val body = c.body()
            if (code in 200..299) null else errorText(code, body)
        } finally {
            c.disconnect()
        }
    } catch (e: Exception) {
        "Server nicht erreichbar - Internet prüfen und erneut speichern"
    }

    /** Name des Boots vom Server (nur zur Anzeige). null bei jedem Fehler. */
    fun fetchBoatName(link: TrackerLink): String? = try {
        val c = URL(link.infoUrl).openConnection() as HttpURLConnection
        try {
            c.connectTimeout = 8_000
            c.readTimeout = 8_000
            c.setRequestProperty("Authorization", "Bearer ${link.token}")
            if (c.responseCode == 200) JSONObject(c.inputStream.bufferedReader().readText()).optString("name").ifBlank { null } else null
        } finally {
            c.disconnect()
        }
    } catch (e: Exception) {
        null
    }
}
