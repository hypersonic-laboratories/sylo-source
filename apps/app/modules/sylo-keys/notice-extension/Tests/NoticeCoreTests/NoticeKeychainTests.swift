// The shared keychain group's queries (ios/NoticeKeychain.swift), which the app's key module and the extension both run: each names the
// shared group, so neither binary ever reads or writes the app's own group through them, the item is never synchronized, and the extension's
// key needs no check and lives after the first unlock on this phone alone. Whether the system then refuses the extension the app's own group
// is its entitlements' (plugins/with-sylo-notice-extension.js and its test); that needs a phone to see.
import Foundation
import Security
import XCTest

@testable import NoticeCore

private let group = "ABCDE12345.im.sylo.app.notice"

final class NoticeKeychainTests: XCTestCase {
  func testTheItemsQueryNamesTheSharedGroupAndIsNeverSynchronized() {
    let query = NoticeKeychain.itemQuery(group: group)
    XCTAssertEqual(query[kSecAttrAccessGroup as String] as? String, group)
    XCTAssertEqual(query[kSecAttrService as String] as? String, "im.sylo.notice")
    XCTAssertEqual(query[kSecAttrAccount as String] as? String, "keys")
    XCTAssertEqual(query[kSecAttrSynchronizable as String] as? Bool, false)
    XCTAssertEqual(query[kSecUseDataProtectionKeychain as String] as? Bool, true)
    // Never the key module's own service, under which the device's vault and blobs are kept.
    XCTAssertNotEqual(query[kSecAttrService as String] as? String, "im.sylo.keys")
  }

  func testTheItemIsKeptAfterTheFirstUnlockOnThisPhoneAloneAndTheChangeNamesNoGroupOfItsOwn() {
    let sealed = Data([1, 2, 3])
    let attributes = NoticeKeychain.itemAttributes(sealed: sealed)
    XCTAssertEqual(attributes[kSecValueData as String] as? Data, sealed)
    XCTAssertEqual(attributes[kSecAttrAccessible as String] as? String, kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String)
    // A change of the item keeps it where the query found it: the attributes move it to no other group, service or account.
    XCTAssertNil(attributes[kSecAttrAccessGroup as String])
    XCTAssertNil(attributes[kSecAttrService as String])
    XCTAssertNil(attributes[kSecAttrAccount as String])
  }

  func testTheKeysQueryAndAttributesNameTheSharedGroupAndTheKeyAsksNothing() throws {
    let query = NoticeKeychain.keyQuery(group: group)
    XCTAssertEqual(query[kSecAttrAccessGroup as String] as? String, group)
    XCTAssertEqual(query[kSecAttrApplicationTag as String] as? Data, Data("im.sylo.notice.key".utf8))
    var error: Unmanaged<CFError>?
    let access = try XCTUnwrap(SecAccessControlCreateWithFlags(kCFAllocatorDefault, kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly, [.privateKeyUsage], &error))
    let attributes = NoticeKeychain.keyAttributes(group: group, access: access, secureEnclave: true)
    XCTAssertEqual(attributes[kSecAttrTokenID as String] as? String, kSecAttrTokenIDSecureEnclave as String)
    let privateAttributes = try XCTUnwrap(attributes[kSecPrivateKeyAttrs as String] as? [String: Any])
    XCTAssertEqual(privateAttributes[kSecAttrAccessGroup as String] as? String, group)
    XCTAssertEqual(privateAttributes[kSecAttrIsPermanent as String] as? Bool, true)
    XCTAssertNil(NoticeKeychain.keyAttributes(group: group, access: access, secureEnclave: false)[kSecAttrTokenID as String])
  }

  func testTheAlertKeysHaveAnItemAndAKeyOfTheirOwnInTheSameSharedGroup() throws {
    let item = NoticeKeychain.itemQuery(group: group, slot: .alert)
    XCTAssertEqual(item[kSecAttrAccessGroup as String] as? String, group)
    XCTAssertEqual(item[kSecAttrService as String] as? String, "im.sylo.alert")
    XCTAssertEqual(item[kSecAttrSynchronizable as String] as? Bool, false)
    let key = NoticeKeychain.keyQuery(group: group, slot: .alert)
    XCTAssertEqual(key[kSecAttrAccessGroup as String] as? String, group)
    XCTAssertEqual(key[kSecAttrApplicationTag as String] as? Data, Data("im.sylo.alert.key".utf8))
    // never the notice keys' item or key: a wipe of one leaves the other, and an item is never sealed to the other's key
    XCTAssertNotEqual(NoticeSlot.alert.service, NoticeSlot.notice.service)
    XCTAssertNotEqual(NoticeSlot.alert.keyTag, NoticeSlot.notice.keyTag)
    var error: Unmanaged<CFError>?
    let access = try XCTUnwrap(SecAccessControlCreateWithFlags(kCFAllocatorDefault, kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly, [.privateKeyUsage], &error))
    let privateAttributes = try XCTUnwrap(
      NoticeKeychain.keyAttributes(group: group, access: access, secureEnclave: true, slot: .alert)[kSecPrivateKeyAttrs as String] as? [String: Any])
    XCTAssertEqual(privateAttributes[kSecAttrApplicationTag as String] as? Data, Data("im.sylo.alert.key".utf8))
    XCTAssertEqual(privateAttributes[kSecAttrAccessGroup as String] as? String, group)
  }

  func testTheGroupIsTheOneTheBuildWroteAndNoneWhereItWroteNone() throws {
    XCTAssertEqual(NoticeKeychain.group(in: try bundle([NoticeKeychain.groupInfoKey: group])), group)
    XCTAssertNil(NoticeKeychain.group(in: try bundle([:])))
    XCTAssertNil(NoticeKeychain.group(in: try bundle([NoticeKeychain.groupInfoKey: ""])))
    // A value Xcode never filled in names no group anyone holds: none, rather than a query under a literal `$(…)`.
    XCTAssertNil(NoticeKeychain.group(in: try bundle([NoticeKeychain.groupInfoKey: "$(AppIdentifierPrefix)im.sylo.app.notice"])))
  }

  /// A bundle on disk whose Info.plist holds `info`.
  private func bundle(_ info: [String: Any]) throws -> Bundle {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("notice-\(UUID().uuidString).bundle")
    let contents = root.appendingPathComponent("Contents")
    try FileManager.default.createDirectory(at: contents, withIntermediateDirectories: true)
    let plist = try PropertyListSerialization.data(fromPropertyList: info.merging(["CFBundleIdentifier": "im.sylo.test"]) { a, _ in a }, format: .xml, options: 0)
    try plist.write(to: contents.appendingPathComponent("Info.plist"))
    addTeardownBlock { try? FileManager.default.removeItem(at: root) }
    return try XCTUnwrap(Bundle(url: root))
  }
}
