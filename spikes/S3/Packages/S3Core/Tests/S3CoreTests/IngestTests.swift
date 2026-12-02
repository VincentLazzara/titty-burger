import CoreGraphics
import CryptoKit
import ImageIO
import UniformTypeIdentifiers
import XCTest
@testable import S3Core

final class IngestTests: XCTestCase {
    private var tmp: URL!

    override func setUpWithError() throws {
        tmp = FileManager.default.temporaryDirectory.appendingPathComponent("s3-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: tmp, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: tmp)
    }

    /// Writes a 40 MP JPEG (7728 x 5152) of noisy pixels, so the file is large and costly to decode like a camera file.
    private func makeJPEG(at url: URL, width: Int, height: Int) throws {
        autoreleasepool {
            let bytesPerRow = width * 4
            let buffer = UnsafeMutableRawPointer.allocate(byteCount: bytesPerRow * height, alignment: 16)
            defer { buffer.deallocate() }
            arc4random_buf(buffer, bytesPerRow * height)
            let words = buffer.bindMemory(to: UInt32.self, capacity: width * height)
            for i in 0..<(width * height) { words[i] &= 0xF0E0_F0E0 }
            let ctx = CGContext(data: buffer, width: width, height: height, bitsPerComponent: 8, bytesPerRow: bytesPerRow,
                                space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
            let image = ctx.makeImage()!
            let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.jpeg.identifier as CFString, 1, nil)!
            CGImageDestinationAddImage(dest, image, [kCGImageDestinationLossyCompressionQuality: 0.85] as CFDictionary)
            CGImageDestinationFinalize(dest)
        }
    }

    func testIngestOf40MegapixelJPEG() throws {
        let source = tmp.appendingPathComponent("photo.jpg")
        try makeJPEG(at: source, width: 7728, height: 5152)
        let sourceBytes = try Data(contentsOf: source, options: .mappedIfSafe)
        let expected = SHA256.hash(data: sourceBytes).map { String(format: "%02x", $0) }.joined()

        let store = try SpikeStore(groupURL: tmp.appendingPathComponent("group"), accountID: "test")
        let probe = MemoryProbe()
        probe.start()
        let result = try Ingest.run(source: source, typeIdentifier: "public.jpeg", title: "photo", store: store, probe: probe)
        let summary = probe.stop()

        XCTAssertEqual(result.sha256, expected)
        XCTAssertEqual(result.bytes, Int64(sourceBytes.count))
        XCTAssertEqual(result.width, 7728)
        XCTAssertEqual(result.height, 5152)
        let counts = try store.counts()
        XCTAssertEqual(counts.items, 1)
        XCTAssertEqual(counts.assets, 1)
        XCTAssertEqual(counts.outbox, 1)

        let asset = try XCTUnwrap(store.asset(id: result.assetID))
        XCTAssertEqual(try Data(contentsOf: URL(fileURLWithPath: asset.path), options: .mappedIfSafe).count, sourceBytes.count)
        let thumb = try XCTUnwrap(asset.thumbPath)
        let src = try XCTUnwrap(CGImageSourceCreateWithURL(URL(fileURLWithPath: thumb) as CFURL, nil))
        let props = try XCTUnwrap(CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any])
        let w = try XCTUnwrap(props[kCGImagePropertyPixelWidth] as? Int)
        let h = try XCTUnwrap(props[kCGImagePropertyPixelHeight] as? Int)
        XCTAssertLessThanOrEqual(max(w, h), 512)

        let growth = summary.peakFootprintMB - summary.startFootprintMB
        print("S3 ingest: bytes=\(result.bytes) copy=\(result.copyMs)ms thumb=\(result.thumbMs)ms commit=\(result.commitMs)ms peak-growth=\(growth)MB")
        // A full decode would add about 160 MB (40 M pixels x 4 bytes). Allow 60 MB.
        XCTAssertLessThan(growth, 60, "ingest must not decode the full image")
    }

    func testRowsRollBackTogether() throws {
        let store = try SpikeStore(groupURL: tmp.appendingPathComponent("group"), accountID: "test")
        let item = ItemRow(id: "i1", kind: "file", title: "t", createdAt: 0)
        let asset = AssetRow(id: "a1", itemID: "i1", path: "/x", thumbPath: nil, sha256: "00", bytes: 1, width: nil, height: nil)
        try store.commit(item: item, asset: asset)
        XCTAssertThrowsError(try store.commit(item: ItemRow(id: "i2", kind: "file", title: "t", createdAt: 0), asset: asset))
        let counts = try store.counts()
        XCTAssertEqual(counts.items, 1, "the second item must roll back with the failing asset insert")
    }
}
