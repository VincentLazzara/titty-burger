import Foundation
import SaverCore

/// Texts of the tag field, the rule editor and the tag sheets (`Tags.xcstrings`, table `Tags`).
enum TagText {
    /// The badge of a rule tag: "Added by rule: Website is example.com". A rule that this Mac
    /// has not received yet gives "Added by rule".
    static func badge(_ rule: TagRule?, state: TagState) -> String {
        guard let rule else { return String(localized: "Added by rule", table: "Tags") }
        return String(localized: "Added by rule: \(condition(rule, state: state))", table: "Tags")
    }

    /// "Website is example.com", "Type is Image", "Collection is Apartment".
    static func condition(_ rule: TagRule, state: TagState) -> String {
        let value = value(rule, state: state)
        switch rule.matchKind {
        case .domain: return String(localized: "Website is \(value)", table: "Tags")
        case .type: return String(localized: "Type is \(value)", table: "Tags")
        case .collection: return String(localized: "Collection is \(value)", table: "Tags")
        default: return value
        }
    }

    /// A collection rule of a deleted collection never matches again, so its name says so.
    static func value(_ rule: TagRule, state: TagState) -> String {
        switch rule.matchKind {
        case .type: return typeName(ItemType(rawValue: rule.matchValue))
        case .collection:
            guard let id = EntityID(rule.matchValue), let name = state.collections[id] else {
                return String(localized: "a removed collection", table: "Tags")
            }
            return state.liveCollections.contains { $0.id == id }
                ? name : String(localized: "\(name) (deleted)", table: "Tags")
        default: return rule.matchValue
        }
    }

    static func kind(_ kind: TagRuleMatch) -> String {
        switch kind {
        case .domain: String(localized: "Website", table: "Tags")
        case .type: String(localized: "Type", table: "Tags")
        case .collection: String(localized: "Collection", table: "Tags")
        default: kind.rawValue
        }
    }

    /// The item types a type rule can name, in the order the sidebar lists them.
    static let types: [ItemType] = [
        .note, .bookmark, .link, .image, .snip, .text, .product, .auction, .article, .video, .file,
    ]

    static func typeName(_ type: ItemType) -> String { CardText.type(type) }

    static func error(_ error: any Error) -> String {
        switch error as? TagError {
        case .emptyTag: String(localized: "Enter a tag name.", table: "Tags")
        case .invalidMatch: String(localized: "Enter a website such as example.com, or choose a type or collection.", table: "Tags")
        case .noSuchRule: String(localized: "This rule was removed on another device.", table: "Tags")
        case nil: String(localized: "The change was not saved. Try again.", table: "Tags")
        }
    }
}
