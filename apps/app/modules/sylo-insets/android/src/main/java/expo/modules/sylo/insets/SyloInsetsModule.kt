// Two reads of the window's insets, each made from the window each time it is asked.
//
// bottomGesture: the strip along the bottom of the screen that the system keeps for its home gesture, as the window reports it (WindowInsets' mandatory system
// gestures: the part of the edge an app cannot take for itself). It is not the navigation bar's inset, which JavaScript already has from the safe area:
// with gesture navigation the bar is 24 dp and the gesture strip is taller (32 dp on a Pixel, and whatever a maker chose elsewhere), so the last pixels of a
// control drawn down to the bar's edge answer to the system, never to the app. Read from the window each time, so a change of navigation mode shows.
//
// bottomButtons: the tappable bar the system draws along the bottom (WindowInsets' tappable element: three-button navigation's buttons, a tablet's taskbar), 0 with
// gesture navigation, -1 where the window cannot say. It tells the bar whether the inset under it is buttons to clear whole or a gesture's strip to stand on.
//
// ime: the keyboard as the system has it at this moment (WindowInsets' IME type), which the chat column's lift is kept honest against: the keyboard-controller's
// own state is a latch of its last will-show/did-hide event, and a hide whose last event never arrives (a window that took focus mid-hide, such as a permission
// dialog) leaves it saying "up". `height` is the raw IME bottom inset in dp, the number the keyboard-controller reports when the app draws edge to edge.
package expo.modules.sylo.insets

import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class SyloInsetsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("SyloInsets")

    // The height of the bottom gesture strip in dp (0 when the window has none: three-button navigation, an older Android, no window yet, or the
    // system refusing to answer: the bar then clears the navigation bar's inset alone, as it did before this module).
    Function("bottomGesture") {
      try {
        bottomGesture()
      } catch (_: Throwable) {
        0.0
      }
    }

    // The height in dp of the system's tappable bottom bar: the three-button bar (or a tablet's taskbar) that is drawn there and takes touches, 0 where the
    // system draws none (gesture navigation, whatever the strip it keeps), -1 where it cannot say (below Android 11, no window yet, or the system refusing).
    // The bar clears buttons whole but a gesture's strip only as far as the strip goes (nav/sylonav/bar-bottom.ts), so it needs to know which it has.
    Function("bottomButtons") {
      try {
        bottomButtons()
      } catch (_: Throwable) {
        -1.0
      }
    }

    // The keyboard now: { visible, height in dp }, height 0 when it is not visible. null below Android 11 (no per-type visibility), with no window yet, or
    // with the system refusing to answer: JavaScript then reads the keyboard-controller, as it did before this function.
    Function("ime") {
      try {
        ime()
      } catch (_: Throwable) {
        null
      }
    }
  }

  private fun ime(): Map<String, Any>? {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return null
    val activity = appContext.currentActivity ?: return null
    val window = activity.window ?: return null
    val insets = window.decorView.rootWindowInsets ?: return null
    val visible = insets.isVisible(android.view.WindowInsets.Type.ime())
    val px = if (visible) insets.getInsets(android.view.WindowInsets.Type.ime()).bottom else 0
    return mapOf("visible" to visible, "height" to px / activity.resources.displayMetrics.density.toDouble())
  }

  private fun bottomButtons(): Double {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return -1.0
    val activity = appContext.currentActivity ?: return -1.0
    val window = activity.window ?: return -1.0
    val insets = window.decorView.rootWindowInsets ?: return -1.0
    val px = insets.getInsets(android.view.WindowInsets.Type.tappableElement()).bottom
    return px / activity.resources.displayMetrics.density.toDouble()
  }

  private fun bottomGesture(): Double {
    val activity = appContext.currentActivity ?: return 0.0
    val window = activity.window ?: return 0.0
    val insets = window.decorView.rootWindowInsets ?: return 0.0
    val px = when {
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.R -> insets.getInsets(android.view.WindowInsets.Type.mandatorySystemGestures()).bottom
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q -> @Suppress("DEPRECATION") insets.mandatorySystemGestureInsets.bottom
      else -> 0
    }
    return px / activity.resources.displayMetrics.density.toDouble()
  }
}
