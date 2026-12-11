// PageUp, PageDown and the D-pad's up and down scroll the list the person is reading, from a hardware keyboard, without a tap or a focus step first.
//
// Why here: a key goes to the view that has the focus and to no other. A message list never has it (in touch mode nothing does; once a key has been pressed the system hands the
// focus to the first control it finds, a header button, and focus search from there lands on a row), so Android's own ScrollView key handling never runs, and JavaScript hears no
// key. A key arrives here from the window it was pressed in: MainActivity.onKeyDown / dispatchKeyEvent for the app's window (plugins/with-sylo-scroll-keys.js), and DialogKeys for the
// window of a React Native Modal (a task detail on a phone), which hands the activity only a key's release. A text field that has the focus has had its keys before this sees them,
// and the keys this does not take (Tab, Left and Right, a remote's d-pad) go on to focus navigation as before.
//
// JavaScript names the lists in order (setTargets, src/ui/scroll-keys), the one most recently put in front first: a window takes the first of them it holds, so a task detail's list wins
// over the thread under it, and once the detail closes the thread's list is the first again. This scrolls it in one step, as a mouse wheel's notch does (an animated scroll was cut
// short by the list's own follow of its end after a quarter of the distance), which reaches JavaScript as the scroll event of any other move the person makes, and never moves the
// focus (so no ring is drawn on a list in touch use).
package expo.modules.sylo.scrollkeys

import android.graphics.Rect
import android.view.InputDevice
import android.view.KeyEvent
import android.view.View
import android.view.Window
import android.widget.ScrollView

object ScrollKeys {
  /** The React tags of the lists that take the keys, the most recently named first; written from JavaScript's thread, read on the main thread. */
  @Volatile
  var targets: List<Int> = emptyList()

  /** The first named list this window holds (a Modal's window holds only its own). */
  private fun listIn(window: Window): ScrollView? {
    val decor = window.peekDecorView() ?: return null
    for (tag in targets) {
      // React Native gives a view its tag as its id
      val found = decor.findViewById<View>(tag)
      if (found is ScrollView) return found
    }
    return null
  }

  /**
   * Whether the key was taken (and the list scrolled): the window then goes no further. Main thread. Offered twice per window: `beforeViews` only while the focus is inside the list,
   * because Android's own ScrollView would take the key first there and move the focus from message row to message row (a focus ring on a chat) instead of scrolling; and after the
   * views for every key that nothing in the window took, which is what leaves a field its keys and a sheet's own scroll view its own.
   */
  fun onKey(window: Window?, event: KeyEvent?, beforeViews: Boolean): Boolean {
    if (window == null || event == null || event.action != KeyEvent.ACTION_DOWN || !ScrollKeyPolicy.isScrollKey(event.keyCode)) return false
    val keyCode = event.keyCode
    val list = listIn(window) ?: return false
    val focused = window.currentFocus
    val focusInside = isInside(focused, list)
    if (beforeViews && !focusInside) return false
    val onScreen = list.isShown && list.windowVisibility == View.VISIBLE && list.getGlobalVisibleRect(Rect())
    val editorFocused = focused?.onCheckIsTextEditor() == true
    val fromKeyboard = event.isFromSource(InputDevice.SOURCE_KEYBOARD)
    if (!ScrollKeyPolicy.takes(keyCode, event.isCtrlPressed, event.isAltPressed, event.isMetaPressed, editorFocused, fromKeyboard, onScreen)) return false
    val viewport = list.height - list.paddingTop - list.paddingBottom
    val step = ScrollKeyPolicy.step(keyCode, viewport, list.resources.displayMetrics.density)
    val content = list.getChildAt(0)
    var canMove = false
    if (step != 0 && content != null) {
      val room = (content.height + list.paddingTop + list.paddingBottom - list.height).coerceAtLeast(0)
      val to = (list.scrollY + step).coerceIn(0, room)
      if (to != list.scrollY) {
        canMove = true
        list.scrollTo(list.scrollX, to)
      }
    }
    // an arrow at the top or the end, with the focus on a control elsewhere, goes on to focus navigation; any other key that does nothing is still taken, so it never falls to a focus search that would pick a row
    return !ScrollKeyPolicy.fallsThrough(keyCode, canMove, focused != null && !focusInside)
  }

  private fun isInside(focused: View?, list: View): Boolean {
    var each: View? = focused
    while (each != null) {
      if (each === list) return true
      each = each.parent as? View
    }
    return false
  }
}
