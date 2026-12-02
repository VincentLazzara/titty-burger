import CoreGraphics
import Foundation

/// Frames for the library grid (LIB-05): a masonry of cards that keeps each image's proportions,
/// or a list of rows. Pure, so the collection view layout, keyboard navigation and tests share it.
struct GridLayout: Equatable, Sendable {
    enum Mode: String, Codable, CaseIterable, Sendable {
        case grid, list
    }

    enum Direction: Sendable {
        case left, right, up, down
    }

    struct Metrics: Equatable, Sendable {
        /// The target column width; the thumbnail size slider sets it.
        var thumbnailSize: CGFloat = 200
        var spacing: CGFloat = 14
        var inset: CGFloat = 16
        /// Title and state line under the image.
        var captionHeight: CGFloat = 40
        var listRowHeight: CGFloat = 52
        /// Image boxes stay between `width / maxWide` and `width * maxTall` high. Inside these
        /// limits the box has the image's proportions; outside them the image fits inside the box,
        /// so its proportions still hold.
        var maxWide: CGFloat = 4
        var maxTall: CGFloat = 3

        static let thumbnailRange: ClosedRange<CGFloat> = 120...520
    }

    let mode: Mode
    let metrics: Metrics
    /// Card frames, one per item, in item order.
    let frames: [CGRect]
    /// The caption under each card's image box (WP-9.4: it depends on the item's type only).
    let captions: [CGFloat]
    /// The quick-note cell at the top of the first column (WP-9.7), when there is one.
    let leadingFrame: CGRect?
    /// Item indices per column, top to bottom (one column in list mode).
    let columns: [[Int]]
    let columnOf: [Int]
    let columnWidth: CGFloat
    let contentSize: CGSize

    /// `aspects`: width over height of each item's image, or of its card for items without one.
    /// `captions`: the caption height of each card (default `metrics.captionHeight`). `leading`: the
    /// height of a cell above the first column's cards (grid mode only).
    init(
        aspects: [Double], captions: [CGFloat]? = nil, leading: CGFloat? = nil, width: CGFloat, mode: Mode,
        metrics: Metrics = Metrics()
    ) {
        self.mode = mode
        self.metrics = metrics
        let captions = captions ?? Array(repeating: metrics.captionHeight, count: aspects.count)
        self.captions = captions
        let usable = max(1, width - metrics.inset * 2)
        switch mode {
        case .list:
            leadingFrame = nil
            frames = aspects.indices.map { index in
                CGRect(
                    x: metrics.inset, y: metrics.inset + CGFloat(index) * metrics.listRowHeight, width: usable,
                    height: metrics.listRowHeight)
            }
            columns = [Array(aspects.indices)]
            columnOf = Array(repeating: 0, count: aspects.count)
            columnWidth = usable
            contentSize = CGSize(
                width: width, height: metrics.inset * 2 + CGFloat(aspects.count) * metrics.listRowHeight)
        case .grid:
            let target = max(1, metrics.thumbnailSize)
            let count = max(1, Int((usable + metrics.spacing) / (target + metrics.spacing)))
            let column = (usable - metrics.spacing * CGFloat(count - 1)) / CGFloat(count)
            var heights = Array(repeating: metrics.inset, count: count)
            if let leading, leading > 0 {
                leadingFrame = CGRect(x: metrics.inset, y: metrics.inset, width: column, height: leading)
                heights[0] += leading + metrics.spacing
            } else {
                leadingFrame = nil
            }
            var columns = Array(repeating: [Int](), count: count)
            var frames: [CGRect] = []
            var columnOf: [Int] = []
            frames.reserveCapacity(aspects.count)
            columnOf.reserveCapacity(aspects.count)
            for (index, aspect) in aspects.enumerated() {
                // The shortest column; the leftmost on a tie.
                var target = 0
                for candidate in 1..<count where heights[candidate] < heights[target] { target = candidate }
                let caption = captions.indices.contains(index) ? captions[index] : metrics.captionHeight
                let height = Self.imageHeight(aspect: aspect, width: column, metrics: metrics) + caption
                frames.append(
                    CGRect(
                        x: metrics.inset + CGFloat(target) * (column + metrics.spacing), y: heights[target],
                        width: column, height: height))
                heights[target] += height + metrics.spacing
                columns[target].append(index)
                columnOf.append(target)
            }
            self.frames = frames
            self.columns = columns
            self.columnOf = columnOf
            columnWidth = column
            let tallest = heights.max() ?? metrics.inset
            let placed = !aspects.isEmpty || leadingFrame != nil
            contentSize = CGSize(width: width, height: tallest - (placed ? metrics.spacing : 0) + metrics.inset)
        }
    }

    /// The image box height for a column width: the image's proportions, within the limits.
    static func imageHeight(aspect: Double, width: CGFloat, metrics: Metrics) -> CGFloat {
        let natural = aspect > 0 ? width / CGFloat(aspect) : width
        return min(max(natural, width / metrics.maxWide), width * metrics.maxTall)
    }

    /// The image box of the card at `index`: the frame minus the caption (the whole row in list mode).
    func imageFrame(_ index: Int) -> CGRect {
        let frame = frames[index]
        guard mode == .grid else { return frame }
        return CGRect(x: frame.minX, y: frame.minY, width: frame.width, height: frame.height - captions[index])
    }

    /// Indices of the cards that intersect `rect`, by binary search per column.
    func indices(in rect: CGRect) -> [Int] {
        var result: [Int] = []
        for column in columns {
            var low = 0
            var high = column.count
            while low < high {
                let mid = (low + high) / 2
                if frames[column[mid]].maxY < rect.minY { low = mid + 1 } else { high = mid }
            }
            var position = low
            while position < column.count, frames[column[position]].minY <= rect.maxY {
                if frames[column[position]].intersects(rect) { result.append(column[position]) }
                position += 1
            }
        }
        return result.sorted()
    }

    /// The card next to `index` on screen. Up and down stay in the column. Left and right go to
    /// the neighbor column's card that overlaps this card's middle, else the nearest one there.
    func neighbor(of index: Int, _ direction: Direction) -> Int? {
        guard frames.indices.contains(index) else { return nil }
        let column = columnOf[index]
        let cards = columns[column]
        guard let position = cards.firstIndex(of: index) else { return nil }
        switch direction {
        case .up:
            return position > 0 ? cards[position - 1] : nil
        case .down:
            return position + 1 < cards.count ? cards[position + 1] : nil
        case .left, .right:
            let next = column + (direction == .left ? -1 : 1)
            guard columns.indices.contains(next), !columns[next].isEmpty else { return nil }
            let middle = frames[index].midY
            return columns[next].min { lhs, rhs in
                Self.distance(frames[lhs], middle) < Self.distance(frames[rhs], middle)
            }
        }
    }

    private static func distance(_ frame: CGRect, _ y: CGFloat) -> CGFloat {
        if frame.minY <= y && y <= frame.maxY { return 0 }
        return min(abs(frame.minY - y), abs(frame.maxY - y))
    }
}
