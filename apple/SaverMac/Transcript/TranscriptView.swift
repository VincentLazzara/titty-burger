import SaverCore
import SwiftUI

/// A saved video opened: its source, the "Text only" label, search, and the paragraphs.
struct TranscriptView: View {
    @State var model: TranscriptModel
    let title: String
    let sync: String
    var close: () -> Void = {}

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            header
            Divider()
            content
        }
        .padding(16)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .onAppear { model.start() }
        .onDisappear { model.stop() }
        .onExitCommand(perform: close)
    }

    // MARK: - Header

    private var header: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.title2).bold().accessibilityIdentifier("transcript.title")
            HStack(spacing: 12) {
                Label(
                    String(localized: "Text only — the video is not saved", table: "Transcript"), systemImage: "text.alignleft"
                )
                .accessibilityIdentifier("transcript.label")
                if let url = model.sourceURL {
                    Link(destination: url) {
                        Label(String(localized: "Open the video", table: "Transcript"), systemImage: "arrow.up.right.square")
                    }
                    .accessibilityIdentifier("transcript.source")
                }
                if let origin = originText {
                    Text(origin).accessibilityIdentifier("transcript.origin")
                }
                Text(sync)
            }
            .font(.callout)
            .foregroundStyle(.secondary)
            if let url = model.sourceURL {
                Text(url.absoluteString).font(.caption).foregroundStyle(.tertiary).lineLimit(1).textSelection(.enabled)
            }
        }
    }

    private var originText: String? {
        guard let document = model.document else { return nil }
        let language = document.language.map { $0.uppercased() }
        switch document.source {
        case .asr?:
            return language.map { String(localized: "Speech recognition, \($0)", table: "Transcript") }
                ?? String(localized: "Speech recognition", table: "Transcript")
        default:
            return language.map { String(localized: "Captions, \($0)", table: "Transcript") }
                ?? String(localized: "Captions", table: "Transcript")
        }
    }

    // MARK: - Content

    @ViewBuilder private var content: some View {
        switch model.load {
        case nil:
            ProgressView().frame(maxWidth: .infinity).accessibilityIdentifier("transcript.loading")
        case .some(.none):
            note(
                String(localized: "No text version of this video", table: "Transcript"),
                detail: String(localized: "The video link is saved. Saver has not made a text version.", table: "Transcript"),
                symbol: "text.badge.xmark", id: "transcript.none")
        case .some(.preparing):
            VStack(alignment: .leading, spacing: 8) {
                ProgressView()
                Text(String(localized: "Saver is making the text version", table: "Transcript")).font(.headline)
                Text(String(localized: "This can take a few minutes. The text shows here when it is ready.", table: "Transcript"))
                    .foregroundStyle(.secondary)
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("transcript.preparing")
        case let .some(.failed(reason)):
            note(
                String(localized: "The text version could not be made", table: "Transcript"),
                detail: [reason, String(localized: "The video link is saved.", table: "Transcript")].compactMap { $0 }.joined(
                    separator: " "),
                symbol: "exclamationmark.triangle", id: "transcript.failed")
        case let .some(.unsupported(reason)):
            note(
                String(localized: "No text version is possible for this video", table: "Transcript"),
                detail: [reason, String(localized: "The video link is saved.", table: "Transcript")].compactMap { $0 }.joined(
                    separator: " "),
                symbol: "text.badge.xmark", id: "transcript.unsupported")
        case .some(.arriving):
            VStack(alignment: .leading, spacing: 8) {
                note(
                    String(localized: "The text is not on this Mac yet", table: "Transcript"),
                    detail: String(
                        localized: "Saver downloads it when this Mac is online.", table: "Transcript"),
                    symbol: "icloud.and.arrow.down", id: "transcript.arriving")
                Button(String(localized: "Try again", table: "Transcript")) { model.reload() }
                    .accessibilityIdentifier("transcript.retry")
            }
        case .some(.unreadable):
            note(
                String(localized: "This text version cannot be read", table: "Transcript"),
                detail: String(localized: "Update Saver, then open this video again.", table: "Transcript"),
                symbol: "exclamationmark.triangle", id: "transcript.unreadable")
        case .some(.ready):
            ready
        }
    }

    private func note(_ title: String, detail: String, symbol: String, id: String) -> some View {
        ContentUnavailableView {
            Label(title, systemImage: symbol)
        } description: {
            Text(detail)
        }
        .frame(maxWidth: .infinity)
        .accessibilityIdentifier(id)
    }

    // MARK: - Text

    private var ready: some View {
        VStack(alignment: .leading, spacing: 10) {
            searchBar
            let hits = model.hits
            if model.isSearching && hits.isEmpty {
                Text(String(localized: "No match in this text", table: "Transcript"))
                    .foregroundStyle(.secondary)
                    .accessibilityIdentifier("transcript.noMatch")
            } else if model.paragraphs.isEmpty {
                Text(String(localized: "This text version has no words", table: "Transcript")).foregroundStyle(.secondary)
            } else {
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 14) {
                        if model.isSearching {
                            ForEach(hits) { hit in row(hit.paragraph, text: hit.attributed(highlight: Self.mark), hit: true) }
                        } else {
                            ForEach(model.paragraphs) { row($0, text: AttributedString($0.text), hit: false) }
                        }
                    }
                    .frame(maxWidth: 720, alignment: .leading)
                    .padding(.trailing, 8)
                }
                .accessibilityIdentifier("transcript.paragraphs")
            }
        }
    }

    private var searchBar: some View {
        HStack {
            TextField(String(localized: "Search this text", table: "Transcript"), text: $model.query)
                .textFieldStyle(.roundedBorder)
                .frame(maxWidth: 320)
                .accessibilityIdentifier("transcript.search")
            if model.isSearching {
                Text(String(localized: "Matches: \(model.hits.count)", table: "Transcript"))
                    .foregroundStyle(.secondary)
                    .accessibilityIdentifier("transcript.hitCount")
            }
        }
    }

    private func row(_ paragraph: TranscriptParagraph, text: AttributedString, hit: Bool) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            timestamp(paragraph)
            Text(text)
                .textSelection(.enabled)
                .accessibilityIdentifier(hit ? "transcript.hit.\(paragraph.id)" : "transcript.paragraph.\(paragraph.id)")
        }
        .id("\(hit ? "hit" : "paragraph")-\(paragraph.id)")
    }

    @ViewBuilder private func timestamp(_ paragraph: TranscriptParagraph) -> some View {
        let label = TranscriptTime.label(paragraph.start)
        if let url = model.link(at: paragraph.start) {
            Link(label, destination: url)
                .monospacedDigit()
                .help(String(localized: "Open the video at \(label)", table: "Transcript"))
                .accessibilityIdentifier("transcript.time.\(paragraph.id)")
                .accessibilityValue(url.absoluteString)
        } else {
            Text(label).monospacedDigit().foregroundStyle(.secondary)
                .accessibilityIdentifier("transcript.time.\(paragraph.id)")
        }
    }

    private static func mark(_ text: inout AttributedSubstring) {
        text.backgroundColor = .yellow.opacity(0.6)
    }
}
