package ch.regattazeit.tracker.app

import android.content.Context
import ch.regattazeit.tracker.Registration
import ch.regattazeit.tracker.TrackerLink

/** Gespeicherte Einstellungen: der eingelesene Tracker-Link, der Name des Boots und ob der Tracker laufen soll (fuer den Neustart des Dienstes). */
object Prefs {
    private const val FILE = "tracker"

    private fun sp(c: Context) = c.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    fun link(c: Context): TrackerLink? {
        val p = sp(c)
        val url = p.getString("serverUrl", null) ?: return null
        val id = p.getString("trackerId", null) ?: return null
        val token = p.getString("token", null) ?: return null
        return TrackerLink(url, id, token)
    }

    /** Speichert einen neuen Link. Gehoert er zu einem anderen Tracker als vorher, wird der Puffer der alten Positionen geloescht (sie gehoeren zu einem anderen Boot). */
    fun setLink(c: Context, link: TrackerLink) {
        // (28.11.2026) Vergleich mit der zuletzt benutzten Tracker-ID statt mit link(c): nach "Anderen Link einrichten" (clearLink) ist link(c) null,
        // dadurch blieb der Puffer des alten Boots stehen und wurde unter dem NEUEN Tracker hochgeladen.
        val oldId = sp(c).getString("trackerId", null)
        val e = sp(c).edit()
        if (oldId != null && oldId != link.trackerId) {
            java.io.File(c.filesDir, QUEUE_FILE).delete()
            clearRegistration(e)                                    // Registrierung gehoert zum alten Boot
        }
        e.putString("serverUrl", link.serverUrl).putString("trackerId", link.trackerId).putString("token", link.token)
            .remove("boatName").remove("eventKey").apply()
    }

    /**
     * (29.11.2026) Anmelde-Schluessel des Events, ueber das dieser Tracker angelegt wurde (null = per Tracker-Link eingerichtet).
     * Derselbe Event-Link fragt dann nicht erneut "Fuer ein Event anmelden?" - Android liefert den urspruenglichen Link nach einem
     * Neustart der App noch einmal aus (Geraetetest: nach dem Update erschien die Frage wieder, obwohl das Boot angemeldet war).
     */
    fun eventKey(c: Context): String? = sp(c).getString("eventKey", null)
    fun setEventKey(c: Context, key: String) = sp(c).edit().putString("eventKey", key).apply()

    // ---- Boots-Registrierung (28.11.2026): Zwischenspeicher der Server-Angaben, damit die App sie auch ohne Netz anzeigt ----

    /** Gespeicherte Registrierung als Kurztext ("SUI 12 · Hans · Laser (YS 113)") oder null. Die Wahrheit liegt auf dem Server. */
    fun registrationSummary(c: Context): String? = sp(c).getString("regSummary", null)

    fun registration(c: Context): Registration? {
        val p = sp(c)
        val sail = p.getString("regSail", null) ?: return null
        val cls = p.getString("regClass", null) ?: return null
        return Registration(sail, p.getString("regHelm", "") ?: "", cls)
    }

    fun setRegistration(c: Context, r: Registration?, summary: String?) {
        val e = sp(c).edit()
        if (r == null) clearRegistration(e)
        else e.putString("regSail", r.sailNo).putString("regHelm", r.helm).putString("regClass", r.classId).putString("regSummary", summary)
        e.apply()
    }

    /** "Ohne Registrierung weiter" (z. B. Training nur fuer die Live-Karte): Formular nicht erneut aufdraengen. */
    fun registrationSkipped(c: Context): Boolean = sp(c).getBoolean("regSkipped", false)
    fun setRegistrationSkipped(c: Context, v: Boolean) = sp(c).edit().putBoolean("regSkipped", v).apply()

    private fun clearRegistration(e: android.content.SharedPreferences.Editor) {
        e.remove("regSail").remove("regHelm").remove("regClass").remove("regSummary").remove("regSkipped")
    }

    /**
     * Vergisst den Link. Die Tracker-ID bleibt bewusst gespeichert (ohne serverUrl/token ist link() trotzdem null): setLink() erkennt daran,
     * ob der Puffer zum gleichen Boot gehoert (dann bleibt er, ungesendete Positionen gehen nicht verloren) oder zu einem anderen (dann geloescht).
     * Geloescht wird erst in setLink() und nicht hier, weil ein noch laufender letzter Sendeversuch des Dienstes die Datei sonst neu schreiben koennte.
     */
    fun clearLink(c: Context) {
        sp(c).edit().remove("serverUrl").remove("token").remove("boatName").remove("eventKey").putBoolean("running", false).apply()
    }

    fun boatName(c: Context): String? = sp(c).getString("boatName", null)
    fun setBoatName(c: Context, v: String) = sp(c).edit().putString("boatName", v).apply()

    fun running(c: Context): Boolean = sp(c).getBoolean("running", false)

    /** (29.11.2026) Wann START gedrueckt wurde (ms): ein Stopp der Wettfahrtleitung gilt nur fuer Tracker, die vorher gestartet wurden. */
    fun startedAt(c: Context): Long = sp(c).getLong("startedAt", 0L)
    fun setStartedAt(c: Context, v: Long) = sp(c).edit().putLong("startedAt", v).apply()
    fun setRunning(c: Context, v: Boolean) = sp(c).edit().putBoolean("running", v).apply()

    /** Hinweis zur Akku-Optimierung nur einmal zeigen. */
    fun batteryHintShown(c: Context): Boolean = sp(c).getBoolean("batteryHint", false)
    fun setBatteryHintShown(c: Context) = sp(c).edit().putBoolean("batteryHint", true).apply()

    const val QUEUE_FILE = "queue.txt"
}
