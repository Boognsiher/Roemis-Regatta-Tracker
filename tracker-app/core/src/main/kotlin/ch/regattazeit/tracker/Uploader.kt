package ch.regattazeit.tracker

import java.io.IOException

/** Antwort des Servers: Statuscode und Text (JSON). */
data class PostReply(val code: Int, val body: String = "")

/** Schickt einen JSON-Auftrag per HTTP-POST und gibt Statuscode und Antwort zurueck; bei fehlender Verbindung wirft sie eine IOException. In der App per HttpURLConnection. */
fun interface Poster {
    @Throws(IOException::class)
    fun post(url: String, token: String, json: String): PostReply
}

/**
 * (29.11.2026) Stopp-Anweisung der Wettfahrtleitung aus der Antwort auf eine Positionsmeldung: { "stopAt": <ms>, "stopReason": "..." }.
 * Der Tracker stoppt, wenn er VOR stopAt gestartet wurde (shouldStop) - wer danach neu startet, sendet normal weiter.
 */
data class StopOrder(val stopAt: Long, val reason: String) {
    fun shouldStop(startedAt: Long): Boolean = startedAt in 1 until stopAt

    companion object {
        private val AT = Regex(""""stopAt"\s*:\s*(\d{1,15})""")
        private val REASON = Regex(""""stopReason"\s*:\s*"((?:[^"\\]|\\.)*)"""")

        /** Liest die Anweisung aus der JSON-Antwort (ohne Bibliothek); null, wenn keine drin ist. */
        fun parse(body: String?): StopOrder? {
            val at = AT.find(body ?: return null)?.groupValues?.get(1)?.toLongOrNull() ?: return null
            val reason = REASON.find(body)?.groupValues?.get(1)?.let(::unescape) ?: "Die Wettfahrtleitung hat die Tracker gestoppt."
            return StopOrder(at, reason)
        }

        private fun unescape(s: String): String {
            val sb = StringBuilder()
            var i = 0
            while (i < s.length) {
                val c = s[i]
                if (c == '\\' && i + 1 < s.length) {
                    when (val n = s[i + 1]) {
                        'n' -> sb.append('\n'); 't' -> sb.append('\t'); 'r' -> sb.append('\r')
                        'u' -> if (i + 5 < s.length) { s.substring(i + 2, i + 6).toIntOrNull(16)?.let { sb.append(it.toChar()) }; i += 4 }
                        else -> sb.append(n)
                    }
                    i += 2
                } else { sb.append(c); i += 1 }
            }
            return sb.toString()
        }
    }
}

/** Ergebnis eines Sendeversuchs. */
sealed class FlushResult {
    /** Nichts zu senden. */
    object Empty : FlushResult()

    /** n Positionen vom Server angenommen und aus der Warteschlange entfernt. */
    data class Sent(val count: Int) : FlushResult()

    /** Keine Verbindung oder Serverfehler: alles bleibt in der Warteschlange, spaeter erneut versuchen. */
    data class Retry(val reason: String) : FlushResult()

    /** Der Server lehnt Token (401) oder Tracker (404) ab: dauerhaft, der Link ist ungueltig. Senden hat keinen Sinn, bis ein neuer Link eingelesen ist. */
    data class Rejected(val reason: String) : FlushResult()
}

/**
 * Sendet die Warteschlange in Stuecken (Server nimmt bis zu 1000 Positionen pro Aufruf). Ein Stueck wird erst nach der Bestaetigung des Servers aus
 * der Warteschlange entfernt. Lehnt der Server ein Stueck wegen seines Inhalts ab (andere 4xx als 401/404/429), wird es verworfen, damit die Warteschlange
 * nicht fuer immer an einem fehlerhaften Stueck haengt.
 */
class Uploader(private val queue: PositionQueue, private val poster: Poster, private val link: TrackerLink, private val batchSize: Int = 500) {

    /** Letzte Stopp-Anweisung des Servers (null = keine). Wird bei jeder angenommenen Meldung neu gesetzt. */
    @Volatile var stopOrder: StopOrder? = null
        private set

    /**
     * (29.11.2026) Beim Server melden, ohne Positionen zu senden (leere Liste): nur um eine Stopp-Anweisung der Wettfahrtleitung zu erfahren.
     * Geraetetest: ohne GPS-Fix (drinnen, Handy in der Tasche) sendet der Tracker nichts und erfuhr deshalb nie vom Stopp - er lief weiter
     * und leerte den Akku. Rueckgabe: true, wenn der Server geantwortet hat.
     */
    fun checkIn(): Boolean {
        val reply = try {
            poster.post(link.positionsUrl, link.token, Fix.batchJson(emptyList()))
        } catch (e: IOException) {
            return false
        }
        if (reply.code !in 200..299) return false
        stopOrder = StopOrder.parse(reply.body)
        return true
    }

    /** Ein Stueck senden. */
    fun flushOnce(): FlushResult {
        val batch = queue.peek(batchSize)
        if (batch.isEmpty()) return FlushResult.Empty
        val reply = try {
            poster.post(link.positionsUrl, link.token, Fix.batchJson(batch))
        } catch (e: IOException) {
            return FlushResult.Retry("keine Verbindung")
        }
        val code = reply.code
        return when {
            code in 200..299 -> { queue.drop(batch.size); stopOrder = StopOrder.parse(reply.body); FlushResult.Sent(batch.size) }
            code == 401 -> FlushResult.Rejected("Token ungueltig - bitte den Link neu einlesen")
            code == 404 -> FlushResult.Rejected("Tracker unbekannt - bitte den Link neu einlesen")
            code == 429 || code >= 500 -> FlushResult.Retry("Server antwortet mit $code")
            code in 400..499 -> { queue.drop(batch.size); FlushResult.Retry("Stueck vom Server abgelehnt ($code), verworfen") }
            else -> FlushResult.Retry("unerwartete Antwort $code")
        }
    }

    /** So lange senden, bis die Warteschlange leer ist oder ein Fehler auftritt. Gibt die Gesamtzahl gesendeter Positionen und das letzte Ergebnis zurueck. */
    fun flushAll(maxBatches: Int = 40): Pair<Int, FlushResult> {
        var total = 0
        var last: FlushResult = FlushResult.Empty
        repeat(maxBatches) {
            last = flushOnce()
            when (val r = last) {
                is FlushResult.Sent -> total += r.count
                else -> return total to last
            }
        }
        return total to last
    }
}
