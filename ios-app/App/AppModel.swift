import Foundation
import TrackerCore

/// Meldung als Dialog.
struct AlertItem: Identifiable {
    let id = UUID()
    let title: String
    let message: String
}

/// Offene Anmeldung zu einem Event (Formular als Blatt).
struct SignupRequest: Identifiable {
    let event: EventLink
    var id: String { event.key }
}

/// Zustand und Ablaeufe der App: Link einlesen, "Meine Events", Anmeldung, Registrierung, Event-Wechsel, START/STOPP.
/// Gleiche Ablaeufe wie MainActivity.kt der Android-App.
@MainActor
final class AppModel: ObservableObject {
    let tracker: TrackingManager

    @Published private(set) var events: [SavedEvent] = Store.savedEvents
    @Published private(set) var activeId: String? = Store.activeId

    // Registrierung / Anmeldung
    @Published var classes: [BoatClass] = []
    @Published var showRegistration = false
    @Published var signup: SignupRequest?
    @Published private(set) var eventInfo: Api.EventInfo?
    @Published private(set) var formBusy = false
    @Published var formMessage = ""

    // Event-Wechsel (gleicher Tracker)
    @Published var switchKey = ""
    @Published private(set) var switchBusy = false
    @Published var switchMessage = ""

    @Published var alert: AlertItem?
    @Published var info: String?
    @Published var confirmSwitch: SavedEvent?

    init(tracker: TrackingManager) {
        self.tracker = tracker
        if activeId == nil || active == nil { activeId = events.first?.id }
        tracker.showQueue(for: active?.link)
    }

    var active: SavedEvent? { events.first { $0.id == activeId } }

    private var isRunning: Bool { tracker.running }

    // MARK: - Speichern

    private func persist() {
        Store.savedEvents = events
        Store.activeId = activeId
    }

    private func update(_ id: String, _ change: (inout SavedEvent) -> Void) {
        guard let i = events.firstIndex(where: { $0.id == id }) else { return }
        change(&events[i])
        persist()
    }

    private func show(_ text: String) {
        info = text
        let shown = text
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 5_000_000_000)
            if self.info == shown { self.info = nil }
        }
    }

    // MARK: - App-Start

    /// Lief der Tracker vor dem Beenden der App noch, wird weiter aufgezeichnet (wie START_STICKY auf Android).
    func resumeIfNeeded() {
        guard Store.running, !isRunning, let e = active else { return }
        tracker.start(link: e.link, resumed: true)
    }

    // MARK: - Link einlesen (QR-Code, eingefuegt oder angetippt)

    func connect(_ text: String) {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if let link = TrackerLink.parse(t) {
            connectTracker(link)
        } else if let ev = EventLink.parse(t) {
            openEvent(ev)
        } else {
            alert = AlertItem(title: "Kein gültiger Link", message: "Das ist weder ein Tracker-Link (…/t/…?token=…) noch ein Event-Link (…/anmelden.html?k=…).")
        }
    }

    private func connectTracker(_ link: TrackerLink) {
        if let cur = active, cur.link.sameTracker(link), cur.link.token == link.token {
            show("Dieser Tracker ist schon eingerichtet")
            refreshActive()
            return
        }
        if isRunning {
            alert = AlertItem(title: "Aufzeichnung läuft", message: "Erst STOPP drücken, dann einen anderen Tracker einrichten.")
            return
        }
        var e = SavedEvent.find(events, link) ?? SavedEvent(link: link)
        e.link = link
        e.lastUsed = .nowMs
        events = SavedEvent.upsert(events, e)
        activate(id: e.id)
    }

    private func openEvent(_ ev: EventLink) {
        if let saved = SavedEvent.findByEvent(events, ev) {
            if saved.id == activeId {
                show("Für dieses Event ist auf diesem Handy schon ein Boot angemeldet: \(saved.label)")
            } else {
                confirmSwitch = saved
            }
            return
        }
        signup = SignupRequest(event: ev)
        loadEvent(ev)
    }

    // MARK: - Meine Events

    /// Wechselt das aktive Event (nur wenn nicht aufgezeichnet wird).
    func activate(_ e: SavedEvent) {
        guard !isRunning else {
            alert = AlertItem(title: "Aufzeichnung läuft", message: "Erst Aufzeichnung beenden (STOPP), dann das Event wechseln.")
            return
        }
        update(e.id) { $0.lastUsed = .nowMs }
        activate(id: e.id)
        show("Aktiv: \(e.label)")
    }

    private func activate(id: String) {
        activeId = id
        persist()
        classes = []
        formMessage = ""
        switchMessage = ""
        tracker.message = ""
        tracker.showQueue(for: active?.link)
        refreshActive()
    }

    func remove(_ e: SavedEvent) {
        if e.id == activeId && isRunning {
            alert = AlertItem(title: "Aufzeichnung läuft", message: "Erst STOPP drücken, dann das Event aus der Liste entfernen.")
            return
        }
        events = SavedEvent.remove(events, e.link)
        if activeId == e.id { activeId = events.first?.id; tracker.showQueue(for: active?.link) }
        persist()
        if active != nil { refreshActive() }
    }

    // MARK: - Registrierung

    /// Laedt Klassen, Registrierung und Event-Namen des aktiven Trackers vom Server. Ohne Registrierung oeffnet sich das Formular.
    func refreshActive(openFormIfMissing: Bool = true) {
        guard let e = active else { return }
        let id = e.id
        Task {
            if let name = await Http.fetchBoatName(e.link) { self.update(id) { $0.boatName = name } }
        }
        Task {
            do {
                let info = try await Http.fetchRegatta(e.link)
                guard self.activeId == id else { return }
                self.classes = info.classes
                self.update(id) {
                    $0.registration = info.mine
                    $0.regSummary = info.mine?.summary(info.classes)
                    $0.eventName = info.eventName
                }
                if info.mine == nil, !(self.active?.regSkipped ?? false), openFormIfMissing {
                    self.formMessage = info.classes.isEmpty ? "Die Wettfahrtleitung hat noch keine Klassen angelegt - bitte dort melden oder ohne Registrierung weiter." : ""
                    self.showRegistration = true
                }
            } catch let err as Api.ApiError {
                guard self.activeId == id else { return }
                self.formMessage = err.message
                if err.linkRejected { self.tracker.message = err.message }
            } catch {
                self.formMessage = Api.offline
            }
        }
    }

    func editRegistration() {
        formMessage = ""
        showRegistration = true
        if classes.isEmpty { refreshActive(openFormIfMissing: false) }
    }

    func saveRegistration(sailNo: String, helm: String, classId: String?) {
        guard let e = active else { return }
        if let err = Registration.validate(sailNo: sailNo, classId: classId, classes: classes) { formMessage = err; return }
        let r = Registration.of(sailNo: sailNo, helm: helm, classId: classId ?? "")
        let cls = classes
        formBusy = true
        formMessage = ""
        Task {
            defer { self.formBusy = false }
            do {
                try await Http.saveRegistration(e.link, r)
                self.update(e.id) {
                    $0.registration = r
                    $0.regSummary = r.summary(cls)
                    $0.regSkipped = false
                }
                self.showRegistration = false
                self.show("Registriert: \(r.summary(cls))")
            } catch {
                self.formMessage = (error as? Api.ApiError)?.message ?? "Server nicht erreichbar - Internet prüfen und erneut speichern"
            }
        }
    }

    /// "Ohne Registrierung weiter" (Training, nur Live-Karte): Formular nicht erneut aufdraengen.
    func skipRegistration() {
        if let e = active, e.registration == nil { update(e.id) { $0.regSkipped = true } }
        showRegistration = false
    }

    // MARK: - Anmeldung zu einem Event

    func loadEvent(_ ev: EventLink) {
        eventInfo = nil
        formMessage = ""
        formBusy = true
        Task {
            defer { self.formBusy = false }
            do {
                let info = try await Http.fetchEvent(ev)
                guard self.signup?.event == ev else { return }
                self.eventInfo = info
                if !info.open {
                    self.formMessage = "Die Anmeldung für dieses Event ist geschlossen - bitte bei der Wettfahrtleitung melden."
                } else if info.classes.isEmpty {
                    self.formMessage = "Die Wettfahrtleitung hat noch keine Klassen angelegt - bitte dort melden."
                } else if !info.allowNoEmail && !info.mailReady {
                    self.formMessage = "Die Anmeldung ist noch nicht eingerichtet - bitte bei der Wettfahrtleitung melden."
                }
            } catch {
                self.formMessage = (error as? Api.ApiError)?.message ?? Api.offline
            }
        }
    }

    func submitEvent(sailNo: String, helm: String, classId: String?, email: String, consent: Bool) {
        guard let req = signup, let info = eventInfo else { return }
        let mail = email.trimmingCharacters(in: .whitespacesAndNewlines)
        if !info.open { formMessage = "Die Anmeldung für dieses Event ist geschlossen"; return }
        if let err = Registration.validate(sailNo: sailNo, classId: classId, classes: info.classes) { formMessage = err; return }
        if mail.isEmpty && !info.allowNoEmail { formMessage = "Für dieses Event ist eine Mail-Adresse nötig"; return }
        if !mail.isEmpty && !looksLikeEmail(mail) { formMessage = "Bitte eine gültige Mail-Adresse eingeben (oder das Feld leer lassen)"; return }
        if !consent { formMessage = "Bitte der Datenschutzerklärung zustimmen"; return }
        if isRunning { formMessage = "Erst Aufzeichnung beenden (STOPP), dann für ein weiteres Event anmelden."; return }
        let r = Registration.of(sailNo: sailNo, helm: helm, classId: classId ?? "")
        formBusy = true
        formMessage = ""
        Task {
            defer { self.formBusy = false }
            do {
                let res = try await Http.signupEvent(req.event, r, email: mail, consent: consent)
                self.signup = nil
                guard let linkText = res.link, let link = TrackerLink.parse(linkText) else {
                    self.alert = AlertItem(title: "Link per Mail", message: "Dein Tracker-Link wurde an \(res.email ?? mail) geschickt. Öffne die Mail auf diesem iPhone und tippe den Link an – dann ist die App eingerichtet.")
                    return
                }
                let e = SavedEvent(link: link, eventKey: req.event.key, eventName: info.name, registration: r,
                                   regSummary: r.summary(info.classes), lastUsed: .nowMs)
                self.events = SavedEvent.upsert(self.events, e)
                self.activate(id: e.id)
                self.show("Angemeldet bei „\(info.name)“: \(r.summary(info.classes))" + (res.email.map { " – der Link ging auch an \($0)" } ?? ""))
            } catch {
                self.formMessage = (error as? Api.ApiError)?.message ?? "Server nicht erreichbar - Internet prüfen und erneut senden"
            }
        }
    }

    // MARK: - Event wechseln (gleicher Tracker, z. B. naechste Regatta)

    func switchEvent() {
        guard let e = active else { return }
        if isRunning { switchMessage = "Erst Aufzeichnung beenden, um das Event zu wechseln."; return }
        guard let key = EventLink.parseKey(switchKey) else { switchMessage = "Bitte den Anmelde-Link oder Schlüssel des neuen Events einfügen"; return }
        switchBusy = true
        switchMessage = ""
        Task {
            defer { self.switchBusy = false }
            do {
                let res = try await Http.switchEvent(e.link, key: key)
                self.update(e.id) {
                    $0.eventName = res.eventName
                    $0.eventKey = key
                }
                self.switchKey = ""
                self.switchMessage = res.changed ? "Gewechselt zu „\(res.eventName)“." : "Dieses Event ist schon eingestellt."
                self.refreshActive(openFormIfMissing: false)
            } catch {
                self.switchMessage = (error as? Api.ApiError)?.message ?? "Server nicht erreichbar - Internet prüfen und erneut versuchen"
            }
        }
    }

    // MARK: - START / STOPP

    func toggle() {
        if isRunning {
            tracker.stop()
            return
        }
        guard let e = active else { return }
        if e.registration == nil && !e.regSkipped {
            editRegistration()
            return
        }
        tracker.start(link: e.link)
    }
}
