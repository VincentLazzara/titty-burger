import AppKit
import SaverCore
import SwiftUI
import UniformTypeIdentifiers

/// Account: who is signed in, Sign Out, diagnostics, Delete Account (SYS-02, SYS-05).
struct AccountSettingsPane: View {
    @Environment(AppModel.self) private var model
    @State private var signingOut = false
    @State private var deleting = false
    @State private var diagnosticsMessage: String?

    var body: some View {
        if let account = model.currentAccount, model.library != nil {
            Form {
                Section {
                    LabeledContent {
                        Text(account.email ?? account.userID.string)
                    } label: {
                        Text(.settings("Google account"))
                    }
                    Button(.settings("Sign Out…")) { signingOut = true }
                        .accessibilityIdentifier("account.signOut.settings")
                } footer: {
                    Text(.settings("Your library syncs through this Google account."))
                }
                Section {
                    Button(.settings("Export Diagnostics…")) { Task { await exportDiagnostics() } }
                        .accessibilityIdentifier("account.diagnostics")
                    if let diagnosticsMessage { Text(diagnosticsMessage).foregroundStyle(.secondary) }
                } header: {
                    Text(.settings("Diagnostics"))
                } footer: {
                    Text(.settings("The file shows what synced and what failed. It has no titles, notes, links, or images."))
                }
                Section {
                    Button(.settings("Delete Account…"), role: .destructive) { deleting = true }
                        .accessibilityIdentifier("account.delete")
                } header: {
                    Text(.settings("Delete account"))
                } footer: {
                    Text(.settings("Delete this account and everything saved in it. You see what is removed before you confirm."))
                }
            }
            .formStyle(.grouped)
            .sheet(isPresented: $signingOut) { SignOutSheet(email: account.email ?? "") }
            .sheet(isPresented: $deleting) { DeleteAccountSheet(email: account.email ?? "") }
        } else {
            ContentUnavailableView(
                String(localized: .settings("You are signed out")), systemImage: "person.crop.circle.badge.questionmark",
                description: Text(.settings("Sign in to see your account.")))
        }
    }

    private func exportDiagnostics() async {
        guard let engine = model.library?.engine else { return }
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
        do {
            let data = try await engine.exportDiagnostics(appVersion: version)
            let panel = NSSavePanel()
            panel.allowedContentTypes = [.json]
            panel.nameFieldStringValue = "saver-diagnostics-\(Int(Date().timeIntervalSince1970)).json"
            guard panel.runModal() == .OK, let url = panel.url else { return }
            try data.write(to: url, options: .atomic)
            diagnosticsMessage = String(localized: .settings("The diagnostics file is saved."))
        } catch {
            SaverLog.failure(.diagnostics, "export_failed", error)
            diagnosticsMessage = String(localized: .settings("Saver could not save the diagnostics file."))
        }
    }
}

extension UnsyncedWork {
    /// The warning lines for a sign-out, a switch or a deletion. Empty when everything synced.
    var summaryLines: [String] {
        var lines: [String] = []
        if changes > 0 { lines.append(String(localized: .settings("\(changes) changes have not synced."))) }
        if files > 0 { lines.append(String(localized: .settings("\(files) files have not uploaded."))) }
        if needingAttention > 0 {
            lines.append(String(localized: .settings("Needs attention: \(needingAttention)")))
        }
        return lines
    }
}

/// SYS-05: warn about unsynced work; the work stays with this account on this Mac.
struct SignOutSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let email: String
    @State private var work: UnsyncedWork?
    @State private var removeDownloads = false
    @State private var working = false

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(.settings("Sign out of this account?")).font(.title2.bold())
            if !email.isEmpty { Text(email).foregroundStyle(.secondary) }
            if let work, !work.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Label(String(localized: .settings("Some of your work has not synced.")), systemImage: "exclamationmark.triangle")
                        .bold()
                    ForEach(work.summaryLines, id: \.self) { Text($0) }
                }
                .padding(12)
                .background(.yellow.opacity(0.2), in: RoundedRectangle(cornerRadius: 8))
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("signout.unsynced")
                Text(.settings("This work stays on this Mac with this account. It syncs when you sign in to this account again. It is never added to another account."))
            } else if work != nil {
                Text(.settings("Everything on this Mac has synced. Your library stays on this Mac until you sign in again."))
            }
            Toggle(isOn: $removeDownloads) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(.settings("Also remove downloaded files from this Mac"))
                    Text(.settings("This removes files that Saver can download again. Files that have not uploaded stay. Your notes and items stay."))
                        .font(.caption).foregroundStyle(.secondary)
                }
            }
            .accessibilityIdentifier("signout.removeDownloads")
            HStack {
                Spacer()
                Button(.settings("Cancel")) { dismiss() }
                    .keyboardShortcut(.cancelAction)
                Button(.settings("Sign Out")) {
                    Task {
                        working = true
                        await model.signOut(removingDownloadedContent: removeDownloads)
                        dismiss()
                    }
                }
                .keyboardShortcut(.defaultAction)
                .disabled(working || work == nil)
                .accessibilityIdentifier("signout.confirm")
            }
        }
        .padding(24)
        .frame(width: 460)
        .task { work = await model.currentUnsyncedWork() }
    }
}

/// What deletion removes, and the typed email that confirms it (`03` Account deletion).
struct DeleteAccountSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let email: String
    @State private var typed = ""
    @State private var work: UnsyncedWork?
    @State private var working = false
    @State private var message: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(.settings("Delete this account?")).font(.title2.bold())
            if !email.isEmpty { Text(email).foregroundStyle(.secondary) }
            VStack(alignment: .leading, spacing: 6) {
                Text(.settings("Saver removes:")).bold()
                Text(.settings("• Your library: items, notes, tags, and collections"))
                Text(.settings("• Your saved files and images"))
                Text(.settings("• Your devices and reminders"))
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("delete.consequences")
            Text(.settings("Backups keep this data for up to 30 days. After that, it is deleted."))
            Text(.settings("Work that has not synced on your other devices is lost when they connect again."))
            if let work, !work.isEmpty {
                Text(.settings("Work that has not synced on this Mac is deleted too."))
                ForEach(work.summaryLines, id: \.self) { Text($0).foregroundStyle(.secondary) }
            }
            Text(.settings("Your Google account is not changed. You can sign in again later and start a new library."))
            VStack(alignment: .leading, spacing: 4) {
                Text(.settings("To confirm, type the email of this account."))
                TextField(text: $typed, prompt: Text(.settings("Email"))) { Text(.settings("Email")) }
                    .textContentType(.username)
                    .disabled(working)
                    .accessibilityIdentifier("delete.email")
            }
            if let message {
                Text(message).foregroundStyle(.red).accessibilityIdentifier("delete.error")
            }
            HStack {
                Spacer()
                Button(.settings("Cancel")) { dismiss() }
                    .keyboardShortcut(.cancelAction)
                    .disabled(working)
                Button(.settings("Delete Account"), role: .destructive) { Task { await delete() } }
                    .disabled(!AccountDeletionConfirmation.matches(typed, email: email) || working)
                    .accessibilityIdentifier("delete.confirm")
            }
        }
        .padding(24)
        .frame(width: 480)
        .task { work = await model.currentUnsyncedWork() }
    }

    private func delete() async {
        working = true
        message = nil
        switch await model.deleteAccount(confirmEmail: typed) {
        case .deleted:
            dismiss()
        case .emailMismatch:
            message = String(localized: .settings("The email does not match. Nothing was deleted."))
        case .failed:
            message = String(
                localized: .settings("Saver cannot reach the server. Nothing was deleted. Check the connection and try again."))
        }
        working = false
    }
}

enum AccountDeletionConfirmation {
    /// The server compares the same way: case and outer spaces ignored.
    static func matches(_ typed: String, email: String) -> Bool {
        let wanted = email.trimmingCharacters(in: .whitespaces).lowercased()
        return !wanted.isEmpty && typed.trimmingCharacters(in: .whitespaces).lowercased() == wanted
    }
}
