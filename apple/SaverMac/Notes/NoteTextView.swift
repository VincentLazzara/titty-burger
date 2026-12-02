import AppKit
import SaverCore
import SwiftUI

/// The formatting bar's link to one note text view: applies a format to its text and selection
/// as one undoable change.
@MainActor
final class NoteTextController {
    fileprivate weak var textView: NSTextView?

    func apply(_ format: NoteFormat) {
        guard let textView, textView.isEditable else { return }
        let selected = textView.selectedRange()
        let state = NoteTextState(text: textView.string, start: selected.location, end: NSMaxRange(selected))
        let result = NoteFormatting.apply(format, to: state)
        let change = NoteFormatting.diff(textView.string, result.text)
        let range = NSRange(location: change.from, length: change.to - change.from)
        if textView.shouldChangeText(in: range, replacementString: change.insert) {
            textView.textStorage?.replaceCharacters(in: range, with: change.insert)
            textView.didChangeText()
        }
        textView.setSelectedRange(NSRange(location: result.start, length: result.end - result.start))
        textView.window?.makeFirstResponder(textView)
    }
}

/// Markdown source with live styling (CAP-05, LIB-09): headings, lists, links, emphasis and code
/// are styled in place; the text stays Markdown. Command-B, Command-I and Command-K format the
/// selection while the view has focus.
struct NoteTextView: NSViewRepresentable {
    let text: String
    var onChange: (String) -> Void = { _ in }
    var controller: NoteTextController?
    var identifier: String
    var editable = true

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeNSView(context: Context) -> NSScrollView {
        let textView = NoteNSTextView(frame: .zero)
        textView.isRichText = false
        textView.importsGraphics = false
        textView.allowsUndo = true
        textView.isAutomaticQuoteSubstitutionEnabled = false
        textView.isAutomaticDashSubstitutionEnabled = false
        textView.isAutomaticTextReplacementEnabled = false
        textView.isAutomaticLinkDetectionEnabled = false
        textView.smartInsertDeleteEnabled = false
        textView.isContinuousSpellCheckingEnabled = true
        textView.textContainerInset = NSSize(width: 6, height: 8)
        textView.isVerticallyResizable = true
        textView.isHorizontallyResizable = false
        textView.autoresizingMask = [.width]
        textView.minSize = .zero
        textView.maxSize = NSSize(width: CGFloat.greatestFiniteMagnitude, height: .greatestFiniteMagnitude)
        textView.textContainer?.widthTracksTextView = true
        textView.drawsBackground = false
        textView.typingAttributes = NoteStyler.base
        textView.isEditable = editable
        textView.string = text
        NoteStyler.restyle(textView)
        textView.delegate = context.coordinator
        textView.setAccessibilityIdentifier(identifier)
        textView.onFormat = { [weak textView] format in
            guard let textView else { return }
            let controller = NoteTextController()
            controller.textView = textView
            controller.apply(format)
        }
        controller?.textView = textView

        let scroll = NSScrollView()
        scroll.documentView = textView
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        scroll.drawsBackground = false
        scroll.borderType = .noBorder
        return scroll
    }

    func updateNSView(_ scroll: NSScrollView, context: Context) {
        context.coordinator.parent = self
        guard let textView = scroll.documentView as? NoteNSTextView else { return }
        controller?.textView = textView
        textView.isEditable = editable
        guard textView.string != text else { return }
        // A change from elsewhere (a pull, another editor): keep the cursor where it can stay.
        let selected = textView.selectedRange()
        textView.undoManager?.removeAllActions(withTarget: textView.textStorage as Any)
        textView.string = text
        let length = (text as NSString).length
        textView.setSelectedRange(NSRange(location: min(selected.location, length), length: 0))
        NoteStyler.restyle(textView)
    }

    final class Coordinator: NSObject, NSTextViewDelegate {
        var parent: NoteTextView

        init(_ parent: NoteTextView) {
            self.parent = parent
        }

        func textDidChange(_ notification: Notification) {
            guard let textView = notification.object as? NSTextView else { return }
            NoteStyler.restyle(textView)
            parent.onChange(textView.string)
        }
    }
}

final class NoteNSTextView: NSTextView {
    var onFormat: ((NoteFormat) -> Void)?

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        let modifiers = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
        guard isEditable, window?.firstResponder === self, modifiers == .command else {
            return super.performKeyEquivalent(with: event)
        }
        let format: NoteFormat? =
            switch event.charactersIgnoringModifiers?.lowercased() {
            case "b": .bold
            case "i": .italic
            case "k": .link
            default: nil
            }
        guard let format, let onFormat else { return super.performKeyEquivalent(with: event) }
        onFormat(format)
        return true
    }
}

/// Fonts and colors for `NoteStyling` spans.
@MainActor
enum NoteStyler {
    static let size = NSFont.systemFontSize + 1
    static let base: [NSAttributedString.Key: Any] = [
        .font: NSFont.systemFont(ofSize: size), .foregroundColor: NSColor.labelColor,
    ]

    static func restyle(_ textView: NSTextView) {
        guard let storage = textView.textStorage else { return }
        apply(to: storage)
        textView.typingAttributes = base
    }

    static func apply(to storage: NSTextStorage) {
        let all = NSRange(location: 0, length: storage.length)
        let spans = NoteStyling.spans(in: storage.string)
        storage.beginEditing()
        storage.setAttributes(base, range: all)
        let mono = NSFont.monospacedSystemFont(ofSize: size - 1, weight: .regular)
        let codeBackground = NSColor.secondaryLabelColor.withAlphaComponent(0.12)
        for span in spans {
            switch span.kind {
            case .codeBlock, .inlineCode:
                storage.addAttributes([.font: mono, .backgroundColor: codeBackground], range: span.range)
            case let .heading(level):
                let points: CGFloat = level == 1 ? size + 8 : level == 2 ? size + 4 : size + 1
                storage.addAttribute(.font, value: NSFont.systemFont(ofSize: points, weight: .bold), range: span.range)
            default:
                break
            }
        }
        for span in spans {
            switch span.kind {
            case .bold: convert(storage, span.range, .boldFontMask)
            case .italic: convert(storage, span.range, .italicFontMask)
            case .link: storage.addAttribute(.foregroundColor, value: NSColor.linkColor, range: span.range)
            default: break
            }
        }
        for span in spans where span.kind == .markup {
            storage.addAttribute(.foregroundColor, value: NSColor.tertiaryLabelColor, range: span.range)
        }
        storage.endEditing()
    }

    private static func convert(_ storage: NSTextStorage, _ range: NSRange, _ trait: NSFontTraitMask) {
        storage.enumerateAttribute(.font, in: range) { value, part, _ in
            guard let font = value as? NSFont else { return }
            storage.addAttribute(.font, value: NSFontManager.shared.convert(font, toHaveTrait: trait), range: part)
        }
    }
}
