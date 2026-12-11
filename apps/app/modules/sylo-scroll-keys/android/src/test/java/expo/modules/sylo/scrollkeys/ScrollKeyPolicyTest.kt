// The scroll keys' whole decision runs on the JVM: `gradle :sylo-scroll-keys:testDebugUnitTest`.
package expo.modules.sylo.scrollkeys

import android.view.KeyEvent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ScrollKeyPolicyTest {
  private val keys = listOf(KeyEvent.KEYCODE_PAGE_UP, KeyEvent.KEYCODE_PAGE_DOWN, KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_DPAD_DOWN)

  private fun takes(
    key: Int,
    editor: Boolean = false,
    keyboard: Boolean = true,
    onScreen: Boolean = true,
    ctrl: Boolean = false,
    alt: Boolean = false,
    meta: Boolean = false,
  ) = ScrollKeyPolicy.takes(key, ctrl, alt, meta, editor, keyboard, onScreen)

  @Test
  fun theFourKeysOfAKeyboardScrollTheList() {
    for (key in keys) assertTrue(takes(key))
  }

  @Test
  fun aTextFieldKeepsEveryKeyTypedInIt() {
    for (key in keys) assertFalse(takes(key, editor = true))
  }

  @Test
  fun aRemotesDpadKeepsFocusNavigationButItsPageKeysScroll() {
    assertFalse(takes(KeyEvent.KEYCODE_DPAD_UP, keyboard = false))
    assertFalse(takes(KeyEvent.KEYCODE_DPAD_DOWN, keyboard = false))
    assertTrue(takes(KeyEvent.KEYCODE_PAGE_UP, keyboard = false))
    assertTrue(takes(KeyEvent.KEYCODE_PAGE_DOWN, keyboard = false))
  }

  @Test
  fun aListThatIsNotOnScreenTakesNothing() {
    for (key in keys) assertFalse(takes(key, onScreen = false))
  }

  @Test
  fun aShortcutIsNotAScroll() {
    assertFalse(takes(KeyEvent.KEYCODE_PAGE_UP, ctrl = true))
    assertFalse(takes(KeyEvent.KEYCODE_DPAD_DOWN, alt = true))
    assertFalse(takes(KeyEvent.KEYCODE_PAGE_DOWN, meta = true))
  }

  @Test
  fun otherKeysAreNotTaken() {
    assertFalse(takes(KeyEvent.KEYCODE_A))
    assertFalse(takes(KeyEvent.KEYCODE_DPAD_LEFT))
    assertFalse(takes(KeyEvent.KEYCODE_TAB))
    assertFalse(takes(KeyEvent.KEYCODE_SPACE))
    assertEquals(0, ScrollKeyPolicy.step(KeyEvent.KEYCODE_TAB, 1000, 2f))
  }

  @Test
  fun aPageIsMostOfWhatTheListShowsAndAnArrowIsAWheelNotch() {
    assertEquals(-875, ScrollKeyPolicy.step(KeyEvent.KEYCODE_PAGE_UP, 1000, 2f))
    assertEquals(875, ScrollKeyPolicy.step(KeyEvent.KEYCODE_PAGE_DOWN, 1000, 2f))
    assertEquals(-128, ScrollKeyPolicy.step(KeyEvent.KEYCODE_DPAD_UP, 1000, 2f))
    assertEquals(128, ScrollKeyPolicy.step(KeyEvent.KEYCODE_DPAD_DOWN, 1000, 2f))
  }

  @Test
  fun anArrowAtTheEdgeWithTheFocusElsewhereGoesOnToFocusNavigation() {
    assertTrue(ScrollKeyPolicy.fallsThrough(KeyEvent.KEYCODE_DPAD_UP, canMove = false, focusOutsideList = true))
    assertTrue(ScrollKeyPolicy.fallsThrough(KeyEvent.KEYCODE_DPAD_DOWN, canMove = false, focusOutsideList = true))
    // a list that can move takes it, a press with nothing focused is taken (no row is picked), and a page key is taken at the edge
    assertFalse(ScrollKeyPolicy.fallsThrough(KeyEvent.KEYCODE_DPAD_UP, canMove = true, focusOutsideList = true))
    assertFalse(ScrollKeyPolicy.fallsThrough(KeyEvent.KEYCODE_DPAD_UP, canMove = false, focusOutsideList = false))
    assertFalse(ScrollKeyPolicy.fallsThrough(KeyEvent.KEYCODE_PAGE_UP, canMove = false, focusOutsideList = true))
  }
}
