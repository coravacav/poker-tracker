import SwiftUI

@main
struct PokerApp: App {
    @State private var model = TableModel()
    @State private var desk = ReportDesk()
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            RootView()
                .modifier(ShakeToReport())
                .environment(model)
                .environment(desk)
                .tint(.felt)
                // Restarts on each return to the app, and stops when it leaves the screen.
                .task(id: phase) {
                    guard phase == .active else { return }
                    #if DEBUG
                        if let link = UserDefaults.standard.string(forKey: "pair"), Desk.pairing?.publicId != (try? PairingLink(link))?.publicId { await model.pair(link) }
                    #endif
                    await desk.deliver()
                    await model.watch()
                }
        }
    }
}

extension Color {
    /// The web app's green, in both of its themes (src/styles/base.css).
    static let felt = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 0.30, green: 0.76, blue: 0.54, alpha: 1) : UIColor(red: 0.08, green: 0.42, blue: 0.26, alpha: 1) })
}

struct RootView: View {
    @Environment(TableModel.self) private var model

    var body: some View {
        @Bindable var model = model
        NavigationStack {
            if model.pairing == nil { PairView() } else { TableView() }
        }
        .alert("Poker", isPresented: Binding { model.message != nil } set: { if !$0 { model.message = nil } }, presenting: model.message) { _ in
            Button("OK") {}
        } message: { Text($0) }
    }
}

/// Before the first game, and between games.
struct PairView: View {
    @Environment(TableModel.self) private var model
    @State private var scanning = false

    var body: some View {
        ContentUnavailableView {
            Label("Host from this iPhone", systemImage: "suit.spade.fill")
        } description: {
            Text("On the computer, open the sharing window, choose Host, then Pair another host device. Scan the code it shows.")
        } actions: {
            VStack(spacing: 16) {
                if model.pairingNow { ProgressView("Pairing…") } else { PairButtons(scanning: $scanning) }
            }
        }
        .navigationTitle("Poker")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .topBarTrailing) { MoreMenu() } }
        .sheet(isPresented: $scanning) { ScanSheet() }
    }
}

struct PairButtons: View {
    @Binding var scanning: Bool
    @Environment(TableModel.self) private var model

    var body: some View {
        if ScanSheet.isSupported {
            Button("Scan Pairing Code", systemImage: "qrcode.viewfinder") { scanning = true }.buttonStyle(.borderedProminent).controlSize(.large)
        }
        PasteButton(payloadType: String.self) { found in
            guard let text = found.first else { return }
            Task { @MainActor in await model.pair(text) }
        }
        .accessibilityLabel("Paste pairing link")
    }
}

struct MoreMenu: View {
    @Environment(TableModel.self) private var model
    @Environment(ReportDesk.self) private var desk
    @State private var showingSiri = false
    @State private var leaving = false
    @State private var scanning = false
    @AppStorage("shake") private var shake = true

    var body: some View {
        Menu("More", systemImage: "ellipsis.circle") {
            Button("Using Siri", systemImage: "waveform") { showingSiri = true }
            if model.pairing != nil {
                Button("Pair with Another Game", systemImage: "qrcode.viewfinder") { scanning = true }
                Button("Stop Hosting Here", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) { leaving = true }
            }
            if desk.isOn {
                Section {
                    Button("Report Issue", systemImage: "ladybug") { desk.draft = .init(kind: .issue, screenshot: nil) }
                    Button("Feature Request", systemImage: "lightbulb") { desk.draft = .init(kind: .feature, screenshot: nil) }
                    Toggle("Shake to Report", isOn: $shake)
                }
            }
        }
        .sheet(isPresented: $showingSiri) { SiriView() }
        .sheet(isPresented: $scanning) {
            NavigationStack {
                VStack(spacing: 16) { PairAgain(done: { scanning = false }) }
            }.presentationDetents([.medium])
        }
        .confirmationDialog("Stop hosting from this iPhone?", isPresented: $leaving, titleVisibility: .visible) {
            Button("Stop Hosting", role: .destructive) { Task { await model.leave() } }
        } message: { Text("The game goes on. To host it here again, scan a new pairing code.") }
    }
}

private struct PairAgain: View {
    let done: () -> Void
    @Environment(TableModel.self) private var model
    @State private var scanning = false
    @State private var from: String?

    var body: some View {
        Text("Scan the pairing code of the other game. This iPhone hosts one game at a time.").multilineTextAlignment(.center).padding()
        if model.pairingNow { ProgressView("Pairing…") } else { PairButtons(scanning: $scanning) }
        Spacer()
            .navigationTitle("Pair with Another Game").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel", action: done) } }
            .sheet(isPresented: $scanning) { ScanSheet() }
            .onAppear { from = model.pairing?.publicId }
            .onChange(of: model.pairing?.publicId) { if model.pairing?.publicId != from { done() } }
            .onChange(of: model.message) { if model.message != nil { done() } }
    }
}

/// What to say, and whether Siri asks first.
struct SiriView: View {
    @Environment(\.dismiss) private var dismiss
    @AppStorage(Desk.asksFirstKey) private var asksFirst = true

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    ForEach(["Approve Poker", "Buy in Ana in Poker", "Cash out Ana in Poker", "What’s waiting in Poker", "Undo in Poker"], id: \.self) {
                        Text("“\($0)”")
                    }
                } header: { Text("Say “Siri”, then") } footer: { Text("Siri asks for whatever is missing, such as the amount.") }
                if #available(iOS 27.3, *) {
                    Section {
                        ForEach(["In Poker, Ana rebought for 40", "Jon gave Ana 20 in Poker", "Approve Jon’s buy-in in Poker"], id: \.self) { Text("“\($0)”") }
                    } header: { Text("With Apple Intelligence") } footer: { Text("Say it in your own words, with “Poker” somewhere in it.") }
                }
                Section {
                    Toggle("Ask before recording", isOn: $asksFirst)
                } footer: { Text("Siri reads the entry back and waits for a yes. Off, it records at once, and you can say “Undo in Poker”. It always reads requests out before approving them.") }
            }
            .navigationTitle("Using Siri").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
    }
}
