import Foundation
import Supabase

/// The Realtime subscription on the private topic `user:<uid>` (`02` §4). The server sends event
/// `changes` with payload `{seq}` once per RPC that changed rows. A device pulls when `seq` is
/// above its cursor and ignores the rest.
public final class ChangeFeed: Sendable {
    public static let event = "changes"

    public static func topic(for userID: EntityID) -> String { "user:\(userID.string)" }

    /// The `seq` of each broadcast, in arrival order.
    public let seqs: AsyncStream<Int64>
    private let channel: RealtimeChannelV2
    private let client: SupabaseClient
    private let continuation: AsyncStream<Int64>.Continuation
    private let subscription: Locked<RealtimeSubscription?>

    init(
        seqs: AsyncStream<Int64>, continuation: AsyncStream<Int64>.Continuation, channel: RealtimeChannelV2,
        client: SupabaseClient, subscription: RealtimeSubscription
    ) {
        self.seqs = seqs
        self.continuation = continuation
        self.channel = channel
        self.client = client
        self.subscription = Locked(subscription)
    }

    /// Leaves the channel and finishes `seqs`.
    public func cancel() async {
        subscription.withLock {
            $0?.cancel()
            $0 = nil
        }
        await client.removeChannel(channel)
        continuation.finish()
    }

    /// `seq` from a broadcast message `{event, payload: {seq}, type}`.
    static func seq(in message: JSONObject) -> Int64? {
        guard case let .object(payload)? = message["payload"], let value = payload["seq"] else { return nil }
        if let integer = value.intValue { return Int64(integer) }
        if let double = value.doubleValue, double == double.rounded() { return Int64(double) }
        return nil
    }
}

extension RemoteAccount {
    /// Joins `user:<uid>` as a private channel and waits until the server confirms it.
    public func subscribeToChanges() async throws -> ChangeFeed {
        _ = try await accessToken()
        let channel = client.channel(ChangeFeed.topic(for: userID)) { $0.isPrivate = true }
        let (seqs, continuation) = AsyncStream<Int64>.makeStream()
        let subscription = channel.onBroadcast(event: ChangeFeed.event) { message in
            if let seq = ChangeFeed.seq(in: message) { continuation.yield(seq) }
        }
        do {
            try await channel.subscribeWithError()
        } catch {
            subscription.cancel()
            await client.removeChannel(channel)
            throw error
        }
        return ChangeFeed(
            seqs: seqs, continuation: continuation, channel: channel, client: client, subscription: subscription)
    }
}
