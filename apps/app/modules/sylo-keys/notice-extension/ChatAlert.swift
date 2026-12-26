// What an iPhone's notification extension does with a chat's alert (backend API spec, rule 238; crypto objects spec, rule 382), apart from the keychain
// and the crypto core: reads the alert beside `aps`, hands it to whatever opens alerts with the alert keys the app keeps (AlertOpener.swift), checks what
// comes back, and says what the notification shows. The core has checked the alert by then: who sent it, to whom, in which chat, and when. The name is
// the one the person's own device keeps for the sender, never one an alert brought. Anything that doesn't pass gives nil, and the extension then shows the
// push as it came: "New message". Nothing here keeps a card's number, or anything else an alert said but the message's id (AlertRepeats).
import Foundation

/// Opens a chat's alert: the core's JSON of what it says, or nil when it doesn't open (no alert keys yet, or none since the phone started; another
/// account's; a sender not among the person's contacts; tampered with; more than 75 minutes from this phone's clock).
protocol AlertOpening {
  func open(alert: Data, now: UInt64) -> Data?
}

/// What the notification shows in place of the fixed words.
struct ChatAlertShown: Equatable {
  /// The sender's name, as the title.
  let title: String
  /// The message's first words.
  let body: String
  /// The chat, which the notifications of one chat are grouped by.
  let thread: String
  /// The sender's account (base64url), which a tap opens their chat with (src/core/notifications/notifications-core.ts `tappedChatLink`).
  let from: String
  /// The message's id (base64url), which is drawn once.
  let id: String
}

/// The chat messages this extension drew lately, by the message's id (the chats spec's alerts: the newest 1,000 for 150 minutes), kept in the extension's
/// own container apart from the notices' ids (`NoticeRepeats`), which our server picks: each id with when it was drawn, in ms since the epoch.
/// A list of the ids drawn lately: the notices' (`NoticeRepeats`) and the chat messages' (`AlertRepeats`).
protocol DrawnIds {
  static func wasDrawn(_ id: String, in drawn: [String: UInt64], now: UInt64) -> Bool
  static func drawing(_ id: String, in drawn: [String: UInt64], now: UInt64) -> [String: UInt64]
}

extension NoticeRepeats: DrawnIds {}

enum AlertRepeats: DrawnIds {
  static let maxKept = 1000
  /// An alert opens only within 75 minutes of its time either way, so in 150 minutes no copy of one drawn can still open.
  static let keptMs: UInt64 = 150 * 60_000

  static func wasDrawn(_ id: String, in drawn: [String: UInt64], now: UInt64) -> Bool {
    guard let at = drawn[id] else {
      return false
    }
    return (now >= at ? now - at : at - now) <= keptMs
  }

  /// `drawn` with `id` drawn at `now`, less what is older than `keptMs` and, past `maxKept`, the oldest.
  static func drawing(_ id: String, in drawn: [String: UInt64], now: UInt64) -> [String: UInt64] {
    var kept = drawn.filter { (now >= $0.value ? now - $0.value : $0.value - now) <= keptMs }
    kept[id] = now
    if kept.count > maxKept {
      let others = kept.filter { $0.key != id }.sorted { $0.value < $1.value || ($0.value == $1.value && $0.key < $1.key) }
      for old in others.prefix(kept.count - maxKept) {
        kept.removeValue(forKey: old.key)
      }
    }
    return kept
  }
}

enum ChatAlertContent {
  /// The size of every chat's alert: it is padded to one size.
  static let alertBytes = 2304
  /// The most a name holds (a card's, 64 code points) and the most the words do (the core's 240 characters, 700 bytes).
  static let nameChars = 64
  static let wordsChars = 700

  /// `userInfo` with no `from`: only a sender the alert keys named may stand beside `kind`, never one a push carried in itself (a backend that put one
  /// there, kept through a failure or a repeat, would have a tap open a chat with whoever it named).
  static func withoutSender(_ userInfo: [AnyHashable: Any]) -> [AnyHashable: Any] {
    var kept = userInfo
    kept.removeValue(forKey: "from")
    return kept
  }

  /// Whether a push is a chat's alert: its kind, beside `aps`.
  static func isChat(userInfo: [AnyHashable: Any]) -> Bool {
    userInfo["kind"] as? String == "chat"
  }

  /// What a chat's alert shows at `now` (ms since the epoch), or nil for the fixed words.
  static func shown(userInfo: [AnyHashable: Any], now: UInt64, opener: AlertOpening) -> ChatAlertShown? {
    guard isChat(userInfo: userInfo), let encoded = userInfo["alert"] as? String, let alert = NoticeContent.base64url(encoded),
      alert.count == alertBytes, let opened = opener.open(alert: alert, now: now)
    else {
      return nil
    }
    return shown(json: opened)
  }

  /// What the core's JSON of an opened alert says, or nil for anything that isn't its form.
  static func shown(json: Data) -> ChatAlertShown? {
    guard let object = try? JSONSerialization.jsonObject(with: json), let said = object as? [String: Any],
      Set(said.keys) == ["name", "words", "from", "chat", "id", "at"],
      let name = said["name"] as? String, (1...nameChars).contains(name.unicodeScalars.count),
      let words = said["words"] as? String, words.unicodeScalars.count <= wordsChars,
      let from = said["from"] as? String, isAccount(from),
      let chat = said["chat"] as? String, isChat(chat),
      let id = said["id"] as? String, NoticeContent.isId(id),
      said["at"] is NSNumber
    else {
      return nil
    }
    return ChatAlertShown(title: name, body: words, thread: chat, from: from, id: id)
  }

  /// An account id: 32 bytes in unpadded base64url.
  private static func isAccount(_ value: String) -> Bool {
    value.utf8.count == 43 && NoticeContent.isId(value)
  }

  /// A chat's name: `d.` and 32 bytes, or `g.` and 16, in unpadded base64url.
  private static func isChat(_ value: String) -> Bool {
    if value.hasPrefix("d.") {
      return isAccount(String(value.dropFirst(2)))
    }
    if value.hasPrefix("g.") {
      let id = String(value.dropFirst(2))
      return id.utf8.count == 22 && NoticeContent.isId(id)
    }
    return false
  }
}
