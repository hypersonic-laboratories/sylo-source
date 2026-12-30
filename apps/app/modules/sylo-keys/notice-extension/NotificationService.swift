// The notification service extension (backend API spec, rule 109): iOS hands it each push that carries `mutable-content`, and shows what it
// gives back. With a sealed notice it opens beside `aps`, the alert says the notice's words under the Sylo's name; with anything else (no
// notice, no keys yet since the phone started, another account's, tampered with, more than 75 minutes from this phone's clock, one it drew
// already, or out of time) it shows the push as it came, the fixed words for its kind. A chat's alert (kind `chat`, `alert` beside `aps`) opens with
// the alert keys instead, and shows its sender's name and words (ChatAlert.swift). It reads only the shared group's items (NoticeKeychain.swift), never
// the app's own group, which its entitlements don't name; the ids it drew lately stay in its own defaults.
import UserNotifications

final class NotificationService: UNNotificationServiceExtension {
  /// Where the ids of the notices drawn lately are kept (NoticeRepeats), in the extension's own container.
  private static let drawnKey = "im.sylo.notice.drawn"
  /// Where the ids of the chat messages drawn lately are kept (AlertRepeats), apart from the notices'.
  private static let alertsDrawnKey = "im.sylo.alert.drawn"

  private let lock = NSLock()
  /// Held around each look at a list of ids drawn and its write: iOS may run more than one instance of the extension at once in its process, and two
  /// copies of one push must not both find their id missing. One for the whole process, not one for each instance.
  private static let drawnLock = NSLock()
  private var deliver: ((UNNotificationContent) -> Void)?
  private var fixed: UNNotificationContent?

  override func didReceive(_ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
    let isChat = ChatAlertContent.isChat(userInfo: request.content.userInfo)
    lock.lock()
    deliver = contentHandler
    // a chat's push as it came names no sender: whatever `from` a backend put beside `kind` goes before it can be shown or tapped
    fixed = isChat ? Self.withoutSender(request.content) : request.content
    lock.unlock()
    let now = UInt64(max(0, Date().timeIntervalSince1970 * 1000))
    let defaults = UserDefaults.standard
    if isChat {
      finish(chatContent(request.content, now: now, defaults: defaults))
      return
    }
    // A notice drawn already (the same `nid`, sent twice) shows the fixed words, not its words again.
    if let id = request.content.userInfo["nid"] as? String, Self.wasDrawn(id, key: Self.drawnKey, defaults: defaults, now: now, repeats: NoticeRepeats.self) {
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
    // looked up again and kept under the lock: another instance may have drawn it while this one opened it
    if !Self.draws(id, key: Self.drawnKey, defaults: defaults, now: now, repeats: NoticeRepeats.self) {
      finish(request.content)
      return
    }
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

  /// What a chat's alert shows (ChatAlert.swift): the sender's name over the words, grouped by its chat, with the sender beside `kind` for a tap to
  /// open their chat; the push as it came, "New message", for anything that fails. A message drawn already shows the fixed words: its id is looked up
  /// and kept before any of its words are drawn. iOS itself hides the words where the person turned previews off.
  private func chatContent(_ pushed: UNNotificationContent, now: UInt64, defaults: UserDefaults) -> UNNotificationContent {
    guard let group = NoticeKeychain.group(),
      let shown = ChatAlertContent.shown(userInfo: pushed.userInfo, now: now, opener: KeychainAlertOpener(group: group)),
      let content = Self.withoutSender(pushed).mutableCopy() as? UNMutableNotificationContent,
      Self.draws(shown.id, key: Self.alertsDrawnKey, defaults: defaults, now: now, repeats: AlertRepeats.self)
    else {
      return Self.withoutSender(pushed)
    }
    content.title = shown.title
    if let subtitle = shown.subtitle {
      content.subtitle = subtitle
    }
    if !shown.body.isEmpty {
      content.body = shown.body
    }
    content.threadIdentifier = shown.thread
    // a group's alert names no sender beside `kind` but its group's id, which names nobody: its tap opens the group
    var userInfo = content.userInfo
    if let from = shown.from {
      userInfo["from"] = from
    } else if shown.thread.hasPrefix("g.") {
      userInfo["group"] = String(shown.thread.dropFirst(2))
    }
    content.userInfo = userInfo
    return content
  }

  /// `content` with no `from` beside `kind`: only a sender the alert keys named may go there (`chatContent`).
  private static func withoutSender(_ content: UNNotificationContent) -> UNNotificationContent {
    guard content.userInfo["from"] != nil || content.userInfo["group"] != nil, let copy = content.mutableCopy() as? UNMutableNotificationContent else {
      return content
    }
    copy.userInfo = ChatAlertContent.withoutSender(copy.userInfo)
    return copy
  }

  /// Whether `id` was drawn lately, by the list under `key`.
  private static func wasDrawn(_ id: String, key: String, defaults: UserDefaults, now: UInt64, repeats: DrawnIds.Type) -> Bool {
    drawnLock.lock()
    defer { drawnLock.unlock() }
    return repeats.wasDrawn(id, in: drawn(defaults, key: key), now: now)
  }

  /// Keeps `id` as drawn under `key` and says true, or says false where it was drawn already: the look and the write in one hold of the lock.
  private static func draws(_ id: String, key: String, defaults: UserDefaults, now: UInt64, repeats: DrawnIds.Type) -> Bool {
    drawnLock.lock()
    defer { drawnLock.unlock() }
    let drawn = drawn(defaults, key: key)
    if repeats.wasDrawn(id, in: drawn, now: now) {
      return false
    }
    defaults.set(repeats.drawing(id, in: drawn, now: now).mapValues { NSNumber(value: $0) }, forKey: key)
    return true
  }

  /// The ids drawn lately under `key`, from the extension's own defaults: none when they can't be read (before the first unlock, which opens nothing anyway).
  private static func drawn(_ defaults: UserDefaults, key: String) -> [String: UInt64] {
    guard let stored = defaults.dictionary(forKey: key) else {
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
