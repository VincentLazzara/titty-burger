import Foundation
import GRDB

/// Local date storage: UTC text `yyyy-MM-dd HH:mm:ss.SSS` (GRDB's own format, so raw SQL that
/// binds a `Date` compares correctly), at millisecond precision. Unlike GRDB's default codec,
/// this one is exact: a date at millisecond precision reads back equal.
public enum StoreDate {
    public static func text(_ date: Date) -> String {
        let total = Int64((date.timeIntervalSince1970 * 1000).rounded())
        var seconds = time_t(total.floorDiv(1000))
        let millis = Int(total - Int64(seconds) * 1000)
        var parts = tm()
        gmtime_r(&seconds, &parts)
        return String(
            format: "%04d-%02d-%02d %02d:%02d:%02d.%03d", parts.tm_year + 1900, parts.tm_mon + 1, parts.tm_mday,
            parts.tm_hour, parts.tm_min, parts.tm_sec, millis)
    }

    /// Parses `yyyy-MM-dd HH:mm:ss.SSS`; other GRDB date formats fall back to GRDB's parser.
    public static func date(_ value: DatabaseValue) -> Date? {
        guard let text = String.fromDatabaseValue(value), text.utf8.count == 23 else {
            return Date.fromDatabaseValue(value)
        }
        let digits = Array(text.utf8)
        func number(_ start: Int, _ count: Int) -> Int32? {
            var result: Int32 = 0
            for byte in digits[start..<start + count] {
                guard byte >= 48, byte <= 57 else { return nil }
                result = result * 10 + Int32(byte - 48)
            }
            return result
        }
        guard let year = number(0, 4), let month = number(5, 2), let day = number(8, 2), let hour = number(11, 2),
            let minute = number(14, 2), let second = number(17, 2), let millis = number(20, 3)
        else { return Date.fromDatabaseValue(value) }
        var parts = tm()
        parts.tm_year = year - 1900
        parts.tm_mon = month - 1
        parts.tm_mday = day
        parts.tm_hour = hour
        parts.tm_min = minute
        parts.tm_sec = second
        let seconds = Int64(timegm(&parts))
        return Date(timeIntervalSince1970: Double(seconds * 1000 + Int64(millis)) / 1000)
    }
}

extension Date {
    /// This date at the store's millisecond precision.
    public var roundedToMilliseconds: Date {
        Date(timeIntervalSince1970: (timeIntervalSince1970 * 1000).rounded() / 1000)
    }

    /// Now, at the store's millisecond precision. Model initializers use it as their default.
    public static var storeNow: Date { Date().roundedToMilliseconds }
}

extension Int64 {
    fileprivate func floorDiv(_ divisor: Int64) -> Int64 {
        let quotient = self / divisor
        return (self % divisor != 0 && (self < 0) != (divisor < 0)) ? quotient - 1 : quotient
    }
}
