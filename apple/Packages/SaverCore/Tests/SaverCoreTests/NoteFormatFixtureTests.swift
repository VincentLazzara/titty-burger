import Foundation
import XCTest

@testable import SaverCore

/// WP-10.25 (ADR-0017, R-30): the web notebook writes a note's Markdown with SaverCore's markers.
/// `tools/fixtures/note-format-cases.json` holds formatting operations and the Markdown they make; the
/// web reads the same cases (`vitest:note_markdown`, `vitest:notebook_editor`). SaverCore is the
/// reference: a failing case here means the fixture is wrong. Cases without `mac` are formats the Mac bar
/// has no button for; NoteStyling must still show what the web wrote where it knows the syntax.
@MainActor
final class NoteFormatFixtureTests: XCTestCase {
    private struct Fixture: Decodable {
        let cases: [Case]
    }

    private struct Case: Decodable {
        let id: String
        let text: String
        let mac: [Operation]?
        let expected: String
        let styles: [String]
    }

    private struct Operation: Decodable {
        let format: String
        let start: Int
        let end: Int
    }

    private static func cases() throws -> [Case] {
        let file = AdapterBundleTests.repository.appendingPathComponent("tools/fixtures/note-format-cases.json")
        return try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: file)).cases
    }

    func testTheFixtureHasCasesForEveryMacFormat() throws {
        let used = Set(try Self.cases().flatMap { $0.mac ?? [] }.map(\.format))
        XCTAssertEqual(used, Set(NoteFormat.allCases.map(\.rawValue)))
    }

    func testNoteFormattingWritesTheFixtureMarkers() throws {
        var checked = 0
        for item in try Self.cases() {
            guard let operations = item.mac else { continue }
            var state = NoteTextState(text: item.text, start: 0, end: 0)
            for operation in operations {
                let format = try XCTUnwrap(NoteFormat(rawValue: operation.format), "\(item.id): \(operation.format)")
                state.start = operation.start
                state.end = operation.end
                state = NoteFormatting.apply(format, to: state)
            }
            XCTAssertEqual(state.text, item.expected, item.id)
            checked += 1
        }
        XCTAssertGreaterThanOrEqual(checked, 10)
    }

    func testNoteStylingShowsWhatTheWebWrote() throws {
        for item in try Self.cases() {
            let kinds = Set(NoteStyling.spans(in: item.expected).map { Self.name($0.kind) })
            for style in item.styles {
                XCTAssertTrue(kinds.contains(style), "\(item.id): \(style) not in \(kinds.sorted())")
            }
        }
    }

    private static func name(_ kind: NoteStyleSpan.Kind) -> String {
        switch kind {
        case let .heading(level): return "heading\(level)"
        case .bold: return "bold"
        case .italic: return "italic"
        case .inlineCode: return "inlineCode"
        case .codeBlock: return "codeBlock"
        case .link: return "link"
        case .markup: return "markup"
        }
    }
}
