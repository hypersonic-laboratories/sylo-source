// Where a text cut to N lines may end, and what it ends with (Android). The rule is apps/app/src/ui/clamp.ts, which the web runs; apps/app/src/ui/clamp-vectors.json holds
// this file to the same answers, drawn on a device. A cut falls (a) before a space, (b) between two letters of a script written without spaces, (c) inside a stretch with
// no break of its own longer than LONG_RUN, and, for a one-line text that a word cut leaves mostly empty, (d) after a seam of a run, (e) inside a long run (tiers 1 and 2).
// Never inside a letter as the person sees it (a grapheme cluster), and never at 0.
package expo.modules.sylo.clamp

import android.icu.text.BreakIterator
import java.util.regex.Pattern

internal object WordCut {
  /** A stretch of text with no break in it longer than this (UTF-16 units) may be cut inside, at a letter boundary: a web address, not an English word. */
  private const val LONG_RUN = 16

  /** Tier 2 also cuts inside a run of this many letters or more. */
  private const val LONG_WORD = 12

  /** A one-line cut that keeps less than this share of its line is poor: the next tier is tried. */
  const val POOR = 0.5f

  /** The kinds of cut a one-line text is tried with, in turn: words, then also the seams of a run, then also any letter of a long run. */
  const val TIERS = 3

  const val ELLIPSIS = "…"

  /** Letters read past the platform's cut, so the cluster at it is whole. */
  private const val LOOKAHEAD = 64

  private val JOINING = Pattern.compile("(?:[\\p{Pd}\\p{Ps}\\p{Pi}\\p{Pc}^`]|(?![%‰‱'\"!?′″#&*•‣◦∗§¶†‡])\\p{Po})\\z")
  private const val SYMBOL = "[\\p{Sm}#&*•‣◦∗§¶†‡]"
  private val ALONE = Pattern.compile("(?:^|\\s)$SYMBOL\\z")
  private val SYMBOL_END = Pattern.compile("$SYMBOL\\z")
  private val SPACE_END = Pattern.compile("\\s+\\z")
  private const val SEAMS = "-_/.@:+&=?,;|#"

  private fun isSpace(part: String): Boolean {
    if (part.length != 1) return false
    val c = part[0]
    return Character.isWhitespace(c) || Character.isSpaceChar(c) || c == '\uFEFF'
  }

  /** Scripts written without spaces between words: a cut may fall between any two of their letters. */
  private fun isUnspaced(part: String): Boolean {
    var i = 0
    while (i < part.length) {
      val cp = part.codePointAt(i)
      i += Character.charCount(cp)
      if (cp in 0x2E80..0x303E ||
          cp in 0x3041..0x33FF ||
          cp in 0x3400..0x4DBF ||
          cp in 0x4E00..0xA4CF ||
          cp in 0xF900..0xFAFF ||
          cp in 0xFE30..0xFE4F ||
          cp in 0xFF00..0xFFEF ||
          cp in 0x0E00..0x0FFF ||
          cp in 0x1000..0x109F ||
          cp in 0x1780..0x17FF ||
          cp in 0x20000..0x2FFFF)
          return true
    }
    return false
  }

  /**
   * The indices (UTF-16, into [text]) at most [upTo], ascending, a cut may end at: where the text before is a whole word, a whole letter of an unspaced script, or a whole
   * letter inside a long run; a higher [tier] allows more.
   */
  fun cutIndices(text: String, upTo: Int, tier: Int): IntArray {
    val s = text.substring(0, minOf(text.length, upTo + LOOKAHEAD))
    val iter = BreakIterator.getCharacterInstance()
    iter.setText(s)
    val parts = ArrayList<String>()
    val ends = ArrayList<Int>()
    var start = iter.first()
    var end = iter.next()
    while (end != BreakIterator.DONE) {
      parts.add(s.substring(start, end))
      ends.add(end)
      start = end
      end = iter.next()
    }
    // how long the run (the stretch with no space) each letter belongs to is
    val runLen = IntArray(parts.size)
    var from = 0
    var size = 0
    for (i in parts.indices) {
      if (isSpace(parts[i])) {
        for (k in from until i) runLen[k] = size
        from = i + 1
        size = 0
      } else size += parts[i].length
    }
    for (k in from until parts.size) runLen[k] = size
    val out = ArrayList<Int>()
    var runStart = 0
    for (i in parts.indices) {
      val part = parts[i]
      val index = ends[i]
      val space = isSpace(part)
      if (space) runStart = index
      val next = parts.getOrNull(i + 1)
      if (next == null || space) continue
      if (index > upTo) break
      val ok =
          isSpace(next) ||
              isUnspaced(part) ||
              isUnspaced(next) ||
              index - runStart >= LONG_RUN ||
              (tier >= 2 && runLen[i] >= LONG_WORD) ||
              (tier >= 1 && part.length == 1 && SEAMS.indexOf(part[0]) >= 0)
      if (ok && index > 0) out.add(index)
    }
    return out.toIntArray()
  }

  /**
   * The cuts to try for a cut the platform made at [end]: those at most [end] and the first one after it. The platform keeps room for a full "…" after its last letter,
   * so a word that ends just past [end] may fit with the "…" that follows it; no cut further on can fit if that one does not.
   */
  fun candidates(text: String, end: Int, tier: Int): IntArray {
    val all = cutIndices(text, end + LOOKAHEAD, tier)
    val out = all.filter { it <= end }.toMutableList()
    all.firstOrNull { it > end }?.let { out.add(it) }
    return out.toIntArray()
  }

  /** The length of [text] up to [end] without what hangs on its end ("relocating ·" is "relocating"): clamp.ts `unhung`. */
  fun unhungLength(text: String, end: Int): Int {
    var h = text.substring(0, end)
    while (true) {
      var t = SPACE_END.matcher(h).replaceFirst("")
      val joining = JOINING.matcher(t)
      if (joining.find()) t = t.substring(0, joining.start())
      else {
        val alone = ALONE.matcher(t)
        if (alone.find()) {
          val sym = SYMBOL_END.matcher(t)
          if (sym.find()) t = t.substring(0, sym.start())
        }
      }
      if (t == h) break
      h = t
    }
    // a cut is never emptied: a text that begins with a lone bullet keeps it
    return if (h.isEmpty()) SPACE_END.matcher(text.substring(0, end)).replaceFirst("").length else h.length
  }
}
