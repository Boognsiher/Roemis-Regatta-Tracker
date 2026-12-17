import AVFoundation
import SwiftUI
import UIKit

/// QR-Code-Scanner (Kamera) fuer Tracker- und Anmelde-Links.
struct ScannerSheet: View {
    let onCode: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var error: String?

    var body: some View {
        NavigationStack {
            ZStack {
                Color.black.ignoresSafeArea()
                QRScannerView(onCode: onCode, onError: { error = $0 }).ignoresSafeArea()
                VStack {
                    Spacer()
                    Text(error ?? "QR-Code der Wettfahrtleitung ins Bild halten")
                        .padding(12)
                        .background(.thinMaterial, in: RoundedRectangle(cornerRadius: 12))
                        .padding()
                }
            }
            .navigationTitle("QR-Code scannen")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Abbrechen") { dismiss() } }
            }
        }
    }
}

struct QRScannerView: UIViewControllerRepresentable {
    let onCode: (String) -> Void
    let onError: (String) -> Void

    func makeUIViewController(context: Context) -> ScannerController {
        let c = ScannerController()
        c.onCode = onCode
        c.onError = onError
        return c
    }

    func updateUIViewController(_ controller: ScannerController, context: Context) {}
}

/// Empfaengt erkannte Codes (eigene Klasse, damit der Kamera-Rueckruf nicht an den Haupt-Akteur gebunden ist).
final class QRDelegate: NSObject, AVCaptureMetadataOutputObjectsDelegate {
    var handler: ((String) -> Void)?
    private var done = false

    func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput metadataObjects: [AVMetadataObject], from connection: AVCaptureConnection) {
        guard !done, let s = (metadataObjects.first as? AVMetadataMachineReadableCodeObject)?.stringValue else { return }
        done = true
        DispatchQueue.main.async { [handler] in handler?(s) }
    }
}

final class ScannerController: UIViewController {
    var onCode: ((String) -> Void)?
    var onError: ((String) -> Void)?
    private let session = AVCaptureSession()
    private let delegate = QRDelegate()
    private var preview: AVCaptureVideoPreviewLayer?

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        delegate.handler = { [weak self] code in
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            self?.onCode?(code)
        }
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized:
            setup()
        case .notDetermined:
            AVCaptureDevice.requestAccess(for: .video) { ok in
                DispatchQueue.main.async { [weak self] in
                    if ok { self?.setup() } else { self?.denied() }
                }
            }
        default:
            denied()
        }
    }

    private func denied() {
        onError?("Kamera nicht erlaubt – in Einstellungen › Regatta-Tracker › Kamera erlauben oder den Link einfügen.")
    }

    private func setup() {
        guard let dev = AVCaptureDevice.default(for: .video), let input = try? AVCaptureDeviceInput(device: dev), session.canAddInput(input) else {
            onError?("Keine Kamera verfügbar – bitte den Link einfügen.")
            return
        }
        session.addInput(input)
        let output = AVCaptureMetadataOutput()
        guard session.canAddOutput(output) else {
            onError?("QR-Scanner nicht verfügbar – bitte den Link einfügen.")
            return
        }
        session.addOutput(output)
        output.setMetadataObjectsDelegate(delegate, queue: .main)
        output.metadataObjectTypes = [.qr]
        let p = AVCaptureVideoPreviewLayer(session: session)
        p.videoGravity = .resizeAspectFill
        p.frame = view.bounds
        view.layer.addSublayer(p)
        preview = p
        let s = session
        DispatchQueue.global(qos: .userInitiated).async { s.startRunning() }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        preview?.frame = view.bounds
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        let s = session
        if s.isRunning { DispatchQueue.global(qos: .userInitiated).async { s.stopRunning() } }
    }
}
