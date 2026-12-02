import SwiftUI

struct ContentView: View {
    @ObservedObject private var s4 = S4.shared

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("S4 push spike").font(.headline)
            Text("Build: \(s4.apnsEnvironment) · permission status: \(s4.authStatus)").font(.footnote)
            Text(s4.token.isEmpty ? "No device token yet" : s4.token)
                .font(.system(.footnote, design: .monospaced))
                .textSelection(.enabled)
                .lineLimit(4)
            HStack {
                Button("1 Permission") { s4.requestPermission() }
                Button("2 Register") { s4.registerForRemote() }
                Button("Copy token") { s4.copyToken() }.disabled(s4.token.isEmpty)
            }
            HStack {
                Button("Local v1 (30 s)") { s4.scheduleLocal(version: "v1", seconds: 30) }
                Button("Replace v2 (30 s)") { s4.scheduleLocal(version: "v2", seconds: 30) }
                Button("Pending") { s4.logPending() }
            }
            HStack {
                ShareLink("Export log", item: s4.logURL)
                Button("Clear log") { s4.clearLog() }
            }
            ScrollView {
                Text(s4.lines.suffix(40).joined(separator: "\n"))
                    .font(.system(size: 10, design: .monospaced))
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding()
        .frame(minWidth: 320, minHeight: 420)
        .onAppear { s4.refreshAuthStatus() }
    }
}
