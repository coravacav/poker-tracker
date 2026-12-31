import Foundation

/// Something at the table that isn't in the ledger yet, and what the host can do about it.
struct Pending: Identifiable, Equatable {
    enum Kind: Equatable {
        /// A player's request to the host.
        case request
        /// An entry only the host can answer: for their own seat, or one without a phone.
        case answer
        /// Another player said it wasn't right.
        case disputed
        /// Waiting on another player's phone. The host may step in.
        case waiting
    }

    let id: String
    let kind: Kind
    /// A whole sentence without its full stop: "Ana bought in for $40".
    let sentence: String
    let note: String?
    let playerIds: Set<String>
    let createdAt: Date

    /// What "approve" by voice covers. The other two need a look first.
    var needsHost: Bool { kind == .request || kind == .answer }
}

extension Room {
    /// Everything pending, what waits for the host first, each oldest first.
    var pending: [Pending] {
        let groups: [[Pending]] = [
            guestRequests.map { request in
                Pending(id: request.id, kind: .request, sentence: sentence(for: request), note: request.transaction.note,
                        playerIds: request.transaction.playerIds, createdAt: Date(milliseconds: request.createdAt))
            } + needsHost.answer.map { pending($0, .answer) },
            needsHost.bounced.map { pending($0, .disputed) },
            (needsHost.waiting ?? []).map { pending($0, .waiting) },
        ]
        return groups.flatMap { $0.sorted { $0.createdAt < $1.createdAt } }
    }

    private func pending(_ agreement: Agreement, _ kind: Pending.Kind) -> Pending {
        Pending(id: agreement.id, kind: kind, sentence: sentence(for: agreement),
                note: kind == .disputed ? agreement.bounceReason ?? agreement.note : agreement.note,
                playerIds: Set([agreement.proposerPlayerId, agreement.counterpartyPlayerId].compactMap { $0 }),
                createdAt: Date(milliseconds: agreement.createdAt))
    }

    // MARK: Words

    private func who(_ id: String?) -> String { id != nil && id == hostPlayerId ? "you" : player(id)?.name ?? "someone" }
    private func whose(_ id: String?) -> String { id != nil && id == hostPlayerId ? "your" : "\(who(id))’s" }

    func sentence(for entry: Entry) -> String {
        let (from, to, amount) = (who(entry.fromPlayerId), who(entry.toPlayerId), money(entry.amountCents))
        let said = switch entry.type {
        case "bank_buy_in":
            entry.coveredByPlayerId.map { "\(who($0)) covered \(whose(entry.toPlayerId)) buy-in of \(amount)" } ?? "\(to) bought in for \(amount)"
        case "bank_cash_out": entry.cashOutKind == "partial" ? "\(from) took \(amount) off the table" : "\(from) cashed out \(amount)"
        case "player_gave", "player_transfer": "\(from) gave \(to) \(amount)\(entry.isFood ? " for food" : "")"
        case "player_owes": "\(from) \(from == "you" ? "owe" : "owes") \(to) \(amount)\(entry.isFood ? " for food" : "")"
        case "debt_coverage": "\(who(entry.coveredByPlayerId)) covered \(whose(entry.coveredPlayerId)) debt of \(amount)"
        default: "the bank \(entry.bankDirection == "outgoing" ? "went down" : "went up") by \(amount)"
        }
        return said.capitalizedFirst
    }

    // Any guest can ask for any entry, so say who did when it isn't one of the players in it.
    private func sentence(for request: Request) -> String {
        let said = sentence(for: request.transaction)
        guard let name = request.displayName, !request.transaction.playerIds.contains(where: { player($0)?.name == name }) else { return said }
        return "\(name) says \(said.hasPrefix("You ") ? said.lowercasedFirst : said)"
    }

    private func sentence(for agreement: Agreement) -> String {
        let (proposer, other, amount) = (who(agreement.proposerPlayerId), who(agreement.counterpartyPlayerId), money(agreement.amountCents))
        let food = agreement.category == "food" ? " for food" : ""
        let said = switch agreement.kind {
        case "bank": "\(proposer) bought in for \(amount)"
        case "cash_out": "\(proposer) cashed out \(amount)"
        case "buy" where food.isEmpty: "\(proposer) bought \(amount) of chips from \(other)"
        case "buy": "\(other) gave \(proposer) \(amount)\(food)"
        default: "\(proposer) gave \(other) \(amount)\(food)"
        }
        return said.capitalizedFirst
    }
}

extension Date {
    init(milliseconds: Double) { self.init(timeIntervalSince1970: milliseconds / 1000) }
}

extension String {
    var capitalizedFirst: String { prefix(1).uppercased() + dropFirst() }
    var lowercasedFirst: String { prefix(1).lowercased() + dropFirst() }
}

extension [String] {
    /// "A", "A and B", "A, B, and C".
    var spoken: String { formatted(.list(type: .and).locale(Locale(identifier: "en_US"))) }
}

extension [Player] {
    /// The players a spoken name could mean, best first. Siri writes what it hears, so
    /// "Jon" can arrive as "John": near misses count when nothing matches better.
    func matching(_ spoken: String, host: String?) -> [Player] {
        func plain(_ text: String) -> String {
            text.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        let said = plain(spoken)
        guard !said.isEmpty else { return [] }
        if ["me", "myself", "i"].contains(said), let me = first(where: { $0.id == host }) { return [me] }
        let names = map { (player: $0, name: plain($0.name)) }
        let tests: [(String) -> Bool] = [
            { $0 == said },
            { $0.split(separator: " ").contains { $0 == said } || said.split(separator: " ").first.map(String.init) == $0 },
            { $0.hasPrefix(said) },
            { name in
                let first = name.split(separator: " ").first.map(String.init) ?? name
                return [name, first].contains { $0.edits(to: said) <= (Swift.min($0.count, said.count) > 5 ? 2 : Swift.min($0.count, said.count) > 2 ? 1 : 0) }
            },
            // "Sam Leigh" for Sam Lee.
            { $0.split(separator: " ").first == said.split(separator: " ").first },
        ]
        for test in tests {
            let found = names.filter { test($0.name) }.map(\.player)
            if !found.isEmpty { return found }
        }
        return []
    }
}

private extension String {
    /// Letters to add, drop or change to turn one into the other.
    func edits(to other: String) -> Int {
        let other = Array(other)
        var row = Array(0...other.count)
        for (i, letter) in enumerated() {
            var diagonal = row[0]
            row[0] = i + 1
            for (j, target) in other.enumerated() {
                (diagonal, row[j + 1]) = (row[j + 1], Swift.min(row[j] + 1, row[j + 1] + 1, diagonal + (letter == target ? 0 : 1)))
            }
        }
        return row[other.count]
    }
}
