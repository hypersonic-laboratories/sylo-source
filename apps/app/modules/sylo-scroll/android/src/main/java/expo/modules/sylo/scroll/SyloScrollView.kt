// React Native's Android scroll view that keeps its opening content offset until its content is long enough to hold it. A scroll view is created with the `contentOffset` its list
// wants (a thread that opens at its end) before its content has any size, where View.scrollTo clamps it to 0. React Native keeps the wanted offset as pending and applies it in
// `onLayout`, but there the content container has only the size of its first layout (a list's rows join it in the commits that follow), so the offset is clamped to that, forgotten, and
// the view draws the top until something scrolls it (react-native issue 59832). This view keeps the offset it was asked for while it is out of reach and applies it in every layout
// pass of the view or its content (the same pass that gives the content its length, before the frame is drawn), until it is reached, the reader touches the view, or something asks
// for another place, or a frame is drawn with content longer than the view. Nothing else about it changes.
package expo.modules.sylo.scroll

import android.content.Context
import android.graphics.Canvas
import android.view.MotionEvent
import android.view.View
import com.facebook.react.views.scroll.FpsListener
import com.facebook.react.views.scroll.ReactScrollView
import kotlin.math.abs

class SyloScrollView(context: Context, fpsListener: FpsListener?) : ReactScrollView(context, fpsListener) {
  // the offset asked for before the content had a size, still out of reach (React Native keeps its own copy of this in private fields, and lets go of it at the first layout)
  private var wantedX = 0
  private var wantedY = 0
  private var isWanted = false
  private var isApplying = false

  private fun contentHasSize(): Boolean {
    val content = getChildAt(0)
    return content != null && content.width != 0 && content.height != 0
  }

  private fun isReached(x: Int, y: Int): Boolean = abs(scrollX - x) <= 1 && abs(scrollY - y) <= 1

  override fun scrollTo(x: Int, y: Int) {
    super.scrollTo(x, y)
    if (isApplying) return
    if (isWanted) {
      // a place that is reached ends the wait; one still out of reach is the new wanted place (the same one when React Native re-applies its own copy in `onLayout`)
      if (isReached(x, y)) {
        isWanted = false
      } else {
        wantedX = x
        wantedY = y
      }
    } else if (!contentHasSize() && !isReached(x, y)) {
      // asked for before the content has a size: the opening offset
      wantedX = x
      wantedY = y
      isWanted = true
    }
  }

  private fun applyWanted() {
    // a view that has no room yet (Fabric lays the content out first) has a range of the content's whole length: wait for its own layout
    if (!isWanted || !contentHasSize() || height == 0) return
    isApplying = true
    try {
      // ReactScrollView.scrollTo: clamps to the real range, updates Fabric's scroll state, emits the scroll event as any scroll does
      scrollTo(wantedX, wantedY)
    } finally {
      isApplying = false
    }
    if (isReached(wantedX, wantedY)) isWanted = false
  }

  // what React Native itself scrolls in its layout callbacks (it puts the view back where it is, within the new range) is not a place anybody asked for
  private inline fun byReactNative(block: () -> Unit) {
    val was = isApplying
    isApplying = true
    try {
      block()
    } finally {
      isApplying = was
    }
  }

  override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
    byReactNative { super.onLayout(changed, l, t, r, b) }
    // the view itself got its room (its range depends on it)
    applyWanted()
  }

  override fun onLayoutChange(
      v: View,
      left: Int,
      top: Int,
      right: Int,
      bottom: Int,
      oldLeft: Int,
      oldTop: Int,
      oldRight: Int,
      oldBottom: Int,
  ) {
    byReactNative { super.onLayoutChange(v, left, top, right, bottom, oldLeft, oldTop, oldRight, oldBottom) }
    // the content got its size or grew
    applyWanted()
  }

  // The wait ends with the first frame drawn while the content is longer than the view: a place still out of reach then (a hint a pixel off, dp rounded to whole pixels) is not
  // waited for any longer, or a row growing in the middle later would carry the view to a place nobody asked for
  override fun dispatchDraw(canvas: Canvas) {
    super.dispatchDraw(canvas)
    val content = getChildAt(0)
    if (isWanted && height != 0 && content != null && content.height > height) isWanted = false
  }

  override fun onTouchEvent(ev: MotionEvent): Boolean {
    if (ev.actionMasked == MotionEvent.ACTION_DOWN) isWanted = false
    return super.onTouchEvent(ev)
  }

  override fun onInterceptTouchEvent(ev: MotionEvent): Boolean {
    if (ev.actionMasked == MotionEvent.ACTION_DOWN) isWanted = false
    return super.onInterceptTouchEvent(ev)
  }

  override fun onChildViewRemoved(parent: View, child: View) {
    super.onChildViewRemoved(parent, child)
    // a recycled view starts over
    isWanted = false
  }
}
