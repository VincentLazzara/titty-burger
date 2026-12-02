import S3Core
import SwiftUI

struct HostView: View {
    let delegate: HostDelegate
    @State private var base = S3Config.receiverBase
    @State private var kill = S3Config.killAfterSaved
    @State private var counts = "-"
    @State private var rows: [String] = []
    @State private var tasks = "-"
    @State private var tail: [String] = []

    var body: some View {
        NavigationStack {
            Form {
                Section("Receiver (python3 put_receiver.py on the Mac)") {
                    TextField("http://<mac ip>:8099", text: $base)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .onChange(of: base) { _, v in S3Config.receiverBase = v }
                    Toggle("Kill the extension 0.5 s after Saved", isOn: $kill)
                        .onChange(of: kill) { _, v in S3Config.killAfterSaved = v }
                }
                Section("Database") {
                    Text("items / assets / outbox: \(counts)")
                    Text("live upload tasks: \(tasks)")
                    ForEach(rows, id: \.self) { Text($0).font(.system(size: 11, design: .monospaced)) }
                }
                Section {
                    Button("Refresh") { reload() }
                    Button("Retry pending uploads") { retry() }
                    Button("Ping receiver (Local Network prompt)") { ping() }
                    ShareLink("Export results", item: ResultLog.url)
                }
                Section("Results (newest last)") {
                    ForEach(Array(tail.enumerated()), id: \.offset) { _, line in
                        Text(line).font(.system(size: 10, design: .monospaced))
                    }
                }
            }
            .navigationTitle("S3 spike")
            .onAppear { reload() }
        }
    }

    private func reload() {
        guard let store = try? SpikeStore(groupURL: S3Config.groupURL, accountID: S3Config.accountID) else { counts = "store failed"; return }
        if let c = try? store.counts() { counts = "\(c.items) / \(c.assets) / \(c.outbox)" }
        rows = ((try? store.outbox()) ?? []).map { "\($0.assetID.prefix(8)) \($0.state) attempts=\($0.attempts)" }
        tail = ResultLog.tail(25)
        delegate.session?.getAllTasks { all in DispatchQueue.main.async { tasks = "\(all.count)" } }
    }

    private func ping() {
        guard let url = URL(string: base) else { return }
        URLSession.shared.dataTask(with: url) { _, response, error in
            ResultLog.write("ping", ["status": (response as? HTTPURLResponse)?.statusCode ?? 0, "error": error.map { "\($0)" } ?? ""])
            DispatchQueue.main.async { reload() }
        }.resume()
    }

    private func retry() {
        guard let store = try? SpikeStore(groupURL: S3Config.groupURL, accountID: S3Config.accountID),
              let session = delegate.session else { return }
        session.getAllTasks { live in
            let liveIDs = Set(live.compactMap(\.taskDescription))
            for row in (try? store.outbox()) ?? [] where row.state != "done" && !liveIDs.contains(row.assetID) {
                if let asset = try? store.asset(id: row.assetID) {
                    Uploader.start(asset: asset, session: session)
                    ResultLog.write("upload-retried", ["asset": row.assetID])
                }
            }
            DispatchQueue.main.async { reload() }
        }
    }
}
