import Foundation

/// The text files of an export: `note.md`, the article page, the transcript as text and WebVTT,
/// and `index.md`. They are a data format in English, not UI (decision in `21`, WP-2.10).
enum ExportFormats {
    // MARK: - Note

    /// The head version, then every other leaf under its own heading, so no conflicting version
    /// is lost (`02` note_revisions).
    static func note(_ versions: [NoteVersion]) -> String {
        guard let head = versions.first(where: \.isHead) ?? versions.first else { return "" }
        var text = head.body
        for other in versions where other.id != head.id {
            let device = other.deviceName.map { " (from \($0))" } ?? ""
            text += "\n\n---\n\n## Other version\(device)\n\n\(other.body)"
        }
        return text.hasSuffix("\n") ? text : text + "\n"
    }

    // MARK: - Article

    private static let assetReference = try! NSRegularExpression(
        pattern: "saver-asset://([0-9A-Za-z-]+)")

    /// The `article_image` ids the stored HTML names, in document order, each once.
    static func referencedImages(in html: String) -> [EntityID] {
        var seen = Set<EntityID>()
        let range = NSRange(html.startIndex..., in: html)
        return assetReference.matches(in: html, range: range).compactMap { match in
            guard let text = Range(match.range(at: 1), in: html), let id = EntityID(String(html[text])),
                seen.insert(id).inserted
            else { return nil }
            return id
        }
    }

    /// A standalone page: the stored fragment with each `saver-asset://<id>` replaced by the
    /// exported image's relative path, or by an empty `src` when the image is not exported.
    static func articlePage(fragment: String, title: String, images: [EntityID: String]) -> String {
        let range = NSRange(fragment.startIndex..., in: fragment)
        var body = ""
        var last = fragment.startIndex
        for match in assetReference.matches(in: fragment, range: range) {
            guard let whole = Range(match.range, in: fragment), let idText = Range(match.range(at: 1), in: fragment)
            else { continue }
            body += fragment[last..<whole.lowerBound]
            if let id = EntityID(String(fragment[idText])), let path = images[id] { body += escapeAttribute(path) }
            last = whole.upperBound
        }
        body += fragment[last...]
        return """
            <!DOCTYPE html>
            <html>
            <head>
            <meta charset="utf-8">
            <title>\(escapeText(title))</title>
            </head>
            <body>
            \(body)
            </body>
            </html>

            """
    }

    static func escapeText(_ text: String) -> String {
        text.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
    }

    static func escapeAttribute(_ text: String) -> String {
        escapeText(text).replacingOccurrences(of: "\"", with: "&quot;")
            .replacingOccurrences(of: " ", with: "%20")
    }

    // MARK: - Transcript

    struct TranscriptFile: Decodable {
        struct Segment: Decodable {
            var start: Double
            var end: Double
            var text: String
        }

        var segments: [Segment]
    }

    /// The segments of a `transcript` asset (`03` transcribe output); nil when it is not valid.
    static func transcript(_ data: Data) -> TranscriptFile? {
        try? JSONDecoder().decode(TranscriptFile.self, from: data)
    }

    /// One segment per line.
    static func transcriptText(_ file: TranscriptFile) -> String {
        file.segments.map { $0.text.trimmingCharacters(in: .whitespacesAndNewlines) }.joined(separator: "\n") + "\n"
    }

    /// WebVTT with one cue per segment.
    static func transcriptVTT(_ file: TranscriptFile) -> String {
        var text = "WEBVTT\n"
        for segment in file.segments {
            // Cue text reads `<` as a tag and `&` as a character reference (WebVTT); `>` escaped
            // also keeps `-->` out of the cue text.
            let cue = escapeText(segment.text)
                .components(separatedBy: .newlines).filter { !$0.isEmpty }.joined(separator: " ")
            text += "\n\(timestamp(segment.start)) --> \(timestamp(max(segment.start, segment.end)))\n\(cue)\n"
        }
        return text
    }

    /// `HH:MM:SS.mmm`.
    static func timestamp(_ seconds: Double) -> String {
        let millis = Int((max(0, seconds) * 1000).rounded())
        return String(
            format: "%02d:%02d:%02d.%03d", millis / 3_600_000, millis / 60_000 % 60, millis / 1000 % 60, millis % 1000)
    }

    // MARK: - Index

    struct IndexEntry {
        var folder: String
        var type: String
        var title: String
        var source: String?
    }

    static func index(
        target: String, exportedAt: String, polished: Bool, items: [IndexEntry], missing: [ExportReport.Unavailable]
    ) -> String {
        var lines = [
            "# Saver export", "",
            "- Exported: \(exportedAt)",
            "- Contents: \(cell(target))",
            "- Items: \(items.count)",
            polished
                ? "- Polished images: included, in the `polished` folder of each item. They are not the originals."
                : "- Polished images: not included.",
            "- Thumbnails are never exported.",
            "- Each item folder has `item.json` (fields, tags, collections, source, note and files) and, when the item has a note, `note.md`.",
            "", "## Items", "",
            "| Folder | Type | Title | Source |", "| --- | --- | --- | --- |",
        ]
        for item in items {
            lines.append(
                "| [\(cell(item.folder))](\(item.folder)/) | \(item.type) | \(cell(item.title)) | \(cell(item.source ?? "")) |")
        }
        lines += ["", "## Export report", ""]
        if missing.isEmpty {
            lines.append("Every file was exported.")
        } else {
            lines += [
                "\(missing.count) \(missing.count == 1 ? "file was" : "files were") not exported:", "",
                "| Folder | File | Reason |", "| --- | --- | --- |",
            ]
            for entry in missing {
                lines.append(
                    "| \(cell(entry.folder)) | \(entry.role.rawValue) | \(cell(reason(entry.reason, device: entry.deviceName))) |")
            }
        }
        return lines.joined(separator: "\n") + "\n"
    }

    static func reason(_ reason: ExportUnavailableReason, device: String?) -> String {
        let from = device.map { " from \"\($0)\"" } ?? " from the device that saved it"
        return switch reason {
        case .notUploadedYet: "Not uploaded yet\(from). Export again after it syncs."
        case .uploadFailed: "Could not be uploaded\(from)."
        case .notOnServer: "Not on the server."
        case .offline: "Not downloaded: no network connection. Export again when online."
        case .signedOut: "Not downloaded: signed out. Sign in and export again."
        case .syncStopped: "Not downloaded: sync is stopped."
        case .downloadFailed: "The download failed. Export again to retry."
        case .unreadable: "The file could not be read."
        }
    }

    /// Text for a Markdown table cell: one line, `|` escaped.
    static func cell(_ text: String) -> String {
        text.components(separatedBy: .newlines).joined(separator: " ").replacingOccurrences(of: "|", with: "\\|")
    }
}
