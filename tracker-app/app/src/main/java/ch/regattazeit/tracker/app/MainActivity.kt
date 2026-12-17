package ch.regattazeit.tracker.app

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import android.text.Editable
import android.text.TextWatcher
import android.view.View
import android.view.inputmethod.InputMethodManager
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.Spinner
import android.widget.TextView
import android.widget.Toast
import androidx.core.content.ContextCompat
import ch.regattazeit.tracker.BoatClass
import ch.regattazeit.tracker.EventLink
import ch.regattazeit.tracker.PositionQueue
import ch.regattazeit.tracker.Registration
import ch.regattazeit.tracker.SavedEvent
import ch.regattazeit.tracker.TrackerLink
import ch.regattazeit.tracker.R
import ch.regattazeit.tracker.looksLikeEmail
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import java.io.File
import kotlin.concurrent.thread

/**
 * Eine Seite, drei Zustaende: 1. Link einrichten (einfuegen oder QR-Code), 2. Boot registrieren, 3. START/STOPP mit Status.
 * Die Karte gibt es nur im Browser (Knopf "Karte im Browser oeffnen").
 * (28.11.2026) Registrierung als fester zweiter Schritt: vorher ging sie nur ueber die Webseite des Links, und wer das nicht wusste,
 * segelte ohne Wertung. "Ohne Registrierung weiter" bleibt moeglich (Training nur fuer die Live-Karte), dann steht ueber START rot,
 * dass das Boot nicht gewertet wird.
 * (29.11.2026) Event-QR-Code / Anmelde-Link (https://regattazeit.ch/anmelden.html?k=...): dasselbe Formular dient als Anmeldung zum Event.
 * Der Server legt den Tracker an und gibt den Tracker-Link zurueck - danach ist die App eingerichtet und registriert (direkt START).
 */
class MainActivity : Activity() {

    private val ui = Handler(Looper.getMainLooper())
    private lateinit var tvBoat: TextView
    private lateinit var tvStatus: TextView
    private lateinit var tvMessage: TextView
    private lateinit var setupGroup: View
    private lateinit var runGroup: View
    private lateinit var btnToggle: Button
    private lateinit var etLink: EditText

    // ---- Registrierung ----
    private lateinit var regGroup: View
    private lateinit var etSail: EditText
    private lateinit var etHelm: EditText
    private lateinit var spClass: Spinner
    private lateinit var tvRegMsg: TextView
    private lateinit var btnRegSave: Button
    private lateinit var btnRegSkip: Button
    private lateinit var tvReg: TextView
    private lateinit var btnRegEdit: Button
    private var classes: List<BoatClass> = emptyList()          // alle Klassen vom Server
    private var shownClasses: List<BoatClass> = emptyList()     // davon in der Auswahl angezeigt (Suchtreffer)
    private lateinit var etClassQuery: EditText
    private lateinit var tvClassHint: TextView
    private var regEditing = false        // Formular von Hand geoeffnet ("Registrierung aendern")
    private var regBusy = false           // Laden/Speichern laeuft
    private var regOffline = false        // letzter Abgleich mit dem Server ging nicht (Anzeige = zwischengespeicherter Stand)
    private var linkProblem: String? = null   // Server lehnt den Link ab (401/404): rot ueber START statt eines veralteten "Registriert"

    // ---- Event wechseln (03.12.2026): registriertes Boot an einem anderen Event teilnehmen lassen, Tracker bleibt derselbe ----
    private lateinit var switchEventGroup: View
    private lateinit var tvCurrentEvent: TextView
    private lateinit var btnScanEvent: Button
    private lateinit var etEventLink: EditText
    private lateinit var btnSwitchEvent: Button
    private lateinit var tvSwitchEventMsg: TextView
    private var currentEventName: String? = null     // Name des Events, dem dieses Boot laut Server zugeordnet ist (null = keinem)
    private var currentEventKnown = false             // true erst nach erfolgreichem Laden (bei Fehler ausblenden statt veralteten Stand zeigen)
    private var switchBusy = false

    // ---- Meine Events (15.12.2026): alle Anmeldungen dieses Handys, eine davon aktiv ----
    private lateinit var savedEventsGroup: View
    private lateinit var savedEventsList: LinearLayout
    private var savedEventsShown: String? = null      // zuletzt gezeichnete Liste (nur neu aufbauen, wenn sie sich aendert)

    // ---- Anmeldung zu einem Event (Event-QR-Code) ----
    private var pendingEvent: EventLink? = null      // gescannter Anmelde-Link; solange gesetzt, ist das Formular die Event-Anmeldung
    private var eventInfo: Net.EventInfo? = null     // Name, Klassen usw. des Events (null = wird geladen)
    private lateinit var etEmail: EditText
    private lateinit var tvRegTitle: TextView
    private lateinit var tvRegIntro: TextView
    private lateinit var cbConsent: CheckBox
    private lateinit var tvPrivacy: TextView

    private val tick = object : Runnable {
        override fun run() {
            render()
            ui.postDelayed(this, 1000)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)
        tvBoat = findViewById(R.id.tvBoat)
        tvStatus = findViewById(R.id.tvStatus)
        tvMessage = findViewById(R.id.tvMessage)
        setupGroup = findViewById(R.id.setupGroup)
        runGroup = findViewById(R.id.runGroup)
        btnToggle = findViewById(R.id.btnToggle)
        etLink = findViewById(R.id.etLink)

        findViewById<Button>(R.id.btnConnect).setOnClickListener { connect(etLink.text.toString()) }
        findViewById<Button>(R.id.btnScan).setOnClickListener { scan() }
        btnToggle.setOnClickListener { toggle() }
        findViewById<Button>(R.id.btnMap).setOnClickListener {
            Prefs.link(this)?.let { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(it.mapUrl))) }
        }
        findViewById<Button>(R.id.btnReset).setOnClickListener {
            if (TrackingStatus.running) stopService(Intent(this, TrackingService::class.java).setAction(TrackingService.ACTION_STOP))
            Prefs.clearLink(this, keep = linkProblem == null)       // bleibt unter "Meine Events", ausser der Link gilt nicht mehr
            regEditing = false
            linkProblem = null
            currentEventName = null
            currentEventKnown = false
            render()
        }

        regGroup = findViewById(R.id.regGroup)
        etSail = findViewById(R.id.etSail)
        etHelm = findViewById(R.id.etHelm)
        spClass = findViewById(R.id.spClass)
        tvRegMsg = findViewById(R.id.tvRegMsg)
        btnRegSave = findViewById(R.id.btnRegSave)
        btnRegSkip = findViewById(R.id.btnRegSkip)
        tvReg = findViewById(R.id.tvReg)
        btnRegEdit = findViewById(R.id.btnRegEdit)
        etEmail = findViewById(R.id.etEmail)
        tvRegTitle = findViewById(R.id.tvRegTitle)
        tvRegIntro = findViewById(R.id.tvRegIntro)
        cbConsent = findViewById(R.id.cbConsent)
        tvPrivacy = findViewById(R.id.tvPrivacy)
        tvPrivacy.setOnClickListener {
            val url = pendingEvent?.privacyUrl ?: "https://regattazeit.ch/impressum.html#datenschutz"
            try { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) } catch (e: Exception) { Toast.makeText(this, url, Toast.LENGTH_LONG).show() }
        }
        etClassQuery = findViewById(R.id.etClassQuery)
        tvClassHint = findViewById(R.id.tvClassHint)
        etClassQuery.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
            override fun afterTextChanged(s: Editable?) { setClassChoices(currentFormClass()) }
        })
        setClassChoices(null)
        btnRegSave.setOnClickListener { saveRegistration() }
        btnRegSkip.setOnClickListener {
            if (pendingEvent != null) { cancelEvent(); return@setOnClickListener }
            // Beim Aendern einer bestehenden Registrierung ist das "Abbrechen"; sonst bewusst ohne Wertung weiter.
            if (Prefs.registration(this) == null) Prefs.setRegistrationSkipped(this, true)
            regEditing = false
            hideKeyboard()
            render()
        }
        btnRegEdit.setOnClickListener {
            regEditing = true
            fillForm(Prefs.registration(this), force = true)
            tvRegMsg.text = ""
            render()
            if (classes.isEmpty()) loadRegatta()
        }

        switchEventGroup = findViewById(R.id.switchEventGroup)
        tvCurrentEvent = findViewById(R.id.tvCurrentEvent)
        btnScanEvent = findViewById(R.id.btnScanEvent)
        etEventLink = findViewById(R.id.etEventLink)
        btnSwitchEvent = findViewById(R.id.btnSwitchEvent)
        tvSwitchEventMsg = findViewById(R.id.tvSwitchEventMsg)
        btnScanEvent.setOnClickListener { scanEventLink() }
        btnSwitchEvent.setOnClickListener { switchEvent() }

        savedEventsGroup = findViewById(R.id.savedEventsGroup)
        savedEventsList = findViewById(R.id.savedEventsList)

        handleLinkIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleLinkIntent(intent)
    }

    /**
     * (28.11.2026) Angetippter Tracker-Link (App Link https://regattazeit.ch/t/...): direkt verbinden, ohne Kopieren und Einfuegen.
     * Gleicher Tracker wie gespeichert: nichts tun. Anderer Tracker: erst fragen (sonst wechselt ein versehentlich angetippter Link
     * mitten in der Wettfahrt das Boot) und einen laufenden Tracker dabei stoppen.
     */
    private fun handleLinkIntent(intent: Intent?) {
        if (intent?.action != Intent.ACTION_VIEW) return
        // Aus der Liste der letzten Apps geoeffnet: das ist der alte Link, kein neues Antippen - nicht noch einmal auswerten
        if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return
        val text = intent.dataString ?: return
        intent.data = null                                     // nicht erneut auswerten (Drehen, Zurueckkehren)
        EventLink.parse(text)?.let { openEvent(it); return }
        val link = TrackerLink.parse(text)
        if (link == null) {
            Toast.makeText(this, "Das ist kein gültiger Tracker-Link", Toast.LENGTH_LONG).show()
            return
        }
        val current = Prefs.link(this)
        val saved = SavedEvent.find(Prefs.savedEvents(this), link)?.takeIf { it.link.token == link.token }
        when {
            current == null -> connect(text)
            current.trackerId == link.trackerId && current.token == link.token -> Toast.makeText(this, "Dieser Tracker ist schon eingerichtet", Toast.LENGTH_SHORT).show()
            saved != null -> askSwitchTo(saved)                    // schon unter "Meine Events": nur auswaehlen
            else -> AlertDialog.Builder(this)
                .setTitle("Anderen Tracker einrichten?")
                .setMessage("Die App ist schon mit \"${Prefs.boatName(this) ?: current.trackerId}\" verbunden." +
                    (if (TrackingStatus.running) " Der laufende Tracker wird gestoppt." else "") + " Mit dem neuen Link verbinden?")
                .setPositiveButton("Verbinden") { _, _ ->
                    if (TrackingStatus.running) startService(Intent(this, TrackingService::class.java).setAction(TrackingService.ACTION_STOP))
                    Prefs.clearLink(this)
                    connect(text)
                }
                .setNegativeButton("Abbrechen", null)
                .show()
        }
    }

    override fun onResume() {
        super.onResume()
        tick.run()
        // Registrierung vom Server auffrischen (die Wettfahrtleitung kann sie im Admin-Bereich aendern oder loeschen)
        if (Prefs.link(this) != null) loadRegatta()
    }

    override fun onPause() {
        ui.removeCallbacks(tick)
        super.onPause()
    }

    // ---- Einrichtung ----

    private fun connect(text: String) {
        EventLink.parse(text)?.let { openEvent(it); return }          // Event-QR-Code: Anmeldung statt Verbinden
        val link = TrackerLink.parse(text)
        if (link == null) {
            Toast.makeText(this, "Das ist weder ein Tracker-Link (…/t/…?token=…) noch ein Event-Link (…/anmelden.html?k=…)", Toast.LENGTH_LONG).show()
            return
        }
        val saved = SavedEvent.find(Prefs.savedEvents(this), link)
        if (saved != null && saved.link.token == link.token && Prefs.link(this) == null) {
            etLink.setText("")
            switchTo(saved)                                         // bekannter Tracker: letzten Stand (Event, Registrierung) uebernehmen
            return
        }
        pendingEvent = null
        eventInfo = null
        Prefs.setLink(this, link)
        etLink.setText("")
        hideKeyboard()
        regEditing = false
        linkProblem = null
        regOffline = false
        currentEventName = null
        currentEventKnown = false
        etSail.setText("")
        etHelm.setText("")
        // Suche und Klassenwahl des vorherigen Trackers nicht mitnehmen (Geraetetest 28.11.2026: nach dem Wechsel stand noch
        // "optimist" im Suchfeld und die alte Klasse war vorgewaehlt). Erst leeren (TextWatcher), dann Auswahl ohne Vorgabe neu fuellen.
        etClassQuery.setText("")
        setClassChoices(null)
        loadRegatta()                       // Schritt 2: Klassen und ggf. bestehende Registrierung holen
        // Namen des Boots holen (nur zur Anzeige und als Pruefung, ob der Link stimmt)
        thread {
            val name = Net.fetchBoatName(link)
            runOnUiThread {
                if (name != null) Prefs.setBoatName(this, name)
                else Toast.makeText(this, "Server nicht erreichbar oder Link ungültig - der Tracker kann trotzdem gestartet werden", Toast.LENGTH_LONG).show()
                render()
            }
        }
        render()
    }

    // ---- Anmeldung zu einem Event ----

    /**
     * Event-Link gescannt, eingefuegt oder angetippt. Ist schon ein Tracker eingerichtet, erst fragen (die Anmeldung legt einen neuen
     * Tracker an; ein laufender Tracker wird gestoppt) - sonst wechselt ein versehentlich gescannter Code mitten in der Wettfahrt das Boot.
     */
    private fun openEvent(ev: EventLink) {
        val current = Prefs.link(this)
        // (15.12.2026) Schon fuer dieses Event angemeldet (anderer gespeicherter Tracker): dorthin wechseln statt neu anmelden
        val saved = SavedEvent.findByEvent(Prefs.savedEvents(this), ev)
        if (saved != null && (current == null || !SavedEvent.same(saved.link, current))) {
            AlertDialog.Builder(this)
                .setTitle("Schon angemeldet")
                .setMessage("Für dieses Event ist auf diesem Handy schon ein Boot angemeldet: ${saved.label}. Dorthin wechseln?")
                .setPositiveButton("Wechseln") { _, _ -> switchTo(saved) }
                .setNeutralButton("Neu anmelden") { _, _ -> if (current == null) startEvent(ev) else confirmNewSignup(ev, current) }
                .setNegativeButton("Abbrechen", null)
                .show()
            return
        }
        if (current == null) { startEvent(ev); return }
        if (Prefs.eventKey(this) == ev.key) {
            Toast.makeText(this, "Für dieses Event ist auf diesem Handy schon ein Boot angemeldet (${Prefs.boatName(this) ?: current.trackerId}). Für ein weiteres Boot: „Weiteres Event / anderen Link einrichten“ und den Code nochmals scannen.", Toast.LENGTH_LONG).show()
            return
        }
        confirmNewSignup(ev, current)
    }

    private fun confirmNewSignup(ev: EventLink, current: TrackerLink) {
        AlertDialog.Builder(this)
            .setTitle("Für ein Event anmelden?")
            .setMessage("Die App ist schon mit \"${Prefs.boatName(this) ?: current.trackerId}\" verbunden." +
                (if (TrackingStatus.running) " Der laufende Tracker wird gestoppt." else "") +
                " Die Anmeldung legt einen neuen Tracker für dieses Event an. Der bisherige bleibt unter „Meine Events“ auswählbar.")
            .setPositiveButton("Anmelden") { _, _ ->
                if (TrackingStatus.running) startService(Intent(this, TrackingService::class.java).setAction(TrackingService.ACTION_STOP))
                Prefs.clearLink(this)
                startEvent(ev)
            }
            .setNegativeButton("Abbrechen", null)
            .show()
    }

    private fun startEvent(ev: EventLink) {
        pendingEvent = ev
        eventInfo = null
        classes = emptyList()
        regEditing = false
        linkProblem = null
        etLink.setText("")
        etSail.setText("")
        etHelm.setText("")
        etEmail.setText("")
        cbConsent.isChecked = false
        etClassQuery.setText("")
        setClassChoices(null)
        tvRegMsg.text = ""
        hideKeyboard()
        loadEvent()
    }

    private fun cancelEvent() {
        pendingEvent = null
        eventInfo = null
        classes = emptyList()
        setClassChoices(null)
        tvRegMsg.text = ""
        hideKeyboard()
        render()
    }

    private fun loadEvent() {
        val ev = pendingEvent ?: return
        if (regBusy) return
        regBusy = true
        render()
        thread {
            val result = try { Result.success(Net.fetchEvent(ev)) } catch (e: Exception) { Result.failure(e) }
            runOnUiThread {
                regBusy = false
                if (pendingEvent != ev) return@runOnUiThread
                result.onSuccess { info ->
                    eventInfo = info
                    classes = info.classes
                    setClassChoices(currentFormClass())
                    tvRegMsg.text = when {
                        !info.open -> "Die Anmeldung für dieses Event ist geschlossen - bitte bei der Wettfahrtleitung melden."
                        info.classes.isEmpty() -> "Die Wettfahrtleitung hat noch keine Klassen angelegt - bitte dort melden."
                        !info.allowNoEmail && !info.mailReady -> "Die Anmeldung ist noch nicht eingerichtet - bitte bei der Wettfahrtleitung melden."
                        else -> ""
                    }
                }.onFailure { e -> tvRegMsg.text = (e as? Net.NetError)?.message ?: "Server nicht erreichbar" }
                render()
            }
        }
    }

    private fun submitEvent() {
        val ev = pendingEvent ?: return
        val info = eventInfo
        if (info == null) { loadEvent(); return }                 // Event noch nicht geladen (z. B. offline): erst laden
        if (!info.open) { tvRegMsg.text = "Die Anmeldung für dieses Event ist geschlossen"; return }
        val classId = currentFormClass()
        val error = Registration.validate(etSail.text.toString(), classId, classes)
        if (error != null) { tvRegMsg.text = error; return }
        val email = if (info.mailReady) etEmail.text.toString().trim() else ""
        if (email.isEmpty() && !info.allowNoEmail) { tvRegMsg.text = "Für dieses Event ist eine Mail-Adresse nötig"; return }
        if (email.isNotEmpty() && !looksLikeEmail(email)) { tvRegMsg.text = "Bitte eine gültige Mail-Adresse eingeben (oder das Feld leer lassen)"; return }
        if (!cbConsent.isChecked) { tvRegMsg.text = "Bitte der Datenschutzerklärung zustimmen (Häkchen)"; return }
        val r = Registration.of(etSail.text.toString(), etHelm.text.toString(), classId!!)
        regBusy = true
        tvRegMsg.text = ""
        render()
        thread {
            val result = try { Result.success(Net.signupEvent(ev, r, email, cbConsent.isChecked)) } catch (e: Exception) { Result.failure(e) }
            runOnUiThread {
                regBusy = false
                if (pendingEvent != ev) return@runOnUiThread
                result.onSuccess { res ->
                    val link = res.link?.let { TrackerLink.parse(it) }
                    if (link == null) {
                        // Mail-Pflicht: der Link kommt nur per Mail - auf diesem Handy oeffnen und antippen
                        pendingEvent = null
                        eventInfo = null
                        hideKeyboard()
                        AlertDialog.Builder(this)
                            .setTitle("Angemeldet")
                            .setMessage("Dein Tracker-Link wurde an ${res.email ?: email} geschickt. Öffne die Mail auf diesem Handy und tippe den Link an - dann ist die App eingerichtet.")
                            .setPositiveButton("OK", null)
                            .show()
                    } else {
                        val summary = r.summary(classes)
                        pendingEvent = null
                        eventInfo = null
                        Prefs.setLink(this, link)
                        Prefs.setEventKey(this, ev.key)
                        Prefs.setRegistration(this, r, summary)
                        Prefs.setRegistrationSkipped(this, false)
                        Prefs.setBoatName(this, "${r.sailNo} ${r.helm}".trim())
                        Prefs.rememberCurrent(this, info.name)
                        currentEventName = info.name
                        hideKeyboard()
                        Toast.makeText(this, "Angemeldet bei \"${info.name}\": $summary" + (if (res.email != null) " - der Link ging auch an ${res.email}" else ""), Toast.LENGTH_LONG).show()
                    }
                }.onFailure { e -> tvRegMsg.text = (e as? Net.NetError)?.message ?: "Server nicht erreichbar - Internet prüfen und erneut senden" }
                render()
            }
        }
    }

    // ---- Registrierung ----

    /** Laedt Klassen und die Registrierung dieses Trackers vom Server; der Server ist die Wahrheit (die Wettfahrtleitung kann aendern). */
    private fun loadRegatta() {
        val link = Prefs.link(this) ?: return
        if (regBusy) return
        regBusy = true
        render()
        thread {
            val result = try { Result.success(Net.fetchRegatta(link)) } catch (e: Exception) { Result.failure(e) }
            runOnUiThread {
                regBusy = false
                if (Prefs.link(this)?.trackerId != link.trackerId) return@runOnUiThread       // inzwischen anderer Link
                result.onSuccess { info ->
                    regOffline = false
                    linkProblem = null
                    currentEventName = info.eventName
                    currentEventKnown = true
                    val typedClass = currentFormClass()        // VOR dem Austausch der Liste lesen (Index passt nur zur alten Liste)
                    classes = info.classes
                    Prefs.setRegistration(this, info.mine, info.mine?.summary(info.classes))
                    setClassChoices(if (regEditing || info.mine == null) typedClass ?: info.mine?.classId else info.mine.classId)
                    fillForm(info.mine, force = false)
                    Prefs.rememberCurrent(this, info.eventName)      // aktiver Tracker steht immer in "Meine Events", mit aktuellem Namen
                    tvRegMsg.text = if (info.classes.isEmpty()) "Die Wettfahrtleitung hat noch keine Klassen angelegt - bitte dort melden oder ohne Registrierung weiter." else ""
                }.onFailure { e ->
                    val ne = e as? Net.NetError
                    tvRegMsg.text = ne?.message ?: "Server nicht erreichbar"
                    currentEventKnown = false
                    if (ne != null && ne.linkRejected) {
                        // Der Link gilt nicht mehr (Tracker geloescht oder Token neu): eine gespeicherte Registrierung ist dann wertlos -
                        // auf dem Test-Geraet zeigte die App sonst weiter gruen "Registriert" fuer einen Tracker, den es nicht mehr gab.
                        Prefs.setRegistration(this, null, null)
                        linkProblem = ne.message
                        regOffline = false
                    } else {
                        regOffline = true                       // nur offline: letzter bekannter Stand bleibt sichtbar
                    }
                }
                render()
            }
        }
    }

    /** Aktuell gewaehlte Klasse im Formular (null = "Klasse waehlen"). Index bezieht sich auf die angezeigten Klassen (Suchtreffer). */
    private fun currentFormClass(): String? {
        val i = spClass.selectedItemPosition
        return if (i > 0 && i - 1 < shownClasses.size) shownClasses[i - 1].id else null
    }

    /**
     * Auswahl neu fuellen: alle Klassen, gefiltert durch das Suchfeld (28.11.2026: mit vollstaendigen Yardstick-Listen sind es Tausende -
     * ohne Suche auf dem Handy nicht bedienbar). selectId bleibt immer in der Liste und gewaehlt.
     */
    private fun setClassChoices(selectId: String?) {
        val query = etClassQuery.text.toString()
        val (shown, total) = BoatClass.filter(classes, query, selectId)
        shownClasses = shown
        val labels = listOf(if (classes.isEmpty()) "Keine Klassen geladen" else "Klasse wählen …") + shown.map { it.label }
        val adapter = ArrayAdapter(this, android.R.layout.simple_spinner_item, labels)
        adapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item)
        spClass.adapter = adapter
        val idx = shown.indexOfFirst { it.id == selectId }
        spClass.setSelection(if (idx >= 0) idx + 1 else 0)
        tvClassHint.text = when {
            classes.isEmpty() -> ""
            query.isBlank() -> if (total > BoatClass.MAX_SHOWN) "$total Klassen – Namen eintippen zum Suchen" else ""
            total == 0 -> "Keine Klasse gefunden – anders schreiben oder bei der Wettfahrtleitung melden"
            total > BoatClass.MAX_SHOWN -> "$total Treffer – genauer suchen"
            else -> "$total Treffer"
        }
    }

    /** Formular mit einer Registrierung fuellen; ohne force nur, wenn noch nichts eingetippt ist (Eingaben nicht ueberschreiben). */
    private fun fillForm(r: Registration?, force: Boolean) {
        if (r == null) return
        if (force || etSail.text.isBlank()) etSail.setText(r.sailNo)
        if (force || etHelm.text.isBlank()) etHelm.setText(r.helm)
        if (classes.any { it.id == r.classId } && (force || spClass.selectedItemPosition == 0)) setClassChoices(r.classId)
    }

    private fun saveRegistration() {
        if (pendingEvent != null) { submitEvent(); return }
        val link = Prefs.link(this) ?: return
        if (classes.isEmpty()) { loadRegatta(); return }          // Klassen noch nicht geladen (z. B. offline): erst laden
        val classId = currentFormClass()
        val error = Registration.validate(etSail.text.toString(), classId, classes)
        if (error != null) { tvRegMsg.text = error; return }
        val r = Registration.of(etSail.text.toString(), etHelm.text.toString(), classId!!)
        regBusy = true
        tvRegMsg.text = ""
        render()
        thread {
            val err = Net.saveRegistration(link, r)
            runOnUiThread {
                regBusy = false
                if (err != null) {
                    tvRegMsg.text = err
                } else {
                    Prefs.setRegistration(this, r, r.summary(classes))
                    Prefs.setRegistrationSkipped(this, false)
                    regEditing = false
                    hideKeyboard()
                    Toast.makeText(this, "Registriert: ${r.summary(classes)}", Toast.LENGTH_LONG).show()
                }
                render()
            }
        }
    }

    // ---- Event wechseln ----

    private fun scanEventLink() {
        try {
            val options = GmsBarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build()
            GmsBarcodeScanning.getClient(this, options).startScan()
                .addOnSuccessListener { barcode -> etEventLink.setText(barcode.rawValue ?: "") }
                .addOnFailureListener { Toast.makeText(this, "QR-Scanner nicht verfügbar - bitte den Link einfügen", Toast.LENGTH_LONG).show() }
        } catch (e: Exception) {
            Toast.makeText(this, "QR-Scanner nicht verfügbar - bitte den Link einfügen", Toast.LENGTH_LONG).show()
        }
    }

    private fun switchEvent() {
        val link = Prefs.link(this) ?: return
        if (TrackingStatus.running) { tvSwitchEventMsg.text = "Erst Aufzeichnung beenden, um das Event zu wechseln."; return }
        val key = EventLink.parseKey(etEventLink.text.toString())
        if (key == null) { tvSwitchEventMsg.text = "Bitte den Anmelde-Link oder Schlüssel des neuen Events einfügen"; return }
        switchBusy = true
        tvSwitchEventMsg.text = ""
        render()
        thread {
            val result = try { Result.success(Net.switchEvent(link, key)) } catch (e: Exception) { Result.failure(e) }
            runOnUiThread {
                switchBusy = false
                if (Prefs.link(this)?.trackerId != link.trackerId) return@runOnUiThread   // inzwischen anderer Link
                result.onSuccess { res ->
                    currentEventName = res.eventName
                    currentEventKnown = true
                    Prefs.setEventKey(this, key)
                    Prefs.rememberCurrent(this, res.eventName)
                    etEventLink.setText("")
                    hideKeyboard()
                    tvSwitchEventMsg.text = if (res.changed) "Gewechselt zu „${res.eventName}“." else "Dieses Event ist schon eingestellt."
                }.onFailure { e -> tvSwitchEventMsg.text = (e as? Net.NetError)?.message ?: "Server nicht erreichbar - Internet prüfen und erneut versuchen" }
                render()
            }
        }
    }

    // ---- Meine Events ----

    private fun isRunning() = TrackingStatus.running || Prefs.running(this)

    private fun askSwitchTo(e: SavedEvent) {
        if (isRunning()) { Toast.makeText(this, "Erst Aufzeichnung beenden (STOPP), dann das Event wechseln.", Toast.LENGTH_LONG).show(); return }
        AlertDialog.Builder(this)
            .setTitle("Event wählen")
            .setMessage(e.label)
            .setPositiveButton("Auswählen") { _, _ -> switchTo(e) }
            .setNeutralButton("Aus Liste entfernen") { _, _ ->
                AlertDialog.Builder(this)
                    .setTitle("Entfernen?")
                    .setMessage("„${e.label}“ von diesem Handy entfernen? Die Anmeldung beim Event bleibt bestehen; zum Zurückholen den Tracker-Link aus der Mail antippen.")
                    .setPositiveButton("Entfernen") { _, _ -> Prefs.forgetEvent(this, e.link); render() }
                    .setNegativeButton("Abbrechen", null)
                    .show()
            }
            .setNegativeButton("Abbrechen", null)
            .show()
    }

    /** Gespeichertes Event aktiv machen: wie ein neuer Link, aber mit dem zuletzt bekannten Stand (sofort START moeglich, auch ohne Netz). */
    private fun switchTo(e: SavedEvent) {
        if (isRunning()) { Toast.makeText(this, "Erst Aufzeichnung beenden (STOPP), dann das Event wechseln.", Toast.LENGTH_LONG).show(); return }
        Prefs.activate(this, e)
        pendingEvent = null
        eventInfo = null
        regEditing = false
        linkProblem = null
        regOffline = false
        currentEventName = e.eventName
        currentEventKnown = false
        classes = emptyList()
        etSail.setText("")
        etHelm.setText("")
        etClassQuery.setText("")
        setClassChoices(null)
        tvRegMsg.text = ""
        tvSwitchEventMsg.text = ""
        hideKeyboard()
        Toast.makeText(this, "Aktiv: ${e.label}", Toast.LENGTH_SHORT).show()
        loadRegatta()
        render()
    }

    /** Liste "Meine Events": ein Knopf je gespeichertem Event, das aktive deutlich markiert und nicht antippbar (echte Auswahl statt Einzelknopf). */
    private fun renderSavedEvents(visible: Boolean) {
        val active = Prefs.link(this)
        val all = Prefs.savedEvents(this)
        savedEventsGroup.visibility = if (visible && all.size > 1) View.VISIBLE else View.GONE
        val sig = (active?.trackerId ?: "") + "||" + all.joinToString("\n") { it.link.trackerId + "|" + it.label }
        if (sig == savedEventsShown) return
        savedEventsShown = sig
        savedEventsList.removeAllViews()
        for (e in all) {
            val isActive = active != null && SavedEvent.same(e.link, active)
            val b = Button(this)
            b.text = if (isActive) "✓ ${e.label} (aktiv)" else e.label
            b.isAllCaps = false
            b.textSize = 14f
            b.minHeight = (48 * resources.displayMetrics.density).toInt()
            b.isEnabled = !isActive
            if (!isActive) b.setOnClickListener { askSwitchTo(e) }
            savedEventsList.addView(b, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
        }
    }

    private fun hideKeyboard() {
        val imm = getSystemService(INPUT_METHOD_SERVICE) as InputMethodManager
        currentFocus?.let { imm.hideSoftInputFromWindow(it.windowToken, 0) }
    }

    private fun scan() {
        try {
            val options = GmsBarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build()
            GmsBarcodeScanning.getClient(this, options).startScan()
                .addOnSuccessListener { barcode -> connect(barcode.rawValue ?: "") }
                .addOnFailureListener { Toast.makeText(this, "QR-Scanner nicht verfügbar - bitte den Link einfügen", Toast.LENGTH_LONG).show() }
        } catch (e: Exception) {
            Toast.makeText(this, "QR-Scanner nicht verfügbar - bitte den Link einfügen", Toast.LENGTH_LONG).show()
        }
    }

    // ---- Start/Stopp ----

    private fun toggle() {
        if (TrackingStatus.running) {
            startService(Intent(this, TrackingService::class.java).setAction(TrackingService.ACTION_STOP))
            return
        }
        val needed = ArrayList<String>()
        if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) needed.add(Manifest.permission.ACCESS_FINE_LOCATION)
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) needed.add(Manifest.permission.POST_NOTIFICATIONS)
        if (needed.isNotEmpty()) {
            requestPermissions(needed.toTypedArray(), 1)
            return
        }
        startTracker()
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED) startTracker()
        else Toast.makeText(this, "Ohne Standort-Berechtigung kann der Tracker nicht senden (Einstellungen, App, Berechtigungen)", Toast.LENGTH_LONG).show()
    }

    private fun startTracker() {
        ContextCompat.startForegroundService(this, Intent(this, TrackingService::class.java).setAction(TrackingService.ACTION_START))
        askBatteryOptimization()
    }

    /** Einmalig: Android soll die App im Hintergrund nicht einschlafen lassen (sonst sendet manches Handy nur bei eingeschaltetem Bildschirm). */
    private fun askBatteryOptimization() {
        val pm = getSystemService(POWER_SERVICE) as PowerManager
        if (pm.isIgnoringBatteryOptimizations(packageName) || Prefs.batteryHintShown(this)) return
        Prefs.setBatteryHintShown(this)
        AlertDialog.Builder(this)
            .setTitle("Im Hintergrund weiterlaufen")
            .setMessage("Damit der Tracker auch bei ausgeschaltetem Bildschirm sendet, sollte die Akku-Optimierung für diese App ausgeschaltet sein. Im nächsten Fenster die App \"Regatta-Tracker\" wählen und \"Nicht optimieren\" einstellen.")
            .setPositiveButton("Einstellungen öffnen") { _, _ -> startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)) }
            .setNegativeButton("Später", null)
            .show()
    }

    // ---- Anzeige ----

    private fun render() {
        val link = Prefs.link(this)
        val configured = link != null
        val reg = Prefs.registration(this)
        // Registrierungs-Formular: nach dem Verbinden, solange nicht registriert und nicht bewusst uebersprungen - oder von Hand geoeffnet
        // Bei abgelehntem Link nicht ins Registrierungsformular springen (Speichern ginge ohnehin nicht) - der rote Hinweis ueber START sagt, was zu tun ist.
        val eventMode = pendingEvent != null && !configured
        val showReg = eventMode || (configured && linkProblem == null && (regEditing || (reg == null && !Prefs.registrationSkipped(this))))
        setupGroup.visibility = if (configured || eventMode) View.GONE else View.VISIBLE
        regGroup.visibility = if (showReg) View.VISIBLE else View.GONE
        runGroup.visibility = if (configured && !showReg) View.VISIBLE else View.GONE
        renderSavedEvents(!showReg)
        val running = TrackingStatus.running || (Prefs.running(this) && TrackingStatus.lastFixLocal > 0)

        // Event wechseln: nur wenn eingerichtet, registriert (ohne Registrierung lehnt der Server mit 400 ab) und der Link gilt
        switchEventGroup.visibility = if (configured && !showReg && reg != null && linkProblem == null) View.VISIBLE else View.GONE
        tvCurrentEvent.visibility = if (currentEventKnown) View.VISIBLE else View.GONE
        tvCurrentEvent.text = "Aktuelles Event: ${currentEventName ?: "ohne Event"}"
        btnScanEvent.isEnabled = !switchBusy
        etEventLink.isEnabled = !switchBusy
        btnSwitchEvent.isEnabled = !switchBusy && !running
        btnSwitchEvent.text = if (switchBusy) "Bitte warten …" else "Wechseln"
        if (running) tvSwitchEventMsg.text = "Erst Aufzeichnung beenden, um das Event zu wechseln."
        btnRegSave.isEnabled = !regBusy
        val info = eventInfo
        if (eventMode) {
            tvRegTitle.text = if (info != null) "Anmeldung: ${info.name}" else "Event wird geladen …"
            tvRegIntro.text = "Boot für dieses Event anmelden. Danach ist der Tracker eingerichtet – vor dem Start nur noch START drücken." +
                (if (info != null && info.mailReady) (if (info.allowNoEmail) " Mit Mail-Adresse kommt der Link zusätzlich per Mail (und Infos der Wettfahrtleitung erreichen dich)." else " Für dieses Event ist eine Mail-Adresse nötig; der Tracker-Link kommt per Mail.") else "")
            etEmail.visibility = if (info != null && info.mailReady) View.VISIBLE else View.GONE
            etEmail.hint = if (info != null && !info.allowNoEmail) "Mail-Adresse" else "Mail-Adresse (freiwillig)"
            cbConsent.visibility = View.VISIBLE
            tvPrivacy.visibility = View.VISIBLE
        } else {
            tvRegTitle.text = "Schritt 2 von 2: Boot registrieren"
            tvRegIntro.text = "Nur registrierte Boote kommen in die Wertung. Die Angaben lassen sich später ändern."
            etEmail.visibility = View.GONE
            cbConsent.visibility = View.GONE
            tvPrivacy.visibility = View.GONE
        }
        btnRegSave.text = when {
            regBusy -> "Bitte warten …"
            eventMode && info == null -> "Event laden"
            eventMode -> "Anmelden"
            classes.isEmpty() -> "Klassen laden"
            reg != null -> "Änderung speichern"
            else -> "Registrieren"
        }
        btnRegSkip.text = if (reg != null || eventMode) "Abbrechen" else "Ohne Registrierung weiter (nur Live-Karte, keine Wertung)"
        btnRegEdit.visibility = if (linkProblem != null) View.GONE else View.VISIBLE
        if (linkProblem != null) {
            tvReg.text = "⚠ $linkProblem"
            tvReg.setTextColor(0xFFC62828.toInt())
        } else if (reg != null) {
            tvReg.text = "✓ Registriert: ${Prefs.registrationSummary(this) ?: reg.sailNo}" + if (regOffline) " (Stand ohne Netz)" else ""
            tvReg.setTextColor(0xFF2E7D32.toInt())
            btnRegEdit.text = "Registrierung ändern"
        } else {
            tvReg.text = "Nicht registriert – dieses Boot kommt nicht in die Wertung"
            tvReg.setTextColor(0xFFC62828.toInt())
            btnRegEdit.text = "Jetzt registrieren"
        }
        tvBoat.text = when {
            !configured -> "Noch nicht eingerichtet"
            Prefs.boatName(this) != null -> "Boot: ${Prefs.boatName(this)}"
            else -> "Tracker ${link?.trackerId}"
        }
        val s = TrackingStatus
        // running (Dienst laeuft evtl. noch aus einer frueheren Sitzung) wurde oben schon fuer "Event wechseln" gebraucht
        btnToggle.text = if (running) "STOPP" else "START"
        val now = System.currentTimeMillis()
        fun ago(t: Long) = if (t <= 0) "–" else "vor ${(now - t) / 1000} s"
        val queued = if (s.running) s.queueSize else PositionQueue(File(filesDir, Prefs.QUEUE_FILE)).size()
        tvStatus.text = buildString {
            append(if (running) "● Läuft" else "○ Gestoppt")
            if (running) {
                append("\nGPS: ")
                append(
                    when {
                        s.gpsOff -> "ausgeschaltet - bitte Standort einschalten"
                        s.lastFixLocal == 0L || now - s.lastFixLocal > 10_000 -> "suche Satelliten …"
                        else -> "Genauigkeit ${if (s.accuracyM >= 0) "${s.accuracyM.toInt()} m" else "?"}"
                    },
                )
            }
            append("\nZuletzt gesendet: ${ago(s.lastSentLocal)}")
            append("\nWartende Positionen: $queued")
        }
        tvMessage.text = s.message
    }
}
