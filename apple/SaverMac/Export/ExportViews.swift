import AppKit
import SaverCore
import SwiftUI

/// Progress and result of an export, under the grid. "Exported" is said only for a folder that
/// is complete on disk; files that are not in it are listed with the reason.
struct ExportStatusStrip: View {
    private let activity = ExportActivity.shared

    var body: some View {
        if activity.isVisible {
            HStack(alignment: .top, spacing: 10) {
                if activity.isRunning {
                    ProgressView(value: activity.progress?.fractionCompleted ?? 0)
                        .progressViewStyle(.circular)
                        .controlSize(.small)
                } else {
                    Image(systemName: isComplete ? "checkmark.circle" : "exclamationmark.triangle")
                        .foregroundStyle(isComplete ? Color.secondary : Color.orange)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(ExportText.summary(activity))
                        .accessibilityIdentifier("export.status")
                    if case let .finished(report) = activity.outcome {
                        ForEach(Array(report.unavailable.prefix(3).enumerated()), id: \.offset) { _, entry in
                            Text(verbatim: "\(entry.folder): \(ExportText.reason(entry))")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                        if report.unavailable.count > 3 {
                            Text(ExportText.more(report.unavailable.count - 3))
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                }
                Spacer()
                if activity.isRunning {
                    Button(String(localized: "Cancel", table: "Export")) { activity.cancel() }
                        .buttonStyle(.link)
                        .accessibilityIdentifier("export.cancel")
                } else {
                    if case let .finished(report) = activity.outcome {
                        Button(String(localized: "Show in Finder", table: "Export")) {
                            NSWorkspace.shared.activateFileViewerSelecting([report.folder])
                        }
                        .buttonStyle(.link)
                        .accessibilityIdentifier("export.reveal")
                    }
                    Button(String(localized: "Dismiss", table: "Export")) { activity.dismiss() }
                        .buttonStyle(.link)
                        .accessibilityIdentifier("export.dismiss")
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(.bar)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("export.strip")
        }
    }

    private var isComplete: Bool {
        if case let .finished(report) = activity.outcome { return report.isComplete }
        return false
    }
}

/// The texts of the strip (Simplified Technical English).
enum ExportText {
    @MainActor static func summary(_ activity: ExportActivity) -> String {
        if activity.isRunning {
            guard let progress = activity.progress, progress.itemsTotal > 0 else {
                return String(localized: "Preparing the export…", table: "Export")
            }
            return String(
                localized: "Exporting \(min(progress.itemsDone + 1, progress.itemsTotal)) of \(progress.itemsTotal)…",
                table: "Export")
        }
        switch activity.outcome {
        case let .finished(report):
            let name = report.folder.lastPathComponent
            if report.isComplete {
                return report.items.count == 1
                    ? String(localized: "Exported 1 item to “\(name)”.", table: "Export")
                    : String(localized: "Exported \(report.items.count) items to “\(name)”.", table: "Export")
            }
            return report.unavailable.count == 1
                ? String(localized: "Exported \(report.items.count) items to “\(name)”. 1 file is not in the export:", table: "Export")
                : String(
                    localized: "Exported \(report.items.count) items to “\(name)”. \(report.unavailable.count) files are not in the export:",
                    table: "Export")
        case .cancelled:
            return String(localized: "The export was cancelled. Nothing was written.", table: "Export")
        case .nothingToExport:
            return String(localized: "There is nothing to export.", table: "Export")
        case let .failed(message):
            return String(localized: "The export failed: \(message)", table: "Export")
        case nil:
            return ""
        }
    }

    static func more(_ count: Int) -> String {
        String(localized: "And \(count) more. See index.md in the export.", table: "Export")
    }

    /// Why a file is not in the export, with the device that holds it when known.
    static func reason(_ entry: ExportReport.Unavailable) -> String {
        let device = entry.deviceName ?? String(localized: "the device that saved it", table: "Export")
        return switch entry.reason {
        case .notUploadedYet: String(localized: "Not uploaded yet from \(device). Export again after it syncs.", table: "Export")
        case .uploadFailed: String(localized: "Could not be uploaded from \(device).", table: "Export")
        case .notOnServer: String(localized: "Not on the server.", table: "Export")
        case .offline: String(localized: "Not downloaded: no network connection. Export again when online.", table: "Export")
        case .signedOut: String(localized: "Not downloaded: signed out. Sign in and export again.", table: "Export")
        case .syncStopped: String(localized: "Not downloaded: sync is stopped.", table: "Export")
        case .downloadFailed: String(localized: "The download failed. Export again to retry.", table: "Export")
        case .unreadable: String(localized: "The file could not be read.", table: "Export")
        }
    }
}
