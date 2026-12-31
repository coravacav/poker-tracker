import Foundation

// What `rooms:hostView` answers (convex/lib/roomValidators.ts), as far as this app needs it.
// Anything it doesn't know is ignored, so the web app can add to it.

struct Player: Codable, Hashable, Identifiable {
    let id: String
    let name: String
    let isActive: Bool
    var seatIndex: Int?
}

struct Entry: Codable, Hashable {
    /// None in a player's request: the server gives it one when the host approves.
    var id: String?
    var type: String
    var createdAt: String?
    var amountCents: Int
    var fromPlayerId: String?
    var toPlayerId: String?
    var coveredByPlayerId: String?
    var coveredPlayerId: String?
    var bankDirection: String?
    var category: String?
    var cashOutKind: String?
    var note: String?
    var voidedAt: String?

    /// Shared food is settled with everything else, but is not chips.
    var isFood: Bool {
        guard ["player_gave", "player_owes", "player_transfer"].contains(type) else { return false }
        return (category ?? (type == "player_owes" ? "food" : "poker")) == "food"
    }

    var playerIds: Set<String> { Set([fromPlayerId, toPlayerId, coveredByPlayerId, coveredPlayerId].compactMap { $0 }) }

    /// The same entry apart from what the server fills in.
    func records(_ other: Entry) -> Bool {
        type == other.type && amountCents == other.amountCents && fromPlayerId == other.fromPlayerId
            && toPlayerId == other.toPlayerId && cashOutKind == other.cashOutKind && note == other.note
    }
}

struct Game: Codable, Hashable {
    struct Settings: Codable, Hashable {
        let gameName: String
        let currencyCode: String
        let defaultBuyInCents: Int
    }

    let settings: Settings
    let players: [Player]
    let transactions: [Entry]

    /// Who is at the table, in seat order.
    var seated: [Player] { players.filter(\.isActive).sorted { ($0.seatIndex ?? 0) < ($1.seatIndex ?? 0) } }
}

struct Room: Decodable, Equatable {
    struct Request: Decodable, Equatable {
        let id: String
        let displayName: String?
        let transaction: Entry
        let createdAt: Double
    }

    struct Agreement: Decodable, Equatable {
        let id: String
        let kind: String
        let category: String?
        let amountCents: Int
        let note: String?
        let proposerPlayerId: String
        let counterpartyPlayerId: String?
        let bounceReason: String?
        let createdAt: Double
    }

    struct Needs: Decodable, Equatable {
        let answer: [Agreement]
        let bounced: [Agreement]
        let waiting: [Agreement]?
    }

    let publicId: String
    let name: String
    let status: String
    let version: Int
    let state: Game
    let hostPlayerId: String?
    let currentHostDeviceId: String?
    let guestRequests: [Request]
    let needsHost: Needs

    var isActive: Bool { status == "active" }
    var currency: String { state.settings.currencyCode }
    func money(_ cents: Int) -> String { Money.text(cents, currency) }
    func player(_ id: String?) -> Player? { id.flatMap { id in state.players.first { $0.id == id } } }
}
