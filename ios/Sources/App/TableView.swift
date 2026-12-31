import SwiftUI

struct TableView: View {
    @Environment(TableModel.self) private var model
    @State private var recording: Player?

    var body: some View {
        Group {
            if let room = model.room { table(room) }
            else if let trouble = model.trouble, trouble != .offline { gone(trouble) }
            else if model.trouble == .offline { ContentUnavailableView("No Connection", systemImage: "wifi.slash", description: Text("Trying again every few seconds.")) }
            else { ProgressView() }
        }
        .navigationTitle(model.room?.name ?? model.pairing?.gameName ?? "Poker")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .topBarTrailing) { MoreMenu() } }
        .sheet(item: $recording) { player in
            if let room = model.room { RecordView(player: player, room: room) }
        }
    }

    private func gone(_ trouble: TableError) -> some View {
        ContentUnavailableView {
            Label("Not Hosting", systemImage: "suit.spade")
        } description: { Text(trouble.message) } actions: {
            Button("Start Over") { Task { await model.leave() } }.buttonStyle(.borderedProminent)
        }
    }

    private func table(_ room: Room) -> some View {
        let standings = room.state.standings
        let pending = room.pending
        return List {
            if !room.isActive {
                Section {
                    Label("This game has ended", systemImage: "flag.checkered")
                    Button("Pair with the Next Game") { Task { await model.leave() } }
                }
            } else if let trouble = model.trouble {
                Label(trouble == .offline ? "Can’t reach the table. This may be out of date." : trouble.message, systemImage: "exclamationmark.triangle")
                    .foregroundStyle(.orange)
            }
            if room.isActive {
                Section("Waiting for You") {
                    let mine = pending.filter(\.needsHost)
                    if mine.isEmpty { Text("Nothing right now").foregroundStyle(.secondary) }
                    ForEach(mine) { PendingRow(pending: $0, yes: "Approve", no: "Turn Down") }
                }
                group("Disputed", pending.filter { $0.kind == .disputed }, yes: "Record Anyway", no: "Dismiss")
                group("Waiting on Other Players", pending.filter { $0.kind == .waiting }, yes: "Approve for Them", no: "Turn Down")
            }
            Section {
                ForEach(room.state.seated) { player in
                    Button { recording = player } label: { PlayerRow(player: player, standing: standings[player.id] ?? .init(), room: room) }
                        .disabled(!room.isActive)
                        .accessibilityHint("Records an entry")
                }
            } header: {
                HStack {
                    Text("Players")
                    Spacer()
                    Text("\(room.money(room.state.inPlay)) in play").monospacedDigit()
                }
            } footer: { if room.isActive { Text("Tap a player to record an entry.") } }
            let recent = room.state.active.suffix(10).reversed()
            if !recent.isEmpty {
                Section {
                    ForEach(recent, id: \.id) { entry in
                        HStack {
                            Text(room.sentence(for: entry))
                            Spacer()
                            if let made = entry.createdAt.flatMap({ try? Date($0, strategy: .iso8601WithFractions) }) { Text(made, format: .dateTime.hour().minute()).foregroundStyle(.secondary) }
                        }
                        .font(.subheadline)
                        .swipeActions { if room.isActive { Button("Undo", role: .destructive) { Task { await model.void(entry) } } } }
                    }
                } header: { Text("Latest Entries") } footer: { if room.isActive { Text("Swipe left on one to undo it.") } }
            }
        }
        .refreshable { await model.refresh() }
        .animation(.default, value: pending)
    }

    @ViewBuilder private func group(_ title: String, _ pending: [Pending], yes: String, no: String) -> some View {
        if !pending.isEmpty { Section(title) { ForEach(pending) { PendingRow(pending: $0, yes: yes, no: no) } } }
    }
}

extension ParseStrategy where Self == Date.ISO8601FormatStyle {
    static var iso8601WithFractions: Self { .init(includingFractionalSeconds: true) }
}

private struct PendingRow: View {
    let pending: Pending
    let yes: String
    let no: String
    @Environment(TableModel.self) private var model

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text(pending.sentence).font(.headline)
                if let note = pending.note { Text("“\(note)”").font(.subheadline).foregroundStyle(.secondary) }
                Text(pending.createdAt, format: .relative(presentation: .named)).font(.caption).foregroundStyle(.secondary)
            }
            HStack {
                Button(yes) { Task { await model.answer(pending, approve: true) } }.buttonStyle(.borderedProminent)
                Button(no) { Task { await model.answer(pending, approve: false) } }.buttonStyle(.bordered)
                if model.busy.contains(pending.id) { ProgressView().padding(.leading, 4) }
            }
            .disabled(model.busy.contains(pending.id))
        }
        .padding(.vertical, 4)
    }
}

private struct PlayerRow: View {
    let player: Player
    let standing: Standing
    let room: Room

    var body: some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(player.id == room.hostPlayerId ? "\(player.name) (you)" : player.name).foregroundStyle(Color.primary)
                Text(room.state.isCashedOut(player.id) ? "Cashed out" : standing.boughtIn == 0 ? "Not bought in" : "In for \(room.money(standing.boughtIn))")
                    .font(.subheadline).foregroundStyle(Color.secondary)
            }
            Spacer()
            // Until the chips are counted, the balance says only what they owe the bank.
            if room.state.isCashedOut(player.id) {
                Text((standing.net > 0 ? "+" : "") + room.money(standing.net)).monospacedDigit().foregroundStyle(standing.net < 0 ? Color.red : .felt)
            }
            Image(systemName: "plus.circle").foregroundStyle(.tint).accessibilityHidden(true)
        }
        .contentShape(.rect)
    }
}

/// One entry for one player.
struct RecordView: View {
    enum Kind: String, CaseIterable { case buyIn = "Buy-In", gave = "Gave Chips", cashOut = "Cash-Out" }

    let player: Player
    let room: Room
    @Environment(TableModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var kind = Kind.buyIn
    @State private var amount: String
    @State private var receiver: String?
    @State private var stillPlaying = false
    @FocusState private var typing: Bool

    init(player: Player, room: Room) {
        (self.player, self.room) = (player, room)
        _amount = State(initialValue: Self.typed(room.state.settings.defaultBuyInCents))
    }

    private static func typed(_ cents: Int) -> String { cents == 0 ? "" : cents % 100 == 0 ? "\(cents / 100)" : String(format: "%.2f", Double(cents) / 100) }

    private var entry: NewEntry? {
        guard let cents = Money.cents(typed: amount) else { return nil }
        switch kind {
        case .buyIn: return .buyIn(player: player.id, cents: cents)
        case .gave: return receiver.map { .gave(from: player.id, to: $0, cents: cents) }
        case .cashOut: return .cashOut(player: player.id, cents: cents, stillPlaying: stillPlaying)
        }
    }

    var body: some View {
        let recording = model.busy.contains("record")
        let problem = entry?.problem(in: room)
        NavigationStack {
            Form {
                Picker("Entry", selection: $kind) { ForEach(Kind.allCases, id: \.self) { Text($0.rawValue) } }.pickerStyle(.segmented)
                Section {
                    TextField("Amount", text: $amount).keyboardType(.decimalPad).font(.title2.monospacedDigit()).focused($typing).accessibilityIdentifier("amount")
                    if kind != .cashOut, room.state.settings.defaultBuyInCents > 0 {
                        HStack {
                            // The web app's quick amounts: a half, one and two buy-ins.
                            ForEach([1, 2, 4], id: \.self) { halves in
                                let cents = room.state.settings.defaultBuyInCents * halves / 2
                                Button(room.money(cents)) { amount = Self.typed(cents) }.buttonStyle(.bordered)
                            }
                        }
                    }
                    if kind == .gave {
                        Picker("To", selection: $receiver) {
                            Text("Choose").tag(String?.none)
                            ForEach(room.state.seated.filter { $0.id != player.id }) { Text($0.name).tag(Optional($0.id)) }
                        }
                    }
                    if kind == .cashOut { Toggle("Still playing", isOn: $stillPlaying) }
                } footer: {
                    if let problem { Text(problem).foregroundStyle(.red) }
                    else if kind == .gave { Text("They settle up at the end of the night.") }
                }
            }
            .onChange(of: kind) {
                amount = kind == .cashOut ? "" : Self.typed(room.state.settings.defaultBuyInCents)
                if kind == .cashOut { typing = true }
            }
            .navigationTitle(player.name).navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(recording) }
                ToolbarItem(placement: .confirmationAction) {
                    if recording { ProgressView() } else {
                        Button("Record") {
                            guard let entry else { return }
                            Task { if await model.record(entry) || model.message != nil { dismiss() } }
                        }.disabled(entry == nil || problem != nil)
                    }
                }
            }
        }
        .presentationDetents([.medium, .large])
        .interactiveDismissDisabled(recording)
    }
}
