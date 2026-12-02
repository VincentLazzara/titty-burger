import CryptoKit
import Foundation

/// When tag rules apply (`02` tag_rules): domain and type rules when an item is created,
/// collection rules when an item is added to that collection.
public enum TagRuleEvent: Hashable, Sendable {
    case itemCreated
    case addedToCollection(EntityID)
}

/// One `item_tags` row that a rule adds.
public struct RuleTagRow: Hashable, Sendable {
    public var id: EntityID
    public var itemID: EntityID
    public var tag: String
    public var tagNorm: String
    public var ruleID: EntityID
}

/// The tag-rule matcher that SQL (`app_private.apply_tag_rules`), TypeScript (`sync/tags.ts`) and
/// Swift share. Cases: `tools/fixtures/tag-rule-cases.json`, `url-normalization.json` and
/// `uuid-namespaces.json`.
public enum TagRules {
    /// `NS_RULE_TAG` in `uuid-namespaces.json`.
    public static let namespace = UUID(uuidString: "7cd054a6-3829-4d0e-a155-3b375c11692a")!

    /// The id of the row that `ruleID` adds to `itemID`: the client and the server make the same one.
    public static func rowID(itemID: EntityID, ruleID: EntityID) -> EntityID {
        EntityID(uuidV5(namespace: namespace, name: "\(itemID.string):\(ruleID.string)"))
    }

    /// The rows an event adds. Reads only the item, the rules and the ids of the item's rule rows
    /// that exist, live or removed, so a removed rule tag never comes back.
    public static func rows(
        for event: TagRuleEvent, itemID: EntityID, type: ItemType, sourceDomain: String?, rules: [TagRule],
        existing: Set<EntityID>
    ) -> [RuleTagRow] {
        var rows: [RuleTagRow] = []
        for rule in rules.sorted(by: { $0.id < $1.id }) where rule.enabled && rule.deletedAt == nil {
            let norm = TagNormalization.normalize(rule.tag)
            guard !norm.isEmpty, matches(rule, event: event, type: type, sourceDomain: sourceDomain) else { continue }
            let id = rowID(itemID: itemID, ruleID: rule.id)
            guard !existing.contains(id) else { continue }
            rows.append(RuleTagRow(id: id, itemID: itemID, tag: rule.tag, tagNorm: norm, ruleID: rule.id))
        }
        return rows
    }

    static func matches(_ rule: TagRule, event: TagRuleEvent, type: ItemType, sourceDomain: String?) -> Bool {
        switch event {
        case .itemCreated:
            switch rule.matchKind {
            case .domain: return domainMatches(rule.matchValue, sourceDomain)
            case .type: return rule.matchValue == type.rawValue
            default: return false
            }
        case let .addedToCollection(collection):
            return rule.matchKind == .collection && EntityID(rule.matchValue) == collection
        }
    }

    /// `domain_match`: the item's host equals the rule's host or ends with "." and the rule's host.
    public static func domainMatches(_ matchValue: String, _ sourceDomain: String?) -> Bool {
        guard let host = normalizeHost(matchValue), let domain = sourceDomain.flatMap(normalizeHost) else {
            return false
        }
        return domain == host || domain.hasSuffix("." + host)
    }

    /// `host_steps`: a host, or a pasted URL, as domain rules compare it. Nil when nothing is left.
    public static func normalizeHost(_ value: String) -> String? {
        let outer: Set<Unicode.Scalar> = [" ", "\t", "\r", "\n"]
        let scalars = value.unicodeScalars.drop(while: outer.contains).reversed().drop(while: outer.contains).reversed()
        // ASCII lower case only, as in the other layers.
        var host = String(String.UnicodeScalarView(scalars.map { ("A"..."Z").contains($0) ? lower($0) : $0 }))
        if let scheme = host.range(of: #"^[a-z][a-z0-9+.\-]*://"#, options: .regularExpression) {
            host.removeSubrange(scheme)
        }
        if let cut = host.firstIndex(where: { "/?#".contains($0) }) { host = String(host[..<cut]) }
        if let at = host.lastIndex(of: "@") { host = String(host[host.index(after: at)...]) }
        if let port = host.range(of: #":[0-9]+$"#, options: .regularExpression) { host.removeSubrange(port) }
        while host.hasSuffix(".") { host.removeLast() }
        if host.hasPrefix("www.") { host.removeFirst(4) }
        return host.isEmpty ? nil : host
    }

    private static func lower(_ scalar: Unicode.Scalar) -> Unicode.Scalar {
        Unicode.Scalar(UInt8(scalar.value + 32))
    }

    /// The `match_value` to save for a domain the user typed: the normalized host in ASCII
    /// (punycode) form, because `host_steps` does not convert international names.
    public static func domainMatchValue(_ input: String) -> String? {
        guard let host = normalizeHost(input) else { return nil }
        guard host.unicodeScalars.contains(where: { !$0.isASCII }) else { return host }
        var components = URLComponents()
        components.scheme = "https"
        components.host = host
        guard let ascii = components.encodedHost, !ascii.contains("%") else { return nil }
        return normalizeHost(ascii)
    }

    /// UUIDv5 (RFC 9562 §5.5): SHA-1 of the namespace bytes and the UTF-8 name.
    public static func uuidV5(namespace: UUID, name: String) -> UUID {
        let ns = namespace.uuid
        var input = Data([
            ns.0, ns.1, ns.2, ns.3, ns.4, ns.5, ns.6, ns.7, ns.8, ns.9, ns.10, ns.11, ns.12, ns.13, ns.14, ns.15,
        ])
        input.append(Data(name.utf8))
        var bytes = Array(Insecure.SHA1.hash(data: input).prefix(16))
        bytes[6] = (bytes[6] & 0x0F) | 0x50
        bytes[8] = (bytes[8] & 0x3F) | 0x80
        return UUID(uuid: (
            bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7],
            bytes[8], bytes[9], bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15]
        ))
    }
}
