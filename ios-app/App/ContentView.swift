import SwiftUI
import UIKit
import TrackerCore

/// Hauptansicht: Event und Boot, START/STOPP mit Status, "Meine Events", Link einlesen, Event wechseln, Karte im Browser.
/// Keine Karte in der App (wie Android) - die Ansicht gibt es im Browser.
struct ContentView: View {
    @EnvironmentObject var model: AppModel
    @EnvironmentObject var tracker: TrackingManager
    @Environment(\.openURL) private var openURL
    @State private var linkText = ""
    @State private var showScanner = false
    @State private var addingLink = false

    var body: some View {
        NavigationStack {
            Form {
                if let e = model.active {
                    activeSection(e)
                    controlSection
                } else {
                    Section {
                        Text("Tracker-Link oder Anmelde-QR-Code der Wettfahrtleitung scannen. Danach sendet die App die Position deines Boots an die Live-Karte und in die Wertung.")
                            .font(.callout)
                    }
                }
                if model.active == nil || addingLink { linkSection }
                if !model.events.isEmpty { eventsSection }
                if let e = model.active {
                    switchSection
                    if let url = URL(string: e.link.mapUrl) {
                        Section { Link(destination: url) { Label("Karte im Browser öffnen", systemImage: "map") } }
                    }
                }
            }
            .navigationTitle("Regatta-Tracker")
            .safeAreaInset(edge: .bottom) {
                if let text = model.info {
                    Text(text)
                        .font(.callout)
                        .padding(12)
                        .frame(maxWidth: .infinity)
                        .background(.thinMaterial, in: RoundedRectangle(cornerRadius: 12))
                        .padding(.horizontal)
                        .onTapGesture { model.info = nil }
                }
            }
            .sheet(isPresented: $showScanner) {
                ScannerSheet { code in
                    showScanner = false
                    addingLink = false
                    model.connect(code)
                }
            }
            .sheet(isPresented: $model.showRegistration) {
                RegistrationView().environmentObject(model)
            }
            .sheet(item: $model.signup) { req in
                EventSignupView(request: req).environmentObject(model)
            }
            .alert(item: $model.alert) { a in
                Alert(title: Text(a.title), message: Text(a.message), dismissButton: .default(Text("OK")))
            }
            .confirmationDialog("Event wechseln?", isPresented: Binding(get: { model.confirmSwitch != nil }, set: { if !$0 { model.confirmSwitch = nil } }),
                                titleVisibility: .visible, presenting: model.confirmSwitch) { e in
                Button("Zu „\(e.label)“ wechseln") { model.activate(e) }
                Button("Aus Liste entfernen", role: .destructive) { model.remove(e) }
                Button("Abbrechen", role: .cancel) {}
            } message: { e in
                Text("Für dieses Event ist auf diesem iPhone ein Boot angemeldet: \(e.label)")
            }
        }
    }

    // MARK: - Abschnitte

    private func activeSection(_ e: SavedEvent) -> some View {
        Section("Aktuelles Event") {
            VStack(alignment: .leading, spacing: 4) {
                Text(e.eventName ?? "ohne Event").font(.headline)
                Text(e.boatName.map { "Boot: \($0)" } ?? "Tracker \(e.link.trackerId)").font(.subheadline).foregroundStyle(.secondary)
            }
            if let summary = e.regSummary, e.registration != nil {
                Label(summary, systemImage: "checkmark.seal")
                Button("Registrierung ändern") { model.editRegistration() }.disabled(tracker.running)
            } else {
                Text("Nicht registriert – dieses Boot kommt nicht in die Wertung").foregroundStyle(.red)
                Button("Jetzt registrieren") { model.editRegistration() }
            }
        }
    }

    private var controlSection: some View {
        Section {
            Button { model.toggle() } label: {
                Text(tracker.running ? "STOPP" : "START")
                    .font(.system(size: 32, weight: .heavy))
                    .frame(maxWidth: .infinity, minHeight: 72)
            }
            .buttonStyle(.borderedProminent)
            .tint(tracker.running ? .red : .green)
            .listRowInsets(EdgeInsets(top: 8, leading: 8, bottom: 8, trailing: 8))

            TimelineView(.periodic(from: .now, by: 1)) { ctx in
                VStack(alignment: .leading, spacing: 4) {
                    Text(tracker.running ? "Aufzeichnung läuft" : "Gestoppt").font(.headline)
                    Text("Letzte Position: \(ago(tracker.lastFixLocal, ctx.date))" + (tracker.accuracyM.map { " · Genauigkeit \(Int($0)) m" } ?? ""))
                    Text("Gesendet: \(tracker.sentTotal) (\(ago(tracker.lastSentLocal, ctx.date))) · wartend: \(tracker.queueSize)")
                }
                .font(.callout)
            }
            if !tracker.message.isEmpty {
                Text(tracker.message).foregroundStyle(.orange)
            }
            if tracker.authStatus == .denied || tracker.authStatus == .restricted {
                Button("Standort in den Einstellungen erlauben") {
                    if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
                }
            }
        } footer: {
            Text("Die App sendet weiter, wenn der Bildschirm aus ist (blaue Anzeige oben). Die App während der Regatta nicht in der App-Übersicht wegwischen – sonst stoppt iOS die Ortung. Ohne Netz wird gespeichert und später gesendet.")
        }
    }

    private var linkSection: some View {
        Section(model.active == nil ? "Einrichten" : "Weiteres Event / anderen Link einrichten") {
            Button { showScanner = true } label: { Label("QR-Code scannen", systemImage: "qrcode.viewfinder") }
            TextField("Link einfügen (…/t/… oder …/anmelden…)", text: $linkText, axis: .vertical)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .keyboardType(.URL)
            HStack {
                PasteButton(payloadType: String.self) { strings in
                    let s = strings.first ?? ""
                    DispatchQueue.main.async { linkText = s }
                }
                .buttonStyle(.borderless)
                Spacer()
                Button("Verbinden") {
                    let t = linkText
                    linkText = ""
                    addingLink = false
                    model.connect(t)
                }
                .buttonStyle(.borderless)
                .disabled(linkText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }
    }

    private var eventsSection: some View {
        Section {
            ForEach(model.events) { e in
                Button {
                    if e.id != model.activeId { model.confirmSwitch = e }
                } label: {
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(e.label).foregroundStyle(.primary)
                            if let s = e.regSummary { Text(s).font(.caption).foregroundStyle(.secondary) }
                        }
                        Spacer()
                        if e.id == model.activeId { Image(systemName: "checkmark").foregroundStyle(.tint) }
                    }
                }
                .swipeActions {
                    Button(role: .destructive) { model.remove(e) } label: { Label("Entfernen", systemImage: "trash") }
                }
            }
            if model.active != nil && !addingLink {
                Button { addingLink = true } label: { Label("Weiteres Event / anderen Link einrichten", systemImage: "plus") }
            }
        } header: {
            Text("Meine Events")
        } footer: {
            Text("Antippen zum Wechseln (nur wenn gestoppt). Zum Entfernen nach links wischen.")
        }
    }

    private var switchSection: some View {
        Section {
            DisclosureGroup("Event wechseln (gleicher Tracker)") {
                TextField("Anmelde-Link oder Schlüssel", text: $model.switchKey)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                Button(model.switchBusy ? "Bitte warten …" : "Wechseln") { model.switchEvent() }
                    .disabled(model.switchBusy || tracker.running)
                if tracker.running {
                    Text("Erst Aufzeichnung beenden, um das Event zu wechseln.").font(.caption).foregroundStyle(.secondary)
                } else if !model.switchMessage.isEmpty {
                    Text(model.switchMessage).font(.caption)
                }
            }
        }
    }

    private func ago(_ d: Date?, _ now: Date) -> String {
        guard let d = d else { return "–" }
        return "vor \(max(0, Int(now.timeIntervalSince(d)))) s"
    }
}
