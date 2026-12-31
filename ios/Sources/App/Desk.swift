import Foundation
import Security

/// What this phone remembers between games and launches. Siri starts the app in the
/// background, so everything here is read fresh and nothing depends on a screen.
enum Desk {
    // MARK: The game

    // Readable while the phone is locked, so that Siri works from a pocket. It never leaves
    // this phone: not in a backup, and not to another device.
    private static var item: [CFString: Any] { [kSecClass: kSecClassGenericPassword, kSecAttrService: "poker.pairing", kSecAttrAccount: "game"] }

    static var pairing: Pairing? {
        var found: CFTypeRef?
        let query = item.merging([kSecReturnData: true, kSecMatchLimit: kSecMatchLimitOne]) { $1 }
        guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess, let data = found as? Data else { return nil }
        return try? JSONDecoder().decode(Pairing.self, from: data)
    }

    static func keep(_ pairing: Pairing?) throws {
        SecItemDelete(item as CFDictionary)
        defaults.removeObject(forKey: "lastEntry")
        guard let pairing else { return players = [] }
        let new = item.merging([
            kSecValueData: try JSONEncoder().encode(pairing), kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]) { $1 }
        let status = SecItemAdd(new as CFDictionary, nil)
        guard status == errSecSuccess else { throw TableError.refused("This iPhone couldn’t save the pairing (\(status)).") }
    }

    static let client: ConvexClient = {
        #if DEBUG
            // Tests bring a table of their own.
            if let url = defaults.string(forKey: "convexURL").flatMap(URL.init(string:)) { return ConvexClient(url: url) }
        #endif
        // Set in project.yml, so a build without one is a broken build.
        let url = (Bundle.main.object(forInfoDictionaryKey: "ConvexURL") as? String).flatMap(URL.init(string:))
        return ConvexClient(url: url ?? URL(string: "https://invalid.invalid")!)
    }()

    static func table() throws -> HostTable {
        guard let pairing else { throw TableError.notPaired }
        return HostTable(pairing: pairing, client: client)
    }

    // MARK: Preferences and small caches

    private static var defaults: UserDefaults { .standard }

    /// The players of the last game read: Siri asks for them before there is time to ask the table.
    static var players: [Player] {
        get { defaults.data(forKey: "players").flatMap { try? JSONDecoder().decode([Player].self, from: $0) } ?? [] }
        set { defaults.set(try? JSONEncoder().encode(newValue), forKey: "players") }
    }

    /// The last entry this phone recorded, for "undo".
    static var lastEntry: String? {
        get { defaults.string(forKey: "lastEntry") }
        set { defaults.set(newValue, forKey: "lastEntry") }
    }

    static let asksFirstKey = "asksFirst"
    /// Whether Siri asks before it records. It always asks before it approves.
    static var asksFirst: Bool { defaults.object(forKey: asksFirstKey) as? Bool ?? true }
}
