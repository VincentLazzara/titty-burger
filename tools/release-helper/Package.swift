// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "saver-release-tool",
    platforms: [.macOS(.v14)],
    dependencies: [
        .package(path: "/Users/vlazzara/Desktop/misc/saver/apple/Packages/SaverCore"),
    ],
    targets: [
        .executableTarget(
            name: "saver-release-tool",
            dependencies: [.product(name: "SaverCore", package: "SaverCore")]
        ),
    ]
)
