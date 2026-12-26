// Opens a chat's alert in the extension: the sealed alert keys from the shared group (NoticeKeychain.swift, `NoticeSlot.alert`), the alert key's ECDH
// answer to the point the crypto core blinded, and the core's C functions (SyloNotice-Bridging-Header.h), which open the item and the alert in one step,
// so the alert secret never reaches this Swift. Before the first unlock since the phone started the item can't be read (`AfterFirstUnlockThisDeviceOnly`),
// and nothing opens.
import Foundation

struct KeychainAlertOpener: AlertOpening {
  let group: String

  /// The most the core's JSON of an alert holds: a name of 64 code points, words of 700 bytes, and the rest, with room to spare.
  private static let outCapacity = 4096

  func open(alert: Data, now: UInt64) -> Data? {
    guard let sealed = try? NoticeKeychain.load(group: group, slot: .alert) else {
      return nil
    }
    var point = [UInt8](repeating: 0, count: 65)
    let opener = sealed.withUnsafeBytes { bytes in
      sylo_alert_request(bytes.bindMemory(to: UInt8.self).baseAddress, bytes.count, &point)
    }
    guard let opener else {
      return nil
    }
    guard var shared = try? NoticeKeychain.agree(group: group, point: Data(point), slot: .alert) else {
      sylo_alert_free(opener)
      return nil
    }
    defer {
      shared.resetBytes(in: 0..<shared.count)
    }
    var out = [UInt8](repeating: 0, count: Self.outCapacity)
    var written = 0
    let status = shared.withUnsafeBytes { shared in
      alert.withUnsafeBytes { alert in
        sylo_alert_open(
          opener, shared.bindMemory(to: UInt8.self).baseAddress, shared.count, alert.bindMemory(to: UInt8.self).baseAddress, alert.count, now, &out,
          out.count, &written)
      }
    }
    defer {
      // The alert's words are the person's: not left in this buffer once copied out.
      for index in out.indices {
        out[index] = 0
      }
    }
    guard status == 0, written <= out.count else {
      return nil
    }
    return Data(out[0..<written])
  }
}
