// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "ParakeetTranscriber",
    platforms: [
        .macOS(.v14)
    ],
    dependencies: [
        // Pinned to the exact release this app was written against.
        .package(url: "https://github.com/FluidInference/FluidAudio.git", exact: "0.18.5")
    ],
    targets: [
        .executableTarget(
            name: "ParakeetTranscriber",
            dependencies: [
                .product(name: "FluidAudio", package: "FluidAudio")
            ],
            path: "Sources/ParakeetTranscriber"
        )
    ]
)
