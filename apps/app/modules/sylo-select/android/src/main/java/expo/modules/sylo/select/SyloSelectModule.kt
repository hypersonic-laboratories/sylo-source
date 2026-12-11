// Starts the system's own text selection on a message's words, on the word under the finger that held the message.
// The words are React Native's <Text selectable>, a real android.widget.TextView: its selection is the system's, so the handles, the floating
// Copy / Select all / Share toolbar and the drag to extend are the phone's own. What the system lacks is a way to start one without a touch
// and hold, so this replays the hold on the word's own view: a touch down on the held word, the view's own long press, the touch up. JavaScript
// names the view by its tag and a point on the screen, never anything to run.
package expo.modules.sylo.select

import android.os.Build
import android.os.SystemClock
import android.view.ActionMode
import android.view.InputDevice
import android.view.Menu
import android.view.MenuItem
import android.view.MotionEvent
import android.view.View
import android.widget.TextView
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class SyloSelectModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("SyloSelect")

    // The selection's toolbar is gone (a tap away, Copy, Back, or the words left the screen): the chat ends Select with it.
    Events("onSelectionEnd")

    // Selects the word at (x, y), a point in the window in dp (a press's pageX and pageY; negative for the start of the words), in the
    // text view `tag` names, with the handles in `color`. True once words are selected.
    AsyncFunction("startSelection") { tag: Int, x: Double, y: Double, color: Int ->
      val view = appContext.findView<View>(tag) as? TextView ?: return@AsyncFunction false
      startSelection(view, tag, x, y, color)
    }.runOnQueue(Queues.MAIN)
  }

  private fun startSelection(view: TextView, tag: Int, x: Double, y: Double, color: Int): Boolean {
    val layout = view.layout ?: return false
    if (view.text.isNullOrEmpty() || layout.lineCount == 0) return false
    if (!view.isTextSelectable) view.setTextIsSelectable(true)
    tintHandles(view, color)
    view.setCustomSelectionActionModeCallback(EndWatcher(tag))

    // the point inside the words (the hold may have been on the bubble's padding): the nearest line, then along it
    val padLeft = view.totalPaddingLeft - view.scrollX
    val padTop = view.totalPaddingTop - view.scrollY
    val density = view.resources.displayMetrics.density
    val at = IntArray(2).also { view.getLocationInWindow(it) }
    val fromStart = x < 0 || y < 0
    val localY = if (fromStart) 0f else (y * density - at[1] - padTop).toFloat()
    val localX = if (fromStart) 0f else (x * density - at[0] - padLeft).toFloat()
    val line = layout.getLineForVertical(localY.toInt().coerceIn(0, maxOf(layout.height - 1, 0)))
    val lineLeft = layout.getLineLeft(line)
    val lineRight = layout.getLineRight(line)
    val onLine = localX.coerceIn(lineLeft + 1f, maxOf(lineRight - 1f, lineLeft + 1f))
    val downX = onLine + padLeft
    val downY = (layout.getLineTop(line) + layout.getLineBottom(line)) / 2f + padTop

    // the hold: the system's own long press on that point selects the word under it and shows the handles and the toolbar
    val now = SystemClock.uptimeMillis()
    val down = touch(now, now, MotionEvent.ACTION_DOWN, downX, downY)
    view.dispatchTouchEvent(down)
    down.recycle()
    view.performLongClick()
    // the touch up a moment on, as a finger lifting from a hold: the system shows the handles and the toolbar then
    view.postDelayed({
      val up = touch(now, SystemClock.uptimeMillis(), MotionEvent.ACTION_UP, downX, downY)
      view.dispatchTouchEvent(up)
      up.recycle()
    }, 60)
    return view.hasSelection()
  }

  // A finger on the touch screen, as the system's own touches are: with no source (a bare MotionEvent has none) the system's selection never starts its toolbar.
  private fun touch(downTime: Long, eventTime: Long, action: Int, x: Float, y: Float): MotionEvent {
    val properties = arrayOf(MotionEvent.PointerProperties().apply { id = 0; toolType = MotionEvent.TOOL_TYPE_FINGER })
    val coords = arrayOf(MotionEvent.PointerCoords().apply { this.x = x; this.y = y; pressure = 1f; size = 1f })
    return MotionEvent.obtain(downTime, eventTime, action, 1, properties, coords, 0, 0, 1f, 1f, 0, 0, InputDevice.SOURCE_TOUCHSCREEN, 0)
  }

  // The handles take the app's highlight colour (they are the phone's accent by default). Android 10 and later can; before that they keep the phone's.
  private fun tintHandles(view: TextView, color: Int) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return
    view.textSelectHandleLeft?.mutate()?.let {
      it.setTint(color)
      view.setTextSelectHandleLeft(it)
    }
    view.textSelectHandleRight?.mutate()?.let {
      it.setTint(color)
      view.setTextSelectHandleRight(it)
    }
    view.textSelectHandle?.mutate()?.let {
      it.setTint(color)
      view.setTextSelectHandle(it)
    }
  }

  // Leaves the system's own toolbar as it is; only says when it ends. (With a custom callback the system shows the toolbar only if this says true.)
  private inner class EndWatcher(private val tag: Int) : ActionMode.Callback2() {
    override fun onCreateActionMode(mode: ActionMode, menu: Menu) = true
    override fun onPrepareActionMode(mode: ActionMode, menu: Menu) = true
    override fun onActionItemClicked(mode: ActionMode, item: MenuItem) = false
    override fun onDestroyActionMode(mode: ActionMode) {
      sendEvent("onSelectionEnd", mapOf("tag" to tag))
    }
  }
}
