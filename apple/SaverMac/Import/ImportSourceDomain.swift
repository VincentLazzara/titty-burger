import Foundation

/// `items.source_domain` by `source_domain_steps` in `tools/fixtures/url-normalization.json`.
/// `ImportTests` runs every `url_cases` entry of that file.
enum ImportSourceDomain {
    static func of(_ url: URL) -> String? { of(url.absoluteString) }

    static func of(_ text: String) -> String? {
        guard let components = URLComponents(string: text),
            let scheme = components.scheme?.lowercased(), scheme == "http" || scheme == "https",
            // `encodedHost` is the ASCII (punycode) form of an international name.
            var host = components.encodedHost?.lowercased()
        else { return nil }
        while host.hasSuffix(".") { host.removeLast() }
        if host.hasPrefix("www.") { host.removeFirst(4) }
        return host.isEmpty ? nil : host
    }
}
