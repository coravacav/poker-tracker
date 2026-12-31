import AppIntents
import SwiftUI

/// The game on screen. It asks the table every few seconds while the app is open, which is
/// also how it hears of what Siri did. Nothing runs in the background.
@MainActor @Observable
final class TableModel {
    private(set) var pairing = Desk.pairing
    private(set) var room: Room?
    /// Why the last look at the table failed. The last room stays on screen meanwhile.
    private(set) var trouble: TableError?
    private(set) var busy: Set<String> = []
    private(set) var pairingNow = false
    var message: String?

    private var phrases: [String] = []

    func watch() async {
        while !Task.isCancelled {
            await refresh()
            try? await Task.sleep(for: .seconds(room?.isActive == false ? 30 : 3))
        }
    }

    func refresh() async {
        // Siri can have paired or left since.
        let now = Desk.pairing
        if now != pairing { (pairing, room, trouble) = (now, nil, nil) }
        guard let pairing else { return }
        do {
            let found = try await HostTable(pairing: pairing, client: Desk.client).room()
            // Another game was paired while this one was asked.
            guard Desk.pairing?.publicId == found.publicId else { return }
            if room != found { room = found }
            if trouble != nil { Log.shared.note("table answers again") }
            trouble = nil
            learn(found.isActive ? found.state.seated : [])
        } catch let error as TableError {
            guard !Task.isCancelled else { return }
            if trouble != error { Log.shared.note("table: \(error.code)") }
            trouble = error
        } catch {}
    }

    // Siri learns the names in its phrases only when told that they changed.
    private func learn(_ players: [Player]) {
        if Desk.players != players { Desk.players = players }
        let names = players.map(\.name)
        guard names != phrases else { return }
        phrases = names
        PokerShortcuts.updateAppShortcutParameters()
    }

    // MARK: Pairing

    func pair(_ text: String) async {
        guard !pairingNow else { return }
        pairingNow = true
        defer { pairingNow = false }
        let before = Desk.pairing
        do {
            let link = try PairingLink(text)
            pairing = try await HostTable.pair(link, label: UIDevice.current.name, client: Desk.client) { try Desk.keep($0) }
            (room, trouble) = (nil, nil)
            Log.shared.note("paired")
            await refresh()
        } catch let problem as PairingLink.Problem {
            message = problem.message
        } catch {
            // A link that didn't work must not cost the game that did.
            try? Desk.keep(before)
            let error = error as? TableError ?? .offline
            Log.shared.note("pairing: \(error.code)")
            message = error.message
        }
    }

    func leave() async {
        guard let pairing else { return }
        do {
            try await HostTable(pairing: pairing, client: Desk.client).leave()
            try Desk.keep(nil)
            (self.pairing, room, trouble) = (nil, nil, nil)
            Log.shared.note("left the game")
        } catch { message = (error as? TableError ?? .offline).message }
    }

    // MARK: The table

    func answer(_ pending: Pending, approve: Bool) async {
        await act(pending.id, "answered a request") { table, _ in
            if try await table.answer(pending, approve: approve) == .settled { self.message = "That was already settled." }
        }
    }

    /// Whether it is in the ledger, so that the sheet can close.
    func record(_ entry: NewEntry) async -> Bool {
        await act("record", "recorded \(entry.entry.type)") { table, room in
            Desk.lastEntry = try await table.record(entry, in: room).entry.id
        }
    }

    func void(_ entry: Entry) async {
        guard let id = entry.id else { return }
        await act(id, "undid an entry") { table, room in try await table.void(id, in: room) }
    }

    @discardableResult
    private func act(_ id: String, _ what: String, _ work: (HostTable, Room) async throws -> Void) async -> Bool {
        guard let pairing, let room, busy.insert(id).inserted else { return false }
        defer { busy.remove(id) }
        do {
            try await work(HostTable(pairing: pairing, client: Desk.client), room)
            Log.shared.note(what)
            await refresh()
            return true
        } catch {
            let error = error as? TableError ?? .offline
            Log.shared.note("\(what), but: \(error.code)")
            message = error.message
            await refresh()
            return false
        }
    }
}

/// What the app did lately, for a report. Never a name, an amount or the room.
@MainActor
final class Log {
    static let shared = Log()
    private var lines: [String] = []
    func note(_ line: String) {
        lines.append("\(Date.now.formatted(date: .omitted, time: .standard)) \(line)")
        lines.removeFirst(max(0, lines.count - 200))
    }
    var text: String { lines.isEmpty ? "Nothing yet." : lines.joined(separator: "\n") }
}

extension TableError {
    /// Without the server's words, which can name players.
    var code: String { if case .refused = self { "refused" } else { "\(self)" } }
}
