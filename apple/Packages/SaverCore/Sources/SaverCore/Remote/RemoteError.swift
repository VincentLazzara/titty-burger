import Foundation

/// `sessionExpired`: the server rejected the refresh token (state `expired`); sign in again.
/// `accessTokenUnavailable`: the share extension's stored token expired; the app refreshes it.
public enum RemoteError: Error, Equatable, Sendable {
    case sessionExpired
    case signedOut
    case accessTokenUnavailable
    case accessTokenRejected
    case upgradeRequired(minimumProtocolVersion: Int?)
    case accountDeleted
    case malformedRequest(String)
    case notAuthorized(String)
    case server(code: String?, message: String)
    case unexpectedResponse(String)
    case unsupportedInShareExtension
}
