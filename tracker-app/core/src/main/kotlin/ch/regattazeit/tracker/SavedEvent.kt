package ch.regattazeit.tracker

/**
 * (15.12.2026) Eine Anmeldung, die auf diesem Handy gespeichert bleibt: Tracker-Link plus was die App zur Anzeige braucht.
 * Wer sich fuer mehrere Events anmeldet (z. B. Cup ueber Monate und daneben eine normale Regatta), bekommt je Event einen eigenen
 * Tracker. Frueher vergass die App beim Anmelden zum zweiten Event den ersten Link - jetzt bleiben alle in der Liste und sind auswaehlbar.
 * Die Wahrheit (Event, Registrierung) liegt weiter auf dem Server; diese Angaben sind nur der zuletzt bekannte Stand.
 */
data class SavedEvent(
    val link: TrackerLink,
    val eventKey: String? = null,
    val eventName: String? = null,
    val boatName: String? = null,
    val registration: Registration? = null,
    val regSummary: String? = null,
    val regSkipped: Boolean = false,
    val lastUsed: Long = 0L,
) {
    /** Kurztext fuer die Auswahl: "Cup Zürichsee 2027 · SUI 12 Hans" */
    val label: String
        get() {
            val ev = eventName?.takeIf { it.isNotBlank() } ?: "Tracker ${link.trackerId}"
            val boat = boatName?.takeIf { it.isNotBlank() } ?: registration?.sailNo
            return if (boat.isNullOrBlank()) ev else "$ev · $boat"
        }

    /** Eine Zeile, Felder durch Tab getrennt und URL-kodiert (kein JSON-Parser noetig, robust gegen Sonderzeichen). */
    fun toLine(): String = listOf(
        "v1", link.serverUrl, link.trackerId, link.token, eventKey, eventName, boatName,
        registration?.sailNo, registration?.helm, registration?.classId, regSummary,
        if (regSkipped) "1" else "0", lastUsed.toString(),
    ).joinToString("\t") { enc(it) }

    companion object {
        /** Hoechstens so viele Eintraege behalten (die am laengsten nicht benutzten fallen weg). */
        const val MAX = 20

        fun fromLine(line: String): SavedEvent? {
            val f = line.split('\t').map { dec(it) }
            if (f.size < 13 || f[0] != "v1") return null
            val url = f[1] ?: return null
            val id = f[2] ?: return null
            val token = f[3] ?: return null
            val reg = if (f[7] != null && f[9] != null) Registration(f[7]!!, f[8] ?: "", f[9]!!) else null
            return SavedEvent(TrackerLink(url, id, token), f[4], f[5], f[6], reg, f[10], f[11] == "1", f[12]?.toLongOrNull() ?: 0L)
        }

        fun parseList(text: String?): List<SavedEvent> =
            (text ?: "").split('\n').filter { it.isNotBlank() }.mapNotNull { fromLine(it) }

        fun formatList(list: List<SavedEvent>): String = list.joinToString("\n") { it.toLine() }

        /** Fuegt e ein oder ersetzt den Eintrag desselben Trackers (gleicher Server und gleiche ID); neueste zuerst, hoechstens MAX. */
        fun upsert(list: List<SavedEvent>, e: SavedEvent): List<SavedEvent> =
            (listOf(e) + list.filterNot { same(it.link, e.link) }).sortedByDescending { it.lastUsed }.take(MAX)

        fun remove(list: List<SavedEvent>, link: TrackerLink): List<SavedEvent> = list.filterNot { same(it.link, link) }

        fun find(list: List<SavedEvent>, link: TrackerLink): SavedEvent? = list.firstOrNull { same(it.link, link) }

        /** Eintrag zu einem Event-Anmeldelink (gleicher Server, gleicher Schluessel). */
        fun findByEvent(list: List<SavedEvent>, ev: EventLink): SavedEvent? =
            list.firstOrNull { it.eventKey == ev.key && it.link.serverUrl.equals(ev.serverUrl, ignoreCase = true) }

        fun same(a: TrackerLink, b: TrackerLink): Boolean = a.trackerId == b.trackerId && a.serverUrl.equals(b.serverUrl, ignoreCase = true)

        private fun enc(s: String?): String = if (s == null) "-" else "=" + java.net.URLEncoder.encode(s, "UTF-8")
        private fun dec(s: String): String? = if (!s.startsWith("=")) null else try { java.net.URLDecoder.decode(s.substring(1), "UTF-8") } catch (e: IllegalArgumentException) { null }
    }
}
