import Foundation
import SaverCore

/// The texts of research reports (table `Research`, Simplified Technical English). WP-7.3.
enum ResearchText {
    static let research = String(localized: "Research", table: "Research")
    static let researchAgain = String(localized: "Research Again", table: "Research")
    static let deepResearch = String(localized: "Deep Research", table: "Research")
    static let quickCheck = String(localized: "Quick Check", table: "Research")
    static let researching = String(localized: "Researching…", table: "Research")
    static let searching = String(localized: "Searching the web…", table: "Research")
    static let writing = String(localized: "Writing the report…", table: "Research")
    static let opinion = String(
        localized: "A second opinion from the assistant, not a fact. Check what matters to you.", table: "Research")
    static let summary = String(localized: "Summary", table: "Research")
    static let scores = String(localized: "Scores", table: "Research")
    static let sources = String(localized: "Sources", table: "Research")
    static let value = String(localized: "Value to you", table: "Research")
    static let maxBid = String(localized: "Highest bid it suggests", table: "Research")
    static let kind = String(localized: "Kind", table: "Research")
    static let usedKind = String(localized: "Used or antique", table: "Research")
    static let newKind = String(localized: "New", table: "Research")
    static let essentialKind = String(localized: "Essential", table: "Research")
    static let budget = String(localized: "Budget", table: "Research")
    static let budgetHint = String(localized: "The most you will spend on this item.", table: "Research")
    static func cost(_ usd: String, model: String) -> String {
        String(localized: "Cost \(usd) · \(model)", table: "Research")
    }
    static func range(_ low: String, _ high: String) -> String {
        String(localized: "\(low) to \(high)", table: "Research")
    }

    static func label(_ label: String) -> String {
        switch label {
        case "good": String(localized: "Good", table: "Research")
        case "fair": String(localized: "Fair", table: "Research")
        case "pass": String(localized: "Pass", table: "Research")
        case "rare": String(localized: "Rare", table: "Research")
        case "buy": String(localized: "Buy", table: "Research")
        case "wait": String(localized: "Wait", table: "Research")
        case "elsewhere": String(localized: "Cheaper elsewhere", table: "Research")
        case "skip": String(localized: "Skip", table: "Research")
        case "worth_it": String(localized: "Worth it", table: "Research")
        case "generic_fine": String(localized: "Generic is fine", table: "Research")
        default: label
        }
    }

    static func score(_ key: String) -> String {
        switch key {
        case "fit_for_us": String(localized: "Fit for us", table: "Research")
        case "visual_weight": String(localized: "Visual weight", table: "Research")
        case "scarcity": String(localized: "Scarcity", table: "Research")
        case "condition_risk": String(localized: "Condition", table: "Research")
        case "price_vs_comps": String(localized: "Price against comparables", table: "Research")
        case "logistics": String(localized: "Pickup and transport", table: "Research")
        case "price_now": String(localized: "Price now", table: "Research")
        case "price_history": String(localized: "Price history", table: "Research")
        case "cheaper_elsewhere": String(localized: "Cheaper elsewhere", table: "Research")
        case "trend": String(localized: "Trend", table: "Research")
        case "reseller_risk": String(localized: "Seller", table: "Research")
        case "budget_fit": String(localized: "Use of the budget", table: "Research")
        case "effectiveness": String(localized: "Does it work", table: "Research")
        case "generic_substitute": String(localized: "Generic substitute", table: "Research")
        case "brand_premium": String(localized: "Brand premium", table: "Research")
        case "review_consensus": String(localized: "What reviewers say", table: "Research")
        default: key
        }
    }

    static func failed(_ reason: String) -> String {
        switch reason {
        case "budget_exhausted":
            String(localized: "The assistant's monthly budget is used up. Change it in Settings > Assistant.", table: "Research")
        case "not_finished": String(localized: "Research did not finish. Research again.", table: "Research")
        case "refused": String(localized: "The assistant declined this request.", table: "Research")
        default: String(localized: "Research failed. Try again.", table: "Research")
        }
    }
    static let failedShort = String(localized: "Failed", table: "Research")
    static let signIn = String(localized: "Sign in to use the assistant.", table: "Research")
}
