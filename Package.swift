// swift-tools-version: 5.10
import PackageDescription

let package = Package(
    name: "YAWFStream",
    platforms: [
        .macOS(.v14)
    ],
    products: [
        .executable(name: "YAWFStream", targets: ["YAWFStream"])
    ],
    dependencies: [
        .package(url: "https://github.com/groue/GRDB.swift", from: "7.0.0"),
    ],
    targets: [
        .binaryTarget(
            name: "VLCKit",
            path: "Vendor/VLCKit.xcframework"
        ),
        .executableTarget(
            name: "YAWFStream",
            dependencies: [
                .product(name: "GRDB", package: "GRDB.swift"),
                "VLCKit",
            ],
            path: "Sources/YAWFStream",
            resources: [
                .process("Resources")
            ],
            linkerSettings: [
                .unsafeFlags([
                    "-Xlinker", "-rpath",
                    "-Xlinker", "@loader_path/../../../../Vendor/VLCKit.xcframework/macos-arm64_x86_64"
                ])
            ]
        ),
        .testTarget(
            name: "YAWFStreamTests",
            dependencies: [
                "YAWFStream",
                "VLCKit",
                .product(name: "GRDB", package: "GRDB.swift"),
            ],
            path: "Tests/YAWFStreamTests",
            linkerSettings: [
                .unsafeFlags([
                    "-Xlinker", "-rpath",
                    "-Xlinker", "@loader_path/../../../../../../../Vendor/VLCKit.xcframework/macos-arm64_x86_64"
                ])
            ]
        ),
    ]
)
