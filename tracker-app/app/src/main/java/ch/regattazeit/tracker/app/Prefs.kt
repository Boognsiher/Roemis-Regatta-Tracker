package ch.regattazeit.tracker.app

import android.content.Context
import ch.regattazeit.tracker.Registration
import ch.regattazeit.tracker.SavedEvent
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
            swapQueue(c, oldId, link.trackerId)                     // (15.12.2026) Puffer eines gespeicherten Events aufheben statt loeschen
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
    fun clearLink(c: Context, keep: Boolean = true) {
        // (15.12.2026) Den bisherigen Link nicht vergessen, sondern in "Meine Events" ablegen (ausser er gilt nicht mehr: keep = false)
        link(c)?.let { if (keep) rememberCurrent(c) else forgetEvent(c, it) }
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

    // ---- Meine Events (15.12.2026): alle Anmeldungen dieses Handys bleiben gespeichert und auswaehlbar ----

    fun savedEvents(c: Context): List<SavedEvent> = SavedEvent.parseList(sp(c).getString("savedEvents", null))
    private fun setSavedEvents(c: Context, list: List<SavedEvent>) = sp(c).edit().putString("savedEvents", SavedEvent.formatList(list)).apply()

    /** Der aktive Tracker als Eintrag (mit dem zuletzt bekannten Event-Namen), oder null ohne Link. */
    fun currentAsSaved(c: Context, eventName: String? = null): SavedEvent? {
        val l = link(c) ?: return null
        val old = SavedEvent.find(savedEvents(c), l)
        return SavedEvent(l, eventKey(c) ?: old?.eventKey, eventName ?: old?.eventName, boatName(c) ?: old?.boatName,
            registration(c), registrationSummary(c), registrationSkipped(c), System.currentTimeMillis())
    }

    /** Aktiven Tracker in der Liste ablegen bzw. aktualisieren (eventName = null behaelt den gespeicherten Namen). */
    fun rememberCurrent(c: Context, eventName: String? = null) {
        val e = currentAsSaved(c, eventName) ?: return
        setSavedEvents(c, SavedEvent.upsert(savedEvents(c), e))
    }

    /** Eintrag entfernen; ein aufgehobener Puffer dieses Trackers wird mitgeloescht (der aktive bleibt unberuehrt). */
    fun forgetEvent(c: Context, l: TrackerLink) {
        setSavedEvents(c, SavedEvent.remove(savedEvents(c), l))
        if (link(c)?.let { SavedEvent.same(it, l) } != true) queueFileOf(c, l.trackerId).delete()
    }

    /**
     * Gespeichertes Event aktiv machen: den bisherigen Tracker ablegen, Link und letzten bekannten Stand des gewaehlten uebernehmen.
     * Nur bei gestopptem Tracker aufrufen (der Puffer wird umbenannt, der Dienst darf ihn nicht gleichzeitig schreiben).
     */
    fun activate(c: Context, e: SavedEvent) {
        rememberCurrent(c)
        setLink(c, e.link)                    // tauscht den Puffer, loescht die Registrierung des alten Boots
        val ed = sp(c).edit()
        e.eventKey?.let { ed.putString("eventKey", it) }
        e.boatName?.let { ed.putString("boatName", it) }
        val r = e.registration
        if (r != null) ed.putString("regSail", r.sailNo).putString("regHelm", r.helm).putString("regClass", r.classId).putString("regSummary", e.regSummary)
        ed.putBoolean("regSkipped", e.regSkipped).apply()
        rememberCurrent(c, e.eventName)        // Zeitstempel "zuletzt benutzt" auffrischen
    }

    private fun queueFileOf(c: Context, trackerId: String) = java.io.File(c.filesDir, "queue_" + trackerId.replace(Regex("[^A-Za-z0-9_-]"), "_") + ".txt")

    /**
     * Ungesendete Positionen gehoeren zum Tracker: beim Wechsel den Puffer des alten Trackers aufheben, wenn er in "Meine Events" steht
     * (sonst wie frueher loeschen), und einen aufgehobenen Puffer des neuen zurueckholen. Er wird gesendet, sobald der Tracker wieder laeuft.
     */
    private fun swapQueue(c: Context, oldId: String, newId: String) {
        val active = java.io.File(c.filesDir, QUEUE_FILE)
        val keepOld = savedEvents(c).any { it.link.trackerId == oldId }
        if (keepOld && active.exists() && active.length() > 0) {
            val dest = queueFileOf(c, oldId)
            dest.delete()
            if (!active.renameTo(dest)) active.delete()
        } else active.delete()
        val stored = queueFileOf(c, newId)
        if (stored.exists() && !stored.renameTo(active)) stored.delete()
    }
}
