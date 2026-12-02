import Foundation

/// A point on Earth in degrees (WP-3.8, SHOP-02).
public struct Coordinate: Equatable, Hashable, Codable, Sendable {
    public var latitude: Double
    public var longitude: Double

    public init(latitude: Double, longitude: Double) {
        self.latitude = latitude
        self.longitude = longitude
    }

    /// Nil when one value is missing or the pair is not a place on Earth.
    public init?(latitude: Double?, longitude: Double?) {
        guard let latitude, let longitude, (-90...90).contains(latitude), (-180...180).contains(longitude)
        else { return nil }
        self.init(latitude: latitude, longitude: longitude)
    }

    /// Straight-line distance over the surface in meters (haversine, mean Earth radius).
    public func meters(to other: Coordinate) -> Double {
        let radius = 6_371_008.8
        let phi1 = latitude * .pi / 180
        let phi2 = other.latitude * .pi / 180
        let dPhi = (other.latitude - latitude) * .pi / 180
        let dLambda = (other.longitude - longitude) * .pi / 180
        let a = sin(dPhi / 2) * sin(dPhi / 2) + cos(phi1) * cos(phi2) * sin(dLambda / 2) * sin(dLambda / 2)
        return 2 * radius * asin(min(1, a.squareRoot()))
    }
}

/// The text of a pickup distance, "~12 mi" or "~19 km". It is a straight line, not a route.
public enum DistanceText {
    public static let metersPerMile = 1609.344

    /// Miles in the United States and the United Kingdom; kilometers elsewhere.
    public static func usesMiles(_ locale: Locale) -> Bool {
        let system = locale.measurementSystem
        return system == .us || system == .uk
    }

    /// Nil when the home or the pickup position is unknown.
    public static func text(home: Coordinate?, pickup: Coordinate?, locale: Locale = .current) -> String? {
        guard let home, let pickup else { return nil }
        return text(meters: home.meters(to: pickup), locale: locale)
    }

    public static func text(meters: Double, locale: Locale = .current) -> String {
        let miles = usesMiles(locale)
        let value = miles ? meters / metersPerMile : meters / 1000
        let unit = miles ? "mi" : "km"
        let rounded = value.rounded()
        if rounded < 1 { return "<1 \(unit)" }
        let format = IntegerFormatStyle<Int>.number.locale(locale).grouping(.automatic)
        return "~\(Int(rounded).formatted(format)) \(unit)"
    }
}
