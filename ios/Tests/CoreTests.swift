import Foundation
import Testing

@testable import Poker

private func player(_ id: String, _ name: String, active: Bool = true) -> Player { Player(id: id, name: name, isActive: active, seatIndex: nil) }
private let table = [player("a", "Ana"), player("j", "Jon"), player("s", "Sam Lee"), player("z", "Zoë"), player("g", "Gone", active: false)]

private func entry(_ type: String, _ cents: Int, from: String? = nil, to: String? = nil, _ change: (inout Entry) -> Void = { _ in }) -> Entry {
    var entry = Entry(id: UUID().uuidString, type: type, createdAt: "2026-12-31T20:00:00.000Z", amountCents: cents, fromPlayerId: from, toPlayerId: to)
    change(&entry)
    return entry
}

private func room(_ entries: [Entry] = [], host: String? = nil, requests: [[String: Any]] = [], answer: [[String: Any]] = [], bounced: [[String: Any]] = [], waiting: [[String: Any]] = []) throws -> Room {
    let state = Game(settings: .init(gameName: "Friday", currencyCode: "USD", defaultBuyInCents: 4000), players: table, transactions: entries)
    let json: [String: Any] = [
        "publicId": "room", "name": "Friday", "status": "active", "version": 3.0, "hostPlayerId": host ?? NSNull(), "currentHostDeviceId": NSNull(),
        "state": try JSONSerialization.jsonObject(with: JSONEncoder().encode(state)), "guestRequests": requests,
        "needsHost": ["answer": answer, "bounced": bounced, "waiting": waiting], "somethingNew": true,
    ]
    return try JSONDecoder().decode(Room.self, from: JSONSerialization.data(withJSONObject: json))
}

private func agreement(_ id: String, _ kind: String, _ from: String, _ to: String?, at: Double = 1, _ more: [String: Any] = [:]) -> [String: Any] {
    ["id": id, "kind": kind, "amountCents": 2000, "note": NSNull(), "proposerPlayerId": from, "counterpartyPlayerId": to ?? NSNull(), "bounceReason": NSNull(), "createdAt": at].merging(more) { $1 }
}

@Suite struct MoneyTests {
    @Test func textDropsWholeCents() {
        let us = Locale(identifier: "en_US")
        #expect(Money.text(4000, "USD", locale: us) == "$40")
        #expect(Money.text(1250, "USD", locale: us) == "$12.50")
        #expect(Money.text(-1250, "EUR", locale: us) == "-€12.50")
    }

    @Test func amountsBecomeCents() {
        #expect(Money.cents(40) == 4000)
        #expect(Money.cents(0.29) == 29)
        #expect(Money.cents(-1) == nil)
        #expect(Money.cents(.nan) == nil)
        #expect(Money.cents(1e12) == nil)
        #expect(Money.cents(typed: "$40") == 4000)
        #expect(Money.cents(typed: "12,5") == 1250)
        #expect(Money.cents(typed: ".25") == 25)
        for bad in ["", "abc", "1.234", "1,234.50", "-4"] { #expect(Money.cents(typed: bad) == nil, "\(bad)") }
    }
}

@Suite struct PairingLinkTests {
    let id = String(repeating: "r", count: 22), secret = String(repeating: "s", count: 43)

    @Test func readsAHostLink() throws {
        let link = try PairingLink(" https://poker.stefanbt.com/#/host/\(id)/\(secret)\n")
        #expect(link.publicId == id && link.secret == secret)
    }

    @Test func namesTheWrongLink() {
        #expect(throws: PairingLink.Problem.otherLink) { try PairingLink("https://poker.stefanbt.com/#/join/\(id)/\(secret)") }
        #expect(throws: PairingLink.Problem.notALink) { try PairingLink("https://example.com") }
        #expect(throws: PairingLink.Problem.notALink) { try PairingLink("https://poker.stefanbt.com/#/host/\(id)/short") }
    }
}

@Suite struct NameTests {
    private func names(_ said: String, host: String? = nil) -> [String] { table.matching(said, host: host).map(\.name) }

    @Test func exactAndPartialNames() {
        #expect(names("ana") == ["Ana"])
        #expect(names("Sam") == ["Sam Lee"])
        #expect(names("Zoe") == ["Zoë"])
        #expect(names("Jon Smith") == ["Jon"])
    }

    @Test func whatSiriMishears() {
        #expect(names("John") == ["Jon"])
        #expect(names("Anna") == ["Ana"])
        #expect(names("Sam Leigh") == ["Sam Lee"])
        #expect(names("Bartholomew") == [])
        #expect(names("") == [])
    }

    @Test func meIsTheHost() {
        #expect(names("me", host: "j") == ["Jon"])
        #expect(names("me") == [])
    }

    // An exact name wins over a near one, and two near ones are both offered.
    @Test func closeNamesAtOneTable() {
        let both = [player("1", "Jon"), player("2", "John")]
        #expect(both.matching("John", host: nil).map(\.id) == ["2"])
        #expect(both.matching("Jonn", host: nil).map(\.id) == ["1", "2"])
    }
}

@Suite struct LedgerTests {
    // The same sums as buildPlayerSummaries in src/domain/ledger.ts.
    @Test func standings() throws {
        let game = try room([
            entry("bank_buy_in", 4000, to: "a"),
            entry("bank_buy_in", 4000, to: "j") { $0.coveredByPlayerId = "a" },
            entry("player_gave", 1000, from: "a", to: "j"),
            entry("player_owes", 500, from: "a", to: "s"),
            entry("player_owes", 700, from: "a", to: "s") { $0.category = "poker" },
            entry("bank_cash_out", 6000, from: "a") { $0.cashOutKind = "final" },
            entry("bank_buy_in", 9900, to: "a") { $0.voidedAt = "2026-12-31T21:00:00.000Z" },
        ]).state
        #expect(game.standings["a"] == Standing(boughtIn: 4000, net: -4000 - 4000 + 1000 - 700 + 6000))
        #expect(game.standings["j"] == Standing(boughtIn: 4000, net: -1000))
        #expect(game.standings["s"] == Standing(boughtIn: 0, net: 700))
        #expect(game.inPlay == 2000)
    }

    @Test func cashedOutUntilTheyBuyBackIn() throws {
        let out = entry("bank_cash_out", 100, from: "a") { $0.cashOutKind = "final" }
        #expect(try room([out]).state.isCashedOut("a"))
        #expect(try !room([out, entry("bank_buy_in", 4000, to: "a")]).state.isCashedOut("a"))
        #expect(try !room([entry("bank_cash_out", 100, from: "a") { $0.cashOutKind = "partial" }]).state.isCashedOut("a"))
    }

    @Test func refusesWhatTheTableCouldNotTake() throws {
        let room = try room([entry("bank_cash_out", 100, from: "a") { $0.cashOutKind = "final" }])
        #expect(NewEntry.buyIn(player: "j", cents: 4000).problem(in: room) == nil)
        #expect(NewEntry.buyIn(player: "j", cents: 0).problem(in: room) != nil)
        #expect(NewEntry.buyIn(player: "g", cents: 4000).problem(in: room) == "Gone is no longer at the table.")
        #expect(NewEntry.gave(from: "j", to: "j", cents: 100).problem(in: room) != nil)
        #expect(NewEntry.cashOut(player: "a", cents: 100, stillPlaying: false).problem(in: room)?.contains("already cashed out") == true)
        // Busting is a cash-out of nothing.
        #expect(NewEntry.cashOut(player: "j", cents: 0, stillPlaying: false).problem(in: room) == nil)
        #expect(NewEntry.cashOut(player: "j", cents: 0, stillPlaying: true).problem(in: room) != nil)
    }
}

@Suite struct PendingTests {
    @Test func ordersAndSorts() throws {
        let request: [String: Any] = ["id": "r", "displayName": "Ana", "createdAt": 5, "status": "pending",
                                      "transaction": ["type": "bank_cash_out", "amountCents": 1250, "fromPlayerId": "a", "cashOutKind": "final"]]
        let room = try room(host: "j", requests: [request],
                            answer: [agreement("late", "buy", "s", "j", at: 9), agreement("early", "give", "a", "j", at: 2)],
                            bounced: [agreement("d", "give", "a", "s", ["bounceReason": "It was 10"])], waiting: [agreement("w", "give", "s", "a", ["category": "food"])])
        #expect(room.pending.map(\.id) == ["early", "r", "late", "d", "w"])
        #expect(room.pending.map(\.needsHost) == [true, true, true, false, false])
        #expect(room.pending.map(\.sentence) == [
            "Ana gave you $20", "Ana cashed out $12.50", "Sam Lee bought $20 of chips from you", "Ana gave Sam Lee $20", "Sam Lee gave Ana $20 for food",
        ])
        #expect(room.pending[3].note == "It was 10")
        #expect(room.pending[0].playerIds == ["a", "j"])
    }

    @Test func saysWhoAskedForSomeoneElse() throws {
        let request: [String: Any] = ["id": "r", "displayName": "Zoë", "createdAt": 5, "transaction": ["type": "player_gave", "amountCents": 2000, "fromPlayerId": "j", "toPlayerId": "s"]]
        #expect(try room(requests: [request]).pending[0].sentence == "Zoë says Jon gave Sam Lee $20")
        #expect(try room(host: "j", requests: [request]).pending[0].sentence == "Zoë says you gave Sam Lee $20")
    }

    @Test func otherEntries() throws {
        let room = try room(host: "j")
        #expect(room.sentence(for: entry("bank_buy_in", 4000, to: "a") { $0.coveredByPlayerId = "j" }) == "You covered Ana’s buy-in of $40")
        #expect(room.sentence(for: entry("player_owes", 4000, from: "j", to: "a")) == "You owe Ana $40 for food")
        #expect(room.sentence(for: entry("debt_coverage", 4000) { ($0.coveredByPlayerId, $0.coveredPlayerId) = ("a", "j") }) == "Ana covered your debt of $40")
        #expect(room.sentence(for: entry("manual_bank_adjustment", 100) { $0.bankDirection = "outgoing" }) == "The bank went down by $1")
    }
}

@Suite struct ReportTests {
    @Test func onlyMachinesOnTheDashboardsNetwork() throws {
        let json = """
            {"machines": [
              {"name": "laptop", "state": "online", "takes_reports": true, "intermittent": true, "links": [{"title": "Control", "href": "https://laptop.net.example:9447/control"}]},
              {"name": "server", "state": "online", "takes_reports": true, "links": [{"title": "Other", "href": "x"}, {"title": "Control", "href": "https://server.net.example:9447/control"}]},
              {"name": "evil", "state": "online", "takes_reports": true, "links": [{"title": "Control", "href": "https://evil.example:9447/control"}]},
              {"name": "off", "state": "away", "takes_reports": true, "links": [{"title": "Control", "href": "https://off.net.example:9447/control"}]},
              {"name": "NAS", "state": "online"}
            ]}
            """
        let hosts = try JSONDecoder().decode(ReportHosts.self, from: Data(json.utf8))
        #expect(hosts.controls(of: URL(string: "https://dash.net.example")!).map { $0.host() } == ["server.net.example", "laptop.net.example"])
    }
}
