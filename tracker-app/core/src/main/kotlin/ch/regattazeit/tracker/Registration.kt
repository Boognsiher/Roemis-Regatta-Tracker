package ch.regattazeit.tracker

/**
 * Boots-Registrierung (Segelnummer, Steuermann, Yardstick-Klasse) direkt in der App.
 * (28.11.2026) Vorher ging das nur ueber die Webseite des Tracker-Links im Browser - in der App gab es keinen Hinweis darauf, und ohne
 * Registrierung kommt ein Boot nicht in die Wertung. Deshalb ist die Registrierung jetzt ein fester Schritt: Link -> Registrieren -> START.
 *
 * Server: GET /api/regatta (Klassen + bestehende Registrierungen) und PUT /api/trackers/:id/registration, beides mit dem Tracker-Token.
 * Der Server prueft die Klasse selbst ("Klasse unbekannt") - deshalb kommt die Klassenliste immer vom Server, nie fest aus der App.
 */
/**
 * yardstick = DSV-Zahl der Klasse oder null. (28.11.2026) Seit es mehrere Listen gibt (DSV, ÖSV, Schweiz), haben manche Klassen keine
 * DSV-Zahl. Vorher setzte die App dann still "YS 100" ein - eine erfundene Zahl. Jetzt zeigt sie nur den Namen; welche Liste in der
 * Wertung gilt, entscheidet ohnehin die Wettfahrt auf dem Server.
 */
data class BoatClass(val id: String, val name: String, val yardstick: Double?) {
    /** Anzeige in der Auswahl, z. B. "Laser (YS 113)" oder nur "J/70" ohne DSV-Zahl. Ganze Zahlen ohne ",0". */
    val label: String get() = if (yardstick == null) name else "$name (YS ${if (yardstick % 1.0 == 0.0) yardstick.toLong().toString() else yardstick.toString()})"

    companion object {
        /** Hoechstens so viele Treffer in der Auswahl - mehr ist auf dem Handy nicht bedienbar (Hinweis: genauer suchen). */
        const val MAX_SHOWN = 200

        private fun norm(s: String) = s.lowercase().replace(Regex("[\\s\\-/_.]+"), "")

        /** Wie die Suche der Webseite (public/js/classfilter.js): Gross/Klein, Leer-/Bindestriche egal, alle Woerter muessen vorkommen. */
        fun matches(name: String, query: String): Boolean {
            val words = query.lowercase().split(Regex("\\s+")).filter { it.isNotBlank() }.map { norm(it) }
            val n = norm(name)
            return words.all { n.contains(it) }
        }

        /**
         * Klassen fuer die Auswahl: Treffer der Suche (hoechstens MAX_SHOWN), die gewaehlte Klasse bleibt immer dabei (vorne), damit sie
         * beim Tippen nicht unbemerkt verschwindet. Rueckgabe: angezeigte Klassen und Gesamtzahl der Treffer.
         */
        fun filter(classes: List<BoatClass>, query: String, keepId: String?): Pair<List<BoatClass>, Int> {
            val hits = classes.filter { matches(it.name, query) }
            val shown = hits.take(MAX_SHOWN).toMutableList()
            val keep = classes.firstOrNull { it.id == keepId }
            if (keep != null && keep !in shown) shown.add(0, keep)
            return shown to hits.size
        }
    }
}

data class Registration(val sailNo: String, val helm: String, val classId: String) {

    companion object {
        // Gleiche Laengen wie der Server (regatta.registerBoat schneidet dort ab) - so sieht man vor dem Speichern, was gespeichert wird.
        const val MAX_SAIL = 20
        const val MAX_HELM = 60

        /**
         * Prueft die Eingaben. Rueckgabe: Fehlermeldung fuer den Nutzer oder null, wenn alles passt.
         * Segelnummer und Klasse sind Pflicht (ohne sie ist das Boot in der Rangliste nicht zuzuordnen), der Name ist freiwillig.
         */
        fun validate(sailNo: String, classId: String?, classes: List<BoatClass>): String? = when {
            sailNo.isBlank() -> "Bitte die Segelnummer eintragen"
            classes.isEmpty() -> "Die Wettfahrtleitung hat noch keine Klassen angelegt - bitte dort melden"
            classId.isNullOrBlank() || classes.none { it.id == classId } -> "Bitte die Klasse wählen"
            else -> null
        }

        /** Saubere Werte wie der Server sie speichert (getrimmt, gekuerzt). */
        fun of(sailNo: String, helm: String, classId: String) =
            Registration(sailNo.trim().take(MAX_SAIL), helm.trim().take(MAX_HELM), classId)
    }

    /** Body fuer PUT /api/trackers/:id/registration. */
    fun toJson(): String = """{"sailNo":${jsonString(sailNo)},"helm":${jsonString(helm)},"classId":${jsonString(classId)}}"""

    /** Kurzanzeige in der App, z. B. "SUI 12 · Hans Muster · Laser (YS 113)". */
    fun summary(classes: List<BoatClass>): String {
        val cls = classes.firstOrNull { it.id == classId }?.label ?: "Klasse ?"
        return listOf(sailNo, helm, cls).filter { it.isNotBlank() }.joinToString(" · ")
    }
}

/** JSON-String mit Escaping (ohne Bibliothek, wie im Rest des Kerns). */
internal fun jsonString(s: String): String {
    val sb = StringBuilder("\"")
    for (ch in s) {
        when {
            ch == '"' -> sb.append("\\\"")
            ch == '\\' -> sb.append("\\\\")
            ch == '\n' -> sb.append("\\n")
            ch == '\r' -> sb.append("\\r")
            ch == '\t' -> sb.append("\\t")
            ch < ' ' -> sb.append(String.format("\\u%04x", ch.code))
            else -> sb.append(ch)
        }
    }
    return sb.append('"').toString()
}
