import Foundation
import UniformTypeIdentifiers

/// File and folder names of an export: safe on APFS, HFS+, FAT and in a zip, and unique in their
/// folder without regard to case or Unicode normalization (APFS default volumes ignore both).
enum ExportNames {
    static let maxFileName = 100
    static let maxSlug = 60

    /// `<yyyy-MM-dd>-<slug>` from the item's creation day in `calendar`.
    static func itemFolder(createdAt: Date, title: String, fallback: String, calendar: Calendar) -> String {
        let day = calendar.dateComponents([.year, .month, .day], from: createdAt)
        let date = String(format: "%04d-%02d-%02d", day.year ?? 0, day.month ?? 0, day.day ?? 0)
        let slug = slug(title)
        return "\(date)-\(slug.isEmpty ? Self.slug(fallback) : slug)"
    }

    /// Lower-case letters and digits (accents removed, other scripts kept) joined by `-`.
    static func slug(_ text: String) -> String {
        let folded = text.folding(
            options: [.diacriticInsensitive, .caseInsensitive, .widthInsensitive], locale: Locale(identifier: "en_US_POSIX")
        ).lowercased()
        var result = String.UnicodeScalarView()
        var gap = false
        for scalar in folded.unicodeScalars {
            guard CharacterSet.alphanumerics.contains(scalar), !CharacterSet.nonBaseCharacters.contains(scalar) else {
                gap = true
                continue
            }
            if gap, !result.isEmpty { result.append("-") }
            result.append(scalar)
            gap = false
        }
        var slug = String(String(result).prefix(maxSlug))
        while slug.hasSuffix("-") { slug.removeLast() }
        return slug
    }

    /// No path separators, colons, control characters, leading dots or trailing dots and spaces;
    /// at most `maxFileName` characters with the extension kept. Empty when nothing is left.
    static func sanitized(_ name: String) -> String {
        var text = String(
            name.unicodeScalars.map { scalar -> Character in
                if "/\\:".unicodeScalars.contains(scalar) { return "-" }
                if CharacterSet.controlCharacters.contains(scalar) || CharacterSet.newlines.contains(scalar) {
                    return " "
                }
                return Character(scalar)
            })
        text = text.trimmingCharacters(in: .whitespaces)
        while text.hasPrefix(".") { text.removeFirst() }
        while text.hasSuffix(".") || text.hasSuffix(" ") { text.removeLast() }
        guard text.count > maxFileName else { return text }
        let ext = (text as NSString).pathExtension
        let base = (text as NSString).deletingPathExtension
        let keep = ext.isEmpty || ext.count > 10 ? maxFileName : maxFileName - ext.count - 1
        let cut = String(base.prefix(keep)).trimmingCharacters(in: .whitespaces)
        return ext.isEmpty || ext.count > 10 ? cut : "\(cut).\(ext)"
    }

    /// `name`, or `name-2`, `name-3` ... (before the extension) when the folder already has it.
    static func unique(_ name: String, in used: inout Set<String>) -> String {
        let ext = (name as NSString).pathExtension
        let base = ext.isEmpty ? name : (name as NSString).deletingPathExtension
        var candidate = name
        var number = 2
        while used.contains(key(candidate)) {
            candidate = ext.isEmpty ? "\(base)-\(number)" : "\(base)-\(number).\(ext)"
            number += 1
        }
        used.insert(key(candidate))
        return candidate
    }

    static func key(_ name: String) -> String {
        name.precomposedStringWithCanonicalMapping.lowercased()
    }

    /// The usual extension of a MIME type; nil when the type is unknown.
    static func fileExtension(mime: String) -> String? {
        guard let type = UTType(mimeType: mime) else { return nil }
        // `jpeg` is the preferred form, `jpg` the one people and most apps expect.
        return type.conforms(to: .jpeg) ? "jpg" : type.preferredFilenameExtension
    }

    /// An imported file keeps its own name when the title ends with an extension that fits its
    /// type; other files take `role` as their name, with the type's extension.
    static func sourceFile(role: String, title: String?, mime: String, keepTitle: Bool) -> String {
        if keepTitle, let title {
            let name = sanitized(title)
            let ext = (name as NSString).pathExtension
            if !ext.isEmpty, let named = UTType(filenameExtension: ext), let type = UTType(mimeType: mime),
                named.conforms(to: type)
            {
                return name
            }
        }
        guard let ext = fileExtension(mime: mime) else { return role }
        return "\(role).\(ext)"
    }
}
