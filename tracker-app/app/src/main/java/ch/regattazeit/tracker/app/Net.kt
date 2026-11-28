package ch.regattazeit.tracker.app

import ch.regattazeit.tracker.BoatClass
import ch.regattazeit.tracker.Poster
import ch.regattazeit.tracker.Registration
import ch.regattazeit.tracker.TrackerLink
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/** HTTP-Zugriff ohne zusaetzliche Bibliothek (HttpURLConnection). */
object Net {

    /** Sendet JSON per POST mit dem Tracker-Token (Authorization: Bearer). Gibt den Statuscode zurueck; ohne Verbindung wirft es eine IOException. */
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
            (if (code >= 400) c.errorStream else c.inputStream)?.use { it.readBytes() }      // Antwort leeren, damit die Verbindung sauber schliesst
            code
        } finally {
            c.disconnect()
        }
    }

    /** Klassen der Regatta und die Registrierung dieses Trackers (mine = null: noch nicht registriert). */
    class RegattaInfo(val classes: List<BoatClass>, val mine: Registration?)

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
            val arr = json.optJSONArray("classes")
            val classes = (0 until (arr?.length() ?: 0)).mapNotNull { i ->
                val o = arr!!.optJSONObject(i) ?: return@mapNotNull null
                val id = o.optString("id")
                // Ohne DSV-Zahl (Klasse nur in ÖSV- oder Schweizer Liste) null statt einer erfundenen 100
                val ys = if (o.has("yardstick") && !o.isNull("yardstick")) o.optDouble("yardstick").takeIf { !it.isNaN() } else null
                if (id.isBlank()) null else BoatClass(id, o.optString("name", id), ys)
            }.sortedBy { it.name.lowercase() }
            val mine = json.optJSONObject("boats")?.optJSONObject(link.trackerId)?.let {
                Registration(it.optString("sailNo"), it.optString("helm"), it.optString("classId"))
            }
            return RegattaInfo(classes, mine)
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
