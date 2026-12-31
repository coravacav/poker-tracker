import AVFoundation
import SwiftUI
import VisionKit

/// The camera, until it sees a QR code.
struct ScanSheet: View {
    static var isSupported: Bool { DataScannerViewController.isSupported }

    @Environment(\.dismiss) private var dismiss
    @Environment(TableModel.self) private var model
    @State private var failed = false

    var body: some View {
        NavigationStack {
            Group {
                if failed {
                    ContentUnavailableView {
                        Label("No Camera", systemImage: "video.slash")
                    } description: { Text("Allow the camera for Poker in Settings, or paste the pairing link.") } actions: {
                        if let url = URL(string: UIApplication.openSettingsURLString) { Link("Open Settings", destination: url) }
                    }
                } else {
                    Scanner(found: { code in
                        dismiss()
                        Task { await model.pair(code) }
                    }, failed: { failed = true }).ignoresSafeArea()
                }
            }
            .navigationTitle("Scan Pairing Code").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
    }
}

private struct Scanner: UIViewControllerRepresentable {
    let found: (String) -> Void
    let failed: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(found: found) }

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])], isHighlightingEnabled: true)
        scanner.delegate = context.coordinator
        return scanner
    }

    // Starting asks for the camera the first time, and throws without it.
    func updateUIViewController(_ scanner: DataScannerViewController, context: Context) {
        guard !context.coordinator.started else { return }
        context.coordinator.started = true
        Task {
            _ = await AVCaptureDevice.requestAccess(for: .video)
            do { try scanner.startScanning() } catch { failed() }
        }
    }

    static func dismantleUIViewController(_ scanner: DataScannerViewController, coordinator: Coordinator) { scanner.stopScanning() }

    @MainActor final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        let found: (String) -> Void
        var started = false
        private var done = false
        init(found: @escaping (String) -> Void) { self.found = found }

        func dataScanner(_: DataScannerViewController, didAdd added: [RecognizedItem], allItems _: [RecognizedItem]) {
            for case .barcode(let code) in added {
                guard !done, let text = code.payloadStringValue else { continue }
                done = true
                found(text)
            }
        }
    }
}
