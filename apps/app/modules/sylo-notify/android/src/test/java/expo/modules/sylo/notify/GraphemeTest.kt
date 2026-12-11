package expo.modules.sylo.notify

import org.junit.Assert.assertEquals
import org.junit.Test

class GraphemeTest {
  @Test fun plainNames() {
    assertEquals("M", Grapheme.letterOf("Max"))
    assertEquals("A", Grapheme.letterOf(" ada"))
  }

  @Test fun accentsAndSharpS() {
    assertEquals("É", Grapheme.letterOf("élan"))
    assertEquals("É", Grapheme.letterOf("élan"))
    // upper-casing ß gives two letters, so it stays as it is
    assertEquals("ß", Grapheme.letterOf("ßa"))
  }

  @Test fun flagIsOneCharacter() {
    assertEquals("🇰🇷", Grapheme.letterOf("🇰🇷"))
    assertEquals("🇰🇷", Grapheme.letterOf("🇰🇷🇯🇵"))
  }

  @Test fun joinedSequenceIsOneCharacter() {
    val technologist = "\uD83D\uDC69\u200D\uD83D\uDCBB"
    assertEquals(technologist, Grapheme.letterOf(technologist + "x"))
    val family = "\uD83D\uDC68\u200D\uD83D\uDC69\u200D\uD83D\uDC67"
    assertEquals(family, Grapheme.letterOf(family + "Max"))
  }

  @Test fun skinToneStaysWithItsHand() {
    assertEquals("👍🏽", Grapheme.letterOf("👍🏽"))
  }

  @Test fun keycapAndVariationSelector() {
    assertEquals("1\uFE0F\u20E3", Grapheme.letterOf("1\uFE0F\u20E3"))
    assertEquals("\u2764\uFE0F", Grapheme.letterOf("\u2764\uFE0Fx"))
  }

  @Test fun blankNameIsS() {
    assertEquals("S", Grapheme.letterOf(""))
    assertEquals("S", Grapheme.letterOf("   "))
  }

  @Test fun aJoinerBeforeALetterDoesNotTakeIt() {
    assertEquals("A", Grapheme.letterOf("a\u200Db"))
  }
}
