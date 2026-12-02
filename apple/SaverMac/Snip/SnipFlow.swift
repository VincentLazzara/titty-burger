import CoreGraphics
import Foundation
import SaverCore

/// Screen Recording for the snip: explain before the system asks, then report a no.
@MainActor
struct ScreenRecordingAccess {
    enum Step: Equatable {
        case granted
        /// Never asked on this Mac.
        case explain
        case denied
    }

    static let askedKey = "saver.snip.screenRecordingAsked"

    var isGranted: @MainActor () -> Bool
    /// Shows the system prompt the first time; true when access is on.
    var request: @MainActor () -> Bool
    var defaults: UserDefaults

    static let live = ScreenRecordingAccess(
        isGranted: { CGPreflightScreenCaptureAccess() }, request: { CGRequestScreenCaptureAccess() },
        defaults: .standard)

    func step() -> Step {
        if isGranted() { return .granted }
        return defaults.bool(forKey: Self.askedKey) ? .denied : .explain
    }

    /// After the user chose Continue in the explanation.
    func ask() -> Bool {
        defaults.set(true, forKey: Self.askedKey)
        return request()
    }

    /// macOS 15 asks again from time to time whether an app may still record the screen.
    static var asksPeriodically: Bool {
        ProcessInfo.processInfo.isOperatingSystemAtLeast(OperatingSystemVersion(majorVersion: 15, minorVersion: 0, patchVersion: 0))
    }
}

/// Selection to draft, without windows: capture the region, check the size, persist the draft.
enum SnipFlow {
    /// Captures `region` without the overlays. When an overlay is not in the shareable content
    /// yet, `hideOverlays` takes them off the screen and the capture runs again without a filter.
    static func capture(
        _ region: SnipRegion, overlays: [CGWindowID], capturer: any SnipCapturer,
        hideOverlays: @MainActor () async -> Void
    ) async throws -> SnipImage {
        var image: SnipImage
        do {
            image = try await capturer.capture(SnipCaptureRequest(region: region, excludedWindowIDs: overlays))
        } catch SnipCaptureError.overlayNotListed {
            await hideOverlays()
            image = try await capturer.capture(SnipCaptureRequest(region: region, excludedWindowIDs: []))
        }
        // Never keep an image that is not exactly the selection.
        guard image.width == region.pixelWidth, image.height == region.pixelHeight else {
            throw SnipCaptureError.wrongSize(width: image.width, height: image.height)
        }
        return image
    }

    /// Capture, then the draft. Nothing is written when the capture fails.
    static func makeDraft(
        _ region: SnipRegion, overlays: [CGWindowID], source: SnipSource, capturer: any SnipCapturer,
        drafts: SnipDrafts, hideOverlays: @MainActor () async -> Void = {}
    ) async throws -> SnipDraft {
        let image = try await capture(region, overlays: overlays, capturer: capturer, hideOverlays: hideOverlays)
        let draft = try await drafts.create(image, source: source)
        SaverLog.log(
            .info, .capture, "snip_captured",
            ["width": .int(region.pixelWidth), "height": .int(region.pixelHeight)])
        return draft
    }
}
