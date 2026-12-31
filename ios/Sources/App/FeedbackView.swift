import SwiftUI

extension Notification.Name {
    static let shaken = Notification.Name("shaken")
}

extension UIWindow {
    // UIKit tells only the window of a shake, and SwiftUI makes the window.
    open override func motionEnded(_ motion: UIEvent.EventSubtype, with event: UIEvent?) {
        if motion == .motionShake { NotificationCenter.default.post(name: .shaken, object: nil) }
        super.motionEnded(motion, with: event)
    }
}

// Shake anywhere: it takes the screen as it is, asks what kind of report, then
// opens the sheet. The menu opens the same sheet.
// The swarm app's own (ios/Sources/FeedbackView.swift there), with this app's words.
struct ShakeToReport: ViewModifier {
    struct Draft: Identifiable {
        let id = UUID()
        let kind: Report.Kind
        let screenshot: UIImage?
    }

    @Environment(ReportDesk.self) private var desk
    @AppStorage("shake") private var enabled = true
    @State private var asking = false
    @State private var screenshot: UIImage?

    func body(content: Content) -> some View {
        @Bindable var desk = desk
        content
            .onReceive(NotificationCenter.default.publisher(for: .shaken)) { _ in
                guard desk.isOn, enabled, !asking, desk.draft == nil else { return }
                screenshot = Self.capture()
                UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                asking = true
            }
            .alert("Something to report?", isPresented: $asking) {
                ForEach(Report.Kind.allCases, id: \.self) { kind in
                    Button(kind == .issue ? "Report Issue" : kind.title) { desk.draft = Draft(kind: kind, screenshot: screenshot) }
                }
                Button("Cancel", role: .cancel) {}
            } message: { Text("You shook your iPhone. A screenshot and the app’s log can go with it.") }
            .sheet(item: $desk.draft) { FeedbackView(draft: $0) }
    }

    @MainActor static func capture() -> UIImage? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        guard let window = (scenes.first { $0.activationState == .foregroundActive } ?? scenes.first)?.keyWindow,
              window.bounds.height > 1 else { return nil }
        // Points, not pixels: enough to read, and well within what a host takes.
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1.5
        format.opaque = true
        return UIGraphicsImageRenderer(bounds: window.bounds, format: format).image { _ in
            window.drawHierarchy(in: window.bounds, afterScreenUpdates: false)
        }
    }
}

struct FeedbackView: View {
    let draft: ShakeToReport.Draft
    @Environment(ReportDesk.self) private var desk
    @Environment(\.dismiss) private var dismiss
    @State private var kind: Report.Kind
    @State private var title = ""
    @State private var details = ""
    @State private var withScreenshot = true
    @State private var withLog: Bool
    @State private var sending = false
    @State private var outcome: ReportDesk.Outcome?
    @FocusState private var describing: Bool

    init(draft: ShakeToReport.Draft) {
        self.draft = draft
        _kind = State(initialValue: draft.kind)
        _withLog = State(initialValue: draft.kind == .issue)
    }

    var body: some View {
        NavigationStack {
            Group { if let outcome { result(outcome) } else { form } }
                .navigationTitle(outcome == nil ? kind.title : "Thanks")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(outcome == nil ? "Cancel" : "Done") { dismiss() }.disabled(sending)
                    }
                    if outcome == nil {
                        ToolbarItem(placement: .confirmationAction) {
                            if sending { ProgressView() }
                            else { Button("Send", action: send).disabled(Report.title(title, details: details) == nil) }
                        }
                    }
                }
        }
        // A swipe must not lose what was typed.
        .interactiveDismissDisabled(sending || outcome == nil && !(title + details).isEmpty)
    }

    private var form: some View {
        Form {
            Section {
                Picker("Type", selection: $kind) {
                    ForEach(Report.Kind.allCases, id: \.self) { Text($0.title) }
                }.pickerStyle(.segmented)
            }
            Section {
                TextField("Title (optional)", text: $title)
                TextField(kind == .issue ? "What happened, and what you expected" : "What it should do, and how you’d use it",
                          text: $details, axis: .vertical).lineLimit(5...).focused($describing)
            } footer: {
                Text("This becomes a public issue on GitHub, so leave out names and anything personal.")
            }
            Section {
                if let screenshot = draft.screenshot {
                    Toggle("Include screenshot", isOn: $withScreenshot)
                    if withScreenshot {
                        Image(uiImage: screenshot).resizable().scaledToFit().frame(maxHeight: 220)
                            .clipShape(RoundedRectangle(cornerRadius: 10)).frame(maxWidth: .infinity)
                            .accessibilityLabel("The screenshot")
                    }
                }
                Toggle("Include the app’s log", isOn: $withLog)
                if withLog {
                    DisclosureGroup("What it says") {
                        Text(verbatim: Log.shared.text).font(.caption2.monospaced()).textSelection(.enabled)
                    }
                }
            } footer: { Text("These stay on the machine that takes the report, and are not put on GitHub.") }
        }
        .disabled(sending)
        // So that dictating takes one tap, on the keyboard's microphone.
        .onAppear { describing = true }
    }

    private func result(_ outcome: ReportDesk.Outcome) -> some View {
        Form {
            switch outcome {
            case .filed(let issue):
                Label("It is an issue now.", systemImage: "checkmark.circle.fill").foregroundStyle(.green)
                if let url = URL(string: issue), url.scheme == "https" { Link("Open on GitHub", destination: url) }
            case .waiting(let why):
                Label("Saved on this iPhone", systemImage: "clock.arrow.circlepath").foregroundStyle(.orange)
                Text("\(why) It is sent by itself the next time the app reaches a machine that takes reports.")
            case .lost:
                Label("It could not be saved", systemImage: "xmark.circle.fill").foregroundStyle(.red)
            }
        }
    }

    private func send() {
        guard let title = Report.title(title, details: details) else { return }
        sending = true
        let device = UIDevice.current
        let report = Report(kind: kind, title: title, details: details,
                            about: "Poker for iPhone, built from \(ReportDesk.revision)\n\(device.systemName) \(device.systemVersion)",
                            diagnostics: withLog ? Log.shared.text : nil,
                            screenshot: withScreenshot ? draft.screenshot?.jpegData(compressionQuality: 0.6) : nil)
        Task {
            outcome = await desk.submit(report)
            sending = false
        }
    }
}
