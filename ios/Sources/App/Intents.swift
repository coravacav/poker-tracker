import AppIntents

// What Siri, Shortcuts and the Action button can do at the table.
//
// From iOS 27.3 the ones marked as tools at the end are Siri's to choose from: it picks one by
// its title and description, and fills in the players and the amount from your own words. It
// then no longer listens for the phrases in `PokerShortcuts`, so the tools cover all of those.
// Without Siri's new model the phrases still work, and it asks for whatever is missing.
//
// They run while the phone is locked: it is usually in a pocket or face down on the table.
// Everything they do shows on the host's screen at once and can be undone.

extension TableError: CustomLocalizedStringResourceConvertible {
    var localizedStringResource: LocalizedStringResource { "\(message)" }
}

// MARK: Players

struct PlayerEntity: AppEntity {
    static var typeDisplayRepresentation: TypeDisplayRepresentation { "Player" }
    static var defaultQuery: PlayerQuery { PlayerQuery() }

    let id: String
    let name: String

    init(_ player: Player) { (id, name) = (player.id, player.name) }
    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(name)") }
}

struct PlayerQuery: EntityStringQuery {
    func entities(for identifiers: [String]) async throws -> [PlayerEntity] {
        let known = Desk.players.filter { identifiers.contains($0.id) }
        if known.count == identifiers.count { return known.map(PlayerEntity.init) }
        return try await seated().players.filter { identifiers.contains($0.id) }.map(PlayerEntity.init)
    }

    func entities(matching string: String) async throws -> [PlayerEntity] {
        let (players, host) = try await seated()
        return players.matching(string, host: host).map(PlayerEntity.init)
    }

    func suggestedEntities() async throws -> [PlayerEntity] { Desk.players.map(PlayerEntity.init) }

    // From the table, since someone may have just sat down.
    private func seated() async throws -> (players: [Player], host: String?) {
        let room = try await Desk.table().openRoom()
        Desk.players = room.state.seated
        return (room.state.seated, room.hostPlayerId)
    }
}

// MARK: Requests

struct CheckRequests: AppIntent {
    static var title: LocalizedStringResource { "Check What’s Waiting" }
    static var description: IntentDescription {
        "Reads out the poker entries that are waiting for the host to approve, without approving any. Use it for questions such as whether anyone needs something, or what is waiting at the poker table."
    }
    static var openAppWhenRun: Bool { false }
    static var authenticationPolicy: IntentAuthenticationPolicy { .alwaysAllowed }

    func perform() async throws -> some IntentResult & ReturnsValue<String> & ProvidesDialog {
        let room = try await Desk.table().openRoom()
        let waiting = room.pending.filter(\.needsHost)
        let said = waiting.isEmpty ? "Nothing is waiting for you.\(room.others)" : "\(waiting.map(\.sentence).joined(separator: ". ")).\(room.others)"
        return .result(value: said, dialog: "\(said)")
    }
}

struct ApproveRequests: AppIntent {
    static var title: LocalizedStringResource { "Approve Requests" }
    static var description: IntentDescription {
        "Approves the poker entries waiting for the host, such as buy-ins, cash-outs, and chips passed between players: all of them, or only those of one player. It reads them out and asks first. Use it only for entries players have already asked for, not to record a new one."
    }
    static var openAppWhenRun: Bool { false }
    static var authenticationPolicy: IntentAuthenticationPolicy { .alwaysAllowed }
    @Parameter(title: "Player", description: "Only this player’s requests. Leave it out for everyone’s.")
    var player: PlayerEntity?
    static var parameterSummary: some ParameterSummary { Summary("Approve requests from \(\.$player)") }

    func perform() async throws -> some IntentResult & ReturnsValue<String> & ProvidesDialog {
        let said = try await answerRequests(of: player, approve: true)
        return .result(value: said, dialog: "\(said)")
    }
}

struct RejectRequests: AppIntent {
    static var title: LocalizedStringResource { "Turn Down Requests" }
    static var description: IntentDescription {
        "Turns down poker entries waiting for the host, sending them back to the players who asked: all of them, or only those of one player. It reads them out and asks first."
    }
    static var openAppWhenRun: Bool { false }
    static var authenticationPolicy: IntentAuthenticationPolicy { .alwaysAllowed }
    @Parameter(title: "Player", description: "Only this player’s requests. Leave it out for everyone’s.")
    var player: PlayerEntity?
    static var parameterSummary: some ParameterSummary { Summary("Turn down requests from \(\.$player)") }

    func perform() async throws -> some IntentResult & ReturnsValue<String> & ProvidesDialog {
        let said = try await answerRequests(of: player, approve: false)
        return .result(value: said, dialog: "\(said)")
    }
}

extension Room {
    /// What isn't the host's to answer by voice, as a sentence to add.
    fileprivate var others: String {
        let disputed = pending.count { $0.kind == .disputed }
        let waiting = pending.count { $0.kind == .waiting }
        return (disputed == 0 ? "" : " \(disputed) disputed: open Poker to settle \(disputed == 1 ? "it" : "them").")
            + (waiting == 0 ? "" : " \(waiting) waiting on other players.")
    }
}

extension AppIntent {
    /// More than this is too much to listen to. The rest is said to be left.
    private var readAloud: Int { 5 }

    // Answers exactly what it read out: a request that comes in meanwhile waits for the next time.
    fileprivate func answerRequests(of player: PlayerEntity?, approve: Bool) async throws -> String {
        let table = try Desk.table()
        let room = try await table.openRoom()
        let all = room.pending.filter { $0.needsHost && (player == nil || $0.playerIds.contains(player!.id)) }
        guard !all.isEmpty else { return player.map { "Nothing from \($0.name) is waiting for you." } ?? "Nothing is waiting for you.\(room.others)" }

        let read = Array(all.prefix(readAloud))
        let left = all.count - read.count
        let verb = approve ? "Approve" : "Turn down"
        let which = read.count == 1 ? "it" : read.count == 2 ? "both" : "all \(read.count)"
        try await requestConfirmation(
            actionName: .custom(
                acceptLabel: "\(verb)", acceptAlternatives: approve ? ["Yes", "Approve it", "Approve them", "Approve all"] : ["Yes", "Turn it down", "Turn them down", "Reject"],
                denyLabel: "Not Now", denyAlternatives: ["No", "Cancel"], destructive: !approve),
            dialog: "\(read.map(\.sentence).joined(separator: ". ")). \(verb) \(which)?")

        var done = 0, settled = 0
        for pending in read {
            do {
                if try await table.answer(pending, approve: approve) == .done { done += 1 } else { settled += 1 }
            } catch let error as TableError where done > 0 {
                throw TableError.refused("\(approve ? "Approved" : "Turned down") \(done) of \(read.count), then stopped. \(error.message)")
            }
        }
        await Log.shared.note("Siri: \(approve ? "approved" : "turned down") \(done), \(settled) settled already")
        guard done > 0 else { return "\(read.count == 1 ? "That was" : "Those were") already settled." }
        var said = approve ? (done == 1 ? "Approved." : "Approved \(done).") : (done == 1 ? "Turned down." : "Turned down \(done).")
        if settled > 0 { said += " \(settled) \(settled == 1 ? "was" : "were") already settled." }
        if left > 0 { said += " \(left) more waiting." }
        return said
    }
}

// MARK: Recording

struct RecordBuyIn: AppIntent {
    static var title: LocalizedStringResource { "Record a Buy-In" }
    static var description: IntentDescription {
        "Records that a player bought chips from the bank in the poker game: a buy-in, a rebuy, a top-up or an add-on. Without an amount it uses the game’s usual buy-in. For chips bought from another player, use Record Chips Between Players."
    }
    static var openAppWhenRun: Bool { false }
    static var authenticationPolicy: IntentAuthenticationPolicy { .alwaysAllowed }
    @Parameter(title: "Player", description: "Who gets the chips. “Me” is the host.", requestValueDialog: "Who’s buying in?")
    var player: PlayerEntity
    @Parameter(title: "Amount", description: "In the game’s currency, such as 40 for forty dollars. Leave it out when no amount was said.")
    var amount: Double?
    static var parameterSummary: some ParameterSummary { Summary("Buy in \(\.$player) for \(\.$amount)") }

    func perform() async throws -> some IntentResult & ReturnsValue<String> & ProvidesDialog {
        let table = try Desk.table()
        let room = try await table.openRoom()
        guard let cents = amount.map(Money.cents) ?? room.state.settings.defaultBuyInCents, cents > 0 else { throw $amount.needsValueError("For how much?") }
        let (_, game) = try await record(.buyIn(player: player.id, cents: cents), ask: "Buy in \(player.name) for \(room.money(cents))?", at: table, in: room)
        let total = game.standings[player.id]?.boughtIn ?? cents
        let said = "\(player.name) bought in for \(room.money(cents)).\(total == cents ? "" : " That’s \(room.money(total)) in total.")"
        return .result(value: said, dialog: "\(said)")
    }
}

struct RecordTransfer: AppIntent {
    static var title: LocalizedStringResource { "Record Chips Between Players" }
    static var description: IntentDescription {
        "Records that one poker player gave chips to another, to settle at the end of the night. When a player buys chips from another player, the seller is the one who gives. Not for buy-ins from the bank."
    }
    static var openAppWhenRun: Bool { false }
    static var authenticationPolicy: IntentAuthenticationPolicy { .alwaysAllowed }
    @Parameter(title: "From", description: "Who gave the chips. “Me” is the host.", requestValueDialog: "Who gave the chips?")
    var giver: PlayerEntity
    @Parameter(title: "To", description: "Who got the chips. “Me” is the host.", requestValueDialog: "Who got them?")
    var receiver: PlayerEntity
    @Parameter(title: "Amount", description: "In the game’s currency, such as 20 for twenty dollars.", requestValueDialog: "How much?")
    var amount: Double
    static var parameterSummary: some ParameterSummary { Summary("\(\.$giver) gave \(\.$receiver) \(\.$amount)") }

    func perform() async throws -> some IntentResult & ReturnsValue<String> & ProvidesDialog {
        let table = try Desk.table()
        let room = try await table.openRoom()
        guard giver.id != receiver.id else { throw $receiver.needsValueError("Who did \(giver.name) give them to?") }
        guard let cents = Money.cents(amount), cents > 0 else { throw $amount.needsValueError("How much?") }
        try await record(.gave(from: giver.id, to: receiver.id, cents: cents), ask: "\(giver.name) gave \(receiver.name) \(room.money(cents)). Record it?", at: table, in: room)
        let said = "\(giver.name) gave \(receiver.name) \(room.money(cents))."
        return .result(value: said, dialog: "\(said)")
    }
}

struct RecordCashOut: AppIntent {
    static var title: LocalizedStringResource { "Record a Cash-Out" }
    static var description: IntentDescription {
        "Records that a poker player returned chips to the bank. Normally they are done for the night. If they keep playing and only took some chips off the table, set Still Playing."
    }
    static var openAppWhenRun: Bool { false }
    static var authenticationPolicy: IntentAuthenticationPolicy { .alwaysAllowed }
    @Parameter(title: "Player", description: "Who returned chips. “Me” is the host.", requestValueDialog: "Who’s cashing out?")
    var player: PlayerEntity
    @Parameter(title: "Amount", description: "What the chips are worth, in the game’s currency. Zero for a player who lost them all.", requestValueDialog: "How much?")
    var amount: Double
    @Parameter(title: "Still Playing", description: "They took some chips off the table and play on.", default: false)
    var stillPlaying: Bool
    static var parameterSummary: some ParameterSummary {
        Summary("Cash out \(\.$player) for \(\.$amount)") { \.$stillPlaying }
    }

    func perform() async throws -> some IntentResult & ReturnsValue<String> & ProvidesDialog {
        let table = try Desk.table()
        let room = try await table.openRoom()
        guard let cents = Money.cents(amount), cents > 0 || !stillPlaying else { throw $amount.needsValueError("How much?") }
        let ask = stillPlaying ? "Take \(room.money(cents)) off the table for \(player.name), who keeps playing?" : "Cash \(player.name) out for \(room.money(cents)), done for the night?"
        try await record(.cashOut(player: player.id, cents: cents, stillPlaying: stillPlaying), ask: ask, at: table, in: room)
        let said = stillPlaying ? "\(player.name) took \(room.money(cents)) off the table." : "\(player.name) cashed out \(room.money(cents))."
        return .result(value: said, dialog: "\(said)")
    }
}

struct UndoLastEntry: AppIntent {
    static var title: LocalizedStringResource { "Undo My Last Entry" }
    static var description: IntentDescription {
        "Takes back the last poker entry this iPhone recorded, by voice or in the app. It says which one and asks first. It does not touch entries that players made or that were approved."
    }
    static var openAppWhenRun: Bool { false }
    static var authenticationPolicy: IntentAuthenticationPolicy { .alwaysAllowed }

    func perform() async throws -> some IntentResult & ReturnsValue<String> & ProvidesDialog {
        let table = try Desk.table()
        let room = try await table.openRoom()
        guard let last = Desk.lastEntry, let entry = room.state.active.first(where: { $0.id == last }) else {
            let said = "There’s nothing from this iPhone to undo."
            return .result(value: said, dialog: "\(said)")
        }
        let sentence = room.sentence(for: entry)
        try await requestConfirmation(
            actionName: .custom(acceptLabel: "Undo", acceptAlternatives: ["Yes", "Undo it"], denyLabel: "Keep", denyAlternatives: ["No", "Cancel"], destructive: true),
            dialog: "\(sentence). Undo it?")
        try await table.void(last, in: room)
        Desk.lastEntry = nil
        await Log.shared.note("Siri: undid an entry")
        let said = "Undone: \(sentence.hasPrefix("You ") ? sentence.lowercasedFirst : sentence)."
        return .result(value: said, dialog: "\(said)")
    }
}

extension AppIntent {
    @discardableResult
    fileprivate func record(_ new: NewEntry, ask: String, at table: HostTable, in room: Room) async throws -> (entry: Entry, game: Game) {
        // Before asking about something that can't be.
        if let problem = new.problem(in: room) { throw TableError.refused(problem) }
        try await requestConfirmation(
            conditions: Desk.asksFirst ? [] : .lowConfidenceSource,
            actionName: .custom(acceptLabel: "Record", acceptAlternatives: ["Yes", "Record it", "Do it"], denyLabel: "Cancel", denyAlternatives: ["No"], destructive: false),
            dialog: "\(ask)")
        let recorded = try await table.record(new, in: room)
        Desk.lastEntry = recorded.entry.id
        await Log.shared.note("Siri: recorded \(recorded.entry.type)")
        return recorded
    }
}

// MARK: Phrases

/// At most ten, each with one choice in a phrase, so amounts are asked for.
struct PokerShortcuts: AppShortcutsProvider {
    static var shortcutTileColor: ShortcutTileColor { .grayGreen }
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: ApproveRequests(),
            phrases: [
                "Approve \(.applicationName)", "Approve in \(.applicationName)", "Approve requests in \(.applicationName)",
                "Approve everything in \(.applicationName)", "Approve \(\.$player) in \(.applicationName)",
            ], shortTitle: "Approve", systemImageName: "checkmark.circle")
        AppShortcut(
            intent: CheckRequests(),
            phrases: ["Check \(.applicationName)", "What’s waiting in \(.applicationName)", "Any requests in \(.applicationName)"],
            shortTitle: "What’s Waiting", systemImageName: "tray")
        AppShortcut(
            intent: RecordBuyIn(),
            phrases: [
                "Buy in \(\.$player) in \(.applicationName)", "Rebuy \(\.$player) in \(.applicationName)",
                "\(\.$player) bought in in \(.applicationName)", "\(\.$player) rebought in \(.applicationName)", "Record a buy-in in \(.applicationName)",
                "New buy-in in \(.applicationName)",
            ], shortTitle: "Buy-In", systemImageName: "plus.circle")
        AppShortcut(
            intent: RecordTransfer(),
            phrases: ["\(\.$giver) gave chips in \(.applicationName)", "Record a transfer in \(.applicationName)", "Move chips in \(.applicationName)"],
            shortTitle: "Between Players", systemImageName: "arrow.left.arrow.right.circle")
        AppShortcut(
            intent: RecordCashOut(),
            phrases: ["Cash out \(\.$player) in \(.applicationName)", "Record a cash-out in \(.applicationName)"],
            shortTitle: "Cash-Out", systemImageName: "minus.circle")
        AppShortcut(
            intent: UndoLastEntry(),
            phrases: ["Undo in \(.applicationName)", "Undo that in \(.applicationName)", "Undo the last entry in \(.applicationName)"],
            shortTitle: "Undo", systemImageName: "arrow.uturn.backward.circle")
        AppShortcut(
            intent: RejectRequests(),
            phrases: ["Turn down \(\.$player) in \(.applicationName)", "Reject requests in \(.applicationName)", "Turn down requests in \(.applicationName)"],
            shortTitle: "Turn Down", systemImageName: "xmark.circle")
    }
}

// MARK: Tools

// What `@AppIntent(.tool)` adds. The macro itself doesn't build for iOS before 27.3.
@available(iOS 27.3, *) extension CheckRequests: ToolIntent {}
@available(iOS 27.3, *) extension ApproveRequests: ToolIntent {}
@available(iOS 27.3, *) extension RejectRequests: ToolIntent {}
@available(iOS 27.3, *) extension RecordBuyIn: ToolIntent {}
@available(iOS 27.3, *) extension RecordTransfer: ToolIntent {}
@available(iOS 27.3, *) extension RecordCashOut: ToolIntent {}
@available(iOS 27.3, *) extension UndoLastEntry: ToolIntent {}
