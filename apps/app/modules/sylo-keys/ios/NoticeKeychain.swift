// The keychain group an iPhone's app shares with its notification extension alone (backend API spec, rule 109; crypto core `notice_keys`
// and `alert_keys`). It holds two pairs, each a slot of its own (`NoticeSlot`): for a sealed notice, an extension's Secure Enclave key, which
// agrees and never signs, and the notice keys the app's crypto core sealed to it; for a chat's alert, another such key and the alert keys
// sealed to that one (crypto objects spec, rule 382). Nothing of the app's own group goes in it: the device record, the vault, the vault key,
// the background and presence keys stay where they are, in the app's own group, which the extension's entitlements don't name, so the system
// refuses it every one of them.
//
// One file, compiled into the app's key module (SyloKeysModule.swift) and copied into the extension by its config plugin
// (plugins/with-sylo-notice-extension.js), so the two can't name the group, the item or the key differently. Every query here names the
// shared group: none falls back to a default group.
import Foundation
import Security

#if targetEnvironment(simulator)
// A simulator has no Secure Enclave: there the extension's key is a software key in the shared group, as the app's own keys are.
private let noticeSecureEnclave = false
#else
private let noticeSecureEnclave = true
#endif

enum NoticeKeychainError: Error {
  /// A keychain call failed with this status (`errSecInteractionNotAllowed` before the first unlock since the phone started).
  case status(OSStatus)
  case noKey
}

/// One pair the shared group holds: the generic password a sealed item is kept as, and the tag of the extension key it is sealed to. Each
/// pair has its own key, so an item of one kind is never sealed to the key of the other, and a wipe of one leaves the other.
struct NoticeSlot: Equatable {
  let service: String
  let account: String
  let keyTag: Data

  /// The notice keys (crypto core `notice_keys`).
  static let notice = NoticeSlot(service: "im.sylo.notice", account: "keys", keyTag: Data("im.sylo.notice.key".utf8))
  /// The alert keys of the person's chats (crypto core `alert_keys`): up to about 364 KB, which the keychain holds as one item.
  static let alert = NoticeSlot(service: "im.sylo.alert", account: "keys", keyTag: Data("im.sylo.alert.key".utf8))
}

enum NoticeKeychain {
  /// The Info.plist key both binaries read the shared group from; its value, `$(AppIdentifierPrefix)<the app's id>.notice`, is written by the
  /// config plugin, and absent in a build without the extension.
  static let groupInfoKey = "SyloNoticeAccessGroup"
  /// The generic password the sealed notice keys are kept as.
  static let service = NoticeSlot.notice.service
  static let account = NoticeSlot.notice.account
  /// The extension key's tag.
  static let keyTag = NoticeSlot.notice.keyTag

  /// The shared group the bundle's Info.plist names, or nil where it names none (a build without the extension) or a value the build
  /// never filled in.
  static func group(in bundle: Bundle = .main) -> String? {
    guard let group = bundle.object(forInfoDictionaryKey: groupInfoKey) as? String, !group.isEmpty, !group.contains("$(") else {
      return nil
    }
    return group
  }

  /// The item's query: in the shared group, in the data-protection keychain, never synchronized.
  static func itemQuery(group: String, slot: NoticeSlot = .notice) -> [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: slot.service,
      kSecAttrAccount as String: slot.account,
      kSecAttrAccessGroup as String: group,
      kSecUseDataProtectionKeychain as String: true,
      kSecAttrSynchronizable as String: false,
    ]
  }

  /// The extension key's query: its private half, by tag, in the shared group.
  static func keyQuery(group: String, slot: NoticeSlot = .notice) -> [String: Any] {
    [
      kSecClass as String: kSecClassKey,
      kSecAttrKeyClass as String: kSecAttrKeyClassPrivate,
      kSecAttrApplicationTag as String: slot.keyTag,
      kSecAttrAccessGroup as String: group,
      kSecUseDataProtectionKeychain as String: true,
    ]
  }

  /// What a new extension key is made with: P-256, in the Secure Enclave (a software key on a simulator), permanent, in the shared group,
  /// usable after the first unlock since the phone started and only on this phone, with no check of the person, since the extension shows
  /// nothing and can ask nothing.
  static func keyAttributes(group: String, access: SecAccessControl, secureEnclave: Bool, slot: NoticeSlot = .notice) -> [String: Any] {
    var attributes: [String: Any] = [
      kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
      kSecAttrKeySizeInBits as String: 256,
      kSecUseDataProtectionKeychain as String: true,
      kSecPrivateKeyAttrs as String: [
        kSecAttrIsPermanent as String: true,
        kSecAttrApplicationTag as String: slot.keyTag,
        kSecAttrAccessGroup as String: group,
        kSecAttrAccessControl as String: access,
      ] as [String: Any],
    ]
    if secureEnclave {
      attributes[kSecAttrTokenID as String] = kSecAttrTokenIDSecureEnclave
    }
    return attributes
  }

  /// The sealed notice keys, or nil when none are kept. Throws `errSecInteractionNotAllowed` before the first unlock since the phone started.
  static func load(group: String, slot: NoticeSlot = .notice) throws -> Data? {
    var query = itemQuery(group: group, slot: slot)
    query[kSecReturnData as String] = true
    query[kSecMatchLimit as String] = kSecMatchLimitOne
    var item: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &item)
    if status == errSecItemNotFound {
      return nil
    }
    guard status == errSecSuccess, let data = item as? Data else {
      throw NoticeKeychainError.status(status)
    }
    return data
  }

  /// What the item is kept with: the sealed notice keys, usable after the first unlock since the phone started and only on this phone.
  static func itemAttributes(sealed: Data) -> [String: Any] {
    [
      kSecValueData as String: sealed,
      kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
    ]
  }

  /// Keeps `sealed` as the item, in place of the one there: changed where it is, so the extension never finds no item between a delete and an
  /// add, and added only where there is none (or once more as a change, if another write added it meanwhile).
  static func store(group: String, sealed: Data, slot: NoticeSlot = .notice) throws {
    let attributes = itemAttributes(sealed: sealed)
    let updated = SecItemUpdate(itemQuery(group: group, slot: slot) as CFDictionary, attributes as CFDictionary)
    if updated == errSecSuccess {
      return
    }
    guard updated == errSecItemNotFound else {
      throw NoticeKeychainError.status(updated)
    }
    let query = itemQuery(group: group, slot: slot).merging(attributes) { _, new in new }
    var status = SecItemAdd(query as CFDictionary, nil)
    if status == errSecDuplicateItem {
      status = SecItemUpdate(itemQuery(group: group, slot: slot) as CFDictionary, attributes as CFDictionary)
    }
    guard status == errSecSuccess else {
      throw NoticeKeychainError.status(status)
    }
  }

  /// The extension key's private half, or nil when there is none.
  static func privateKey(group: String, slot: NoticeSlot = .notice) throws -> SecKey? {
    var query = keyQuery(group: group, slot: slot)
    query[kSecReturnRef as String] = true
    var item: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &item)
    if status == errSecItemNotFound {
      return nil
    }
    guard status == errSecSuccess, let item, CFGetTypeID(item) == SecKeyGetTypeID() else {
      throw NoticeKeychainError.status(status)
    }
    // The type ID was checked just above, so the item is a key.
    return (item as! SecKey)
  }

  /// The extension key's public half (65 bytes, uncompressed), made first when there is none.
  static func publicKey(group: String, slot: NoticeSlot = .notice) throws -> Data {
    let key = try privateKey(group: group, slot: slot) ?? makeKey(group: group, slot: slot)
    var error: Unmanaged<CFError>?
    guard let publicKey = SecKeyCopyPublicKey(key), let data = SecKeyCopyExternalRepresentation(publicKey, &error) as Data? else {
      throw NoticeKeychainError.noKey
    }
    return data
  }

  private static func makeKey(group: String, slot: NoticeSlot) throws -> SecKey {
    _ = SecItemDelete(keyQuery(group: group, slot: slot) as CFDictionary)
    var error: Unmanaged<CFError>?
    // `.privateKeyUsage` is the Secure Enclave's own flag; a simulator's software key takes none.
    let flags: SecAccessControlCreateFlags = noticeSecureEnclave ? [.privateKeyUsage] : []
    guard let access = SecAccessControlCreateWithFlags(kCFAllocatorDefault, kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly, flags, &error) else {
      throw NoticeKeychainError.noKey
    }
    let attributes = keyAttributes(group: group, access: access, secureEnclave: noticeSecureEnclave, slot: slot)
    guard let key = SecKeyCreateRandomKey(attributes as CFDictionary, &error) else {
      throw NoticeKeychainError.noKey
    }
    return key
  }

  /// ECDH with the extension key: the x-coordinate of its product with `point`, a 65-byte uncompressed P-256 point the crypto core blinded.
  static func agree(group: String, point: Data, slot: NoticeSlot = .notice) throws -> Data {
    guard let key = try privateKey(group: group, slot: slot) else {
      throw NoticeKeychainError.noKey
    }
    let attributes: [String: Any] = [
      kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
      kSecAttrKeyClass as String: kSecAttrKeyClassPublic,
      kSecAttrKeySizeInBits as String: 256,
    ]
    var error: Unmanaged<CFError>?
    guard let peer = SecKeyCreateWithData(point as CFData, attributes as CFDictionary, &error),
      let shared = SecKeyCopyKeyExchangeResult(key, .ecdhKeyExchangeStandard, peer, [:] as CFDictionary, &error) as Data?
    else {
      throw NoticeKeychainError.noKey
    }
    return shared
  }

  /// Removes the slot's item and its extension key: what removal and signing out leave.
  static func wipe(group: String, slot: NoticeSlot = .notice) {
    _ = SecItemDelete(itemQuery(group: group, slot: slot) as CFDictionary)
    _ = SecItemDelete(keyQuery(group: group, slot: slot) as CFDictionary)
  }
}
