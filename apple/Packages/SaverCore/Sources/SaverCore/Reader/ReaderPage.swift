import CryptoKit
import Foundation

/// The page the reader loads with `loadHTMLString`: a readable column around a sanitized article
/// fragment. The content security policy allows images from `saver-asset:` and the page's own
/// style block (by hash), and nothing else: no scripts, no other loads, no forms, no base URL.
public enum ReaderPage {
    public enum Style: Sendable {
        /// Mac: a fixed body size.
        case mac
        /// iPhone: the body size follows Dynamic Type (`-apple-system-body`).
        case dynamicType
    }

    public static func html(article: ReaderArticle, title: String, style: Style) -> String {
        let css = stylesheet(style)
        var header = "<h1 class=\"reader-title\">\(escape(title))</h1>"
        if let byline = article.byline, !byline.isEmpty {
            header += "<p class=\"reader-byline\">\(escape(byline))</p>"
        }
        return """
            <!DOCTYPE html>
            <html>
            <head>
            <meta charset="utf-8">
            <meta http-equiv="Content-Security-Policy" content="\(contentSecurityPolicy(style: style))">
            <meta name="viewport" content="width=device-width, initial-scale=1">
            <meta name="referrer" content="no-referrer">
            <title>\(escape(title))</title>
            <style>\(css)</style>
            </head>
            <body>
            <main class="reader-column">
            <header>\(header)</header>
            <article class="reader-body">\(article.fragment)</article>
            </main>
            </body>
            </html>
            """
    }

    public static func contentSecurityPolicy(style: Style) -> String {
        let hash = Data(SHA256.hash(data: Data(stylesheet(style).utf8))).base64EncodedString()
        return
            "default-src 'none'; img-src \(ArticleSanitizer.assetScheme):; style-src 'sha256-\(hash)'; "
            + "script-src 'none'; base-uri 'none'; form-action 'none'"
    }

    static func stylesheet(_ style: Style) -> String {
        let font =
            switch style {
            case .mac: "font: 17px/1.6 -apple-system, system-ui, sans-serif;"
            case .dynamicType: "font: -apple-system-body; line-height: 1.6;"
            }
        return """
            :root{color-scheme:light dark;-webkit-text-size-adjust:100%}\
            body{margin:0;\(font)overflow-wrap:break-word}\
            .reader-column{max-width:38em;margin:0 auto;padding:28px 20px 64px}\
            .reader-title{font-size:1.8em;line-height:1.2;margin:0 0 .3em}\
            .reader-byline{color:GrayText;margin:0 0 1.5em}\
            img{max-width:100%;height:auto;display:block;margin:1em auto}\
            figure{margin:1.5em 0}figcaption{color:GrayText;font-size:.9em}\
            pre{white-space:pre-wrap;overflow-x:auto}\
            pre,code,kbd,samp{font-family:ui-monospace,monospace;font-size:.9em}\
            blockquote{margin:1em 0;padding-left:1em;border-left:3px solid GrayText}\
            table{border-collapse:collapse;display:block;overflow-x:auto}\
            td,th{border:1px solid GrayText;padding:.3em .5em}
            """
    }

    static func escape(_ text: String) -> String {
        ArticleSanitizer.escapeAttribute(text)
    }
}
