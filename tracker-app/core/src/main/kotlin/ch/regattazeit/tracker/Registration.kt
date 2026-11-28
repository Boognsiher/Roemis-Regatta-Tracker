package ch.regattazeit.tracker

/**
 * Boots-Registrierung (Segelnummer, Steuermann, Yardstick-Klasse) direkt in der App.
 * (28.11.2026) Vorher ging das nur ueber die Webseite des Tracker-Links im Browser - in der App gab es keinen Hinweis darauf, und ohne
 * Registrierung kommt ein Boot nicht in die Wertung. Deshalb ist die Registrierung jetzt ein fester Schritt: Link -> Registrieren -> START.
 *
 * Server: GET /api/regatta (Klassen + bestehende Registrierungen) und PUT /api/trackers/:id/registration, beides mit dem Tracker-Token.
 * Der Server prueft die Klasse selbst ("Klasse unbekannt") - deshalb kommt die Klassenliste immer vom Server, nie fest aus der App.
 */
data class BoatClass(val id: String, val name: String, val yardstick: Double) {
    /** Anzeige in der Auswahl, z. B. "Laser (YS 113)". Ganze Zahlen ohne ",0". */
    val label: String get() = "$name (YS ${if (yardstick % 1.0 == 0.0) yardstick.toLong().toString() else yardstick.toString()})"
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
