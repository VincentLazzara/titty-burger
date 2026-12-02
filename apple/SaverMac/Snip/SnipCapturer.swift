import CoreGraphics
import Foundation
import ImageIO
@preconcurrency import ScreenCaptureKit
import UniformTypeIdentifiers

struct SnipCaptureRequest: Equatable, Sendable {
    var region: SnipRegion
    /// The overlay windows, left out of the image.
    var excludedWindowIDs: [CGWindowID]
}

/// A captured region as PNG bytes.
struct SnipImage: Equatable, Sendable {
    var png: Data
    var width: Int
    var height: Int
}

enum SnipCaptureError: Error, Equatable {
    /// Screen Recording is off for Saver.
    case permissionDenied
    case displayNotFound
    /// An overlay is not in the shareable content yet, so the filter cannot leave it out.
    case overlayNotListed
    /// The image does not have the size of the selection. Nothing is saved.
    case wrongSize(width: Int, height: Int)
    case encodingFailed
}

protocol SnipCapturer: Sendable {
    func capture(_ request: SnipCaptureRequest) async throws -> SnipImage
}

/// The macOS 14 path: `SCScreenshotManager.captureImage(contentFilter:configuration:)` with a
/// display filter and `sourceRect` (`captureImage(in:)` needs macOS 15.2).
struct ScreenCaptureKitCapturer: SnipCapturer {
    func capture(_ request: SnipCaptureRequest) async throws -> SnipImage {
        let content: SCShareableContent
        do {
            content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        } catch {
            throw Self.mapped(error)
        }
        guard let display = content.displays.first(where: { $0.displayID == request.region.displayID }) else {
            throw SnipCaptureError.displayNotFound
        }
        let excluded = content.windows.filter { request.excludedWindowIDs.contains($0.windowID) }
        guard excluded.count == Set(request.excludedWindowIDs).count else { throw SnipCaptureError.overlayNotListed }
        let filter = SCContentFilter(display: display, excludingWindows: excluded)
        let configuration = SCStreamConfiguration()
        configuration.sourceRect = request.region.sourceRect
        configuration.width = request.region.pixelWidth
        configuration.height = request.region.pixelHeight
        configuration.scalesToFit = false
        configuration.showsCursor = false
        configuration.captureResolution = .best
        let image: CGImage
        do {
            image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: configuration)
        } catch {
            throw Self.mapped(error)
        }
        return try Self.encode(image, expecting: request.region)
    }

    /// PNG bytes of `image`, after checking that it has the size of `region`.
    static func encode(_ image: CGImage, expecting region: SnipRegion) throws -> SnipImage {
        guard image.width == region.pixelWidth, image.height == region.pixelHeight else {
            throw SnipCaptureError.wrongSize(width: image.width, height: image.height)
        }
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil)
        else { throw SnipCaptureError.encodingFailed }
        CGImageDestinationAddImage(destination, image, nil)
        guard CGImageDestinationFinalize(destination) else { throw SnipCaptureError.encodingFailed }
        return SnipImage(png: data as Data, width: image.width, height: image.height)
    }

    private static func mapped(_ error: any Error) -> any Error {
        let ns = error as NSError
        if ns.domain == SCStreamErrorDomain, ns.code == SCStreamError.Code.userDeclined.rawValue {
            return SnipCaptureError.permissionDenied
        }
        return error
    }
}
