import Foundation

/// What went wrong, in words for the screen or for Siri to say.
enum TableError: Error, Equatable {
    case notPaired, offline, ended, removed
    case changed
    /// The phone sent it and heard nothing back, so it may or may not be recorded.
    case unanswered
    case refused(String)

    var message: String {
        switch self {
        case .notPaired: "This iPhone isn’t hosting a game yet. Open Poker and scan the pairing code on the computer."
        case .offline: "The table couldn’t be reached. Nothing was changed. Check the connection and try again."
        case .ended: "This game has ended. Pair with the next one in Poker."
        case .removed: "This iPhone can no longer host that game. Pair it again in Poker."
        case .changed: "The table kept changing. Try that again."
        case .unanswered: "The table didn’t answer in time. Check the ledger before you try that again."
        case .refused(let why): why
        }
    }
}

/// Convex functions over its HTTP API: https://docs.convex.dev/http-api. Siri has a few
/// seconds and starts the app cold, so a socket would not pay for itself.
struct ConvexClient: Sendable {
    enum Kind: String { case query, mutation }
    struct Failure: Error, Equatable { let code: String, message: String }

    let url: URL
    let session: URLSession

    init(url: URL) {
        self.url = url
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 6
        config.httpShouldSetCookies = false
        config.urlCache = nil
        session = URLSession(configuration: config)
    }

    /// Throws `Failure` for an answer that says no, and `URLError` for no answer.
    func call<Value: Decodable>(_ kind: Kind, _ function: String, _ arguments: [String: Any], as: Value.Type = Value.self) async throws -> Value {
        var request = URLRequest(url: url.appending(path: "api/\(kind.rawValue)"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: ["path": "rooms:\(function)", "args": arguments, "format": "json"])
        let (data, _) = try await session.data(for: request)
        // A proxy's error page is no answer from the table.
        guard let answer = try? JSONDecoder().decode(Status.self, from: data) else { throw URLError(.badServerResponse) }
        guard answer.status == "success" else {
            throw Failure(code: answer.errorData?.code ?? "SERVER", message: answer.errorData?.message ?? "The table had a problem with that.")
        }
        return try JSONDecoder().decode(Answer<Value>.self, from: data).value
    }

    private struct Status: Decodable {
        struct Problem: Decodable { let code: String?, message: String? }
        let status: String
        let errorData: Problem?
        enum CodingKeys: CodingKey { case status, errorData }
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            status = try c.decode(String.self, forKey: .status)
            errorData = try? c.decodeIfPresent(Problem.self, forKey: .errorData)
        }
    }

    private struct Answer<Value: Decodable>: Decodable { let value: Value }
}

/// For functions that answer null.
struct Nothing: Decodable { init(from decoder: Decoder) {} }
