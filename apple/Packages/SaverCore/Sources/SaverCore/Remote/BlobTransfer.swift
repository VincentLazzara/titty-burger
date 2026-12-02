import Foundation
import Supabase

/// A signed upload URL for `{user_id}/{sha256}`. Storage keeps it valid for 2 hours.
public struct SignedUpload: Sendable, Equatable {
    public let bucket: StorageBucket
    public let path: String
    public let url: URL
}

public enum UploadTarget: Sendable, Equatable {
    case signed(SignedUpload)
    /// The object exists. The path is the content hash, so there is nothing to upload.
    case alreadyExists
}

/// The result of a PUT to a signed upload URL (`02` §8). Success alone never marks an asset
/// uploaded: `asset_mark_uploaded` checks the object first.
public enum UploadOutcome: Sendable, Equatable {
    case uploaded
    /// The object exists. The path is the content hash, so this is a success.
    case alreadyExists
    /// The URL expired or its token is not valid: get a fresh URL and retry.
    case urlExpired
    case failed(statusCode: Int, message: String?)

    public var isSuccess: Bool { self == .uploaded || self == .alreadyExists }

    /// Storage returns some errors as HTTP 400 with the real status in the body.
    public static func classify(statusCode: Int, body: Data?) -> UploadOutcome {
        if (200..<300).contains(statusCode) { return .uploaded }
        let error = body.flatMap { try? JSONDecoder().decode(StorageErrorBody.self, from: $0) }
        let code = error?.statusCode.flatMap { Int($0.value) } ?? statusCode
        let name = (error?.error ?? "").lowercased()
        let message = error?.message
        if code == 409 || name == "duplicate" { return .alreadyExists }
        if code == 403 || code == 401 || name.contains("jwt") || (message ?? "").lowercased().contains("jwt") {
            return .urlExpired
        }
        return .failed(statusCode: statusCode, message: message)
    }

    private struct StorageErrorBody: Decodable {
        var statusCode: StatusCode?
        var error: String?
        var message: String?
    }

    /// `statusCode` arrives as a string or a number.
    private struct StatusCode: Decodable {
        var value: String

        init(from decoder: any Decoder) throws {
            let container = try decoder.singleValueContainer()
            if let number = try? container.decode(Int.self) {
                value = String(number)
            } else {
                value = try container.decode(String.self)
            }
        }
    }
}

/// Storage for one account: objects at `{user_id}/{sha256}` in `originals` or `derived` (`03`).
public struct BlobTransfer: Sendable {
    let account: RemoteAccount

    public func objectPath(sha256: String) -> String { "\(account.userID.string)/\(sha256)" }

    /// Asks for a signed upload URL right before the transfer. Storage refuses a URL for an
    /// object that exists; that is `.alreadyExists`, a success.
    public func uploadTarget(bucket: StorageBucket, sha256: String) async throws -> UploadTarget {
        _ = try await account.accessToken()
        let path = objectPath(sha256: sha256)
        do {
            let signed = try await account.client.storage.from(bucket.rawValue).createSignedUploadURL(path: path)
            return .signed(SignedUpload(bucket: bucket, path: path, url: signed.signedURL))
        } catch let error as StorageError where error.statusCode == "409" || error.error == "Duplicate" {
            return .alreadyExists
        }
    }

    /// A raw PUT of the object's bytes, with no auth header (the URL carries the token). Send it
    /// with `URLSession.uploadTask(with:fromFile:)`, which a background session requires.
    public static func uploadRequest(for upload: SignedUpload, mime: String) -> URLRequest {
        var request = URLRequest(url: upload.url)
        request.httpMethod = "PUT"
        request.setValue(mime, forHTTPHeaderField: "Content-Type")
        request.setValue("false", forHTTPHeaderField: "x-upsert")
        return request
    }

    /// Uploads `fileURL` in the foreground. Background transfers build `uploadRequest` themselves.
    public func upload(
        fileURL: URL, to upload: SignedUpload, mime: String, session: URLSession = .shared
    ) async throws -> UploadOutcome {
        let request = Self.uploadRequest(for: upload, mime: mime)
        let (data, response) = try await session.upload(for: request, fromFile: fileURL)
        guard let http = response as? HTTPURLResponse else {
            throw RemoteError.unexpectedResponse("upload returned no HTTP response")
        }
        return UploadOutcome.classify(statusCode: http.statusCode, body: data)
    }

    /// A download URL valid for `expiresIn` seconds (`03`: 1 hour, cached until it expires).
    public func signedDownloadURL(bucket: StorageBucket, sha256: String, expiresIn: Int = 3600) async throws -> URL {
        _ = try await account.accessToken()
        return try await account.client.storage.from(bucket.rawValue)
            .createSignedURL(path: objectPath(sha256: sha256), expiresIn: expiresIn)
    }
}
