// The phone's keys for the crypto core (crypto objects spec, rule 31): P-256 keys made in the Secure Enclave, used by an alias, whose private
// halves never leave it. A background key signs without a prompt; a biometric key is bound to the current biometric set; a passcode key also
// opens with the device passcode; a vault key answers ECDH for the device's sealed storage. Small blobs are kept in the Keychain, this device
// only. JavaScript passes aliases, messages and public points, and gets back public keys, DER signatures and x-coordinates.
import ExpoModulesCore
import Foundation
import LocalAuthentication
import Security

private let service = BlobKeychain.service

#if targetEnvironment(simulator)
// A simulator has no Secure Enclave: its keys are software keys in the Keychain, which only a simulator build can make.
private let isSimulator = true
#else
private let isSimulator = false
#endif

private enum Role: String {
  case background, biometric, passcode, vault
  // A presence key in software with no check of its own, for a simulator without a passcode: a simulator build's alone.
  case presenceFallback = "presence-fallback"
}

final class CancelledException: Exception {
  override var reason: String { "the person cancelled the check" }
}

final class UnavailableException: Exception {
  override var reason: String { "no check this key needs is set up on this phone" }
}

final class InvalidatedException: Exception {
  override var reason: String { "the key no longer opens: the phone's biometrics changed" }
}

final class NoKeyException: Exception {
  override var reason: String { "no key under this alias" }
}

final class NoSecureHardwareException: Exception {
  override var reason: String { "this build makes keys only in the Secure Enclave" }
}

final class KeyFailureException: GenericException<String> {
  override var reason: String { "the key operation failed: \(param)" }
}

/// How many presence signatures one held check covers: an approval's two (its statement or grant, then its request proof).
private let heldSignatures = 2
/// How long a held check lets its next signature through once it passed, and how long one never used is kept at most.
private let heldAfterCheck: TimeInterval = 10
private let heldUnused: TimeInterval = 120

/// One check of the person shared by an approval's signatures (`beginPresence`): its context, the signatures it may still make, and when
/// it ends.
private final class HeldCheck: @unchecked Sendable {
  let context: LAContext
  /// What the hold was made for, when for one thing only (`locked-answer`): `lockOpenHeld` opens under no other.
  let purpose: String?
  var left = heldSignatures
  var until: Date

  init(prompt: String, purpose: String?) {
    self.purpose = purpose
    let made = LAContext()
    made.localizedReason = prompt
    context = made
    until = Date().addingTimeInterval(heldUnused)
  }
}

/// The held checks, each under a random handle JavaScript passes back, in this module's memory only. Every member is read and changed
/// under the lock.
private final class HeldChecks: @unchecked Sendable {
  private let lock = NSLock()
  private var held: [String: HeldCheck] = [:]

  func begin(prompt: String, purpose: String?) -> String {
    let handle = UUID().uuidString
    lock.lock()
    defer { lock.unlock() }
    let now = Date()
    for (lapsed, check) in held where check.until <= now {
      check.context.invalidate()
      held[lapsed] = nil
    }
    held[handle] = HeldCheck(prompt: prompt, purpose: purpose)
    return handle
  }

  /// The check under `handle` for one more signature, counted now, and whether it is its first; nil once it has none left or its time is
  /// up (it is ended then).
  func take(_ handle: String) -> (HeldCheck, Bool)? {
    lock.lock()
    defer { lock.unlock() }
    guard let check = held[handle] else {
      return nil
    }
    guard check.left > 0, check.until > Date() else {
      check.context.invalidate()
      held[handle] = nil
      return nil
    }
    let isFirst = check.left == heldSignatures
    check.left -= 1
    return (check, isFirst)
  }

  /// After a signature under `check` passed: ended after its last one, otherwise kept only a few seconds more, for the approval's next.
  func signed(_ handle: String, _ check: HeldCheck) {
    lock.lock()
    defer { lock.unlock() }
    guard check.left > 0 else {
      check.context.invalidate()
      held[handle] = nil
      return
    }
    check.until = min(check.until, Date().addingTimeInterval(heldAfterCheck))
    DispatchQueue.global().asyncAfter(deadline: .now() + heldAfterCheck) { [self] in
      end(handle)
    }
  }

  func end(_ handle: String) {
    lock.lock()
    defer { lock.unlock() }
    held.removeValue(forKey: handle)?.context.invalidate()
  }
}

private let heldChecks = HeldChecks()

public final class SyloKeysModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SyloKeys")

    AsyncFunction("generate") { (alias: String, role: String) -> [String: Any] in
      try pageName(alias)
      guard let role = Role(rawValue: role) else {
        throw KeyFailureException("no such role")
      }
      return try makeKey(alias: alias, role: role)
    }

    Function("publicKey") { (alias: String) -> Data? in
      try pageName(alias)
      return try storedPublicKey(alias: alias)
    }

    Function("signNow") { (alias: String, message: Data) -> Data in
      try pageName(alias)
      return try signature(alias: alias, message: message, context: nil)
    }

    // The same background-key signature as `signNow`, off the JavaScript thread and off the modules' shared queue (other modules' reads wait on that queue). Signs by alias with no check; it never exports a key.
    AsyncFunction("signBackground") { (alias: String, message: Data) -> Data in
      try pageName(alias)
      return try signature(alias: alias, message: message, context: nil)
    }
    .runOnQueue(DispatchQueue.global(qos: .userInitiated))

    // Off the main thread: a presence key's check blocks the call until the person answers it.
    AsyncFunction("sign") { (alias: String, message: Data, prompt: String) -> Data in
      try pageName(alias)
      let context = LAContext()
      context.localizedReason = prompt
      return try signature(alias: alias, message: message, context: context)
    }

    // One check for an approval's two presence signatures: its context, evaluated by the first signature made with it, lets the second
    // through without asking again. Never a reuse window for the module: other signatures take a fresh context each, as `sign` does.
    Function("beginPresence") { (prompt: String, purpose: String?) -> String in
      heldChecks.begin(prompt: prompt, purpose: purpose)
    }

    // A presence signature under a held check: the first evaluates the key's access control for signing on the held context (the one
    // prompt), the second signs on that context. One that ended (both made, one failed or was dismissed, `endPresence`, or its time up)
    // asks again with a fresh context, so a held check only ever spares a prompt, and never grants a signature on its own.
    AsyncFunction("signHeld") { (handle: String, alias: String, message: Data, prompt: String) async throws -> Data in
      try pageName(alias)
      guard let taken = heldChecks.take(handle) else {
        let context = LAContext()
        context.localizedReason = prompt
        return try signature(alias: alias, message: message, context: context)
      }
      let (check, isFirst) = taken
      do {
        if isFirst {
          try await evaluated(alias: alias, context: check.context, prompt: prompt)
        }
        let signed = try signature(alias: alias, message: message, context: check.context)
        heldChecks.signed(handle, check)
        return signed
      } catch {
        heldChecks.end(handle)
        throw error
      }
    }

    Function("endPresence") { (handle: String) in
      heldChecks.end(handle)
    }

    // Off the JavaScript thread and off the modules' shared queue, which other modules' reads wait on.
    AsyncFunction("agree") { (alias: String, point: Data) -> Data in
      try pageName(alias)
      return try sharedSecret(alias: alias, point: point)
    }
    .runOnQueue(DispatchQueue.global(qos: .userInitiated))

    Function("remove") { (alias: String) in
      try pageName(alias)
      _ = SecItemDelete(keyQuery(alias) as CFDictionary)
    }

    // The lock's sealed copy and key are this module's own: no page-facing call names them (a public-key blob a page could replace would only deny the person Locked, but it is not the page's).
    Function("store") { (name: String, bytes: Data) in
      try pageName(name)
      try storeBlob(name: name, bytes: bytes)
    }

    Function("load") { (name: String) -> Data? in
      try pageName(name)
      return try loadBlob(name: name)
    }

    Function("erase") { (name: String) in
      try pageName(name)
      _ = SecItemDelete(BlobKeychain.query(name) as CFDictionary)
    }

    Function("privateFolder") { (name: String) -> String in
      try privateFolder(name)
    }

    Function("biometrics") { () -> String in
      let context = LAContext()
      var error: NSError?
      if context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error) {
        return "available"
      }
      return error?.code == LAError.Code.biometryNotEnrolled.rawValue ? "not-enrolled" : "unavailable"
    }

    Function("softwareFallback") { () -> Bool in
      isSimulator
    }

    // The Locked folder's custody (spec 2.3.3.2): its secret sealed to a Secure Enclave key whose access control is `.userPresence` (biometry or the passcode), so every
    // `lockOpen` asks the person on a fresh context, and the sealed copy is useless without it. A simulator has no Secure Enclave, so it has no check and Locked there uses the password.
    Function("lockAvailable") { () -> Bool in
      !isSimulator
    }

    // Off the main thread: `lockKeep` seals then opens once, which is the fresh check of set-up and proves the copy opens.
    AsyncFunction("lockKeep") { (secret: Data, prompt: String) in
      try lockKeepSecret(secret, prompt: prompt)
    }

    AsyncFunction("lockOpen") { (prompt: String) -> Data in
      try lockOpenSecret(prompt: prompt)
    }

    // `lockOpen` under a held check, as `signHeld` signs: the first use of the hold evaluates the lock key's access control on the held context (the one prompt) and the decryption runs on
    // that context; the presence signature made next under the handle is the hold's second. A hold that ended asks again with a fresh context, so it only ever spares a prompt.
    AsyncFunction("lockOpenHeld") { (handle: String, prompt: String) async throws -> Data in
      guard let taken = heldChecks.take(handle) else {
        return try lockOpenSecret(prompt: prompt)
      }
      let (check, isFirst) = taken
      // The copy's check is the hold's first and a Locked answer's alone: a hold made for another thing, or one something else already used (its context passed a check for that), is ended and refused.
      guard isFirst, check.purpose == "locked-answer" else {
        heldChecks.end(handle)
        throw KeyFailureException("not a hold for Locked")
      }
      do {
        try await evaluated(alias: lockAlias, context: check.context, prompt: prompt)
        let plain = try lockOpenSecret(prompt: prompt, held: check.context)
        heldChecks.signed(handle, check)
        return plain
      } catch {
        heldChecks.end(handle)
        throw error
      }
    }

    Function("lockForget") { () in
      lockForgetSecret()
    }

    // Whether the key under `alias` makes the person pass a check before it signs: every presence key the Secure Enclave holds does; a
    // simulator's software keys (one of them has no check) are said not to, so nothing there is shown on its word.
    Function("asksPerson") { (alias: String) -> Bool in
      !isSimulator
    }

    // --- The notification extension's notice keys (NoticeKeychain.swift): the shared group, the extension's key and the sealed item, and
    // nothing of this module's own keys or blobs, which stay in the app's own group. ---

    // The group this build shares with its notification extension, or nil in a build without one.
    Function("noticeGroup") { () -> String? in
      NoticeKeychain.group()
    }

    AsyncFunction("noticeKey") { () -> Data? in
      guard let group = NoticeKeychain.group() else {
        return nil
      }
      do {
        return try NoticeKeychain.publicKey(group: group)
      } catch {
        throw KeyFailureException("notice key \(error)")
      }
    }

    AsyncFunction("noticeKeep") { (sealed: Data) in
      guard let group = NoticeKeychain.group() else {
        throw KeyFailureException("no notice group in this build")
      }
      do {
        try NoticeKeychain.store(group: group, sealed: sealed)
      } catch {
        throw KeyFailureException("notice keep \(error)")
      }
    }

    Function("noticeWipe") { () in
      if let group = NoticeKeychain.group() {
        NoticeKeychain.wipe(group: group)
      }
    }

    // --- The alert keys of the person's chats (NoticeKeychain.swift, `NoticeSlot.alert`): the same shared group, a key and an item of their
    // own, which the extension opens a chat's alert with (crypto objects spec, rule 382). ---

    AsyncFunction("alertKey") { () -> Data? in
      guard let group = NoticeKeychain.group() else {
        return nil
      }
      do {
        return try NoticeKeychain.publicKey(group: group, slot: .alert)
      } catch {
        throw KeyFailureException("alert key \(error)")
      }
    }

    AsyncFunction("alertKeep") { (sealed: Data) in
      guard let group = NoticeKeychain.group() else {
        throw KeyFailureException("no notice group in this build")
      }
      do {
        try NoticeKeychain.store(group: group, sealed: sealed, slot: .alert)
      } catch {
        throw KeyFailureException("alert keep \(error)")
      }
    }

    Function("alertWipe") { () in
      if let group = NoticeKeychain.group() {
        NoticeKeychain.wipe(group: group, slot: .alert)
      }
    }
  }
}

private func tag(_ alias: String) -> Data {
  Data("\(service).\(alias)".utf8)
}

private func keyQuery(_ alias: String) -> [String: Any] {
  [
    kSecClass as String: kSecClassKey,
    kSecAttrApplicationTag as String: tag(alias),
    kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
    kSecAttrKeyClass as String: kSecAttrKeyClassPrivate,
  ]
}

/// What a failed key operation means to the caller: the person cancelled, no check is set up, the key stopped opening, or anything else.
private func mapped(_ error: CFError?) -> Exception {
  guard let error else {
    return KeyFailureException("no error given")
  }
  return mapped(failure: error as Error as NSError)
}

private func mapped(failure: NSError) -> Exception {
  if failure.domain == LAErrorDomain, let code = LAError.Code(rawValue: failure.code) {
    switch code {
    case .userCancel, .appCancel, .systemCancel, .userFallback:
      return CancelledException()
    case .biometryNotAvailable, .biometryNotEnrolled, .biometryLockout, .passcodeNotSet, .notInteractive:
      return UnavailableException()
    default:
      break
    }
  }
  if failure.domain == NSOSStatusErrorDomain {
    switch OSStatus(failure.code) {
    case errSecUserCanceled:
      return CancelledException()
    case errSecItemNotFound:
      return InvalidatedException()
    case errSecAuthFailed, errSecInteractionNotAllowed:
      return UnavailableException()
    default:
      break
    }
  }
  return KeyFailureException("\(failure.domain) \(failure.code)")
}

private func makeKey(alias: String, role: Role) throws -> [String: Any] {
  if role == .presenceFallback && !isSimulator {
    throw NoSecureHardwareException()
  }
  _ = SecItemDelete(keyQuery(alias) as CFDictionary)
  // `.privateKeyUsage` is the Secure Enclave's own flag; a simulator's software key takes the checks alone.
  var flags: SecAccessControlCreateFlags = isSimulator ? [] : [.privateKeyUsage]
  switch role {
  case .biometric:
    flags.insert(.biometryCurrentSet)
  case .passcode:
    flags.insert(.userPresence)
  case .background, .vault, .presenceFallback:
    break
  }
  let presence = role == .biometric || role == .passcode
  let accessible = presence ? kSecAttrAccessibleWhenUnlockedThisDeviceOnly : kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
  var error: Unmanaged<CFError>?
  guard let access = SecAccessControlCreateWithFlags(kCFAllocatorDefault, accessible, flags, &error) else {
    throw mapped(error?.takeRetainedValue())
  }
  let privateAttributes: [String: Any] = [
    kSecAttrIsPermanent as String: true,
    kSecAttrApplicationTag as String: tag(alias),
    kSecAttrAccessControl as String: access,
  ]
  var attributes: [String: Any] = [
    kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
    kSecAttrKeySizeInBits as String: 256,
    kSecPrivateKeyAttrs as String: privateAttributes,
  ]
  if !isSimulator {
    attributes[kSecAttrTokenID as String] = kSecAttrTokenIDSecureEnclave
  }
  guard let key = SecKeyCreateRandomKey(attributes as CFDictionary, &error) else {
    throw mapped(error?.takeRetainedValue())
  }
  let publicKey = try externalPublicKey(key)
  return ["publicKey": publicKey, "level": isSimulator ? "software" : "secure-enclave"]
}

private func externalPublicKey(_ key: SecKey) throws -> Data {
  var error: Unmanaged<CFError>?
  guard let publicKey = SecKeyCopyPublicKey(key), let data = SecKeyCopyExternalRepresentation(publicKey, &error) as Data? else {
    throw KeyFailureException("no public key")
  }
  return data
}

private func privateKey(alias: String, context: LAContext?) throws -> SecKey {
  var query = keyQuery(alias)
  query[kSecReturnRef as String] = true
  if let context {
    query[kSecUseAuthenticationContext as String] = context
  }
  var item: CFTypeRef?
  let status = SecItemCopyMatching(query as CFDictionary, &item)
  guard status == errSecSuccess, let item, CFGetTypeID(item) == SecKeyGetTypeID() else {
    throw status == errSecItemNotFound ? NoKeyException() : KeyFailureException("lookup \(status)")
  }
  // The type ID was checked just above, so the item is a key.
  return item as! SecKey
}

private func storedPublicKey(alias: String) throws -> Data? {
  do {
    return try externalPublicKey(privateKey(alias: alias, context: nil))
  } catch is NoKeyException {
    return nil
  }
}

/// The person's check for signing with the key under `alias`, evaluated on `context`: its access control as the key was made with it, so
/// signatures with that key on `context` then go through without asking again, until the context is invalidated.
private func evaluated(alias: String, context: LAContext, prompt: String) async throws {
  var query = keyQuery(alias)
  query[kSecReturnAttributes as String] = true
  var item: CFTypeRef?
  let status = SecItemCopyMatching(query as CFDictionary, &item)
  guard status == errSecSuccess, let attributes = item as? [String: Any], let found = attributes[kSecAttrAccessControl as String] else {
    throw status == errSecItemNotFound ? NoKeyException() : KeyFailureException("access \(status)")
  }
  guard CFGetTypeID(found as CFTypeRef) == SecAccessControlGetTypeID() else {
    throw KeyFailureException("no access control")
  }
  // The type ID was checked just above, so the value is an access control.
  let access = found as! SecAccessControl
  do {
    _ = try await context.evaluateAccessControl(access, operation: .useKeySign, localizedReason: prompt)
  } catch {
    throw mapped(failure: error as NSError)
  }
}

/// The message hashed once with SHA-256 and signed (crypto objects spec, rule 15): DER, with whatever s the Secure Enclave gave, which the
/// core makes low.
private func signature(alias: String, message: Data, context: LAContext?) throws -> Data {
  let key = try privateKey(alias: alias, context: context)
  var error: Unmanaged<CFError>?
  guard let signature = SecKeyCreateSignature(key, .ecdsaSignatureMessageX962SHA256, message as CFData, &error) as Data? else {
    throw mapped(error?.takeRetainedValue())
  }
  return signature
}

/// ECDH with the vault key: the x-coordinate of its product with `point`, a 65-byte uncompressed P-256 point.
private func sharedSecret(alias: String, point: Data) throws -> Data {
  let key = try privateKey(alias: alias, context: nil)
  let attributes: [String: Any] = [
    kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
    kSecAttrKeyClass as String: kSecAttrKeyClassPublic,
    kSecAttrKeySizeInBits as String: 256,
  ]
  var error: Unmanaged<CFError>?
  guard let peer = SecKeyCreateWithData(point as CFData, attributes as CFDictionary, &error) else {
    throw KeyFailureException("not a P-256 point")
  }
  guard let shared = SecKeyCopyKeyExchangeResult(key, .ecdhKeyExchangeStandard, peer, [:] as CFDictionary, &error) as Data? else {
    throw mapped(error?.takeRetainedValue())
  }
  return shared
}

private func storeBlob(name: String, bytes: Data) throws {
  let status = BlobKeychain.store(name, bytes)
  guard status == errSecSuccess else {
    throw KeyFailureException("store \(status)")
  }
}

private func loadBlob(name: String) throws -> Data? {
  var query = BlobKeychain.query(name)
  query[kSecReturnData as String] = true
  query[kSecMatchLimit as String] = kSecMatchLimitOne
  var item: CFTypeRef?
  let status = SecItemCopyMatching(query as CFDictionary, &item)
  if status == errSecItemNotFound {
    return nil
  }
  guard status == errSecSuccess, let data = item as? Data else {
    throw KeyFailureException("load \(status)")
  }
  return data
}

// --- The Locked folder's custody ---

private let lockAlias = "lock"
private let lockBlob = "lock.sealed"

/// The folder `name` in one of the app's under Application Support, left out of the phone's backups. It is marked each time it is asked for, before anything
/// is put in it, and a folder that can't be marked is given to nobody.
private func privateFolder(_ name: String) throws -> String {
  guard name.range(of: "^[a-z][a-z-]{0,63}$", options: .regularExpression) != nil else {
    throw KeyFailureException("a folder's name is lowercase letters and dashes")
  }
  let support = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
  var folder = support.appendingPathComponent("sylo-private", isDirectory: true).appendingPathComponent(name, isDirectory: true)
  try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
  var values = URLResourceValues()
  values.isExcludedFromBackup = true
  try folder.setResourceValues(values)
  return folder.path
}

/// A name the page's calls may use: never the lock's own key or sealed copy.
private func pageName(_ name: String) throws {
  if name == lockAlias || name == lockBlob {
    throw KeyFailureException("a name this module keeps for itself")
  }
}
private let lockAlgorithm = SecKeyAlgorithm.eciesEncryptionCofactorVariableIVX963SHA256AESGCM

/// A new Secure Enclave key for the lock (replacing any), whose private half signs nothing and only opens the lock's sealed copy after `.userPresence`.
private func makeLockKey() throws -> SecKey {
  if isSimulator {
    throw UnavailableException()
  }
  _ = SecItemDelete(keyQuery(lockAlias) as CFDictionary)
  var error: Unmanaged<CFError>?
  // `.userPresence`: biometry or the device passcode, asked on every use; `.privateKeyUsage` is the Secure Enclave's own flag.
  guard let access = SecAccessControlCreateWithFlags(
    kCFAllocatorDefault, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly, [.privateKeyUsage, .userPresence], &error)
  else {
    throw mapped(error?.takeRetainedValue())
  }
  let attributes: [String: Any] = [
    kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
    kSecAttrKeySizeInBits as String: 256,
    kSecAttrTokenID as String: kSecAttrTokenIDSecureEnclave,
    kSecPrivateKeyAttrs as String: [
      kSecAttrIsPermanent as String: true,
      kSecAttrApplicationTag as String: tag(lockAlias),
      kSecAttrAccessControl as String: access,
    ] as [String: Any],
  ]
  guard let key = SecKeyCreateRandomKey(attributes as CFDictionary, &error) else {
    throw mapped(error?.takeRetainedValue())
  }
  return key
}

private func lockKeepSecret(_ secret: Data, prompt: String) throws {
  let key = try makeLockKey()
  guard let publicKey = SecKeyCopyPublicKey(key), SecKeyIsAlgorithmSupported(publicKey, .encrypt, lockAlgorithm) else {
    lockForgetSecret()
    throw KeyFailureException("no lock public key")
  }
  var error: Unmanaged<CFError>?
  // Sealing to the public half asks nothing; the open below is what asks.
  guard let sealed = SecKeyCreateEncryptedData(publicKey, lockAlgorithm, secret as CFData, &error) as Data? else {
    lockForgetSecret()
    throw mapped(error?.takeRetainedValue())
  }
  do {
    try storeBlob(name: lockBlob, bytes: sealed)
    let back = try lockOpenSecret(prompt: prompt)
    guard back == secret else {
      throw KeyFailureException("the lock's copy did not open")
    }
  } catch {
    lockForgetSecret()
    throw error
  }
}

/// The lock's secret, after a fresh check on a new context (never reused): the key's access control is evaluated by the decryption itself.
private func lockOpenSecret(prompt: String, held: LAContext? = nil) throws -> Data {
  guard let sealed = try loadBlob(name: lockBlob) else {
    throw NoKeyException()
  }
  let context = held ?? LAContext()
  context.localizedReason = prompt
  defer {
    // a held context is the hold's to end; one made here is never reused
    if held == nil { context.invalidate() }
  }
  let key = try privateKey(alias: lockAlias, context: context)
  var error: Unmanaged<CFError>?
  guard let plain = SecKeyCreateDecryptedData(key, lockAlgorithm, sealed as CFData, &error) as Data? else {
    throw mapped(error?.takeRetainedValue())
  }
  return plain
}

private func lockForgetSecret() {
  _ = SecItemDelete(keyQuery(lockAlias) as CFDictionary)
  _ = SecItemDelete(BlobKeychain.query(lockBlob) as CFDictionary)
}
