import Foundation

/// The pickup start from a house's pickup line, such as "Thursday, October 15th from 1-6PM" (HiBid
/// `checkoutDateInfo`). Nil when the line does not name one date with a month and a day: the line
/// itself is always shown, the parsed time only sorts and warns.
public enum PickupText {
    private static let months = [
        "january", "february", "march", "april", "may", "june", "july", "august", "september", "october",
        "november", "december",
    ]

    /// `reference`: a time near the pickup (the auction end), for the year. `zone`: the house's zone.
    public static func start(_ text: String, reference: Date, zone: TimeZone) -> Date? {
        let lower = text.lowercased()
        let monthPattern = months.map { "\($0)|\($0.prefix(3))" }.joined(separator: "|")
        let datePattern = #"\b("# + monthPattern + #")\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b"#
        let dates = matches(datePattern, in: lower)
        guard dates.count == 1, let match = dates.first, match.count == 3,
            let monthIndex = months.firstIndex(where: { $0.hasPrefix(match[1].prefix(3)) }), let day = Int(match[2])
        else { return nil }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let referenceYear = calendar.component(.year, from: reference)
        // "from 1-6PM", "1:30 PM - 5", "9AM": the first time; its meridiem may come after the range.
        var hour = 9
        var minute = 0
        let timePattern = #"(\d{1,2})(?::(\d{2}))?\s*(am|pm)?(?:\s*(?:-|–|to)\s*\d{1,2}(?::\d{2})?\s*(am|pm))?"#
        if let time = matches(#"\b(?:from|at)\s+"# + timePattern, in: lower).first
            ?? matches(#"\b"# + timePattern + #"\b"#, in: lower).first(where: { !$0[3].isEmpty || !$0[4].isEmpty }),
            let h = Int(time[1]), h >= 1, h <= 12
        {
            let meridiem = time[3].isEmpty ? time[4] : time[3]
            hour = h % 12 + (meridiem == "pm" ? 12 : 0)
            minute = Int(time[2]) ?? 0
        }
        // The pickup follows the auction: a date before the reference by more than a month is next year.
        for year in [referenceYear, referenceYear + 1] {
            let parts = DateComponents(year: year, month: monthIndex + 1, day: day, hour: hour, minute: minute)
            guard let date = calendar.date(from: parts), calendar.component(.day, from: date) == day else {
                return nil
            }
            if date.timeIntervalSince(reference) > -31 * 86_400 { return date }
        }
        return nil
    }

    /// Capture groups of every match; an absent group is "".
    private static func matches(_ pattern: String, in text: String) -> [[String]] {
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return [] }
        let range = NSRange(text.startIndex..., in: text)
        return regex.matches(in: text, range: range).map { result in
            (0..<result.numberOfRanges).map { index in
                Range(result.range(at: index), in: text).map { String(text[$0]) } ?? ""
            }
        }
    }
}
