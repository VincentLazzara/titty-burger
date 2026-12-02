// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "SaverCore",
    platforms: [.macOS(.v14), .iOS(.v17)],
    products: [
        .library(name: "SaverCore", targets: ["SaverCore"]),
    ],
    dependencies: [
        .package(url: "https://github.com/groue/GRDB.swift.git", exact: "7.11.1"),
        .package(url: "https://github.com/supabase/supabase-swift.git", exact: "2.55.3"),
    ],
    targets: [
        .target(
            name: "SaverCore",
            dependencies: [
                .product(name: "GRDB", package: "GRDB.swift"),
                .product(name: "Supabase", package: "supabase-swift"),
            ]
        ),
        .testTarget(
            name: "SaverCoreTests",
            dependencies: ["SaverCore", .product(name: "Supabase", package: "supabase-swift")]
        ),
    ]
)
