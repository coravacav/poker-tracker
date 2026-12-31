import AppIntentsTesting
import XCTest

/// Runs the intents the way Siri does, from outside the app, on a table of their own in a Convex
/// backend on this Mac (README.md says how to start one). They skip without it, and never
/// reach the real one. The build has to be signed.
final class IntentTests: XCTestCase {
    private var table: LocalTable!

    override func setUp() async throws {
        continueAfterFailure = false
        guard #available(iOS 27.0, *) else { throw XCTSkip("AppIntentsTesting needs iOS 27") }
        table = try await LocalTable.open()
    }

    @MainActor private func launch(_ arguments: String...) async throws -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-convexURL", LocalTable.url.absoluteString, "-pair", try await table.pairingLink()] + arguments
        app.launch()
        XCTAssertTrue(app.staticTexts["Players"].waitForExistence(timeout: 20))
        return app
    }

    @available(iOS 27.0, *)
    private var poker: IntentDefinitions { IntentDefinitions(bundleIdentifier: "com.stefanbt.poker") }

    @available(iOS 27.0, *)
    @MainActor private func player(_ name: String) async throws -> AnyAppEntity {
        let found = try await poker.entities["PlayerEntity"].entities(matching: name)
        XCTAssertEqual(found.count, 1, name)
        return try XCTUnwrap(found.first)
    }

    @MainActor func testRecordingAndUndo() async throws {
        guard #available(iOS 27.0, *) else { return }
        let app = try await launch("-asksFirst", "NO")
        let intents = poker.intents
        // "John" is how Siri writes it.
        let (ana, jon) = (try await player("ana"), try await player("John"))

        let usual: String = try await intents["RecordBuyIn"].makeIntent(player: ana).run().value
        XCTAssertEqual(usual, "Ana bought in for $20.")
        let more: String = try await intents["RecordBuyIn"].makeIntent(player: ana, amount: 12.5).run().value
        XCTAssertEqual(more, "Ana bought in for $12.50. That’s $32.50 in total.")
        let gave: String = try await intents["RecordTransfer"].makeIntent(giver: ana, receiver: jon, amount: 5.0).run().value
        XCTAssertEqual(gave, "Ana gave Jon $5.")
        let out: String = try await intents["RecordCashOut"].makeIntent(player: jon, amount: 5.0, stillPlaying: false).run().value
        XCTAssertEqual(out, "Jon cashed out $5.")
        let entries = try await table.entries()
        XCTAssertEqual(entries, ["bank_buy_in 2000", "bank_buy_in 1250", "player_gave 500", "bank_cash_out 500"])
        XCTAssertTrue(app.staticTexts["In for $32.50"].waitForExistence(timeout: 10))

        do {
            _ = try await intents["RecordCashOut"].makeIntent(player: jon, amount: 5.0, stillPlaying: false).run()
            XCTFail("A second final cash-out was recorded")
        } catch {}

        let undone: String = try await intents["UndoLastEntry"].makeIntent().run().value
        XCTAssertEqual(undone, "Undone: Jon cashed out $5.")
        let left = try await table.entries()
        XCTAssertEqual(left.count, 3)
        let nothing: String = try await intents["UndoLastEntry"].makeIntent().run().value
        XCTAssertEqual(nothing, "There’s nothing from this iPhone to undo.")
    }

    // The computer writes between this phone's look at the table and its own entry.
    @MainActor func testAnotherHostWritesMeanwhile() async throws {
        guard #available(iOS 27.0, *) else { return }
        _ = try await launch("-asksFirst", "NO")
        let ana = try await player("Ana")
        let table = try XCTUnwrap(table)
        for round in 1...5 {
            async let computer: Void = table.buyIn("player_jon", cents: 100)
            let said: String = try await poker.intents["RecordBuyIn"].makeIntent(player: ana, amount: 1.0).run().value
            XCTAssertTrue(said.hasPrefix("Ana bought in for $1."), said)
            try await computer
            let entries = try await table.entries()
            XCTAssertEqual(entries.count, round * 2)
        }
    }

    @MainActor func testApproving() async throws {
        guard #available(iOS 27.0, *) else { return }
        let app = try await launch()
        let intents = poker.intents
        let none: String = try await intents["ApproveRequests"].makeIntent().run().value
        XCTAssertEqual(none, "Nothing is waiting for you.")

        try await table.seatGuest("player_ana")
        try await table.request(["type": "player_owes", "fromPlayerId": "player_ana", "toPlayerId": "player_jon", "amountCents": 700, "category": "food"])
        try await table.propose("give", to: "player_jon", cents: 300)
        let waiting: String = try await intents["CheckRequests"].makeIntent().run().value
        XCTAssertEqual(waiting, "Ana owes Jon $7 for food. Ana gave Jon $3.")
        XCTAssertTrue(app.staticTexts["Ana gave Jon $3"].waitForExistence(timeout: 10))

        let approved: String = try await intents["ApproveRequests"].makeIntent().run().value
        XCTAssertEqual(approved, "Approved 2.")
        let entries = try await table.entries()
        XCTAssertEqual(entries, ["player_owes 700", "player_gave 300"])

        try await table.propose("give", to: "player_jon", cents: 9900)
        let refused: String = try await intents["RejectRequests"].makeIntent(player: try await player("Ana")).run().value
        XCTAssertEqual(refused, "Turned down.")
        let after = try await table.entries()
        XCTAssertEqual(after.count, 2)
    }

    // The same by hand.
    @MainActor func testTheScreens() async throws {
        let app = try await launch()
        try await table.seatGuest("player_ana")
        try await table.propose("give", to: "player_jon", cents: 300)
        XCTAssertTrue(app.staticTexts["Ana gave Jon $3"].waitForExistence(timeout: 10))
        shot("waiting")
        app.buttons["Approve"].tap()
        XCTAssertTrue(app.staticTexts["Nothing right now"].waitForExistence(timeout: 10))

        app.buttons.containing(.staticText, identifier: "Jon").firstMatch.tap()
        XCTAssertTrue(app.textFields["amount"].waitForExistence(timeout: 5))
        shot("record")
        app.buttons["$40"].tap()
        app.buttons["Record"].tap()
        XCTAssertTrue(app.staticTexts["In for $40"].waitForExistence(timeout: 10))
        shot("table")
        let entries = try await table.entries()
        XCTAssertEqual(entries, ["player_gave 300", "bank_buy_in 4000"])

        app.buttons["More"].tap()
        app.buttons["Using Siri"].tap()
        XCTAssertTrue(app.switches["Ask before recording"].waitForExistence(timeout: 5))
        shot("siri")
        app.buttons["Done"].tap()

        app.buttons["More"].tap()
        app.buttons["Stop Hosting Here"].tap()
        app.buttons["Stop Hosting"].tap()
        XCTAssertTrue(app.staticTexts["Host from this iPhone"].waitForExistence(timeout: 10))
        shot("pair")
        let devices = try await table.hostDevices()
        XCTAssertEqual(devices, 0)
    }

    @MainActor private func shot(_ name: String) {
        let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        picture.name = name
        picture.lifetime = .keepAlways
        add(picture)
    }
}

/// A shared game with Ana, Jon and Sam, as the computer and a guest's phone would make it.
actor LocalTable {
    static let url = URL(string: ProcessInfo.processInfo.environment["POKER_CONVEX_URL"] ?? "http://127.0.0.1:3210")!

    private let publicId = random(), host = random(), invite = random(), guest = random(), controller = random()

    private static func random() -> String { (0..<43).map { _ in String("abcdefghijklmnopqrstuvwxyz0123456789".randomElement()!) }.joined() }

    static func open() async throws -> LocalTable {
        guard ["127.0.0.1", "localhost"].contains(url.host()) else { throw XCTSkip("Only a backend on this Mac") }
        let table = LocalTable()
        do { try await table.create() } catch is URLError { throw XCTSkip("No Convex backend at \(url)") }
        return table
    }

    private func create() async throws {
        let game = Self.random()
        let players = ["ana": "Ana", "jon": "Jon", "sam": "Sam"].sorted { $0.key < $1.key }.enumerated().map { index, player in
            ["id": "player_\(player.key)", "name": player.value, "seatIndex": index, "isActive": true] as [String: Any]
        }
        let state: [String: Any] = [
            "schemaVersion": 7, "localGameId": game, "players": players, "transactions": [], "cashOutDrafts": [],
            "settings": ["gameName": "Friday Game", "currencyCode": "USD", "defaultBuyInCents": 2000, "tableShape": "oval", "chipDenominations": [], "createdAt": "2026-12-31T20:00:00.000Z",
                         "tableSeatPlacements": (0..<3).map { ["seatIndex": $0, "rail": "top", "order": $0] as [String: Any] }] as [String: Any],
        ]
        try await call("mutation", "create", ["publicId": publicId, "localGameId": game, "snapshot": state, "hostSecret": host, "inviteSecret": invite, "controllerId": controller, "peerConfirm": true])
    }

    @discardableResult
    private func call(_ kind: String, _ function: String, _ arguments: [String: Any]) async throws -> Any {
        var request = URLRequest(url: Self.url.appending(path: "api/\(kind)"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: ["path": "rooms:\(function)", "args": arguments, "format": "json"])
        let (data, _) = try await URLSession.shared.data(for: request)
        let answer = try XCTUnwrap(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        guard answer["status"] as? String == "success" else { throw Refused(message: "\(function): \(answer["errorData"] ?? answer["errorMessage"] ?? answer)") }
        return answer["value"] as Any
    }

    struct Refused: Error { let message: String }

    private func view() async throws -> [String: Any] {
        let view = try await call("query", "hostView", ["publicId": publicId, "hostSecret": host, "controllerId": controller])
        return try XCTUnwrap(view as? [String: Any])
    }

    func pairingLink() async throws -> String {
        let secret = Self.random()
        try await call("mutation", "createHostDeviceLink", ["publicId": publicId, "hostSecret": host, "linkSecret": secret])
        return "https://poker.stefanbt.com/#/host/\(publicId)/\(secret)"
    }

    /// "type cents" of each entry in the ledger that counts.
    func entries() async throws -> [String] {
        let state = try await view()["state"] as? [String: Any]
        return (state?["transactions"] as? [[String: Any]] ?? []).filter { $0["voidedAt"] == nil }.map { "\($0["type"]!) \(($0["amountCents"] as! NSNumber).intValue)" }
    }

    func hostDevices() async throws -> Int { (try await view()["hostDevices"] as? [Any])?.count ?? -1 }

    /// As the computer does: it tries again when the version moved on.
    func buyIn(_ player: String, cents: Int) async throws {
        let id = Self.random()
        for attempt in 1...10 {
            let version = try await view()["version"] as Any
            do {
                try await call("mutation", "applyAction", ["publicId": publicId, "hostSecret": host, "controllerId": controller, "expectedVersion": version, "clientActionId": id,
                                                           "action": ["type": "add_transaction", "transaction": ["id": "t", "type": "bank_buy_in", "createdAt": "", "amountCents": cents, "toPlayerId": player] as [String: Any]] as [String: Any]])
                return
            } catch let refused as Refused where refused.message.contains("VERSION_CONFLICT") && attempt < 10 {}
        }
    }

    func seatGuest(_ player: String) async throws {
        try await call("mutation", "join", ["publicId": publicId, "inviteSecret": invite, "guestSecret": guest, "playerId": player])
    }

    func request(_ transaction: [String: Any]) async throws {
        try await call("mutation", "submitGuestTransaction", ["publicId": publicId, "guestSecret": guest, "transaction": transaction.merging(["id": "t", "createdAt": "2026-12-31T20:00:00.000Z"]) { $1 }])
    }

    func propose(_ kind: String, to player: String, cents: Int) async throws {
        try await call("mutation", "proposeAgreement", ["publicId": publicId, "guestSecret": guest, "kind": kind, "amountCents": cents, "counterpartyPlayerId": player, "clientRequestId": Self.random()])
    }
}
