import Foundation
import GRDB
import SaverCore

/// One input after another becomes an item in one `saveCapture` transaction each, so a bad file
/// never stops the others and never leaves half of an item.
struct ImportService: Sendable {
    enum Step: Sendable {
        case saved(ImportedItem, placed: Bool)
        case failed(ImportFailure)
    }

    let engine: SyncEngine

    /// Where an import goes: the collection the window shows, else the account's default
    /// collection (Settings, "New saves go to this collection"), else the Inbox. A collection
    /// that is deleted does not count.
    func destination(preferred: EntityID?) async -> EntityID? {
        let userID = engine.userID
        return try? await engine.store.pool.read { db -> EntityID? in
            func isLive(_ id: EntityID) throws -> Bool { try LibraryCollection.fetchOne(db, key: id)?.deletedAt == nil }
            if let preferred, try isLive(preferred) { return preferred }
            if let id = try UserSettings.fetchOne(db, key: userID)?.defaultCollectionId, try isLive(id) { return id }
            return nil
        }
    }

    @discardableResult
    func run(
        _ inputs: [ImportInput], destination: EntityID?, onStep: @Sendable (Step) async -> Void = { _ in }
    ) async -> ImportOutcome {
        var outcome = ImportOutcome()
        for input in inputs {
            let step = await commit(input, destination: destination)
            switch step {
            case let .saved(item, placed):
                outcome.saved.append(item)
                if !placed { outcome.notPlaced += 1 }
            case let .failed(failure):
                outcome.failed.append(failure)
            }
            await onStep(step)
        }
        return outcome
    }

    func commit(_ input: ImportInput, destination: EntityID?) async -> Step {
        let store = engine.store
        let built: ImportBuilder.Built
        do {
            built = try await Task.detached(priority: .userInitiated) { try ImportBuilder.build(input, store: store) }
                .value
        } catch {
            let reason = (error as? ImportFailure.Reason) ?? .unreadable
            SaverLog.log(.warn, .capture, "import_input_failed", ["reason": .string("\(reason)")])
            return .failed(ImportFailure(name: input.name, reason: reason))
        }
        do {
            try await engine.saveCapture(built.capture)
        } catch {
            for asset in built.capture.assets { try? FileManager.default.removeItem(at: asset.file.url) }
            SaverLog.failure(.capture, "import_save_failed", error)
            return .failed(ImportFailure(name: input.name, reason: .notSaved))
        }
        var placed = true
        if let destination {
            do {
                try await engine.addToCollection(itemID: built.item.id, collectionID: destination)
            } catch {
                placed = false
                SaverLog.failure(.capture, "import_collection_failed", error)
            }
        }
        return .saved(built.item, placed: placed)
    }
}
