import CoreImage
import CryptoKit
import Foundation
import ImageIO
import UniformTypeIdentifiers

/// Thumbnail and dominant color with ImageIO and Core Image. The rules are in
/// `tools/fixtures/thumbnail-cases/README.md`; `extension/src/blob/thumbnail.ts` follows the same.
public enum Thumbnailer {
    public static let maxSide = 512
    public static let quality = 0.85

    public struct Size: Equatable, Sendable {
        public var width: Int
        public var height: Int
    }

    public struct Thumbnail: Sendable {
        public let data: Data
        /// `image/jpeg`, or `image/png` when the thumbnail keeps alpha (ImageIO writes no WebP).
        public let mime: String
        public let width: Int
        public let height: Int
        public let sha256: String
        /// `#rrggbb` for `items.dominant_color`, or nil when no pixel is opaque enough.
        public let dominantColor: String?
        /// Display dimensions of the source (after EXIF orientation), for the original asset row.
        public let source: Size
        public var bytes: Int { data.count }
    }

    public enum Failure: Error, Equatable, Sendable {
        case undecodable
        case encodingFailed
    }

    /// Rule 2: longest side at most 512 px, no upscale, each side rounded half up and at least 1.
    public static func size(width: Int, height: Int, maxSide: Int = maxSide) -> Size {
        let scale = min(1, Double(maxSide) / Double(max(width, height)))
        func side(_ value: Int) -> Int { max(1, Int((Double(value) * scale + 0.5).rounded(.down))) }
        return Size(width: side(width), height: side(height))
    }

    /// Rule 4: the fullest 4-bit-per-channel bucket over pixels with alpha >= 128 (ties: lowest
    /// key), then the mean of each channel in it. `rgba` is not premultiplied.
    public static func dominantColor(rgba: [UInt8]) -> String? {
        var counts = [Int](repeating: 0, count: 4096)
        var sums = [Int](repeating: 0, count: 4096 * 3)
        var index = 0
        while index + 3 < rgba.count {
            defer { index += 4 }
            guard rgba[index + 3] >= 128 else { continue }
            let (r, g, b) = (Int(rgba[index]), Int(rgba[index + 1]), Int(rgba[index + 2]))
            let key = (r >> 4) << 8 | (g >> 4) << 4 | (b >> 4)
            counts[key] += 1
            sums[key * 3] += r
            sums[key * 3 + 1] += g
            sums[key * 3 + 2] += b
        }
        var best = -1
        for key in 0..<4096 where counts[key] > 0 && (best < 0 || counts[key] > counts[best]) { best = key }
        guard best >= 0 else { return nil }
        let channels = (0..<3).map { channel in
            Int((Double(sums[best * 3 + channel]) / Double(counts[best]) + 0.5).rounded(.down))
        }
        return "#" + channels.map { String(format: "%02x", $0) }.joined()
    }

    public static func make(from data: Data) throws -> Thumbnail {
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary)
        else { throw Failure.undecodable }
        return try make(source)
    }

    /// Reads the file through ImageIO, so a large original is never held in memory whole.
    public static func make(fileURL: URL) throws -> Thumbnail {
        guard let source = CGImageSourceCreateWithURL(fileURL as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary)
        else { throw Failure.undecodable }
        return try make(source)
    }

    // Core Image renders in gamma-encoded sRGB, as the browser canvas does. CIContext is thread-safe.
    nonisolated(unsafe) private static let context = CIContext(options: [
        .workingColorSpace: CGColorSpace(name: CGColorSpace.sRGB)!, .outputPremultiplied: false,
        .cacheIntermediates: false,
    ])
    private static let sRGB = CGColorSpace(name: CGColorSpace.sRGB)!

    private static func make(_ source: CGImageSource) throws -> Thumbnail {
        guard let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
            let pixelWidth = properties[kCGImagePropertyPixelWidth] as? Int,
            let pixelHeight = properties[kCGImagePropertyPixelHeight] as? Int, pixelWidth > 0, pixelHeight > 0
        else { throw Failure.undecodable }
        // Rule 1: orientations 5 to 8 swap width and height.
        let orientation = properties[kCGImagePropertyOrientation] as? Int ?? 1
        let display =
            (5...8).contains(orientation)
            ? Size(width: pixelHeight, height: pixelWidth) : Size(width: pixelWidth, height: pixelHeight)
        let target = size(width: display.width, height: display.height)

        // ImageIO applies the orientation and decodes at most twice the target size; Core Image
        // then scales to the exact rule-2 size, which ImageIO's own rounding does not guarantee.
        let longest = max(display.width, display.height)
        let decodeSide = longest <= 2 * maxSide ? longest : 2 * maxSide
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: decodeSide, kCGImageSourceShouldCacheImmediately: true,
        ]
        guard let decoded = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else {
            throw Failure.undecodable
        }
        var image = CIImage(cgImage: decoded)
        let rect = CGRect(x: 0, y: 0, width: target.width, height: target.height)
        if decoded.width != target.width || decoded.height != target.height {
            let scaleY = Double(target.height) / Double(decoded.height)
            let scaleX = Double(target.width) / Double(decoded.width)
            // Clamping first keeps the border opaque: Lanczos would blend in transparent pixels.
            image = image.clampedToExtent().applyingFilter(
                "CILanczosScaleTransform", parameters: [kCIInputScaleKey: scaleY, kCIInputAspectRatioKey: scaleX / scaleY])
        }
        var rgba = [UInt8](repeating: 0, count: target.width * target.height * 4)
        context.render(
            image.cropped(to: rect), toBitmap: &rgba, rowBytes: target.width * 4, bounds: rect, format: .RGBA8,
            colorSpace: sRGB)

        // Rule 3: JPEG when every pixel is opaque, else a format that keeps alpha.
        let alpha = stride(from: 3, to: rgba.count, by: 4).contains { rgba[$0] != 255 }
        let type = alpha ? UTType.png : UTType.jpeg
        let data = try encode(rgba, size: target, alpha: alpha, type: type)
        return Thumbnail(
            data: data, mime: type.preferredMIMEType ?? "image/jpeg", width: target.width, height: target.height,
            sha256: SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined(),
            dominantColor: dominantColor(rgba: rgba), source: display)
    }

    private static func encode(_ rgba: [UInt8], size: Size, alpha: Bool, type: UTType) throws -> Data {
        let info = alpha ? CGImageAlphaInfo.last : CGImageAlphaInfo.noneSkipLast
        guard let provider = CGDataProvider(data: Data(rgba) as CFData),
            let image = CGImage(
                width: size.width, height: size.height, bitsPerComponent: 8, bitsPerPixel: 32,
                bytesPerRow: size.width * 4, space: sRGB, bitmapInfo: CGBitmapInfo(rawValue: info.rawValue),
                provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent)
        else { throw Failure.encodingFailed }
        let output = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(output, type.identifier as CFString, 1, nil) else {
            throw Failure.encodingFailed
        }
        let properties: [CFString: Any] = type == .jpeg ? [kCGImageDestinationLossyCompressionQuality: quality] : [:]
        CGImageDestinationAddImage(destination, image, properties as CFDictionary)
        guard CGImageDestinationFinalize(destination) else { throw Failure.encodingFailed }
        return output as Data
    }
}
