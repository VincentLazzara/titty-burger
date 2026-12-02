import SaverCore
import SwiftUI

/// The Storage tab of Settings: what is offline on this Mac and how much space it takes
/// (DEC-02). It shows bytes by group and by collection, keeps items offline, and clears the cache.
struct StorageSettingsPane: View {
    let settings: SettingsModel
    @State private var storage: StorageModel?

    var body: some View {
        // The task sits on a view that is always there: a Group with no content is no view, so a
        // task on it never ran and the pane stayed empty.
        Group {
            if let storage {
                StorageSections(storage: storage, settings: settings)
            } else {
                ProgressView().frame(maxWidth: .infinity)
            }
        }
        .task(id: settings.engine.userID) {
            let model = StorageModel(engine: settings.engine)
            storage = model
            await model.start()
        }
    }
}

struct StorageSections: View {
    let storage: StorageModel
    let settings: SettingsModel

    var body: some View {
        Section {
            Toggle(isOn: libraryKept) {
                Text(.storage("Keep entire library offline"))
            }
            .accessibilityIdentifier("storage.keepLibrary")
            if let progress = storage.downloads {
                ProgressView(value: fraction(progress)) {
                    Text(.storage("Downloading \(progress.remaining) files…"))
                }
                .accessibilityIdentifier("storage.progress")
            }
        } header: {
            Text(.storage("Offline"))
        } footer: {
            Text(.storage("Saver downloads the files of every item and keeps them on this Mac. You can also keep single items and collections offline from their menus. This setting is only for this Mac."))
        }
        Section {
            usage("Kept offline", storage.breakdown.pinnedBytes, id: "storage.pinned")
            usage("Not uploaded yet", storage.breakdown.unsyncedBytes, id: "storage.unsynced")
            usage("Thumbnails", storage.breakdown.thumbnailBytes, id: "storage.thumbnails")
            usage("Cache", storage.breakdown.cacheBytes, id: "storage.cache")
            LabeledContent {
                Text(bytes(storage.breakdown.bytes)).bold()
            } label: {
                Text(.storage("Total on this Mac")).bold()
            }
            .accessibilityIdentifier("storage.total")
            Picker(.storage("Keep up to"), selection: budget) {
                ForEach(budgets, id: \.self) { Text(bytes($0)).tag($0) }
            }
            .accessibilityIdentifier("settings.cacheBudget")
            HStack {
                Button(String(localized: .storage("Clear cache"))) {
                    Task { await storage.clearCache() }
                }
                .disabled(storage.breakdown.cacheBytes == 0)
                .accessibilityIdentifier("storage.clearCache")
                if let cleared = storage.cleared {
                    Text(cleared > 0 ? String(localized: .storage("Removed \(bytes(cleared)).")) : String(localized: .storage("Nothing to remove.")))
                        .foregroundStyle(.secondary)
                        .accessibilityIdentifier("storage.cleared")
                }
            }
        } header: {
            Text(.storage("On this Mac"))
        } footer: {
            Text(.storage("Cache is the downloaded files that the server also has and that you do not keep offline. Clear cache removes them. Saver keeps thumbnails, files that you keep offline and files that did not upload yet. When the cache is larger than the limit, Saver removes the files that you opened least recently."))
        }
        Section {
            ForEach(storage.collections) { row in
                HStack {
                    Text(row.name).padding(.leading, row.isChild ? 14 : 0)
                    Spacer()
                    Text(bytes(row.bytes)).foregroundStyle(.secondary)
                    Toggle(isOn: collectionKept(row)) { Text(.storage("Keep offline")) }
                        .labelsHidden()
                        .accessibilityIdentifier("storage.collection.\(row.id)")
                }
            }
            LabeledContent {
                Text(bytes(storage.breakdown.uncollectedBytes))
            } label: {
                Text(.storage("Not in a collection"))
            }
            .accessibilityIdentifier("storage.uncollected")
        } header: {
            Text(.storage("By collection"))
        } footer: {
            Text(.storage("The switch keeps a collection and its subcollections offline. A file in two collections counts in both."))
        }
        if let message = storage.failureMessage {
            Text(message).foregroundStyle(.red).accessibilityIdentifier("storage.error")
        }
    }

    private func usage(_ label: String.LocalizationValue, _ count: Int64, id: String) -> some View {
        LabeledContent {
            Text(bytes(count))
        } label: {
            Text(LocalizedStringResource(label, table: "Storage"))
        }
        .accessibilityIdentifier(id)
    }

    private var libraryKept: Binding<Bool> {
        Binding(get: { storage.pins.library }, set: { value in Task { await storage.setLibraryKept(value) } })
    }

    private func collectionKept(_ row: StorageModel.CollectionRow) -> Binding<Bool> {
        Binding(get: { row.kept }, set: { value in Task { await storage.setCollectionKept(row.id, value) } })
    }

    private var budgets: [Int64] {
        Set(LocalSettings.cacheBudgetChoices + [settings.cacheBudget]).sorted()
    }

    private var budget: Binding<Int64> {
        Binding(get: { settings.cacheBudget }, set: { value in Task { await settings.setCacheBudget(value) } })
    }

    private func fraction(_ progress: DownloadProgress) -> Double? {
        progress.bytesExpected > 0 ? min(1, Double(progress.bytesReceived) / Double(progress.bytesExpected)) : nil
    }

    private func bytes(_ count: Int64) -> String {
        let formatter = ByteCountFormatter()
        formatter.countStyle = .binary
        formatter.allowsNonnumericFormatting = false
        return formatter.string(fromByteCount: count)
    }
}
