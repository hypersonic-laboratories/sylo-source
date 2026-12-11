// The notification service extension (backend API spec, rule 109): iOS hands it each push that carries `mutable-content`, and shows what it
// gives back. With a sealed notice it opens beside `aps`, the alert says the notice's words under the Sylo's name; with anything else (no
// notice, no keys yet since the phone started, another account's, tampered with, more than 75 minutes from this phone's clock, one it drew
// already, or out of time) it shows the push as it came, the fixed words for its kind. It reads only the shared group's two items
// (NoticeKeychain.swift), never the app's own group, which its entitlements don't name; the ids it drew lately stay in its own defaults.
import UserNotifications

final class NotificationService: UNNotificationServiceExtension {
  /// Where the ids of the notices drawn lately are kept (NoticeRepeats), in the extension's own container.
  private static let drawnKey = "im.sylo.notice.drawn"

  private let lock = NSLock()
  private var deliver: ((UNNotificationContent) -> Void)?
  private var fixed: UNNotificationContent?

  override func didReceive(_ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
    lock.lock()
    deliver = contentHandler
    fixed = request.content
    lock.unlock()
    let now = UInt64(max(0, Date().timeIntervalSince1970 * 1000))
    let defaults = UserDefaults.standard
    let drawn = Self.drawn(defaults)
    // A notice drawn already (the same `nid`, sent twice) shows the fixed words, not its words again.
    if let id = request.content.userInfo["nid"] as? String, NoticeRepeats.wasDrawn(id, in: drawn, now: now) {
      finish(request.content)
      return
    }
    guard let group = NoticeKeychain.group(),
      let alert = NoticeContent.alert(userInfo: request.content.userInfo, now: now, opener: KeychainNoticeOpener(group: group)),
      let id = request.content.userInfo["nid"] as? String,
      let content = request.content.mutableCopy() as? UNMutableNotificationContent
    else {
      finish(request.content)
      return
    }
    defaults.set(NoticeRepeats.drawing(id, in: drawn, now: now).mapValues { NSNumber(value: $0) }, forKey: Self.drawnKey)
    content.title = alert.title
    content.body = alert.body
    content.threadIdentifier = alert.thread
    if let tap = alert.tap {
      var userInfo = content.userInfo
      userInfo["kind"] = tap
      content.userInfo = userInfo
    }
    finish(content)
  }

  /// The ids drawn lately, from the extension's own defaults: none when they can't be read (before the first unlock, which opens nothing anyway).
  private static func drawn(_ defaults: UserDefaults) -> [String: UInt64] {
    guard let stored = defaults.dictionary(forKey: drawnKey) else {
      return [:]
    }
    return stored.compactMapValues { ($0 as? NSNumber)?.uint64Value }
  }

  // iOS is about to end the extension: the push as it came, the fixed words, rather than nothing.
  override func serviceExtensionTimeWillExpire() {
    lock.lock()
    let content = fixed
    lock.unlock()
    if let content {
      finish(content)
    }
  }

  /// Hands `content` to iOS once: whichever of the open and the deadline comes first.
  private func finish(_ content: UNNotificationContent) {
    lock.lock()
    let handler = deliver
    deliver = nil
    lock.unlock()
    handler?(content)
  }
}
