import SaverCore
import SwiftUI

/// The note editor: the formatting bar above the Markdown source. Used for new notes (drafts),
/// existing notes (autosave) and the combined version of a conflict.
struct NoteEditorPane: View {
    let text: String
    let onChange: (String) -> Void
    var identifier: String
    @State private var controller = NoteTextController()

    var body: some View {
        VStack(spacing: 0) {
            NoteFormattingBar(controller: controller)
            Divider()
            NoteTextView(text: text, onChange: onChange, controller: controller, identifier: identifier)
        }
        .background(Color(nsColor: .textBackgroundColor), in: RoundedRectangle(cornerRadius: 6))
        .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(.quaternary))
    }
}

/// Headings, bold, italic, lists, links and code blocks (CAP-05). A second click removes the
/// format, except for links.
struct NoteFormattingBar: View {
    let controller: NoteTextController

    var body: some View {
        HStack(spacing: 2) {
            ForEach(NoteFormat.allCases, id: \.self) { format in
                Button {
                    controller.apply(format)
                } label: {
                    Image(systemName: format.symbol)
                        .frame(width: 22, height: 18)
                }
                .buttonStyle(.borderless)
                .help(format.title)
                .accessibilityLabel(format.title)
                .accessibilityIdentifier("notes.format.\(format.rawValue)")
                if format == .italic || format == .numbers { Divider().frame(height: 14) }
            }
            Spacer()
        }
        .padding(.horizontal, 6)
        .padding(.vertical, 4)
    }
}

extension NoteFormat {
    var title: String {
        switch self {
        case .heading: String(localized: "Heading", table: "Notes")
        case .bold: String(localized: "Bold (Command-B)", table: "Notes")
        case .italic: String(localized: "Italic (Command-I)", table: "Notes")
        case .bullets: String(localized: "Bulleted list", table: "Notes")
        case .numbers: String(localized: "Numbered list", table: "Notes")
        case .link: String(localized: "Link (Command-K)", table: "Notes")
        case .code: String(localized: "Code block", table: "Notes")
        }
    }

    var symbol: String {
        switch self {
        case .heading: "textformat.size"
        case .bold: "bold"
        case .italic: "italic"
        case .bullets: "list.bullet"
        case .numbers: "list.number"
        case .link: "link"
        case .code: "chevron.left.forwardslash.chevron.right"
        }
    }
}
