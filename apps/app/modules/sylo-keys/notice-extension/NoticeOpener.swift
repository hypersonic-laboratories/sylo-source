// Opens a notice's envelope in the extension: the sealed notice keys from the shared group (NoticeKeychain.swift), the extension key's ECDH
// answer to the point the crypto core blinded, and the core's C functions (SyloNotice-Bridging-Header.h), which open the item and the notice
// in one step, so no key of the item reaches this Swift. Before the first unlock since the phone started the item can't be read (its class is
// `AfterFirstUnlockThisDeviceOnly`), and nothing opens.
import Foundation

struct KeychainNoticeOpener: NoticeOpening {
  let group: String

  /// The most a notice's JSON holds once padded (`NOTICE_PLAINTEXT_BYTES`, 1792), with room to spare.
  private static let outCapacity = 4096

  func open(id: String, envelope: Data, now: UInt64) -> Data? {
    guard let sealed = try? NoticeKeychain.load(group: group) else {
      return nil
    }
    var point = [UInt8](repeating: 0, count: 65)
    let opener = sealed.withUnsafeBytes { bytes in
      sylo_notice_request(bytes.bindMemory(to: UInt8.self).baseAddress, bytes.count, &point)
    }
    guard let opener else {
      return nil
    }
    guard let shared = try? NoticeKeychain.agree(group: group, point: Data(point)) else {
      sylo_notice_free(opener)
      return nil
    }
    var out = [UInt8](repeating: 0, count: Self.outCapacity)
    var written = 0
    let idBytes = Array(id.utf8)
    let status = shared.withUnsafeBytes { shared in
      envelope.withUnsafeBytes { envelope in
        sylo_notice_open(
          opener, shared.bindMemory(to: UInt8.self).baseAddress, shared.count, idBytes, idBytes.count,
          envelope.bindMemory(to: UInt8.self).baseAddress, envelope.count, now, &out, out.count, &written)
      }
    }
    defer {
      // The notice's words are the person's: not left in this buffer once copied out.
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
