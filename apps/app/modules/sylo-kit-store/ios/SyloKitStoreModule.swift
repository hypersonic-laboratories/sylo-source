// The Emergency Kit's words in iCloud Keychain (see ../index.ts): one generic-password item per account, synchronizable so Apple's end-to-end
// encrypted Keychain sync carries it to the person's other devices and a new iPhone, readable only while the phone is unlocked, and kept when
// the app is deleted. Nothing here logs, and no error quotes the words.
import ExpoModulesCore
import Foundation
import Security
import UIKit

private let service = "im.sylo.kit"

final class StoreFailureException: Exception {
  override var reason: String { "the Keychain did not take it" }
}

final class BadAccountException: Exception {
  override var reason: String { "not an account" }
}

// An account is the base64url of 32 bytes; anything else is not one of ours.
private func checked(_ account: String) throws -> String {
  let allowed = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-")
  guard !account.isEmpty, account.count <= 64, account.unicodeScalars.allSatisfy({ allowed.contains($0) }) else {
    throw BadAccountException()
  }
  return account
}

// Any synchronizable setting, so the item is found whether or not it has synced yet, and deleted either way.
private func query(_ account: String) -> [String: Any] {
  [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: service,
    kSecAttrAccount as String: account,
    kSecAttrSynchronizable as String: kSecAttrSynchronizableAny,
  ]
}

// Whether the foreground window scene is being recorded, mirrored or AirPlayed: the scene's own capture state on iOS 17 and later (what the system
// says about this scene's content), or the screen's `isCaptured` (all iOS versions; UIScreen.main is deprecated, so the scene's screen). Either one
// covers the words. False when there is no scene.
private func isScreenCaptured() -> Bool {
  guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first else { return false }
  if #available(iOS 17.0, *), scene.traitCollection.sceneCaptureState == .active { return true }
  return scene.screen.isCaptured
}

public class SyloKitStoreModule: Module {
  private var observer: NSObjectProtocol?

  public func definition() -> ModuleDefinition {
    Name("SyloKitStore")

    // Fires when the screen starts or stops being recorded, mirrored or AirPlayed: the words are covered while it is.
    Events("onCaptureChange")

    OnStartObserving {
      self.observer = NotificationCenter.default.addObserver(forName: UIScreen.capturedDidChangeNotification, object: nil, queue: .main) { [weak self] _ in
        self?.sendEvent("onCaptureChange", ["captured": isScreenCaptured()])
      }
    }

    OnStopObserving {
      if let observer = self.observer {
        NotificationCenter.default.removeObserver(observer)
        self.observer = nil
      }
    }

    AsyncFunction("isCaptured") { () -> Bool in
      isScreenCaptured()
    }.runOnQueue(.main)

    AsyncFunction("availability") { () -> String in
      // There is no way to ask whether iCloud Keychain is on; the item is made synchronizable and syncs when it is.
      "synced"
    }

    AsyncFunction("save") { (account: String, words: String) -> String in
      let name = try checked(account)
      let data = Data(words.utf8)
      let changes: [String: Any] = [
        kSecValueData as String: data,
        kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlocked,
      ]
      // An existing item is updated in place, so a failed write never loses the words it had.
      var status = SecItemUpdate(query(name) as CFDictionary, changes as CFDictionary)
      if status == errSecItemNotFound {
        var item = query(name)
        item[kSecAttrSynchronizable as String] = true
        item.merge(changes) { _, new in new }
        status = SecItemAdd(item as CFDictionary, nil)
      }
      guard status == errSecSuccess else { throw StoreFailureException() }
      return "synced"
    }

    AsyncFunction("find") { (account: String) -> String? in
      let name = try checked(account)
      var item = query(name)
      item[kSecReturnData as String] = true
      item[kSecMatchLimit as String] = kSecMatchLimitOne
      var result: CFTypeRef?
      let status = SecItemCopyMatching(item as CFDictionary, &result)
      if status == errSecItemNotFound { return nil }
      guard status == errSecSuccess, let data = result as? Data else { throw StoreFailureException() }
      return String(data: data, encoding: .utf8)
    }

    AsyncFunction("forget") { (account: String) in
      let name = try checked(account)
      let status = SecItemDelete(query(name) as CFDictionary)
      guard status == errSecSuccess || status == errSecItemNotFound else { throw StoreFailureException() }
    }

    // A file the app wrote for the share sheet (the Kit's PDF): complete protection, so it can't be read while the phone is locked.
    AsyncFunction("protectFile") { (uri: String) in
      guard let url = URL(string: uri), url.isFileURL else { throw StoreFailureException() }
      try FileManager.default.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: url.path)
    }

    // iOS has no flag to stop a screenshot; the app switcher is covered in JavaScript.
    Function("setSecure") { (_: Bool) in }
  }
}
