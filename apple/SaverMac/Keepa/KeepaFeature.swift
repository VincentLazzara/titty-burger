import SaverCore
import SwiftUI

/// Keepa price history on this Mac (WP-4.7, `05` "Amazon and Keepa"): off until the user enters a
/// Keepa API key. The key stays in this Mac's keychain. When the record of a saved Amazon item
/// shows and the Mac is online, Saver reads its Keepa history at most once a day and sends the
/// prices as `external` reports. The record keeps showing Keepa's chart image (WP-3.7).
enum KeepaFeature {
    static let keys = KeychainKeepaKeyStore()

    @MainActor
    static func update(itemID: EntityID, engine: SyncEngine) async {
        do {
            guard try keys.key() != nil else { return }
        } catch {
            SaverLog.failure(.sync, "keepa_key_unreadable", error)
            return
        }
        let updater = KeepaHistoryUpdater(
            engine: engine, client: KeepaClient(keys: keys), log: DefaultsKeepaFetchLog(userID: engine.userID))
        // A failed read is logged by the updater; the record does not show it.
        _ = try? await updater.updateIfDue(itemID: itemID)
    }
}

extension View {
    /// Reads the item's Keepa history when the view shows (WP-4.7).
    func keepaHistory(itemID: EntityID, engine: SyncEngine) -> some View {
        modifier(KeepaHistoryModifier(itemID: itemID, engine: engine))
    }
}

private struct KeepaHistoryModifier: ViewModifier {
    @Environment(AppModel.self) private var app
    let itemID: EntityID
    let engine: SyncEngine

    func body(content: Content) -> some View {
        content.task(id: TaskKey(itemID: itemID, online: app.online)) {
            guard app.online else { return }
            await KeepaFeature.update(itemID: itemID, engine: engine)
        }
    }

    private struct TaskKey: Hashable {
        var itemID: EntityID
        var online: Bool
    }
}

/// Settings › Shopping: the Keepa API key of this Mac.
struct KeepaSettingsSection: View {
    @State private var entered = ""
    @State private var saved = KeepaFeature.keys.hasKey
    @State private var failed = false

    var body: some View {
        Section {
            if saved {
                HStack {
                    Label(KeepaText.keySaved, systemImage: "key")
                    Spacer()
                    Button(KeepaText.removeKey) { store(nil) }
                        .accessibilityIdentifier("settings.keepa.remove")
                }
            } else {
                HStack {
                    SecureField(KeepaText.keyLabel, text: $entered, prompt: Text(KeepaText.keyPrompt))
                        .onSubmit { store(entered) }
                        .accessibilityIdentifier("settings.keepa.key")
                    Button(KeepaText.saveKey) { store(entered) }
                        .disabled(entered.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        .accessibilityIdentifier("settings.keepa.save")
                }
            }
            if failed {
                Text(KeepaText.keychainFailed).foregroundStyle(.red).accessibilityIdentifier("settings.keepa.error")
            }
        } header: {
            Text(KeepaText.heading)
        } footer: {
            Text(KeepaText.footer)
        }
    }

    private func store(_ key: String?) {
        do {
            try KeepaFeature.keys.setKey(key)
            failed = false
        } catch {
            SaverLog.failure(.sync, "keepa_key_not_saved", error)
            failed = true
        }
        entered = ""
        saved = KeepaFeature.keys.hasKey
    }
}

/// The texts of the Keepa settings (WP-4.7, table `Keepa`, Simplified Technical English).
enum KeepaText {
    static let heading = String(localized: "Keepa price history", table: "Keepa")
    static let keyLabel = String(localized: "Keepa API key", table: "Keepa")
    static let keyPrompt = String(localized: "Paste your key", table: "Keepa")
    static let saveKey = String(localized: "Save Key", table: "Keepa")
    static let removeKey = String(localized: "Remove Key", table: "Keepa")
    static let keySaved = String(localized: "A Keepa API key is saved on this Mac.", table: "Keepa")
    static let keychainFailed = String(
        localized: "Saver could not change the key in the keychain. Try again.", table: "Keepa")
    static let footer = String(
        localized: """
            With a Keepa API key, Saver gets the price history of your saved Amazon items from Keepa, \
            one time each day for each item that you open. Keepa sells keys from €49 a month. The key \
            stays in the keychain of this Mac and does not sync.
            """, table: "Keepa")
}
