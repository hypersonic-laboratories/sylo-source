// The key module's blobs, as items of the app's own keychain group: what names one, what it is kept with and how it is written. The app's alone:
// the notification extension is never given this file. Apart from SyloKeysModule.swift so its tests run on a Mac (notice-extension/Tests).
import Foundation
import Security

enum BlobKeychain {
  /// The service the blobs and the keys' tags are named under.
  static let service = "im.sylo.keys"

  static func query(_ name: String) -> [String: Any] {
    [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: name]
  }

  /// What a blob is kept with, by an add and by a change alike: never synchronized to iCloud, and never restored to another phone from a backup.
  static func attributes(_ bytes: Data) -> [String: Any] {
    [
      kSecValueData as String: bytes,
      kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
    ]
  }

  /// Keeps `bytes` under `name`. One there is changed where it is, which the keychain does whole or not at all, since it may be the only copy of the
  /// account's root key on this phone; it is added only where there is none (or changed after all, if another write added it meanwhile). Nothing is
  /// ever deleted first: a refused write leaves what was there.
  static func store(
    _ name: String, _ bytes: Data,
    update: (CFDictionary, CFDictionary) -> OSStatus = SecItemUpdate,
    add: (CFDictionary) -> OSStatus = { SecItemAdd($0, nil) }
  ) -> OSStatus {
    let (query, attributes) = (query(name), attributes(bytes))
    let updated = update(query as CFDictionary, attributes as CFDictionary)
    guard updated == errSecItemNotFound else {
      return updated
    }
    let added = add(query.merging(attributes) { _, new in new } as CFDictionary)
    return added == errSecDuplicateItem ? update(query as CFDictionary, attributes as CFDictionary) : added
  }
}
