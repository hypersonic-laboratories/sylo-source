// What a push opens to in the notification extension, and when it shows the fixed words instead (backend API spec, rule 109): the notice's id
// and envelope read from beside `aps`, the opened JSON checked as the app's notice schema checks it, and its time within 75 minutes.
import Foundation
import XCTest

@testable import NoticeCore

private let now: UInt64 = 1_790_000_000_000
private let nid = "AAECAwQFBgcICQoLDA0ODw"

/// Opens every envelope to `json`, or to nothing (no keys since the phone started, another account's, tampered with), keeping what it was asked.
private final class FakeOpener: NoticeOpening {
  let json: String?
  var asked: [(String, Data, UInt64)] = []

  init(_ json: String?) {
    self.json = json
  }

  func open(id: String, envelope: Data, now: UInt64) -> Data? {
    asked.append((id, envelope, now))
    return json.map { Data($0.utf8) }
  }
}

private func payload(nid: Any = nid, notice: Any = "AQID") -> [AnyHashable: Any] {
  ["aps": ["alert": ["body": "Your Sylo has a message"], "mutable-content": 1], "kind": "message", "nid": nid, "notice": notice]
}

private func alert(_ json: String, at: UInt64 = now) -> NoticeAlert? {
  NoticeContent.alert(userInfo: payload(), now: at, opener: FakeOpener(json))
}

final class NoticeContentTests: XCTestCase {
  func testAMessageOpensToItsWordsUnderTheSylosNameGroupedByItsChat() {
    let opener = FakeOpener(#"{"v":1,"kind":"message","agent":"Pip","at":1790000000000,"thread":"side1","items":[{"seq":4,"text":"Hi"},{"seq":5,"text":"Ready?"}]}   "#)
    let opened = NoticeContent.alert(userInfo: payload(), now: now, opener: opener)
    XCTAssertEqual(opened, NoticeAlert(title: "Pip", body: "Hi\nReady?", thread: "side1"))
    XCTAssertEqual(opener.asked.count, 1)
    XCTAssertEqual(opener.asked.first?.0, nid)
    XCTAssertEqual(opener.asked.first?.1, Data([1, 2, 3]))
    XCTAssertEqual(opener.asked.first?.2, now)
  }

  func testACardATaskAndAnAppsNoticeOpenToTheirLines() {
    XCTAssertEqual(
      alert(#"{"v":1,"kind":"card","agent":"Pip","at":1790000000000,"ask":"a1","session":"r0123456789abcdef","text":"Pay the plumber?"}"#),
      NoticeAlert(title: "Pip", body: "Pay the plumber?", thread: "main"))
    XCTAssertEqual(
      alert(#"{"v":1,"kind":"task","agent":"Pip","at":1790000000000,"text":"Booked the table"}"#),
      NoticeAlert(title: "Pip", body: "Booked the table", thread: "main"))
    XCTAssertEqual(
      alert(#"{"v":1,"kind":"app","agent":"Pip","at":1790000000000,"app":"weather","from":"Weather","title":"Rain at 4","body":"Take a coat"}"#),
      NoticeAlert(title: "Pip", body: "Weather: Rain at 4\nTake a coat", thread: "main", tap: "task"))
  }

  func testWhatDoesntOpenShowsTheFixedWords() {
    // Locked since the phone started, another account's, or tampered with: the opener gives nothing.
    XCTAssertNil(NoticeContent.alert(userInfo: payload(), now: now, opener: FakeOpener(nil)))
    // No notice beside `aps`, or one that isn't base64url, or an id that isn't one: nothing is even asked.
    for broken in [payload(nid: "not an id"), payload(notice: "AQ=="), payload(notice: "A"), payload(notice: 7), ["aps": [:], "kind": "message"]] {
      let opener = FakeOpener("{}")
      XCTAssertNil(NoticeContent.alert(userInfo: broken, now: now, opener: opener))
      XCTAssertTrue(opener.asked.isEmpty)
    }
  }

  func testANoticeMoreThan75MinutesFromThisPhonesClockEitherWayShowsTheFixedWords() {
    let json = #"{"v":1,"kind":"task","agent":"Pip","at":1790000000000,"text":"Done"}"#
    let limit: UInt64 = 75 * 60_000
    XCTAssertNotNil(alert(json, at: now + limit))
    XCTAssertNotNil(alert(json, at: now - limit))
    XCTAssertNil(alert(json, at: now + limit + 1))
    XCTAssertNil(alert(json, at: now - limit - 1))
  }

  func testWhatIsntANoticeOfTheSchemaShowsTheFixedWords() {
    let refused = [
      #"{"v":2,"kind":"task","agent":"Pip","at":1790000000000,"text":"Done"}"#,
      #"{"v":true,"kind":"task","agent":"Pip","at":1790000000000,"text":"Done"}"#,
      #"{"v":1,"kind":"task","agent":"Pip","at":1790000000000,"text":"Done","url":"https://example.com"}"#,
      #"{"v":1,"kind":"task","agent":"","at":1790000000000,"text":"Done"}"#,
      #"{"v":1,"kind":"task","agent":"Pip","at":-1,"text":"Done"}"#,
      #"{"v":1,"kind":"task","agent":"Pip","at":1790000000000.5,"text":"Done"}"#,
      #"{"v":1,"kind":"task","agent":"Pip","at":1790000000000,"text":"\#(String(repeating: "x", count: 161))"}"#,
      #"{"v":1,"kind":"message","agent":"Pip","at":1790000000000,"items":[]}"#,
      #"{"v":1,"kind":"message","agent":"Pip","at":1790000000000,"items":[{"seq":0,"text":"Hi"}]}"#,
      #"{"v":1,"kind":"message","agent":"Pip","at":1790000000000,"thread":"a b","items":[{"seq":1,"text":"Hi"}]}"#,
      #"{"v":1,"kind":"card","agent":"Pip","at":1790000000000,"session":"../remote","text":"Yes?"}"#,
      #"{"v":1,"kind":"app","agent":"Pip","at":1790000000000,"app":"Weather","from":"Weather","title":"Rain"}"#,
      #"{"v":1,"kind":"login","agent":"Pip","at":1790000000000,"text":"Done"}"#,
      #"[1,2,3]"#,
      #"not json"#,
    ]
    for json in refused {
      XCTAssertNil(alert(json), json)
    }
    // Text is counted in code points, as the schema counts it: 160 emoji are a line, 161 are not.
    XCTAssertNotNil(alert(#"{"v":1,"kind":"task","agent":"Pip","at":1790000000000,"text":"\#(String(repeating: "🙂", count: 160))"}"#))
  }

  func testBase64urlIsReadUnpaddedAsRule109CarriesIt() {
    XCTAssertEqual(NoticeContent.base64url("AQID"), Data([1, 2, 3]))
    XCTAssertEqual(NoticeContent.base64url("-_8"), Data([0xfb, 0xff]))
    XCTAssertNil(NoticeContent.base64url("AQ=="))
    XCTAssertNil(NoticeContent.base64url("A+/B"))
  }

  func testOnlyAnAppsNoticeTapsAsATaskSoItOpensThePersonsTasks() {
    XCTAssertEqual(alert(#"{"v":1,"kind":"app","agent":"Pip","at":1790000000000,"app":"weather","from":"Weather","title":"Rain at 4"}"#)?.tap, "task")
    XCTAssertNil(alert(#"{"v":1,"kind":"task","agent":"Pip","at":1790000000000,"text":"Booked the table"}"#)?.tap)
    XCTAssertNil(alert(#"{"v":1,"kind":"message","agent":"Pip","at":1790000000000,"items":[{"seq":1,"text":"Hi"}]}"#)?.tap)
  }

  func testANoticeDrawnAlreadyIsNotDrawnAgainWhileItCouldStillOpen() {
    let drawn = NoticeRepeats.drawing(nid, in: [:], now: now)
    XCTAssertTrue(NoticeRepeats.wasDrawn(nid, in: drawn, now: now + 60_000))
    XCTAssertTrue(NoticeRepeats.wasDrawn(nid, in: drawn, now: now + NoticeRepeats.keptMs))
    XCTAssertFalse(NoticeRepeats.wasDrawn("other", in: drawn, now: now))
    // Past twice the 75 minutes it can no longer open anyway, so it is forgotten.
    XCTAssertFalse(NoticeRepeats.wasDrawn(nid, in: drawn, now: now + NoticeRepeats.keptMs + 1))
    XCTAssertEqual(NoticeRepeats.drawing("next", in: drawn, now: now + NoticeRepeats.keptMs + 1), ["next": now + NoticeRepeats.keptMs + 1])
  }

  func testTheIdsKeptAreBoundedDroppingTheOldest() {
    var drawn: [String: UInt64] = [:]
    for index in 0..<(NoticeRepeats.maxKept + 5) {
      drawn = NoticeRepeats.drawing("n\(index)", in: drawn, now: now + UInt64(index))
    }
    XCTAssertEqual(drawn.count, NoticeRepeats.maxKept)
    XCTAssertNil(drawn["n0"])
    XCTAssertNil(drawn["n4"])
    XCTAssertNotNil(drawn["n5"])
    XCTAssertNotNil(drawn["n\(NoticeRepeats.maxKept + 4)"])
  }
}
