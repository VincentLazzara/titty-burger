import Foundation
import ImageIO
import UniformTypeIdentifiers
import WebKit

/// The cover image of a listing: downloaded through the web view that read the page (its cookies
/// and user agent, the page as Referer), kept byte for byte, and checked with ImageIO (`06`).
@MainActor
enum ListingImage {
    static let maxBytes: Int64 = 40 << 20

    enum Failure: Error, Equatable {
        case http(Int)
        case tooLarge
        case notAnImage
        case failed
    }

    static func fetch(_ url: URL, referer: URL?, in webView: WKWebView, store: LocalStore) async throws -> ListingCover {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(
            "SaverListing-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        var request = URLRequest(url: url)
        if let referer { request.setValue(referer.absoluteString, forHTTPHeaderField: "Referer") }
        let file = try await WebDownload(directory: directory).run(request, in: webView)
        let size = (try? FileManager.default.attributesOfItem(atPath: file.path)[.size] as? Int64) ?? 0
        guard size <= maxBytes else { throw Failure.tooLarge }

        guard let thumbnail = try? Thumbnailer.make(fileURL: file),
            let source = CGImageSourceCreateWithURL(file as CFURL, nil), let type = CGImageSourceGetType(source)
        else { throw Failure.notAnImage }
        let mime = UTType(type as String)?.preferredMIMEType ?? "application/octet-stream"
        let original = try store.stage(copying: file)
        let small: StagedFile
        do {
            small = try store.stage(data: thumbnail.data)
        } catch {
            try? FileManager.default.removeItem(at: original.url)
            throw error
        }
        return ListingCover(
            original: original, mime: mime, sourceURL: url.absoluteString, width: thumbnail.source.width,
            height: thumbnail.source.height, thumbnail: small, thumbnailMime: thumbnail.mime,
            thumbnailWidth: thumbnail.width, thumbnailHeight: thumbnail.height, dominantColor: thumbnail.dominantColor)
    }
}

/// One `WKDownload` into `directory`.
@MainActor
private final class WebDownload: NSObject, WKDownloadDelegate {
    private let directory: URL
    private var continuation: CheckedContinuation<URL, Error>?
    private var destination: URL?
    private var failure: ListingImage.Failure?

    init(directory: URL) {
        self.directory = directory
    }

    func run(_ request: URLRequest, in webView: WKWebView) async throws -> URL {
        try await withCheckedThrowingContinuation { continuation in
            self.continuation = continuation
            webView.startDownload(using: request) { download in
                download.delegate = self
            }
        }
    }

    func download(
        _ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String
    ) async -> URL? {
        if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) {
            failure = .http(http.statusCode)
            return nil
        }
        if response.expectedContentLength > ListingImage.maxBytes {
            failure = .tooLarge
            return nil
        }
        let url = directory.appendingPathComponent("image", isDirectory: false)
        destination = url
        return url
    }

    func downloadDidFinish(_ download: WKDownload) {
        if let destination { finish(.success(destination)) } else { finish(.failure(ListingImage.Failure.failed)) }
    }

    func download(_ download: WKDownload, didFailWithError error: any Error, resumeData: Data?) {
        finish(.failure(failure ?? .failed))
    }

    private func finish(_ result: Result<URL, Error>) {
        continuation?.resume(with: result)
        continuation = nil
    }
}
