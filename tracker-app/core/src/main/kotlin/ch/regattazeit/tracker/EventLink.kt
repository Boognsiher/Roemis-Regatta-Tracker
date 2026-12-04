package ch.regattazeit.tracker

/**
 * (29.11.2026) Anmelde-Link eines Events (QR-Code am Steg oder Link der Wettfahrtleitung): `https://regattazeit.ch/anmelden.html?k=<Schluessel>`.
 * Damit meldet sich der Skipper direkt in der App an: Klassen laden (GET /api/signup/<k>), Boot anmelden (POST /api/signup/<k>).
 * Der Server legt dabei den Tracker an und gibt den Tracker-Link zurueck - die App ist danach ohne weiteren Schritt eingerichtet.
 */
data class EventLink(val serverUrl: String, val key: String) {

    companion object {
        private val KEY = Regex("^[A-Za-z0-9]{6,64}$")
        private val LINK = Regex("""(https?)://([^/\s?#]+)/anmelden(?:\.html)?/?\?([^#\s]*)""", RegexOption.IGNORE_CASE)

        /** Liest einen Anmelde-Link (auch mitten in eingefuegtem Text). null, wenn es keiner ist. */
        fun parse(text: String?): EventLink? {
            val m = LINK.find((text ?: "").trim()) ?: return null
            val key = queryParam(m.groupValues[3], "k") ?: return null
            if (!KEY.matches(key)) return null
            return EventLink("${m.groupValues[1].lowercase()}://${m.groupValues[2]}", key)
        }

        /**
         * (03.12.2026) Liest den Event-Schluessel aus einem Anmelde-Link ODER direkt aus einem nackten Schluessel (z. B. von der
         * Wettfahrtleitung durchgesagt und eingetippt, ohne den ganzen Link). null, wenn weder das eine noch das andere passt.
         * Dient dem Event-Wechsel eines schon eingerichteten Trackers (POST /api/trackers/:id/switch-event nimmt beides als "link" an).
         */
        fun parseKey(text: String?): String? {
            parse(text)?.let { return it.key }
            val t = (text ?: "").trim()
            return if (KEY.matches(t)) t else null
        }
    }

    /** Event-Name, Klassen, ob Anmeldung offen / ohne Mail erlaubt (GET) und Anmeldung (POST). */
    val signupUrl: String get() = "$serverUrl/api/signup/$key"

    /** Datenschutzerklaerung im Browser (Link neben dem Zustimmungs-Haekchen). */
    val privacyUrl: String get() = "$serverUrl/impressum.html#datenschutz"

    /** Anmeldeseite im Browser (falls die App etwas nicht kann). */
    val pageUrl: String get() = "$serverUrl/anmelden.html?k=$key"
}

/** Wert eines Parameters aus einem Query-String (URL-dekodiert), sonst null. */
internal fun queryParam(query: String, name: String): String? {
    for (part in query.split('&')) {
        val i = part.indexOf('=')
        if (i > 0 && part.substring(0, i) == name) return try { java.net.URLDecoder.decode(part.substring(i + 1), "UTF-8") } catch (e: IllegalArgumentException) { null }
    }
    return null
}

/** Body fuer POST /api/signup/<k>: Registrierung plus Mail-Adresse (leer = ohne Mail) und Zustimmung zur Datenschutzerklaerung (Pflicht seit 29.11.2026). */
fun signupJson(r: Registration, email: String, consent: Boolean = false): String =
    """{"sailNo":${jsonString(r.sailNo)},"helm":${jsonString(r.helm)},"classId":${jsonString(r.classId)},"email":${jsonString(email.trim())},"consent":$consent}"""

/** Grobe Pruefung der Mail-Adresse vor dem Senden (der Server prueft genauer). */
fun looksLikeEmail(s: String): Boolean = Regex("""^[^\s@]+@[^\s@]+\.[A-Za-z]{2,}$""").matches(s.trim())
