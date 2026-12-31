import Foundation

/// An entry this app can record. The room's server gives it an id and a time.
enum NewEntry: Equatable {
    case buyIn(player: String, cents: Int)
    case gave(from: String, to: String, cents: Int)
    case cashOut(player: String, cents: Int, stillPlaying: Bool)

    // The same fields the web app's own dialogs send (src/components/pokerTable).
    var entry: Entry {
        var entry = Entry(id: "transaction_iphone", type: "", createdAt: Date.now.ISO8601Format(), amountCents: 0)
        switch self {
        case .buyIn(let player, let cents):
            (entry.type, entry.amountCents, entry.toPlayerId) = ("bank_buy_in", cents, player)
        case .gave(let from, let to, let cents):
            (entry.type, entry.amountCents, entry.fromPlayerId, entry.toPlayerId) = ("player_gave", cents, from, to)
            entry.category = "poker"
        case .cashOut(let player, let cents, let stillPlaying):
            (entry.type, entry.amountCents, entry.fromPlayerId) = ("bank_cash_out", cents, player)
            entry.cashOutKind = stillPlaying ? "partial" : "final"
        }
        return entry
    }

    /// Why the table can't take this entry now, or nil.
    func problem(in room: Room) -> String? {
        let entry = entry
        for id in entry.playerIds where room.player(id)?.isActive != true {
            return "\(room.player(id)?.name ?? "That player") is no longer at the table."
        }
        switch self {
        case .gave(let from, let to, _) where from == to: return "Choose two different players."
        case .cashOut(let player, _, false):
            if room.state.isCashedOut(player) { return "\(room.player(player)?.name ?? "That player") has already cashed out. Correct the count on the computer." }
            if entry.amountCents == 0 { return nil }
        default: break
        }
        return entry.amountCents > 0 ? nil : "The amount has to be more than zero."
    }
}

struct Standing: Equatable {
    /// What the player bought from the bank, whoever paid for it.
    var boughtIn = 0
    /// Up or down so far, counting only what is in the ledger. Food is left out, as during a game on the web.
    var net = 0
}

extension Game {
    var active: [Entry] { transactions.filter { $0.voidedAt == nil } }

    /// As `buildPlayerSummaries` does (src/domain/ledger.ts).
    var standings: [String: Standing] {
        var found = Dictionary(uniqueKeysWithValues: players.map { ($0.id, Standing()) })
        func add(_ id: String?, _ cents: Int) { if let id { found[id]?.net += cents } }
        for entry in active where !entry.isFood {
            let cents = entry.amountCents
            switch entry.type {
            case "bank_buy_in":
                if let player = entry.toPlayerId { found[player]?.boughtIn += cents }
                add(entry.coveredByPlayerId ?? entry.toPlayerId, -cents)
            case "bank_cash_out": add(entry.fromPlayerId, cents)
            case "player_gave", "player_transfer":
                add(entry.fromPlayerId, cents)
                add(entry.toPlayerId, -cents)
            case "player_owes":
                add(entry.fromPlayerId, -cents)
                add(entry.toPlayerId, cents)
            case "debt_coverage":
                add(entry.coveredPlayerId, cents)
                add(entry.coveredByPlayerId, -cents)
            default: break
            }
        }
        return found
    }

    /// Chips out of the bank and not yet returned.
    var inPlay: Int {
        active.reduce(0) { total, entry in
            switch entry.type {
            case "bank_buy_in": total + entry.amountCents
            case "bank_cash_out": total - entry.amountCents
            case "manual_bank_adjustment": total + (entry.bankDirection == "outgoing" ? -1 : 1) * entry.amountCents
            default: total
            }
        }
    }

    /// Their last chips went back to the bank. A later buy-in brings them back in.
    func isCashedOut(_ player: String) -> Bool {
        let last = active.enumerated().filter { _, entry in
            switch entry.type {
            case "bank_buy_in": entry.toPlayerId == player
            case "bank_cash_out": entry.fromPlayerId == player
            case "player_gave", "player_transfer": !entry.isFood && (entry.fromPlayerId == player || entry.toPlayerId == player)
            default: false
            }
        }.max { ($0.element.createdAt ?? "", $0.offset) < ($1.element.createdAt ?? "", $1.offset) }?.element
        return last?.type == "bank_cash_out" && last?.cashOutKind == "final"
    }
}
