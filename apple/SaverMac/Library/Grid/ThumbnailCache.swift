import AppKit
import ImageIO

/// Decoded thumbnails for the grid. Decoding runs off the main thread (ImageIO, decoded at the
/// card's pixel size), so scrolling never waits for a file. The grid renders from thumbnails;
/// a card uses the original only when no thumbnail file is here.
@MainActor
final class ThumbnailCache {
    static let shared = ThumbnailCache()

    private let cache = NSCache<NSString, CGImage>()
    private var waiting: [NSString: [@MainActor (CGImage?) -> Void]] = [:]
    private let queue = DispatchQueue(label: "saver.thumbnails", qos: .userInitiated, attributes: .concurrent)

    init() {
        cache.countLimit = 1500
    }

    /// The decoded image if it is in memory; no disk access.
    func image(for url: URL, pixels: Int) -> CGImage? {
        cache.object(forKey: Self.key(url, pixels))
    }

    /// Decodes the image in the background and calls `completion` on the main actor.
    func load(_ url: URL, pixels: Int, completion: @escaping @MainActor (CGImage?) -> Void) {
        let key = Self.key(url, pixels)
        if let image = cache.object(forKey: key) {
            completion(image)
            return
        }
        if waiting[key] != nil {
            waiting[key]?.append(completion)
            return
        }
        waiting[key] = [completion]
        let name = key as String
        queue.async {
            let image = Self.decode(url, pixels: pixels)
            let box = ImageBox(image: image)
            Task { @MainActor in
                let key = name as NSString
                if let image = box.image { self.cache.setObject(image, forKey: key) }
                let callbacks = self.waiting.removeValue(forKey: key) ?? []
                for callback in callbacks { callback(box.image) }
            }
        }
    }

    /// Bucketed pixel sizes, so a small size change reuses the decoded image.
    static func pixels(for points: CGFloat, scale: CGFloat) -> Int {
        let needed = Int((points * scale).rounded(.up))
        return min(1024, max(128, (needed + 127) / 128 * 128))
    }

    nonisolated static func decode(_ url: URL, pixels: Int) -> CGImage? {
        guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: pixels,
        ]
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
    }

    private static func key(_ url: URL, _ pixels: Int) -> NSString {
        "\(url.path)#\(pixels)" as NSString
    }
}

/// CGImage is immutable; this box carries it across the decode queue.
private struct ImageBox: @unchecked Sendable {
    let image: CGImage?
}
