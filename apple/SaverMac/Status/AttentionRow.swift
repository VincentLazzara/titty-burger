import Foundation
import SaverCore

/// One line of the Needs attention list. Paused ops of one item and one answer are one line, so
/// an item edited in three fields shows once.
struct AttentionRow: Identifiable, Equatable, Sendable {
    enum Kind: Equatable, Sendable {
        /// An edit that the server refused because another device deleted the item.
        case targetDeleted(deletedAt: Date?)
        /// A restore that the server refused because the item was purged.
        case restoreDropped(purgedAt: Date?)
        /// `forbidden_reference`, `forbidden_field` or `invalid`: the answer is the diagnostics.
        case syncRefused(status: String, field: String?)
        /// An asset in state `failed`.
        case fileFailed
        case processing(ProcessingFailure.Kind, error: String?)
        /// A notice kind that this version does not know.
        case notice(String)
    }

    let id: String
    let kind: Kind
    let itemID: EntityID?
    let title: String
    /// The paused ops that Retry and Discard act on.
    let changeIDs: [EntityID]
    /// A `rerun` waits to be pushed.
    let retrying: Bool

    /// What the line offers, in button order.
    enum Action: String, Equatable, Sendable {
        case retry, discard, keepAsNew, dismiss, showItem, moveToTrash, exportDiagnostics
    }

    var actions: [Action] {
        guard !retrying else { return [] }
        switch kind {
        case .targetDeleted: return [.keepAsNew, .discard]
        case .restoreDropped, .notice: return [.dismiss]
        case .syncRefused: return [.retry, .discard, .exportDiagnostics]
        case .fileFailed: return [.showItem, .moveToTrash]
        case .processing: return [.retry]
        }
    }
}

/// A `attention()` entry with the item it is about.
struct ResolvedAttention: Sendable {
    let entry: AttentionEntry
    let itemID: EntityID?
}

enum AttentionRows {
    static let pausedKinds: Set<String> = ["target_deleted", "forbidden_reference", "forbidden_field", "invalid"]

    /// Sync problems first, in the engine's order, then failed jobs.
    static func build(
        _ entries: [ResolvedAttention], failures: [ProcessingFailure], titles: [EntityID: String]
    ) -> [AttentionRow] {
        var rows: [AttentionRow] = []
        var index: [String: Int] = [:]
        func title(_ item: EntityID?, _ entity: SyncEntity?) -> String {
            if let item, let name = titles[item] { return name }
            if entity == .userSettings { return String(localized: .status("Settings")) }
            return String(localized: .status("Untitled item"))
        }
        func add(_ row: AttentionRow) {
            if let at = index[row.id] {
                let merged = rows[at]
                rows[at] = AttentionRow(
                    id: merged.id, kind: merged.kind, itemID: merged.itemID, title: merged.title,
                    changeIDs: merged.changeIDs + row.changeIDs, retrying: merged.retrying)
            } else {
                index[row.id] = rows.count
                rows.append(row)
            }
        }
        for resolved in entries {
            let entry = resolved.entry
            let item = resolved.itemID
            let subject = item?.string ?? "\(entry.entity?.rawValue ?? "-"):\(entry.entityID?.string ?? "-")"
            let changes = entry.clientChangeID.map { [$0] } ?? []
            let name = title(item, entry.entity)
            switch entry.kind {
            case "target_deleted":
                let date = date(entry.detail, "deleted_at") ?? date(entry.detail, "purged_at")
                add(AttentionRow(
                    id: "sync:target_deleted:\(subject)", kind: .targetDeleted(deletedAt: date), itemID: item,
                    title: name, changeIDs: changes, retrying: false))
            case "purged":
                add(AttentionRow(
                    id: "notice:purged:\(subject)", kind: .restoreDropped(purgedAt: date(entry.detail, "purged_at")),
                    itemID: item, title: name, changeIDs: [], retrying: false))
            case "asset_failed":
                add(AttentionRow(
                    id: "file:\(subject)", kind: .fileFailed, itemID: item, title: name, changeIDs: [], retrying: false))
            default:
                if entry.clientChangeID != nil {
                    let status = entry.detail?["status"]?.stringValue ?? entry.kind
                    add(AttentionRow(
                        id: "sync:\(status):\(subject)",
                        kind: .syncRefused(status: status, field: entry.detail?["field"]?.stringValue), itemID: item,
                        title: name, changeIDs: changes, retrying: false))
                } else {
                    add(AttentionRow(
                        id: "notice:\(entry.kind):\(subject)", kind: .notice(entry.kind), itemID: item, title: name,
                        changeIDs: [], retrying: false))
                }
            }
        }
        for failure in failures {
            rows.append(AttentionRow(
                id: "job:\(failure.id)", kind: .processing(failure.kind, error: failure.error), itemID: failure.itemID,
                title: title(failure.itemID, nil), changeIDs: [], retrying: failure.retrying))
        }
        return rows
    }

    private static func date(_ detail: JSONMap?, _ key: String) -> Date? {
        guard let text = detail?[key]?.stringValue else { return nil }
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: text) ?? ISO8601DateFormatter().date(from: text)
    }
}

extension AttentionRow {
    /// The explanation, in the words of `02` for sync problems.
    var message: String {
        switch kind {
        case let .targetDeleted(date):
            let day = Self.day(date)
            return String(localized: .status("Edited here, deleted on another device on \(day)."))
        case let .restoreDropped(date):
            let day = Self.day(date)
            return String(localized: .status("Permanently deleted on \(day); it can't be restored."))
        case .syncRefused:
            return String(localized: .status("Couldn't sync this change."))
        case .fileFailed:
            return String(localized: .status("Couldn't save the file for this item."))
        case let .processing(kind, _):
            switch kind {
            case .reading: return String(localized: .status("Couldn't prepare this item for offline reading."))
            case .transcript: return String(localized: .status("Couldn't get the transcript."))
            case .polish: return String(localized: .status("Couldn't make the cut-out picture. The card keeps the original."))
            }
        case .notice:
            return String(localized: .status("Something did not finish."))
        }
    }

    /// The server's own words, when it gave any: the answer of a refused change or a job error.
    var detail: String? {
        switch kind {
        case let .syncRefused(status, field):
            let answer = field.map { "\(status) (\($0))" } ?? status
            return String(localized: .status("Answer from the server: \(answer)"))
        case let .processing(_, error):
            return error.flatMap { $0.isEmpty ? nil : $0 }
        default:
            return nil
        }
    }

    private static func day(_ date: Date?) -> String {
        date.map { $0.formatted(date: .abbreviated, time: .omitted) } ?? String(localized: .status("an earlier day"))
    }
}
