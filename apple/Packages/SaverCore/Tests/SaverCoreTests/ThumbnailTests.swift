import Foundation
import ImageIO
import XCTest

@testable import SaverCore

/// WP-0.8d: `Thumbnailer` against every case in `tools/fixtures/thumbnail-cases/cases.json`
/// (rules in its README; `vitest:thumbnail` runs the same cases in the extension).
final class ThumbnailTests: XCTestCase {
    func testFixtureCases() throws {
        let fixture = try Fixture.json("thumbnail-cases/cases.json")
        XCTAssertEqual(fixture["max_side"]?.intValue, Thumbnailer.maxSide)
        let cases = try XCTUnwrap(fixture["cases"]?.arrayValue)
        XCTAssertFalse(cases.isEmpty)
        for value in cases {
            let item = try XCTUnwrap(value.objectValue)
            let id = item["id"]?.stringValue ?? "?"
            let file = Fixture.directory.appendingPathComponent("thumbnail-cases/\(try XCTUnwrap(item["file"]?.stringValue))")
            let thumbnail = try Thumbnailer.make(from: Data(contentsOf: file))
            XCTAssertEqual(thumbnail.source.width, item["source_width"]?.intValue, id)
            XCTAssertEqual(thumbnail.source.height, item["source_height"]?.intValue, id)
            XCTAssertEqual(thumbnail.width, item["thumb_width"]?.intValue, id)
            XCTAssertEqual(thumbnail.height, item["thumb_height"]?.intValue, id)

            let alpha = item["alpha"]?.boolValue ?? false
            XCTAssertEqual(thumbnail.mime, alpha ? "image/png" : "image/jpeg", id)
            // The encoded file decodes to the same size and keeps alpha only when the case needs it.
            let written = try XCTUnwrap(
                CGImageSourceCreateWithData(thumbnail.data as CFData, nil).flatMap {
                    CGImageSourceCreateImageAtIndex($0, 0, nil)
                }, id)
            XCTAssertEqual(written.width, thumbnail.width, id)
            XCTAssertEqual(written.height, thumbnail.height, id)
            let keepsAlpha = ![.none, .noneSkipLast, .noneSkipFirst].contains(written.alphaInfo)
            XCTAssertEqual(keepsAlpha, alpha, id)
            XCTAssertEqual(thumbnail.bytes, thumbnail.data.count, id)
            XCTAssertEqual(thumbnail.sha256.count, 64, id)

            let tolerance = try XCTUnwrap(item["color_tolerance"]?.intValue)
            let expected = try XCTUnwrap(item["dominant_color"]?.stringValue.flatMap(Self.channels), id)
            let actual = try XCTUnwrap(thumbnail.dominantColor.flatMap(Self.channels), id)
            for (want, got) in zip(expected, actual) {
                XCTAssertLessThanOrEqual(
                    abs(want - got), tolerance, "\(id): \(thumbnail.dominantColor ?? "nil") vs \(item["dominant_color"]!)")
            }
        }
    }

    func testSizeRule() {
        XCTAssertEqual(Thumbnailer.size(width: 1024, height: 333), .init(width: 512, height: 167))
        XCTAssertEqual(Thumbnailer.size(width: 3000, height: 120), .init(width: 512, height: 20))
        XCTAssertEqual(Thumbnailer.size(width: 20_000, height: 10), .init(width: 512, height: 1))
        XCTAssertEqual(Thumbnailer.size(width: 300, height: 200), .init(width: 300, height: 200))
    }

    func testDominantColorRule() {
        // Two buckets with two pixels each: the lower key wins; the mean rounds half up.
        let pixels: [UInt8] = [
            0x21, 0x00, 0x00, 255, 0x22, 0x00, 0x00, 255,
            0x10, 0x00, 0x00, 200, 0x11, 0x00, 0x00, 128,
            0xff, 0xff, 0xff, 127,
        ]
        XCTAssertEqual(Thumbnailer.dominantColor(rgba: pixels), "#110000")
        XCTAssertNil(Thumbnailer.dominantColor(rgba: [1, 2, 3, 127, 4, 5, 6, 0]))
    }

    private static func channels(_ hex: String) -> [Int]? {
        guard hex.count == 7, hex.hasPrefix("#"), let value = Int(hex.dropFirst(), radix: 16) else { return nil }
        return [value >> 16 & 0xff, value >> 8 & 0xff, value & 0xff]
    }
}
