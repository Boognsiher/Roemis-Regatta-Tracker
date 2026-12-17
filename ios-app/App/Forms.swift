import SwiftUI
import TrackerCore

/// Klassenauswahl mit Suche (die Liste kommt immer vom Server).
struct ClassPicker: View {
    let classes: [BoatClass]
    @Binding var classId: String?
    @State private var query = ""

    var body: some View {
        let result = BoatClass.filter(classes, query: query, keepId: classId)
        Section("Klasse") {
            if classes.isEmpty {
                Text("Keine Klassen geladen").foregroundStyle(.secondary)
            } else {
                TextField("Klasse suchen (z. B. laser, j70)", text: $query)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                if result.1 == 0 {
                    Text("Keine Klasse gefunden – anders schreiben oder bei der Wettfahrtleitung melden").font(.caption).foregroundStyle(.secondary)
                }
                ForEach(result.0) { c in
                    Button { classId = c.id } label: {
                        HStack {
                            Text(c.label).foregroundStyle(.primary)
                            Spacer()
                            if c.id == classId { Image(systemName: "checkmark").foregroundStyle(.tint) }
                        }
                    }
                }
                if result.1 > BoatClass.maxShown {
                    Text("\(result.1) Treffer – bitte genauer suchen").font(.caption).foregroundStyle(.secondary)
                }
            }
        }
    }
}

/// Boots-Registrierung des aktiven Trackers (Segelnummer, Steuermann/-frau, Klasse).
struct RegistrationView: View {
    @EnvironmentObject var model: AppModel
    @State private var sailNo = ""
    @State private var helm = ""
    @State private var classId: String?
    @State private var filled = false

    var body: some View {
        let existing = model.active?.registration
        NavigationStack {
            Form {
                Section {
                    Text("Nur registrierte Boote kommen in die Wertung. Die Angaben lassen sich später ändern.").font(.callout)
                }
                Section("Boot") {
                    TextField("Segelnummer (z. B. SUI 12)", text: $sailNo)
                        .textInputAutocapitalization(.characters)
                        .autocorrectionDisabled()
                    TextField("Steuermann/-frau (freiwillig)", text: $helm)
                        .textContentType(.name)
                }
                ClassPicker(classes: model.classes, classId: $classId)
                if !model.formMessage.isEmpty {
                    Section { Text(model.formMessage).foregroundStyle(.red) }
                }
                Section {
                    if model.classes.isEmpty {
                        Button("Klassen laden") { model.refreshActive(openFormIfMissing: false) }
                    }
                    Button(model.formBusy ? "Bitte warten …" : (existing != nil ? "Änderung speichern" : "Registrieren")) {
                        model.saveRegistration(sailNo: sailNo, helm: helm, classId: classId)
                    }
                    .disabled(model.formBusy)
                    Button(existing != nil ? "Abbrechen" : "Ohne Registrierung weiter (nur Live-Karte, keine Wertung)", role: .cancel) {
                        model.skipRegistration()
                    }
                }
            }
            .navigationTitle("Boot registrieren")
            .navigationBarTitleDisplayMode(.inline)
            .onAppear {
                guard !filled else { return }
                filled = true
                sailNo = existing?.sailNo ?? ""
                helm = existing?.helm ?? ""
                classId = existing?.classId
            }
        }
    }
}

/// Anmeldung zu einem Event ueber dessen Anmelde-Link/QR-Code. Der Server legt den Tracker an und gibt den Tracker-Link zurueck.
struct EventSignupView: View {
    @EnvironmentObject var model: AppModel
    let request: SignupRequest
    @State private var sailNo = ""
    @State private var helm = ""
    @State private var classId: String?
    @State private var email = ""
    @State private var consent = false

    var body: some View {
        let info = model.eventInfo
        NavigationStack {
            Form {
                Section {
                    Text("Boot für dieses Event anmelden. Danach ist der Tracker eingerichtet – vor dem Start nur noch START drücken.").font(.callout)
                }
                if info == nil && model.formBusy {
                    Section { ProgressView("Event wird geladen …") }
                }
                Section("Boot") {
                    TextField("Segelnummer (z. B. SUI 12)", text: $sailNo)
                        .textInputAutocapitalization(.characters)
                        .autocorrectionDisabled()
                    TextField("Steuermann/-frau (freiwillig)", text: $helm)
                        .textContentType(.name)
                }
                ClassPicker(classes: info?.classes ?? [], classId: $classId)
                Section {
                    TextField(info.map { $0.allowNoEmail ? "Mail-Adresse (freiwillig)" : "Mail-Adresse" } ?? "Mail-Adresse", text: $email)
                        .keyboardType(.emailAddress)
                        .textContentType(.emailAddress)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    Toggle("Ich stimme der Datenschutzerklärung zu", isOn: $consent)
                    if let url = URL(string: request.event.privacyUrl) {
                        Link("Datenschutzerklärung lesen", destination: url)
                    }
                } footer: {
                    Text("Mit Mail-Adresse bekommst du den Tracker-Link zusätzlich per Mail (z. B. für ein zweites Gerät).")
                }
                if !model.formMessage.isEmpty {
                    Section { Text(model.formMessage).foregroundStyle(.red) }
                }
                Section {
                    Button(model.formBusy ? "Bitte warten …" : "Anmelden") {
                        model.submitEvent(sailNo: sailNo, helm: helm, classId: classId, email: email, consent: consent)
                    }
                    .disabled(model.formBusy || info == nil)
                    if info == nil && !model.formBusy {
                        Button("Erneut laden") { model.loadEvent(request.event) }
                    }
                }
            }
            .navigationTitle(info.map { "Anmeldung: \($0.name)" } ?? "Anmeldung")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Abbrechen") { model.signup = nil }
                }
            }
        }
    }
}
