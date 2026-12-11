// The whole decision of "does this key scroll the list, and by how much", with no Android view in it, so it runs on the JVM:
// `gradle :sylo-scroll-keys:testDebugUnitTest` (ScrollKeyPolicyTest).
package expo.modules.sylo.scrollkeys

import android.view.KeyEvent

object ScrollKeyPolicy {
  /** A page is this much of what the list shows, so the line the reader stopped on is still in view after it. */
  const val PAGE_FRACTION = 0.875f

  /** One press of an arrow: a mouse wheel notch. */
  const val ARROW_DP = 64

  fun isArrow(keyCode: Int): Boolean = keyCode == KeyEvent.KEYCODE_DPAD_UP || keyCode == KeyEvent.KEYCODE_DPAD_DOWN

  fun isScrollKey(keyCode: Int): Boolean = isArrow(keyCode) || keyCode == KeyEvent.KEYCODE_PAGE_UP || keyCode == KeyEvent.KEYCODE_PAGE_DOWN

  /**
   * Whether the list takes this key. A shortcut (Ctrl, Alt or Meta held) is not a scroll; a text field that has the focus keeps every key typed in it; a list that is not on
   * screen takes nothing; and the up and down of a remote's or a game pad's d-pad stay focus navigation between controls (only a keyboard's arrows scroll). The keys reach here only after
   * the window's views have had them, so a field that moved its caret never gets this far: the editor check is for the keys such a field lets go (an arrow at its first line).
   */
  fun takes(keyCode: Int, ctrl: Boolean, alt: Boolean, meta: Boolean, editorFocused: Boolean, fromKeyboard: Boolean, onScreen: Boolean): Boolean {
    if (!isScrollKey(keyCode) || ctrl || alt || meta || editorFocused || !onScreen) return false
    return fromKeyboard || !isArrow(keyCode)
  }

  /**
   * An arrow that finds the list at its top or end, with the focus on some control outside it, is not swallowed: it goes on to focus navigation between controls, as it did before. (The page keys
   * and an arrow with nothing focused are taken even then, so a press that does nothing never picks a message row for the focus.)
   */
  fun fallsThrough(keyCode: Int, canMove: Boolean, focusOutsideList: Boolean): Boolean = isArrow(keyCode) && !canMove && focusOutsideList

  /** How far the list moves for the key, in pixels: negative toward the top. `viewportPx` is what the list shows. 0 for a key that is not a scroll key. */
  fun step(keyCode: Int, viewportPx: Int, density: Float): Int =
    when (keyCode) {
      KeyEvent.KEYCODE_PAGE_UP -> -(viewportPx * PAGE_FRACTION).toInt()
      KeyEvent.KEYCODE_PAGE_DOWN -> (viewportPx * PAGE_FRACTION).toInt()
      KeyEvent.KEYCODE_DPAD_UP -> -(ARROW_DP * density).toInt()
      KeyEvent.KEYCODE_DPAD_DOWN -> (ARROW_DP * density).toInt()
      else -> 0
    }
}
