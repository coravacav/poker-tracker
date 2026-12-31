import Foundation

/// This phone's place as a co-host of one game. The secret is this phone's own: the web
/// app lists the phone under Host, and can remove it.
struct Pairing: Codable, Equatable, Sendable {
    let publicId: String
    let hostSecret: String
    let controllerId: String
    var gameName: String

    init(publicId: String) {
        self.publicId = publicId
        hostSecret = Self.random()
        controllerId = "iphone_" + Self.random()
        gameName = ""
    }

    // 32 bytes as base64url, like createCapability in src/session/capabilities.ts.
    private static func random() -> String {
        var generator = SystemRandomNumberGenerator()
        let bytes = Data((0..<32).map { _ in UInt8.random(in: .min ... .max, using: &generator) })
        return bytes.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }
}

/// Everything the app and Siri do at the table. Convex decides: nothing here is recorded
/// until it says so, and nothing is queued for later.
struct HostTable: Sendable {
    enum Answer: Equatable {
        case done
        /// Someone else answered first, or the entry is gone.
        case settled
    }

    let pairing: Pairing
    let client: ConvexClient

    private static let tries = 4

    /// Uses up a pairing link. `keep` runs first, so that a lost answer doesn't lose the place.
    static func pair(_ link: PairingLink, label: String, client: ConvexClient, keep: @Sendable (Pairing) throws -> Void) async throws -> Pairing {
        struct Joined: Decodable { let name: String }
        var pairing = Pairing(publicId: link.publicId)
        try keep(pairing)
        do {
            let joined = try await client.call(.mutation, "joinHostDevice", [
                "publicId": link.publicId, "linkSecret": link.secret, "hostSecret": pairing.hostSecret,
                "controllerId": pairing.controllerId, "label": label,
            ], as: Joined.self)
            pairing.gameName = joined.name
        } catch let failure as ConvexClient.Failure {
            throw TableError.refused(failure.message)
        } catch {
            guard let room = try? await HostTable(pairing: pairing, client: client).room() else { throw TableError.offline }
            pairing.gameName = room.name
        }
        try keep(pairing)
        return pairing
    }

    private var credentials: [String: Any] {
        ["publicId": pairing.publicId, "hostSecret": pairing.hostSecret, "controllerId": pairing.controllerId]
    }

    /// The game as it is now, ended or not.
    func room() async throws -> Room {
        for attempt in 1... {
            do {
                return try await client.call(.query, "hostView", credentials)
            } catch let failure as ConvexClient.Failure {
                throw Self.explain(failure)
            } catch is URLError where attempt < 2 {
                continue
            } catch is URLError {
                throw TableError.offline
            }
        }
        throw TableError.offline
    }

    /// The game, if it is still going.
    func openRoom() async throws -> Room {
        let room = try await room()
        guard room.isActive else { throw TableError.ended }
        return room
    }

    // MARK: Recording

    /// Records an entry and returns it as the server wrote it, with the room after it.
    @discardableResult
    func record(_ new: NewEntry, in room: Room) async throws -> (entry: Entry, game: Game) {
        let sent = new.entry
        let game = try await apply(["type": "add_transaction", "transaction": try sent.json], in: room) { new.problem(in: $0) }
        // The newest, unless a retry came after someone else's entry.
        guard let entry = game.transactions.last(where: { $0.voidedAt == nil && $0.records(sent) }) else { throw TableError.unanswered }
        return (entry, game)
    }

    func void(_ entry: String, in room: Room) async throws {
        try await apply(["type": "void_transaction", "transactionId": entry, "reason": "Undone on the host’s iPhone"], in: room) { room in
            room.state.active.contains { $0.id == entry } ? nil : "That entry is no longer in the ledger."
        }
    }

    // The server refuses an action made against an older version when another host device
    // wrote since. These only add or void one entry, so they are checked against the new
    // state and sent again. The action id stays the same, so none is ever recorded twice.
    @discardableResult
    private func apply(_ action: [String: Any], in room: Room, problem: (Room) -> String?) async throws -> Game {
        struct Applied: Decodable { let state: Game }
        let id = "iphone_" + UUID().uuidString.replacingOccurrences(of: "-", with: "")
        var room = room
        var silence = Silence()
        for _ in 1...Self.tries {
            // Sent before and not answered: it may be in the ledger, where checking it finds itself.
            if !silence.mayHaveArrived, let problem = problem(room) { throw TableError.refused(problem) }
            do {
                return try await client.call(.mutation, "applyAction", credentials.merging([
                    "expectedVersion": room.version, "clientActionId": id, "action": action,
                ]) { $1 }, as: Applied.self).state
            } catch let failure as ConvexClient.Failure {
                guard failure.code == "VERSION_CONFLICT" else { throw Self.explain(failure) }
                // It looks for the id before the version, so this one is not recorded.
                silence = Silence()
                room = try await openRoom()
            } catch let error as URLError {
                try silence.heard(error)
            }
        }
        throw TableError.changed
    }

    /// No answer from the network: worth one more try, then say what is known.
    private struct Silence {
        private(set) var mayHaveArrived = false
        private var count = 0

        mutating func heard(_ error: URLError) throws {
            let neverSent: Set<URLError.Code> = [.notConnectedToInternet, .cannotConnectToHost, .cannotFindHost, .dnsLookupFailed, .dataNotAllowed]
            if !neverSent.contains(error.code) { mayHaveArrived = true }
            count += 1
            if count == 2 { throw mayHaveArrived ? TableError.unanswered : TableError.offline }
        }
    }

    // MARK: Answering

    /// Approves or turns down one pending entry: exactly the one that was read out or shown.
    func answer(_ pending: Pending, approve: Bool) async throws -> Answer {
        struct Agreed: Decodable { let status: String }
        var silence = Silence()
        for _ in 1...Self.tries {
            do {
                switch pending.kind {
                case .request:
                    // Read first, for the version, and because a request can be answered only once.
                    let room = try await openRoom()
                    guard room.guestRequests.contains(where: { $0.id == pending.id }) else { return silence.mayHaveArrived ? .done : .settled }
                    let arguments: [String: Any] = ["requestId": pending.id, "decision": approve ? "approved" : "rejected", "expectedVersion": room.version]
                    _ = try await client.call(.mutation, "decideGuestTransaction", credentials.merging(arguments) { $1 }, as: Nothing?.self)
                    return .done
                case .answer, .waiting:
                    let agreed = try await client.call(.mutation, "hostConfirmAgreement", credentials.merging([
                        "agreementId": pending.id, "answer": approve ? "confirm" : "not_right",
                    ]) { $1 }, as: Agreed.self)
                    return agreed.status == (approve ? "recorded" : "bounced") ? .done : .settled
                case .disputed:
                    let agreed = try await client.call(.mutation, "hostResolveBounced", credentials.merging([
                        "agreementId": pending.id, "decision": approve ? "record" : "dismiss",
                    ]) { $1 }, as: Agreed.self)
                    return agreed.status == (approve ? "recorded" : "bounced") ? .done : .settled
                }
            } catch let failure as ConvexClient.Failure {
                guard failure.code == "VERSION_CONFLICT" else { throw Self.explain(failure) }
            } catch let error as URLError {
                try silence.heard(error)
            }
        }
        throw TableError.changed
    }

    // MARK: Leaving

    /// Takes this phone off the web app's list of host devices.
    func leave() async throws {
        do {
            guard let device = try await room().currentHostDeviceId else { return }
            _ = try await client.call(.mutation, "revokeHostDevice", ["publicId": pairing.publicId, "hostSecret": pairing.hostSecret, "hostDeviceId": device], as: Nothing?.self)
        } catch is ConvexClient.Failure {
            return  // Ended, or removed already.
        } catch TableError.removed, TableError.ended {
            return
        } catch is URLError {
            throw TableError.offline
        }
    }

    private static func explain(_ failure: ConvexClient.Failure) -> TableError {
        switch failure.code {
        case "INVALID_CAPABILITY", "ROOM_NOT_FOUND", "DUPLICATE_CONTROLLER": .removed
        case "ROOM_NOT_ACTIVE", "ROOM_ENDED": .ended
        default: .refused(failure.message)
        }
    }
}

private extension Entry {
    var json: Any { get throws { try JSONSerialization.jsonObject(with: JSONEncoder().encode(self)) } }
}
