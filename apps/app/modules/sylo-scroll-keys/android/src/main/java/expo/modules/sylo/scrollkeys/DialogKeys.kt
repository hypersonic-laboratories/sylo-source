// A React Native Modal is a Dialog in a window of its own, and the dialog hands the activity only a key's release (ReactModalHostView's key listener), so a key pressed while a task detail
// is open on a phone never reached MainActivity. This puts the same two offers around the dialog window's own key dispatch (Window.Callback), for every dialog window React Native
// tells us about (ReactContext.onExtraWindowCreate); a window that holds none of the named lists is left exactly as it was.
package expo.modules.sylo.scrollkeys

import android.view.KeyEvent
import android.view.KeyboardShortcutGroup
import android.view.Menu
import android.view.Window

internal class DialogKeys(
  private val window: Window,
  private val inner: Window.Callback,
) : Window.Callback by inner {
  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    if (ScrollKeys.onKey(window, event, true)) return true
    if (inner.dispatchKeyEvent(event)) return true
    return ScrollKeys.onKey(window, event, false)
  }

  // the two members the interface has a default for: a delegate must still forward them, or the dialog's own would be lost
  override fun onProvideKeyboardShortcuts(data: MutableList<KeyboardShortcutGroup>?, menu: Menu?, deviceId: Int) {
    inner.onProvideKeyboardShortcuts(data, menu, deviceId)
  }

  override fun onPointerCaptureChanged(hasCapture: Boolean) {
    inner.onPointerCaptureChanged(hasCapture)
  }

  companion object {
    fun install(window: Window) {
      val callback = window.callback ?: return
      if (callback !is DialogKeys) window.callback = DialogKeys(window, callback)
    }
  }
}
