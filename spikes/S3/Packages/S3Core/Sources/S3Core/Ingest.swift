import AVFoundation
import CryptoKit
import Foundation
import ImageIO
import UniformTypeIdentifiers

public struct IngestResult: Codable, Sendable {
    public let itemID: String
    public let assetID: String
    public let kind: String
    public let bytes: Int64
    public let sha256: String
    public let width: Int?
    public let height: Int?
    public let copyMs: Double
    public let thumbMs: Double
    public let commitMs: Double
}

public enum IngestError: Error { case cannotOpen, cannotWrite, noThumbnail }

/// What the share extension does between `loadFileRepresentation` and "Saved":
/// stream-copy the file into the App Group while hashing it, make a 512 px thumbnail with ImageIO
/// (the full image is never decoded), and commit item, asset and outbox rows in one transaction.
public enum Ingest {
    static let chunk = 1 << 20

    public static func run(
        source: URL,
        typeIdentifier: String,
        title: String,
        store: SpikeStore,
        probe: MemoryProbe
    ) throws -> IngestResult {
        let type = UTType(typeIdentifier)
        let kind = type?.conforms(to: .image) == true ? "image" : (type?.conforms(to: .movie) == true ? "video" : "file")
        let assetID = UUID().uuidString
        let ext = type?.preferredFilenameExtension ?? source.pathExtension
        let dest = store.directory.appendingPathComponent("blobs/\(assetID).\(ext)")

        probe.mark("ingest-start")
        let t0 = DispatchTime.now()
        let (bytes, sha) = try streamCopy(from: source, to: dest)
        let copyMs = ms(since: t0)
        probe.mark("copied")

        let t1 = DispatchTime.now()
        var width: Int?
        var height: Int?
        var thumbPath: String?
        if kind == "image" {
            (width, height) = imageSize(dest)
            let thumb = store.directory.appendingPathComponent("thumbs/\(assetID).jpg")
            try imageThumbnail(of: dest, to: thumb)
            thumbPath = thumb.path
        } else if kind == "video" {
            let thumb = store.directory.appendingPathComponent("thumbs/\(assetID).jpg")
            thumbPath = (try? videoThumbnail(of: dest, to: thumb)) != nil ? thumb.path : nil
        }
        let thumbMs = ms(since: t1)
        probe.mark("thumbnail")

        let t2 = DispatchTime.now()
        let item = ItemRow(id: UUID().uuidString, kind: kind, title: title, createdAt: Date().timeIntervalSince1970)
        let asset = AssetRow(
            id: assetID, itemID: item.id, path: dest.path, thumbPath: thumbPath,
            sha256: sha, bytes: bytes, width: width, height: height
        )
        try store.commit(item: item, asset: asset)
        let commitMs = ms(since: t2)
        probe.mark("committed")

        return IngestResult(
            itemID: item.id, assetID: assetID, kind: kind, bytes: bytes, sha256: sha,
            width: width, height: height, copyMs: copyMs, thumbMs: thumbMs, commitMs: commitMs
        )
    }

    static func ms(since start: DispatchTime) -> Double {
        Double(DispatchTime.now().uptimeNanoseconds - start.uptimeNanoseconds) / 1_000_000
    }

    static func streamCopy(from source: URL, to dest: URL) throws -> (Int64, String) {
        guard let input = InputStream(url: source) else { throw IngestError.cannotOpen }
        guard let output = OutputStream(url: dest, append: false) else { throw IngestError.cannotWrite }
        input.open()
        output.open()
        defer { input.close(); output.close() }
        var hasher = SHA256()
        var total: Int64 = 0
        var buffer = [UInt8](repeating: 0, count: chunk)
        while true {
            let n = input.read(&buffer, maxLength: chunk)
            if n < 0 { throw IngestError.cannotOpen }
            if n == 0 { break }
            hasher.update(data: Data(bytes: buffer, count: n))
            var written = 0
            while written < n {
                let w = buffer.withUnsafeBufferPointer { output.write($0.baseAddress! + written, maxLength: n - written) }
                if w <= 0 { throw IngestError.cannotWrite }
                written += w
            }
            total += Int64(n)
        }
        return (total, hasher.finalize().map { String(format: "%02x", $0) }.joined())
    }

    static func imageSize(_ url: URL) -> (Int?, Int?) {
        guard let src = CGImageSourceCreateWithURL(url as CFURL, nil),
              let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any] else { return (nil, nil) }
        return (props[kCGImagePropertyPixelWidth] as? Int, props[kCGImagePropertyPixelHeight] as? Int)
    }

    static func imageThumbnail(of url: URL, to dest: URL) throws {
        let options: [CFString: Any] = [kCGImageSourceShouldCache: false]
        guard let src = CGImageSourceCreateWithURL(url as CFURL, options as CFDictionary) else { throw IngestError.cannotOpen }
        let thumbOptions: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: 512,
        ]
        guard let thumb = CGImageSourceCreateThumbnailAtIndex(src, 0, thumbOptions as CFDictionary) else { throw IngestError.noThumbnail }
        guard let out = CGImageDestinationCreateWithURL(dest as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else { throw IngestError.cannotWrite }
        CGImageDestinationAddImage(out, thumb, [kCGImageDestinationLossyCompressionQuality: 0.8] as CFDictionary)
        guard CGImageDestinationFinalize(out) else { throw IngestError.cannotWrite }
    }

    static func videoThumbnail(of url: URL, to dest: URL) throws {
        let generator = AVAssetImageGenerator(asset: AVURLAsset(url: url))
        generator.appliesPreferredTrackTransform = true
        generator.maximumSize = CGSize(width: 512, height: 512)
        let image = try generator.copyCGImage(at: .zero, actualTime: nil)
        guard let out = CGImageDestinationCreateWithURL(dest as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else { throw IngestError.cannotWrite }
        CGImageDestinationAddImage(out, image, nil)
        guard CGImageDestinationFinalize(out) else { throw IngestError.cannotWrite }
    }
}
