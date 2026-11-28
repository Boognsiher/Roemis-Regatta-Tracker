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
import android.widget.EditText
import android.widget.Spinner
import android.widget.TextView
import android.widget.Toast
import androidx.core.content.ContextCompat
import ch.regattazeit.tracker.BoatClass
import ch.regattazeit.tracker.PositionQueue
import ch.regattazeit.tracker.Registration
import ch.regattazeit.tracker.TrackerLink
import ch.regattazeit.tracker.R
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
            Prefs.clearLink(this)
            regEditing = false
            linkProblem = null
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
        val text = intent.dataString ?: return
        intent.data = null                                     // nicht erneut auswerten (Drehen, Zurueckkehren)
        val link = TrackerLink.parse(text)
        if (link == null) {
            Toast.makeText(this, "Das ist kein gültiger Tracker-Link", Toast.LENGTH_LONG).show()
            return
        }
        val current = Prefs.link(this)
        when {
            current == null -> connect(text)
            current.trackerId == link.trackerId && current.token == link.token -> Toast.makeText(this, "Dieser Tracker ist schon eingerichtet", Toast.LENGTH_SHORT).show()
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
        val link = TrackerLink.parse(text)
        if (link == null) {
            Toast.makeText(this, "Das ist kein Tracker-Link (https://…/t/…?token=…)", Toast.LENGTH_LONG).show()
            return
        }
        Prefs.setLink(this, link)
        etLink.setText("")
        hideKeyboard()
        regEditing = false
        linkProblem = null
        regOffline = false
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
                    val typedClass = currentFormClass()        // VOR dem Austausch der Liste lesen (Index passt nur zur alten Liste)
                    classes = info.classes
                    Prefs.setRegistration(this, info.mine, info.mine?.summary(info.classes))
                    setClassChoices(if (regEditing || info.mine == null) typedClass ?: info.mine?.classId else info.mine.classId)
                    fillForm(info.mine, force = false)
                    tvRegMsg.text = if (info.classes.isEmpty()) "Die Wettfahrtleitung hat noch keine Klassen angelegt - bitte dort melden oder ohne Registrierung weiter." else ""
                }.onFailure { e ->
                    val ne = e as? Net.NetError
                    tvRegMsg.text = ne?.message ?: "Server nicht erreichbar"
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
        val showReg = configured && linkProblem == null && (regEditing || (reg == null && !Prefs.registrationSkipped(this)))
        setupGroup.visibility = if (configured) View.GONE else View.VISIBLE
        regGroup.visibility = if (showReg) View.VISIBLE else View.GONE
        runGroup.visibility = if (configured && !showReg) View.VISIBLE else View.GONE
        btnRegSave.isEnabled = !regBusy
        btnRegSave.text = when {
            regBusy -> "Bitte warten …"
            classes.isEmpty() -> "Klassen laden"
            reg != null -> "Änderung speichern"
            else -> "Registrieren"
        }
        btnRegSkip.text = if (reg != null) "Abbrechen" else "Ohne Registrierung weiter (nur Live-Karte, keine Wertung)"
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
        // Dienst laeuft evtl. noch aus einer frueheren Sitzung: Zustand aus den Einstellungen mitnehmen
        val running = s.running || (Prefs.running(this) && s.lastFixLocal > 0)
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
