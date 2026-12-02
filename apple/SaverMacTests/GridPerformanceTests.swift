import AppKit
import Foundation
import GRDB
import SaverCore
import XCTest

@testable import SaverMac

/// WP-2.1 acceptance: with 10,000 seeded items the grid paints in under 500 ms and scrolls
/// within the frame budget. "First paint" is measured from the start of the store read to the
/// end of the first layout and draw of the window with its cells; thumbnails decode after that,
/// off the main thread, so the grid never waits for image files.
@MainActor
final class GridPerformanceTests: XCTestCase {
    static let itemCount = 10_000
    /// 120 Hz on ProMotion displays.
    static let frameBudget = 1.0 / 120

    func testFirstPaintWith10000Items() async throws {
        let seed = try LibrarySeed()
        defer { Task { await seed.close() } }
        try seed.seed(count: Self.itemCount)

        let start = Date()
        await seed.library.reload()
        let read = Date().timeIntervalSince(start)
        let host = GridHost(seed: seed)
        defer { host.close() }
        host.display()
        let paint = Date().timeIntervalSince(start)

        XCTAssertEqual(seed.library.contents.items.count, Self.itemCount)
        XCTAssertEqual(host.browser.visibleItems.count, Self.itemCount)
        let cards = host.visibleCards
        // WP-9.4: three or four columns of 300 pt cards at the default density.
        XCTAssertGreaterThanOrEqual(cards.count, 6, "cells are on screen after the first draw")
        XCTAssertLessThan(cards.count, 200, "only the visible cells are made")
        print("GridPerformance: read \(Self.ms(read)), first paint \(Self.ms(paint)), \(cards.count) cells")
        XCTAssertLessThan(paint, 0.5, "first paint with \(Self.itemCount) items")

        // The thumbnails arrive after the first paint.
        try await libraryEventually("decoded thumbnails") { host.visibleCards.contains { $0.image != nil } }
    }

    func testScrollingStaysWithinTheFrameBudget() async throws {
        let seed = try LibrarySeed()
        defer { Task { await seed.close() } }
        try seed.seed(count: Self.itemCount)
        await seed.library.reload()
        let host = GridHost(seed: seed)
        defer { host.close() }
        host.display()
        let collection = try XCTUnwrap(host.collection)
        let clip = try XCTUnwrap(collection.enclosingScrollView?.contentView)

        for mode in GridLayout.Mode.allCases {
            host.browser.mode = mode
            host.display()
            // One display cycle per step: 30 pt per frame is fast trackpad scrolling.
            var frames: [TimeInterval] = []
            var origin = clip.bounds.origin
            origin.y = 0
            for _ in 0..<600 {
                origin.y += 30
                let start = Date()
                clip.scroll(to: origin)
                collection.enclosingScrollView?.reflectScrolledClipView(clip)
                host.display()
                frames.append(Date().timeIntervalSince(start))
                // Decoded thumbnails land between frames, as they do in the app.
                await Task.yield()
            }
            frames.sort()
            let median = frames[frames.count / 2]
            let p95 = frames[frames.count * 95 / 100]
            print("GridPerformance \(mode): median \(Self.ms(median)), p95 \(Self.ms(p95)), max \(Self.ms(frames.last!))")
            XCTAssertLessThan(p95, Self.frameBudget, "\(mode): 95% of scroll frames within 8.3 ms of main-thread work")
            XCTAssertGreaterThan(clip.bounds.origin.y, 10_000, "\(mode): the view scrolled")
        }
    }

    /// WP-9.8 (REFRESH-06): each of the five density steps relays out and redraws 2,000 items
    /// within 100 ms, a step taken with the slider.
    func testDensityStepsWith2000Items() async throws {
        let seed = try LibrarySeed()
        defer { Task { await seed.close() } }
        try seed.seed(count: 2_000)
        await seed.library.reload()
        let host = GridHost(seed: seed)
        defer { host.close() }
        host.display()

        for width in CardDensity.widths + CardDensity.widths.reversed() {
            let start = Date()
            host.browser.thumbnailSize = width
            host.display()
            let step = Date().timeIntervalSince(start)
            print("GridPerformance density \(Int(width)) pt: \(Self.ms(step)), \(host.visibleCards.count) cells")
            XCTAssertEqual(host.browser.thumbnailSize, width)
            XCTAssertGreaterThan(host.visibleCards.count, 0, "\(Int(width)) pt: cards on screen")
            XCTAssertLessThan(step, 0.1, "\(Int(width)) pt: the step relays out within 100 ms")
        }
    }

    /// The batched status read (`SyncEngine.statuses`) that the grid uses gives what the
    /// one-item `status(of:)` gives, with pending, uploading-here, local and remote assets.
    func testBatchedStatusesMatchTheOneItemStatus() async throws {
        let seed = try LibrarySeed()
        defer { Task { await seed.close() } }
        let items = try seed.seed(count: 120)
        for item in items.prefix(15) {
            try await seed.engine.write(.items, id: item.id, fields: ["title": .string("Edited")])
        }
        // An image saved here: its bytes are local and wait to upload.
        let saved = EntityID()
        try await seed.engine.write(.items, id: saved, fields: ["type": .string("image"), "title": .string("Here")])
        try await seed.engine.attachAsset(
            itemID: saved, assetID: EntityID(), role: .original, acquisition: .pageLocal, mime: "image/png",
            data: TestImage.png(width: 40, height: 30))
        let batched = try await seed.engine.statuses()
        XCTAssertEqual(batched.count, items.count + 1)
        for (id, output) in batched {
            let single = try await seed.engine.status(of: id)
            XCTAssertEqual(output, single, "\(id)")
        }
        XCTAssertTrue(batched.values.contains { $0.sync == .savedHere })
        XCTAssertTrue(batched.values.contains { $0.content == .notDownloaded })
        XCTAssertTrue(batched.values.contains { $0.content == .completeHere })
    }

    private static func ms(_ seconds: TimeInterval) -> String {
        String(format: "%.1f ms", seconds * 1000)
    }
}
