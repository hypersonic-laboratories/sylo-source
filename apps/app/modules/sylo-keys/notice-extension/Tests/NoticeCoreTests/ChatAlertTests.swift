// What a chat's alert opens to in the notification extension, and when it shows the fixed words instead (backend API spec, rule 238; crypto objects
// spec, rule 382): the alert read from beside `aps` at its one size, the core's JSON of it checked, and the messages drawn lately kept by their id.
import Foundation
import XCTest

@testable import NoticeCore

private let now: UInt64 = 1_790_000_000_000
private let from = String(repeating: "A", count: 42) + "Q"
private let chat = "d." + String(repeating: "B", count: 42) + "w"
private let id = "AAECAwQFBgcICQoLDA0ODw"

/// Opens every alert to `json`, or to nothing, keeping what it was asked.
private final class FakeAlertOpener: AlertOpening {
  let json: String?
  var asked: [(Data, UInt64)] = []

  init(_ json: String?) {
    self.json = json
  }

  func open(alert: Data, now: UInt64) -> Data? {
    asked.append((alert, now))
    return json.map { Data($0.utf8) }
  }
}

/// A chat's push: its kind and its alert beside `aps`, as the backend sends it.
private func payload(kind: Any = "chat", alert: Any = String(repeating: "A", count: 3072)) -> [AnyHashable: Any] {
  ["aps": ["alert": ["body": "New message", "loc-key": "alert_chat"], "mutable-content": 1], "kind": kind, "alert": alert]
}

private func said(name: Any = "Sam Lee", words: Any = "See you at 7", from: Any = from, chat: Any = chat, id: Any = id) -> String {
  let object: [String: Any] = ["name": name, "words": words, "from": from, "chat": chat, "id": id, "at": now]
  return String(decoding: try! JSONSerialization.data(withJSONObject: object), as: UTF8.self)
}

final class ChatAlertTests: XCTestCase {
  func testAnAlertOpensToItsWordsUnderTheNameThePersonKeepsGroupedByItsChat() {
    let opener = FakeAlertOpener(said())
    let shown = ChatAlertContent.shown(userInfo: payload(), now: now, opener: opener)
    XCTAssertEqual(shown, ChatAlertShown(title: "Sam Lee", body: "See you at 7", thread: chat, from: from, id: id))
    XCTAssertEqual(opener.asked.count, 1)
    XCTAssertEqual(opener.asked.first?.0.count, 2304)
    XCTAssertEqual(opener.asked.first?.1, now)
  }

  func testOnlyAChatsPushWithAnAlertOfItsOneSizeIsOpened() {
    for userInfo in [payload(kind: "message"), payload(alert: "AQID"), payload(alert: 7), payload(alert: String(repeating: "A", count: 3071) + "*")] {
      let opener = FakeAlertOpener(said())
      XCTAssertNil(ChatAlertContent.shown(userInfo: userInfo, now: now, opener: opener))
      XCTAssertTrue(opener.asked.isEmpty)
    }
    XCTAssertTrue(ChatAlertContent.isChat(userInfo: payload()))
    XCTAssertFalse(ChatAlertContent.isChat(userInfo: payload(kind: "message")))
  }

  func testAnAlertThatDoesntOpenOrIsntTheCoresFormShowsTheFixedWords() {
    XCTAssertNil(ChatAlertContent.shown(userInfo: payload(), now: now, opener: FakeAlertOpener(nil)))
    for json in [
      said(name: ""), said(name: String(repeating: "n", count: 65)), said(name: 4), said(words: 4), said(from: "short"), said(chat: "c.x"),
      said(chat: "d.short"), said(id: "not an id"), #"{"name":"Sam"}"#, "[]", "",
    ] {
      XCTAssertNil(ChatAlertContent.shown(json: Data(json.utf8)), json)
    }
    // a member more than the core writes is refused too
    let extra = said().replacingOccurrences(of: "{", with: #"{"card":3,"#)
    XCTAssertNil(ChatAlertContent.shown(json: Data(extra.utf8)))
  }

  func testASenderThePushCarriedItselfIsTakenAway() {
    var userInfo = payload()
    userInfo["from"] = from
    let kept = ChatAlertContent.withoutSender(userInfo)
    XCTAssertNil(kept["from"])
    XCTAssertEqual(kept["kind"] as? String, "chat")
    XCTAssertNotNil(kept["alert"])
  }

  func testAGroupsChatNameAndEmptyWordsAreTaken() {
    let group = "g." + String(repeating: "C", count: 21) + "w"
    XCTAssertEqual(ChatAlertContent.shown(json: Data(said(words: "", chat: group).utf8))?.thread, group)
  }

  func testAMessageIsDrawnOnceIn150MinutesAndTheNewest1000AreKept() {
    var drawn: [String: UInt64] = [:]
    drawn = AlertRepeats.drawing(id, in: drawn, now: now)
    XCTAssertTrue(AlertRepeats.wasDrawn(id, in: drawn, now: now + 150 * 60_000))
    XCTAssertFalse(AlertRepeats.wasDrawn(id, in: drawn, now: now + 150 * 60_000 + 1))
    XCTAssertFalse(AlertRepeats.wasDrawn("other", in: drawn, now: now))
    for index in 0..<1000 {
      drawn = AlertRepeats.drawing("m\(index)", in: drawn, now: now + 1 + UInt64(index))
    }
    XCTAssertEqual(drawn.count, 1000)
    // the oldest went first: the one drawn before the thousand others
    XCTAssertFalse(AlertRepeats.wasDrawn(id, in: drawn, now: now + 2000))
    XCTAssertTrue(AlertRepeats.wasDrawn("m999", in: drawn, now: now + 2000))
  }
}
