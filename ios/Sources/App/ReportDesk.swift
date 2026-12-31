import SwiftUI

/// Keeps what you reported until a machine has taken it.
@MainActor @Observable
final class ReportDesk {
    enum Outcome { case filed(String), waiting(String), lost }

    var draft: ShakeToReport.Draft?

    static let revision = setting("SwarmRevision") ?? "an unknown commit"
    @ObservationIgnored private let dashboard = setting("SwarmDashboard").flatMap(URL.init(string:)).flatMap { $0.scheme == "https" ? $0 : nil }
    @ObservationIgnored private let outbox = Outbox(folder: .applicationSupportDirectory.appending(path: "reports"))
    @ObservationIgnored private var delivering = false
    @ObservationIgnored private let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.urlCache = nil
        config.timeoutIntervalForRequest = 8
        return URLSession(configuration: config)
    }()

    var isOn: Bool { dashboard != nil }

    // Unset in a build made without swarm.
    private static func setting(_ key: String) -> String? {
        (Bundle.main.object(forInfoDictionaryKey: key) as? String).flatMap { $0.isEmpty || $0.hasPrefix("$") ? nil : $0 }
    }

    // Kept before it is sent, so that nothing you wrote depends on a host answering.
    func submit(_ report: Report) async -> Outcome {
        do { try outbox.keep(report) } catch { return .lost }
        return await send(report, to: await hosts())
    }

    func deliver() async {
        let waiting = outbox.waiting
        guard isOn, !waiting.isEmpty, !delivering else { return }
        delivering = true
        // Not waited for: the table comes first.
        Task {
            let hosts = await hosts()
            for report in waiting { _ = await send(report, to: hosts) }
            delivering = false
        }
    }

    private func hosts() async -> [URL] {
        guard let dashboard, let (data, _) = try? await session.data(from: dashboard.appending(path: "api/state")) else { return [] }
        return (try? JSONDecoder().decode(ReportHosts.self, from: data))?.controls(of: dashboard) ?? []
    }

    private func send(_ report: Report, to hosts: [URL]) async -> Outcome {
        struct Answer: Decodable { let issue: String?, message: String? }
        var why = "No machine that takes reports could be reached."
        for control in hosts {
            guard let (data, response) = try? await session.data(for: report.request(control)) else { continue }
            let answer = try? JSONDecoder().decode(Answer.self, from: data)
            if (response as? HTTPURLResponse)?.statusCode == 200, let issue = answer?.issue {
                outbox.remove(report)
                Log.shared.note("report \(report.id.prefix(8)) filed")
                return .filed(issue)
            }
            why = answer?.message ?? why
        }
        return .waiting(why)
    }
}
