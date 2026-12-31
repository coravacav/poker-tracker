import Foundation

/// The one-time link behind "Pair another host device" in the web app: `…/#/host/<room>/<secret>`.
struct PairingLink: Equatable {
    let publicId: String
    let secret: String

    enum Problem: Error, Equatable {
        case otherLink, notALink
        var message: String {
            switch self {
            case .otherLink: "That link is for players or watchers. On the computer, open the sharing window, choose Host, then Pair another host device."
            case .notALink: "That isn’t a pairing link from Poker Tracker."
            }
        }
    }

    init(_ text: String) throws(Problem) {
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if let found = text.firstMatch(of: /#\/host\/([A-Za-z0-9_-]{16,160})\/([A-Za-z0-9_-]{32,256})$/) {
            publicId = String(found.1)
            secret = String(found.2)
        } else if text.contains(/#\/(join|watch|phone|room)\//) {
            throw .otherLink
        } else {
            throw .notALink
        }
    }
}
