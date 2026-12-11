// Where a text cut to N lines may end, and what it ends with (iOS). The rule is apps/app/src/ui/clamp.ts, which the web runs; apps/app/src/ui/clamp-vectors.json holds this
// file to the same answers, drawn on a device. A cut falls (a) before a space, (b) between two letters of a script written without spaces, (c) inside a stretch with no
// break of its own longer than longRun, and, for a one-line text that a word cut leaves mostly empty, (d) after a seam of a run, (e) inside a long run (tiers 1 and 2).
// Never inside a letter as the person sees it (a grapheme cluster), and never at 0. Indices are UTF-16 offsets, as NSString and clamp.ts count.
import Foundation

enum WordCut {
  /// A stretch of text with no break in it longer than this (UTF-16 units) may be cut inside, at a letter boundary: a web address, not an English word.
  static let longRun = 16
  /// Tier 2 also cuts inside a run of this many letters or more.
  static let longWord = 12
  /// A one-line cut that keeps less than this share of its line is poor: the next tier is tried.
  static let poor: CGFloat = 0.5
  /// The kinds of cut a one-line text is tried with, in turn: words, then also the seams of a run, then also any letter of a long run.
  static let tiers = 3
  static let ellipsis = "\u{2026}"
  /// Letters read past the platform's cut, so the cluster at it is whole.
  private static let lookahead = 64

  private static let joining = try! NSRegularExpression(pattern: #"(?:[\p{Pd}\p{Ps}\p{Pi}\p{Pc}^`]|(?![%‰‱'"!?′″#&*•‣◦∗§¶†‡])\p{Po})\z"#)
  private static let symbol = #"[\p{Sm}#&*•‣◦∗§¶†‡]"#
  private static let alone = try! NSRegularExpression(pattern: "(?:^|\\s)\(symbol)\\z")
  private static let symbolEnd = try! NSRegularExpression(pattern: "\(symbol)\\z")
  private static let spaceEnd = try! NSRegularExpression(pattern: #"\s+\z"#)
  private static let seams: Set<unichar> = Set("-_/.@:+&=?,;|#".utf16)

  private static func isSpace(_ part: String) -> Bool {
    let units = Array(part.utf16)
    guard units.count == 1, let scalar = Unicode.Scalar(units[0]) else { return false }
    return scalar.properties.isWhitespace || scalar.value == 0xFEFF || CharacterSet.whitespacesAndNewlines.contains(scalar)
  }

  /// Scripts written without spaces between words: a cut may fall between any two of their letters.
  private static func isUnspaced(_ part: String) -> Bool {
    for scalar in part.unicodeScalars {
      switch scalar.value {
      case 0x2E80...0x303E, 0x3041...0x33FF, 0x3400...0x4DBF, 0x4E00...0xA4CF, 0xF900...0xFAFF, 0xFE30...0xFE4F, 0xFF00...0xFFEF, 0x0E00...0x0FFF,
        0x1000...0x109F, 0x1780...0x17FF, 0x20000...0x2FFFF:
        return true
      default: continue
      }
    }
    return false
  }

  /// The cuts to try for a cut the platform made at `end`: those at most `end` and the first one after it. The platform keeps room for a full "…" after its last letter,
  /// so a word that ends just past `end` may fit with the "…" that follows it; no cut further on can fit if that one does not.
  static func candidates(_ text: NSString, end: Int, tier: Int) -> [Int] {
    let all = cutIndices(text, upTo: end + lookahead, tier: tier)
    var out = all.filter { $0 <= end }
    if let beyond = all.first(where: { $0 > end }) { out.append(beyond) }
    return out
  }

  /// The indices (UTF-16, into `text`) at most `upTo`, ascending, a cut may end at; a higher `tier` allows more.
  static func cutIndices(_ text: NSString, upTo: Int, tier: Int) -> [Int] {
    let window = text.substring(to: min(text.length, upTo + lookahead)) as NSString
    var parts: [String] = []
    var ends: [Int] = []
    window.enumerateSubstrings(in: NSRange(location: 0, length: window.length), options: .byComposedCharacterSequences) { sub, range, _, _ in
      parts.append(sub ?? "")
      ends.append(range.location + range.length)
    }
    // how long the run (the stretch with no space) each letter belongs to is
    var runLen = [Int](repeating: 0, count: parts.count)
    var from = 0
    var size = 0
    for i in 0..<parts.count {
      if isSpace(parts[i]) {
        for k in from..<i { runLen[k] = size }
        from = i + 1
        size = 0
      } else {
        size += parts[i].utf16.count
      }
    }
    for k in from..<parts.count { runLen[k] = size }
    var out: [Int] = []
    var runStart = 0
    for i in 0..<parts.count {
      let part = parts[i]
      let index = ends[i]
      let space = isSpace(part)
      if space { runStart = index }
      guard i + 1 < parts.count, !space else { continue }
      if index > upTo { break }
      let next = parts[i + 1]
      var ok = isSpace(next) || isUnspaced(part) || isUnspaced(next) || index - runStart >= longRun
      if !ok, tier >= 2, runLen[i] >= longWord { ok = true }
      if !ok, tier >= 1, part.utf16.count == 1, let unit = part.utf16.first, seams.contains(unit) { ok = true }
      if ok, index > 0 { out.append(index) }
    }
    return out
  }

  private static func firstMatch(_ regex: NSRegularExpression, in s: String) -> NSRange? {
    regex.firstMatch(in: s, options: [], range: NSRange(location: 0, length: (s as NSString).length))?.range
  }

  /// The length of `text` up to `end` without what hangs on its end ("relocating ·" is "relocating"): clamp.ts `unhung`.
  static func unhungLength(_ text: NSString, end: Int) -> Int {
    var h = text.substring(to: end)
    while true {
      var t = h
      if let r = firstMatch(spaceEnd, in: t) { t = (t as NSString).substring(to: r.location) }
      if let r = firstMatch(joining, in: t) {
        t = (t as NSString).substring(to: r.location)
      } else if firstMatch(alone, in: t) != nil, let r = firstMatch(symbolEnd, in: t) {
        t = (t as NSString).substring(to: r.location)
      }
      if t == h { break }
      h = t
    }
    // a cut is never emptied: a text that begins with a lone bullet keeps it
    if h.isEmpty {
      let raw = text.substring(to: end)
      if let r = firstMatch(spaceEnd, in: raw) { return r.location }
      return (raw as NSString).length
    }
    return (h as NSString).length
  }
}
