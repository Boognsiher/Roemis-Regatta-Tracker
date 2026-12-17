// swift-tools-version:5.9
// Reine Logik der iPhone-Tracker-App (Links, Positionen, Puffer, Senden, Registrierung) ohne iOS-Abhaengigkeit.
// Gegenstueck zu tracker-app/core (Kotlin). Test: swift test (laeuft auch unter Linux).
import PackageDescription

let package = Package(
    name: "TrackerCore",
    platforms: [.iOS(.v16), .macOS(.v13)],
    products: [.library(name: "TrackerCore", targets: ["TrackerCore"])],
    targets: [
        .target(name: "TrackerCore"),
        .testTarget(name: "TrackerCoreTests", dependencies: ["TrackerCore"]),
    ]
)
