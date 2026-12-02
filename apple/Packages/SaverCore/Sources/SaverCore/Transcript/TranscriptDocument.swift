import Foundation

/// The `transcript` asset (ADR-0008): UTF-8 JSON with segments in time order.
public struct TranscriptDocument: Equatable, Sendable {
    public struct Segment: Equatable, Sendable {
        public var start: Double
        public var end: Double
        public var text: String

        public init(start: Double, end: Double, text: String) {
            self.start = start
            self.end = end
            self.text = text
        }
    }

    public enum DecodeError: Error, Equatable, Sendable {
        case notATranscript
        case newerVersion(Int)
    }

    public static let supportedVersion = 1

    public var source: TranscriptSource?
    public var language: String?
    public var segments: [Segment]

    public init(source: TranscriptSource? = nil, language: String? = nil, segments: [Segment]) {
        self.source = source
        self.language = language
        self.segments = segments
    }

    /// Reads the file. Segments with no text or a bad time are skipped, so one bad entry does not hide the rest.
    public static func decode(_ data: Data) throws -> TranscriptDocument {
        struct Wire: Decodable {
            struct Row: Decodable {
                var start: Double?
                var end: Double?
                var text: String?
            }
            var version: Int
            var source: String?
            var language: String?
            var segments: [Row]
        }
        guard let wire = try? JSONDecoder().decode(Wire.self, from: data) else { throw DecodeError.notATranscript }
        guard wire.version <= supportedVersion else { throw DecodeError.newerVersion(wire.version) }
        var segments: [Segment] = []
        for row in wire.segments {
            guard let start = row.start, start >= 0, start.isFinite, let raw = row.text else { continue }
            let text = raw.split(whereSeparator: \.isWhitespace).joined(separator: " ")
            guard !text.isEmpty else { continue }
            segments.append(Segment(start: start, end: max(row.end ?? start, start), text: text))
        }
        segments.sort { $0.start < $1.start }
        return TranscriptDocument(
            source: wire.source.map(TranscriptSource.init(rawValue:)), language: wire.language, segments: segments)
    }
}

/// A run of segments read as one block of text, linked from its first timestamp (READ-03).
public struct TranscriptParagraph: Equatable, Identifiable, Sendable {
    public let id: Int
    public var start: Double
    public var end: Double
    public var text: String
}

public enum TranscriptParagraphs {
    /// A pause longer than this starts a new paragraph.
    public static let pause: Double = 2
    /// A paragraph that has run this long starts a new one at the next segment.
    public static let span: Double = 60

    public static func group(_ segments: [TranscriptDocument.Segment]) -> [TranscriptParagraph] {
        var paragraphs: [TranscriptParagraph] = []
        var current: (start: Double, end: Double, parts: [String])?
        func flush() {
            if let current {
                paragraphs.append(
                    TranscriptParagraph(
                        id: paragraphs.count, start: current.start, end: current.end,
                        text: current.parts.joined(separator: " ")))
            }
            current = nil
        }
        for segment in segments {
            if let open = current, segment.start - open.end > pause || segment.start - open.start >= span { flush() }
            if current == nil {
                current = (segment.start, segment.end, [segment.text])
            } else {
                current!.end = max(current!.end, segment.end)
                current!.parts.append(segment.text)
            }
        }
        flush()
        return paragraphs
    }
}

public enum TranscriptTime {
    /// `1:05` or `1:02:03`.
    public static func label(_ seconds: Double) -> String {
        let total = Int(max(0, seconds).rounded(.down))
        let (hours, minutes, rest) = (total / 3600, total / 60 % 60, total % 60)
        return hours > 0
            ? String(format: "%d:%02d:%02d", hours, minutes, rest) : String(format: "%d:%02d", minutes, rest)
    }
}

/// The link from a timestamp to that moment in the source video.
public enum TranscriptSourceLink {
    /// YouTube `&t=123s`, Vimeo `#t=123s`. Nil for other sites and for page types that take no time.
    public static func url(source: URL, seconds: Double) -> URL? {
        guard let host = source.host()?.lowercased(),
            var parts = URLComponents(url: source, resolvingAgainstBaseURL: false)
        else { return nil }
        let mark = "\(Int(max(0, seconds).rounded(.down)))s"
        if host == "youtu.be" {
            guard parts.path.count > 1 else { return nil }
        } else if host == "youtube.com" || host.hasSuffix(".youtube.com") {
            guard parts.path == "/watch" else { return nil }
        } else if host == "vimeo.com" || host.hasSuffix(".vimeo.com") {
            parts.fragment = "t=\(mark)"
            return parts.url
        } else {
            return nil
        }
        let dropped: Set<String> = ["t", "start", "time_continue"]
        parts.queryItems = (parts.queryItems ?? []).filter { !dropped.contains($0.name) } + [URLQueryItem(name: "t", value: mark)]
        return parts.url
    }
}
