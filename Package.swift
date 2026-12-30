// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "Qled",
    platforms: [
        .macOS(.v13)
    ],
    products: [
        .executable(name: "Qled", targets: ["Qled"])
    ],
    targets: [
        .executableTarget(
            name: "Qled",
            path: "Sources/Qled",
            sources: [
                "main.swift",
                "AppDelegate.swift",
                "QledPanel.swift",
                "EditorWebViewController.swift"
            ],
            linkerSettings: [
                .linkedFramework("AppKit"),
                .linkedFramework("WebKit"),
                .linkedFramework("QuartzCore")
            ]
        )
    ]
)
