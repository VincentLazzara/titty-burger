// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "S3Core",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [.library(name: "S3Core", targets: ["S3Core"])],
    dependencies: [.package(url: "https://github.com/groue/GRDB.swift.git", exact: "7.11.1")],
    targets: [
        .target(name: "S3Core", dependencies: [.product(name: "GRDB", package: "GRDB.swift")]),
        .testTarget(name: "S3CoreTests", dependencies: ["S3Core"]),
    ],
    swiftLanguageModes: [.v5]
)
