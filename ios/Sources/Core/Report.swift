import Foundation

// Something you told the app, on its way to being an issue. The swarm app's own
// (ios/Sources/Report.swift there), so that both speak to a host the same way.
struct Report: Codable, Equatable {
    enum Kind: String, Codable, CaseIterable {
        case issue, feature
        var title: String { self == .issue ? "Issue" : "Feature Request" }
    }

    // The host knows a report it already has by this, so sending again is safe.
    var id = UUID().uuidString
    var project = "poker-tracker"
    var kind: Kind
    var title: String
    var details: String
    var about: String
    var diagnostics: String?
    // JSONEncoder writes it as base64, which is how the host reads it.
    var screenshot: Data?

    // Without a title, the description's first sentence, cut between words.
    static func title(_ title: String, details: String) -> String? {
        let typed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        if !typed.isEmpty { return String(typed.prefix(200)) }
        guard let line = details.split(whereSeparator: \.isNewline).map({ $0.trimmingCharacters(in: .whitespaces) }).first(where: { !$0.isEmpty }) else { return nil }
        // "Hi." says nothing as a title, so a very short sentence takes the next one too.
        var end = line.endIndex
        var from = line.startIndex
        while let stop = line.range(of: #"[.!?](?=\s)"#, options: .regularExpression, range: from..<line.endIndex) {
            end = stop.upperBound
            if line.distance(from: line.startIndex, to: end) >= 10 { break }
            (from, end) = (end, line.endIndex)
        }
        var found = String(line[..<end])
        if found.count > 80 {
            let cut = found.prefix(79)
            found = (cut.lastIndex(of: " ").map { String(cut[..<$0]) } ?? String(cut)) + "…"
        }
        return found.hasSuffix(".") ? String(found.dropLast()) : found
    }

    // To the host's own page, not the API a dashboard has: a report is free text.
    func request(_ control: URL) -> URLRequest {
        var request = URLRequest(url: control.appending(path: "reports"), timeoutInterval: 60)
        var origin = URLComponents()
        origin.scheme = control.scheme
        origin.host = control.host
        origin.port = control.port
        request.httpMethod = "POST"
        request.setValue(origin.string, forHTTPHeaderField: "Origin")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try? JSONEncoder().encode(self)
        return request
    }
}

// Reports not taken yet, a file each, oldest first.
struct Outbox {
    let folder: URL

    var waiting: [Report] {
        let keys: Set<URLResourceKey> = [.creationDateKey]
        let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: Array(keys))) ?? []
        let made = { (url: URL) in (try? url.resourceValues(forKeys: keys).creationDate) ?? .distantPast }
        return files.sorted { made($0) < made($1) }
            .compactMap { try? JSONDecoder().decode(Report.self, from: Data(contentsOf: $0)) }
    }

    func keep(_ report: Report) throws {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try JSONEncoder().encode(report).write(to: file(report), options: .atomic)
    }

    func remove(_ report: Report) { try? FileManager.default.removeItem(at: file(report)) }

    private func file(_ report: Report) -> URL { folder.appendingPathComponent(report.id + ".json") }
}

/// The machines that take reports, from the dashboard this build was given. This repository
/// is public, so the address comes from the build (`SWARM_DASHBOARD`) and a build without
/// one has no reporting.
struct ReportHosts: Decodable {
    struct Machine: Decodable {
        struct Link: Decodable { let title: String?, href: String? }
        let name: String
        let state: String?
        let takes_reports: Bool?
        let intermittent: Bool?
        let links: [Link]?
    }
    let machines: [Machine]

    /// Each one's `/control`, those that are always on first. Only on the dashboard's own
    /// network: what it says must not send your words anywhere else.
    func controls(of dashboard: URL) -> [URL] {
        guard let network = dashboard.host()?.split(separator: ".", maxSplits: 1).last else { return [] }
        return machines.filter { $0.takes_reports == true && $0.state == "online" }
            .sorted { $0.intermittent != true && $1.intermittent == true }
            .compactMap { machine in
                guard let href = machine.links?.first(where: { $0.title == "Control" })?.href, let url = URL(string: href),
                      url.scheme == "https", url.host() == "\(machine.name).\(network)", url.path() == "/control" else { return nil }
                return url
            }
    }
}
