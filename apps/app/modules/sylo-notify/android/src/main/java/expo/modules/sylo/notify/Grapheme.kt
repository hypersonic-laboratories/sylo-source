// The first letter of a Sylo's name for a notification's initial circle: a whole user-perceived character, never half of one. A flag, a family or
// a skin-toned hand is several code points that draw as one, and cutting at the first would leave a stray half. Pure, so the JVM tests it
// (src/test/.../GraphemeTest.kt) without a phone.
package expo.modules.sylo.notify

object Grapheme {
  private const val ZWJ = 0x200D
  private const val ZWNJ = 0x200C
  private const val KEYCAP = 0x20E3

  /** The first grapheme of `text` after its leading blanks, or "" when there is none. */
  fun first(text: String): String {
    val s = text.trim()
    if (s.isEmpty()) {
      return ""
    }
    val head = s.codePointAt(0)
    var end = Character.charCount(head)
    // a flag is two regional indicators
    if (isRegional(head) && end < s.length && isRegional(s.codePointAt(end))) {
      end += Character.charCount(s.codePointAt(end))
    }
    while (end < s.length) {
      val next = s.codePointAt(end)
      val width = Character.charCount(next)
      if (isExtender(next)) {
        end += width
      } else if (next == ZWJ && end + width < s.length && s.codePointAt(end + width) >= JOINED_FROM) {
        // a joiner takes the symbol after it (a woman and a laptop make a technologist)
        end += width + Character.charCount(s.codePointAt(end + width))
      } else {
        break
      }
    }
    return s.substring(0, end)
  }

  /** The letter drawn for `name`: its first grapheme, upper-cased when that stays one character (ß stays ß, not SS), or "S" for a blank name. */
  fun letterOf(name: String): String {
    val head = first(name)
    if (head.isEmpty()) {
      return "S"
    }
    val upper = head.uppercase()
    return if (upper.length == head.length) upper else head
  }

  // the first code point a joiner may take: symbols, arrows and the emoji planes; a letter after a joiner is a new character
  private const val JOINED_FROM = 0x2190

  private fun isRegional(cp: Int): Boolean = cp in 0x1F1E6..0x1F1FF

  private fun isExtender(cp: Int): Boolean =
    cp == ZWNJ ||
      cp == KEYCAP ||
      cp in 0xFE00..0xFE0F ||
      cp in 0xE0100..0xE01EF ||
      cp in 0x1F3FB..0x1F3FF ||
      cp in 0xE0020..0xE007F ||
      when (Character.getType(cp).toByte()) {
        Character.NON_SPACING_MARK, Character.ENCLOSING_MARK, Character.COMBINING_SPACING_MARK -> true
        else -> false
      }
}
