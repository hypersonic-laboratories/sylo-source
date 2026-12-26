// swift-tools-version:5.9
// The notification extension's logic that runs without a phone, tested on a Mac with `swift test` (notice-extension/Tests): what a push opens
// to and when it shows the fixed words (notice-extension/NoticeContent.swift, and a chat's alert's in notice-extension/ChatAlert.swift), and that every keychain query of the shared group names it and
// nothing else (ios/NoticeKeychain.swift). And how the key module writes the app's own blobs (ios/BlobKeychain.swift). Not part of any build: the app compiles these files through its pod and the extension's target.
import PackageDescription

let package = Package(
  name: "SyloNoticeExtension",
  platforms: [.macOS(.v13)],
  targets: [
    .target(name: "NoticeCore", path: ".", sources: ["ios/BlobKeychain.swift", "ios/NoticeKeychain.swift", "notice-extension/NoticeContent.swift", "notice-extension/ChatAlert.swift"]),
    .testTarget(name: "NoticeCoreTests", dependencies: ["NoticeCore"], path: "notice-extension/Tests/NoticeCoreTests"),
  ]
)
