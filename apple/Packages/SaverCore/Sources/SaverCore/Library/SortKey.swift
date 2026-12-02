import Foundation

/// Fractional index for `collections.sort_key`, compared bytewise (`02`). Keys made here use the
/// digits `0-9A-Za-z` (ascending in ASCII), never end in `0`, and are read as base-62 fractions,
/// so there is always a key between two others.
public enum SortKey {
    static let digits = Array("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz".utf8)

    /// A key that sorts after `lower` and before `upper`; nil means no bound on that side.
    /// A bound in another format (or bounds out of order) gets `lower` plus one digit: it sorts
    /// after `lower`, and before `upper` only when `upper` does not start with `lower`.
    public static func between(_ lower: String?, _ upper: String?) -> String {
        let a = lower.map { Array($0.utf8) } ?? []
        let b = upper.map { Array($0.utf8) }
        if valid(a, allowEmpty: true), b.map({ valid($0, allowEmpty: false) }) ?? true,
            b.map({ a.lexicographicallyPrecedes($0) }) ?? true
        {
            return String(decoding: midpoint(a, b), as: UTF8.self)
        }
        return String(decoding: a + [digits[digits.count / 2]], as: UTF8.self)
    }

    /// `count` ascending keys after `lower`.
    public static func sequence(after lower: String?, count: Int) -> [String] {
        var keys: [String] = []
        var previous = lower
        for _ in 0..<count {
            let key = between(previous, nil)
            keys.append(key)
            previous = key
        }
        return keys
    }

    /// `count` ascending keys spread evenly over the whole range, at most a few digits each: for
    /// renumbering a list whose keys grew long.
    public static func spread(count: Int) -> [String] {
        guard count > 0 else { return [] }
        let base = digits.count
        // Room for about 62 keys between two neighbors before a key grows past `width`.
        var width = 1
        var span = base
        while span < (count + 1) * base {
            width += 1
            span *= base
        }
        return (1...count).map { index in
            var value = index * span / (count + 1)
            var key = [UInt8](repeating: digits[0], count: width)
            for position in stride(from: width - 1, through: 0, by: -1) {
                key[position] = digits[value % base]
                value /= base
            }
            while key.last == digits[0] { key.removeLast() }
            return String(decoding: key, as: UTF8.self)
        }
    }

    private static func valid(_ key: [UInt8], allowEmpty: Bool) -> Bool {
        if key.isEmpty { return allowEmpty }
        return key.allSatisfy(digits.contains) && key.last != digits[0]
    }

    /// Greenspan's midpoint over `digits`: `a` may be empty (zero), `b` nil means one.
    private static func midpoint(_ a: [UInt8], _ b: [UInt8]?) -> [UInt8] {
        let zero = digits[0]
        if let b {
            var n = 0
            while n < b.count, (n < a.count ? a[n] : zero) == b[n] { n += 1 }
            if n > 0 {
                return Array(b[..<n]) + midpoint(Array(a.dropFirst(min(n, a.count))), Array(b[n...]))
            }
        }
        let digitA = a.first.flatMap(digits.firstIndex(of:)) ?? 0
        let digitB = b.flatMap { $0.first.flatMap(digits.firstIndex(of:)) } ?? digits.count
        if digitB - digitA > 1 {
            return [digits[(digitA + digitB + 1) / 2]]
        }
        if let b, b.count > 1 {
            return [b[0]]
        }
        return [digits[digitA]] + midpoint(Array(a.dropFirst()), nil)
    }
}
