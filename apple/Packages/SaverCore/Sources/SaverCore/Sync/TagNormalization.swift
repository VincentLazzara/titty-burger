import Foundation

/// `item_tags.tag_norm` from a display tag (`tools/fixtures/tag-norm-cases.json`). The server
/// computes the same value on insert and replaces the client's.
public enum TagNormalization {
    /// The Unicode White_Space property, as the fixture lists it (not `\s`).
    static let whitespace: Set<Unicode.Scalar> = {
        var values: [UInt32] = Array(0x09...0x0D) + [0x20, 0x85, 0xA0, 0x1680]
        values += Array(0x2000...0x200A) + [0x2028, 0x2029, 0x202F, 0x205F, 0x3000]
        return Set(values.compactMap(Unicode.Scalar.init))
    }()

    /// An empty result is not a valid tag; the server answers `invalid`.
    public static func normalize(_ tag: String) -> String {
        let folded = tag.precomposedStringWithCompatibilityMapping
            .replacingOccurrences(of: "\u{03A3}", with: "\u{03C3}")
            .lowercased()
        var scalars = String.UnicodeScalarView()
        var pendingSpace = false
        for scalar in folded.unicodeScalars {
            if whitespace.contains(scalar) {
                pendingSpace = true
                continue
            }
            if pendingSpace && !scalars.isEmpty { scalars.append(" ") }
            pendingSpace = false
            scalars.append(scalar)
        }
        return String(scalars)
    }
}
