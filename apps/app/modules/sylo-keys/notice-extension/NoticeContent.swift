// What an iPhone's notification extension does with a push (backend API spec, rule 109), apart from the keychain and the crypto core: reads the
// notice's id and envelope beside `aps`, hands them to whatever opens envelopes, checks what comes back as the app's notice schema does
// (packages/protocol/src/client/notice.ts) and for its time, and says what the alert shows. Anything that doesn't pass gives nil, and the
// extension then shows the fixed words the push carried: a notice that can't be opened here is no reason to hear nothing.
import Foundation

/// Opens a notice's envelope: the notice's padded JSON, or nil when it doesn't open (no keys before the first unlock since the phone started,
/// another account's, tampered with, an epoch past its end).
protocol NoticeOpening {
  func open(id: String, envelope: Data, now: UInt64) -> Data?
}

/// What the alert shows in place of the fixed words.
struct NoticeAlert: Equatable {
  let title: String
  let body: String
  /// The conversation the alert is grouped by: the main chat, or a side chat by its id.
  let thread: String
  /// The kind a tap on the alert hands the app in place of the push's own: `task` for an app's notice, which draws as a task's line and so
  /// opens the person's tasks as one does (the push says `message`, as rule 108 asks for it); nil to keep the push's.
  var tap: String? = nil
}

/// The notices this extension drew lately (rule 109: one drawn already, the same `nid`, is not drawn again), kept in the extension's own
/// container and never the shared keychain group, which holds only the item and the key: each id with when it was drawn, in ms since the epoch.
enum NoticeRepeats {
  /// The most ids kept: a burst of notices is a few, and the push services collapse them under `sylo` besides.
  static let maxKept = 64
  /// How long an id is kept: a notice opens only within 75 minutes of its `at` either way, so a repeat can come at most twice that after the
  /// first draw.
  static let keptMs: UInt64 = 2 * NoticeContent.maxAgeMs

  /// Whether `id` was drawn within `keptMs` of `now`, by `drawn`.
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

enum NoticeContent {
  /// How far a notice's `at` may be from the phone's clock, either way, before the fixed words are shown (`NOTICE_MAX_AGE_MS`).
  static let maxAgeMs: UInt64 = 75 * 60_000
  static let maxItems = 5
  static let itemChars = 240
  static let lineChars = 160
  static let nameChars = 40
  static let appTitleChars = 40
  static let appBodyChars = 160
  static let maxAppId = 24

  /// The alert a push's payload opens to at `now` (ms since the epoch), or nil for the fixed words.
  static func alert(userInfo: [AnyHashable: Any], now: UInt64, opener: NoticeOpening) -> NoticeAlert? {
    guard let id = userInfo["nid"] as? String, isId(id), let encoded = userInfo["notice"] as? String,
      let envelope = base64url(encoded), !envelope.isEmpty, envelope.count <= 2304
    else {
      return nil
    }
    guard let opened = opener.open(id: id, envelope: envelope, now: now) else {
      return nil
    }
    return alert(json: opened, now: now)
  }

  /// The alert an opened notice's JSON says, or nil when it isn't a notice of the schema or its `at` is more than 75 minutes from `now`.
  static func alert(json: Data, now: UInt64) -> NoticeAlert? {
    guard let object = try? JSONSerialization.jsonObject(with: json), let notice = object as? [String: Any] else {
      return nil
    }
    guard let version = notice["v"] as? NSNumber, isInteger(version), version.intValue == 1, let kind = notice["kind"] as? String,
      let agent = words(notice["agent"], nameChars), let at = time(notice["at"])
    else {
      return nil
    }
    // Sealed long before or after the phone's clock: a replay of an old notice, or a clock far off. Either way the fixed words.
    guard (now >= at ? now - at : at - now) <= maxAgeMs else {
      return nil
    }
    let common: Set<String> = ["v", "kind", "agent", "at"]
    switch kind {
    case "message":
      guard only(notice, common.union(["thread", "items"])), let thread = thread(notice), let items = notice["items"] as? [Any],
        (1...maxItems).contains(items.count)
      else {
        return nil
      }
      var lines: [String] = []
      for item in items {
        guard let item = item as? [String: Any], only(item, ["seq", "text"]), let seq = item["seq"] as? NSNumber,
          isInteger(seq), seq.int64Value >= 1, let text = words(item["text"], itemChars)
        else {
          return nil
        }
        lines.append(text)
      }
      return NoticeAlert(title: agent, body: lines.joined(separator: "\n"), thread: thread)
    case "card":
      guard only(notice, common.union(["thread", "ask", "session", "text"])), let thread = thread(notice), optionalId(notice["ask"]),
        optionalSession(notice["session"]), let text = words(notice["text"], lineChars)
      else {
        return nil
      }
      return NoticeAlert(title: agent, body: text, thread: thread)
    case "task":
      guard only(notice, common.union(["thread", "text"])), let thread = thread(notice), let text = words(notice["text"], lineChars) else {
        return nil
      }
      return NoticeAlert(title: agent, body: text, thread: thread)
    case "app":
      // An app's notice draws as a task's line: the app's name as the Hub's signed entry gives it, a colon and the title it chose, and the
      // body under that (apps/app notice-task.ts `specOf`).
      guard only(notice, common.union(["app", "from", "title", "body"])), let app = notice["app"] as? String, isAppId(app),
        let from = words(notice["from"], appTitleChars), let title = words(notice["title"], appTitleChars)
      else {
        return nil
      }
      var body = "\(from): \(title)"
      if notice["body"] != nil {
        guard let more = words(notice["body"], appBodyChars) else {
          return nil
        }
        body += "\n\(more)"
      }
      return NoticeAlert(title: agent, body: body, thread: "main", tap: "task")
    default:
      return nil
    }
  }

  /// A notice's id, or a chat's: 1 to 64 characters of base64url's alphabet.
  static func isId(_ value: String) -> Bool {
    let bytes = Array(value.utf8)
    return (1...64).contains(bytes.count) && bytes.allSatisfy { isAlphanumeric($0) || $0 == UInt8(ascii: "-") || $0 == UInt8(ascii: "_") }
  }

  /// Unpadded base64url, as rule 109 carries the envelope; nil for anything else.
  static func base64url(_ text: String) -> Data? {
    guard text.utf8.allSatisfy({ isAlphanumeric($0) || $0 == UInt8(ascii: "-") || $0 == UInt8(ascii: "_") }), text.count % 4 != 1 else {
      return nil
    }
    let standard = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    return Data(base64Encoded: standard + String(repeating: "=", count: (4 - standard.count % 4) % 4))
  }

  private static func isAlphanumeric(_ byte: UInt8) -> Bool {
    (UInt8(ascii: "a")...UInt8(ascii: "z")).contains(byte) || (UInt8(ascii: "A")...UInt8(ascii: "Z")).contains(byte)
      || (UInt8(ascii: "0")...UInt8(ascii: "9")).contains(byte)
  }

  /// A JSON number that is a whole number, never a boolean (which `JSONSerialization` gives as an `NSNumber` too).
  private static func isInteger(_ number: NSNumber) -> Bool {
    CFGetTypeID(number) != CFBooleanGetTypeID() && number.doubleValue.rounded() == number.doubleValue
  }

  private static func time(_ value: Any?) -> UInt64? {
    guard let number = value as? NSNumber, isInteger(number), number.doubleValue >= 0, number.doubleValue <= 9_007_199_254_740_991 else {
      return nil
    }
    return number.uint64Value
  }

  /// Text of 1 to `max` code points.
  private static func words(_ value: Any?, _ max: Int) -> String? {
    guard let text = value as? String, (1...max).contains(text.unicodeScalars.count) else {
      return nil
    }
    return text
  }

  /// Whether `object` holds no member but `allowed`: the schema's objects are strict.
  private static func only(_ object: [String: Any], _ allowed: Set<String>) -> Bool {
    Set(object.keys).isSubset(of: allowed)
  }

  /// The chat a notice names, "main" when it names none; nil for one that isn't an id.
  private static func thread(_ notice: [String: Any]) -> String? {
    guard let value = notice["thread"] else {
      return "main"
    }
    guard let thread = value as? String, isId(thread) else {
      return nil
    }
    return thread
  }

  private static func optionalId(_ value: Any?) -> Bool {
    guard let value else {
      return true
    }
    return (value as? String).map(isId) ?? false
  }

  /// A Remote session's key: `r` and 16 hex digits, or a UUID in lower case (`REMOTE_SESSION_KEY`).
  private static func optionalSession(_ value: Any?) -> Bool {
    guard let value else {
      return true
    }
    guard let key = value as? String else {
      return false
    }
    return key.range(of: "^(?:r[0-9a-f]{16}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$", options: .regularExpression) != nil
  }

  private static func isAppId(_ value: String) -> Bool {
    (1...maxAppId).contains(value.count) && value.range(of: "^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$", options: .regularExpression) != nil
  }
}
