import SwiftUI

/// iPhone-Tracker-App fuer regattazeit.ch: sendet die Position des Boots im Hintergrund an den Regatta-Server.
@main
struct RegattaTrackerApp: App {
    @StateObject private var tracker: TrackingManager
    @StateObject private var model: AppModel

    init() {
        let t = TrackingManager()
        _tracker = StateObject(wrappedValue: t)
        _model = StateObject(wrappedValue: AppModel(tracker: t))
    }

    var body: some Scene {
        WindowGroup {
            ContentView()
                .environmentObject(model)
                .environmentObject(tracker)
                // Tracker- oder Anmelde-Link angetippt (Universal Link auf regattazeit.ch, sobald die Domain bestaetigt ist)
                .onOpenURL { url in model.connect(url.absoluteString) }
                .onAppear {
                    model.resumeIfNeeded()
                    if model.active != nil { model.refreshActive() }
                }
        }
    }
}
