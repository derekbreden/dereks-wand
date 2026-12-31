// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "ThinkCore",
    platforms: [
        .iOS(.v17),
        .macOS(.v14),
    ],
    products: [
        .library(
            name: "ThinkCore",
            targets: ["ThinkCore"]
        ),
    ],
    targets: [
        .target(
            name: "ThinkCore",
            swiftSettings: [
                .swiftLanguageMode(.v6),
            ]
        ),
        .testTarget(
            name: "ThinkCoreTests",
            dependencies: ["ThinkCore"],
            swiftSettings: [
                .swiftLanguageMode(.v6),
            ]
        ),
    ]
)
