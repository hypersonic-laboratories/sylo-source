// How the key module writes a blob (ios/BlobKeychain.swift), with the keychain's answers given: the item under a name is changed where it is, with
// the protection an add gives it, and is never deleted first. That the keychain makes a change whole or not at all is its own; that needs a phone.
import Foundation
import Security
import XCTest

@testable import NoticeCore

private let name = "sylo.vault.tag"
private let bytes = Data([1, 2, 3])

final class BlobKeychainTests: XCTestCase {
  /// What a write asked the keychain for, in order, with these answers to its changes and adds; a call past them is refused, and seen in `asked`.
  private func stored(updates: [OSStatus], adds: [OSStatus] = []) -> (status: OSStatus, asked: [String], changes: [[String: Any]], added: [String: Any]) {
    var (updates, adds, asked) = (updates, adds, [String]())
    var (changes, added) = ([[String: Any]](), [String: Any]())
    let status = BlobKeychain.store(
      name, bytes,
      update: { query, attributes in
        asked.append("update")
        XCTAssertEqual(query as NSDictionary, BlobKeychain.query(name) as NSDictionary)
        changes.append(attributes as? [String: Any] ?? [:])
        return updates.isEmpty ? errSecParam : updates.removeFirst()
      },
      add: { query in
        asked.append("add")
        added = query as? [String: Any] ?? [:]
        return adds.isEmpty ? errSecParam : adds.removeFirst()
      })
    return (status, asked, changes, added)
  }

  func testABlobThatIsThereIsChangedWhereItIs() {
    let change = stored(updates: [errSecSuccess])
    XCTAssertEqual(change.status, errSecSuccess)
    XCTAssertEqual(change.asked, ["update"])
  }

  func testABlobIsAddedOnlyWhereThereIsNone() {
    let first = stored(updates: [errSecItemNotFound], adds: [errSecSuccess])
    XCTAssertEqual(first.status, errSecSuccess)
    XCTAssertEqual(first.asked, ["update", "add"])
    let raced = stored(updates: [errSecItemNotFound, errSecSuccess], adds: [errSecDuplicateItem])
    XCTAssertEqual(raced.status, errSecSuccess)
    XCTAssertEqual(raced.asked, ["update", "add", "update"])
  }

  func testARefusalIsAnsweredAndNothingElseIsTried() {
    let refused = stored(updates: [errSecInteractionNotAllowed])
    XCTAssertEqual(refused.status, errSecInteractionNotAllowed)
    XCTAssertEqual(refused.asked, ["update"])
    XCTAssertEqual(stored(updates: [errSecItemNotFound], adds: [errSecNotAvailable]).status, errSecNotAvailable)
  }

  func testAChangeSetsExactlyTheProtectionAnAddSets() throws {
    let both = stored(updates: [errSecItemNotFound], adds: [errSecSuccess])
    let change = try XCTUnwrap(both.changes.first)
    XCTAssertEqual(change[kSecAttrAccessible as String] as? String, kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String)
    XCTAssertEqual(change[kSecValueData as String] as? Data, bytes)
    // the add is what names the item and what a change sets, with nothing more: no access control, no group, no synchronizing in either
    XCTAssertEqual(both.added as NSDictionary, BlobKeychain.query(name).merging(change) { _, new in new } as NSDictionary)
    XCTAssertEqual(Set(both.added.keys), Set([kSecClass, kSecAttrService, kSecAttrAccount, kSecValueData, kSecAttrAccessible].map { $0 as String }))
  }
}
