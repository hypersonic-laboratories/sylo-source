package expo.modules.sylo.clamp

import android.content.Context
import android.content.res.Configuration
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Typeface
import android.os.Build
import android.text.Layout
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.StaticLayout
import android.text.TextDirectionHeuristics
import android.text.TextPaint
import android.text.TextUtils
import android.text.style.LineHeightSpan
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import expo.modules.core.interfaces.DoNotStrip
import com.facebook.react.uimanager.PixelUtil
import com.facebook.react.views.text.ReactTypefaceUtils
import kotlin.math.ceil

/**
 * Draws a text cut to [limit] lines at a word, with a closing "…". The cut is decided in this view's own layout, built the first time the view is drawn at a size and again
 * whenever the size, the text, the type or the system's type size changes, always before the draw that shows it. The type is made the way React Native makes it for its
 * own text (the same font manager, pixel conversions, line height rule and break settings), so the layout here has the lines the sibling text was measured with.
 */
// the primary constructor is kept from R8: the view definition builds this view by it
class SyloClampView @DoNotStrip constructor(context: Context) : View(context) {
  var text = ""
  var limit = 1
  var fontFamily: String? = null
  var fontSize = 14f
  var fontWeight: String? = null
  var fontStyle: String? = null
  var lineHeight: Float? = null
  var letterSpacing: Float? = null
  var color = 0xFF000000.toInt()
  var textAlign: String? = null
  var underline = false
  var strikethrough = false
  var tabularNumbers = false
  var allowFontScaling = true
  var maxFontSizeMultiplier = Float.NaN
  var includeFontPadding = true
  var textBreakStrategy: String? = null
  var hyphenationFrequency: String? = null

  /** Whether the paragraph runs right to left (the text's layout direction, as Yoga resolves it for React Native's own text); null: this view's own layout direction. */
  var paragraphRtl: Boolean? = null

  private var layout: Layout? = null
  private var builtFor = ""

  /** What is drawn: the whole text, or the text up to the cut and a "…". Read by the accessibility tree, so a rig can hold it to the vectors. */
  var shown: String = ""
    private set

  init {
    // a hidden sibling carries the meaning for a screen reader; this view still shows its text to the tree when it is not hidden (a dev screen reads it)
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_YES
  }

  /** Props arrive one at a time: the layout is rebuilt once, at the next draw. */
  fun update(change: SyloClampView.() -> Unit) {
    change()
    layout = null
    invalidate()
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    layout = null
  }

  override fun onRtlPropertiesChanged(layoutDirection: Int) {
    super.onRtlPropertiesChanged(layoutDirection)
    layout = null
    invalidate()
  }

  override fun onConfigurationChanged(newConfig: Configuration?) {
    super.onConfigurationChanged(newConfig)
    layout = null
    invalidate()
  }

  override fun onDraw(canvas: Canvas) {
    val made = ensureLayout() ?: return
    made.draw(canvas)
  }

  override fun onInitializeAccessibilityNodeInfo(info: AccessibilityNodeInfo) {
    super.onInitializeAccessibilityNodeInfo(info)
    ensureLayout()
    info.text = shown
    info.className = "android.widget.TextView"
  }

  /** The key of everything the layout depends on that is not a prop or the size: the system's type size is read through React Native's conversions, as its own text does. */
  private fun scaleKey(): String = "${fontPx()}|${lineHeightPx()}|${letterSpacingEm()}"

  private fun fontPx(): Int {
    val px = if (allowFontScaling) PixelUtil.toPixelFromSP(fontSize, maxFontSizeMultiplier) else PixelUtil.toPixelFromDIP(fontSize)
    return ceil(px.toDouble()).toInt().coerceAtLeast(1)
  }

  private fun lineHeightPx(): Int {
    val lh = lineHeight ?: return 0
    val px = if (allowFontScaling) PixelUtil.toPixelFromSP(lh) else PixelUtil.toPixelFromDIP(lh)
    return if (px.isNaN()) 0 else ceil(px.toDouble()).toInt()
  }

  private fun letterSpacingEm(): Float {
    val ls = letterSpacing ?: return 0f
    val px = if (allowFontScaling) PixelUtil.toPixelFromSP(ls) else PixelUtil.toPixelFromDIP(ls)
    return px / fontPx()
  }

  private fun ensureLayout(): Layout? {
    val width = width
    if (width <= 0) return null
    val key = "${scaleKey()}|$width"
    val have = layout
    if (have != null && key == builtFor) return have
    val made = makeLayout(width)
    layout = made
    builtFor = key
    return made
  }

  private fun paint(): TextPaint {
    val paint = TextPaint(Paint.ANTI_ALIAS_FLAG)
    paint.textSize = fontPx().toFloat()
    val typeface: Typeface =
        ReactTypefaceUtils.applyStyles(
            null,
            ReactTypefaceUtils.parseFontStyle(fontStyle),
            ReactTypefaceUtils.parseFontWeight(fontWeight),
            fontFamily,
            context.assets,
        )
    paint.typeface = typeface
    paint.isSubpixelText = true
    paint.isLinearText = true
    paint.letterSpacing = letterSpacingEm()
    if (tabularNumbers) paint.fontFeatureSettings = "'tnum'"
    paint.color = color
    paint.isUnderlineText = underline
    paint.isStrikeThruText = strikethrough
    return paint
  }

  /** React Native's own rule for a line height (CustomLineHeightSpan): web-like, half the leading above and half below, the first and last line to the text's own edges. */
  private class LineHeight(private val lineHeight: Int) : LineHeightSpan {
    override fun chooseHeight(text: CharSequence, start: Int, end: Int, spanstartv: Int, v: Int, fm: Paint.FontMetricsInt) {
      val leading = lineHeight - ((-fm.ascent) + fm.descent)
      fm.ascent -= ceil(leading / 2.0f).toInt()
      fm.descent += kotlin.math.floor(leading / 2.0f).toInt()
      if (start == 0) fm.top = fm.ascent
      if (end == text.length) fm.bottom = fm.descent
    }
  }

  private fun styled(text: String, lineHeight: Int): CharSequence {
    if (lineHeight <= 0) return text
    val sb = SpannableStringBuilder(text)
    sb.setSpan(LineHeight(lineHeight), 0, sb.length, Spanned.SPAN_INCLUSIVE_INCLUSIVE)
    return sb
  }

  /**
   * React Native's own rule for the side a text is drawn on (TextLayoutManager.getTextAlignment): Android aligns text by its script, so normal and opposite are swapped
   * when the direction of the paragraph and of the script (the first strong letter, as StaticLayout reads it) differ. A Hebrew line in a left-to-right paragraph with no
   * textAlign is drawn at the left, and with "right" at the right; the same line in a right-to-left paragraph the other way round.
   */
  private fun alignment(): Layout.Alignment {
    val paragraphIsRtl = paragraphRtl ?: (layoutDirection == LAYOUT_DIRECTION_RTL)
    val scriptIsRtl = text.isNotEmpty() && TextDirectionHeuristics.FIRSTSTRONG_LTR.isRtl(text, 0, text.length)
    val swap = paragraphIsRtl != scriptIsRtl
    return when (textAlign) {
      "center" -> Layout.Alignment.ALIGN_CENTER
      "right" -> if (swap) Layout.Alignment.ALIGN_NORMAL else Layout.Alignment.ALIGN_OPPOSITE
      else -> if (swap) Layout.Alignment.ALIGN_OPPOSITE else Layout.Alignment.ALIGN_NORMAL
    }
  }

  private fun justification(): Int = if (textAlign == "justify" && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) Layout.JUSTIFICATION_MODE_INTER_WORD else 0

  private fun breakStrategy(): Int =
      when (textBreakStrategy) {
        "simple" -> Layout.BREAK_STRATEGY_SIMPLE
        "balanced" -> Layout.BREAK_STRATEGY_BALANCED
        else -> Layout.BREAK_STRATEGY_HIGH_QUALITY
      }

  private fun hyphenation(): Int =
      when (hyphenationFrequency) {
        "normal" -> Layout.HYPHENATION_FREQUENCY_NORMAL
        "full" -> Layout.HYPHENATION_FREQUENCY_FULL
        else -> Layout.HYPHENATION_FREQUENCY_NONE
      }

  private fun build(paint: TextPaint, content: CharSequence, width: Int): Layout {
    val builder =
        StaticLayout.Builder.obtain(content, 0, content.length, paint, width)
            .setAlignment(alignment())
            .setLineSpacing(0f, 1f)
            .setIncludePad(includeFontPadding)
            .setBreakStrategy(breakStrategy())
            .setHyphenationFrequency(hyphenation())
            .setEllipsize(TextUtils.TruncateAt.END)
            .setMaxLines(limit)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) builder.setJustificationMode(justification())
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) builder.setUseLineSpacingFromFallbacks(true)
    return builder.build()
  }

  private fun overflows(layout: Layout): Boolean {
    val last = layout.lineCount - 1
    return last >= 0 && layout.getEllipsisCount(last) > 0
  }

  /**
   * The layout of the whole text when it fits [limit] lines in [viewWidth]; otherwise of the text up to the last cut that fits, and a "…". A word longer than the room has
   * no cut that fits at any tier and keeps the platform's own cut.
   */
  private fun makeLayout(viewWidth: Int): Layout {
    // one pixel of slack: the box was measured at the width rounded up, the view is laid out at the width rounded
    val width = viewWidth + 1
    val paint = paint()
    val lh = lineHeightPx()
    val whole = build(paint, styled(text, lh), width)
    shown = text
    if (!overflows(whole)) return whole
    val last = whole.lineCount - 1
    val end = whole.getLineStart(last) + whole.getEllipsisStart(last)
    shown = text.substring(0, minOf(end, text.length)) + WordCut.ELLIPSIS
    if (end <= 0 || end > text.length) return whole
    var best: Layout = whole
    for (tier in 0 until WordCut.TIERS) {
      val cuts = WordCut.candidates(text, end, tier)
      if (cuts.isEmpty()) {
        if (tier == 0) break
        continue
      }
      var found: Layout? = null
      var foundAt = 0
      var tries = 0
      for (k in cuts.indices.reversed()) {
        val keep = WordCut.unhungLength(text, cuts[k])
        if (keep <= 0) continue
        val cutText = text.substring(0, keep) + WordCut.ELLIPSIS
        val candidate = build(paint, styled(cutText, lh), width)
        if (!overflows(candidate)) {
          found = candidate
          foundAt = cuts[k]
          shown = cutText
          break
        }
        if (++tries >= MAX_TRIES) break
      }
      if (found != null) {
        best = found
        // a one-line cut that keeps under half of its line (a short word before a long code) is made again with more places to cut, while there are longer ones
        val poor = limit == 1 && tier < WordCut.TIERS - 1 && found.getLineWidth(0) < WordCut.POOR * viewWidth
        if (!poor || WordCut.candidates(text, end, tier + 1).none { it > foundAt }) return found
      } else if (limit != 1) {
        break
      }
    }
    return best
  }

  private companion object {
    /** At most this many cuts are laid out before the platform's own cut is kept. */
    const val MAX_TRIES = 8
  }
}
