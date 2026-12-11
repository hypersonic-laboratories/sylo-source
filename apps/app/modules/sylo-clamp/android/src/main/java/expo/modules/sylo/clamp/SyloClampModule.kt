// A text cut to a number of lines at a word, drawn by the view that lays it out. The cut is made in this view's own layout pass (on every size change, before the draw
// that shows it), so no frame JavaScript did not run in can show a half word: the platform's own clamp cuts at the letter the last line runs out on. JavaScript passes the
// text, the line limit and the type; ui/ClampedText.tsx reaches it, never directly.
package expo.modules.sylo.clamp

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class SyloClampModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("SyloClamp")

    View(SyloClampView::class) {
      Prop("text") { view, value: String? -> view.update { text = value ?: "" } }
      Prop("limit") { view, value: Int? -> view.update { limit = maxOf(1, value ?: 1) } }
      Prop("fontFamily") { view, value: String? -> view.update { fontFamily = value } }
      Prop("fontSize") { view, value: Float? -> view.update { fontSize = value ?: 14f } }
      Prop("fontWeight") { view, value: String? -> view.update { fontWeight = value } }
      Prop("fontStyle") { view, value: String? -> view.update { fontStyle = value } }
      Prop("lineHeight") { view, value: Float? -> view.update { lineHeight = value } }
      Prop("letterSpacing") { view, value: Float? -> view.update { letterSpacing = value } }
      // an ARGB colour as the number React Native's processColor gives (signed or not)
      Prop("color") { view, value: Double? -> view.update { color = (value ?: 0.0).toLong().toInt() } }
      Prop("textAlign") { view, value: String? -> view.update { textAlign = value } }
      Prop("underline") { view, value: Boolean? -> view.update { underline = value ?: false } }
      Prop("strikethrough") { view, value: Boolean? -> view.update { strikethrough = value ?: false } }
      Prop("tabularNumbers") { view, value: Boolean? -> view.update { tabularNumbers = value ?: false } }
      Prop("allowFontScaling") { view, value: Boolean? -> view.update { allowFontScaling = value ?: true } }
      Prop("maxFontSizeMultiplier") { view, value: Float? -> view.update { maxFontSizeMultiplier = value ?: Float.NaN } }
      Prop("includeFontPadding") { view, value: Boolean? -> view.update { includeFontPadding = value ?: true } }
      Prop("textBreakStrategy") { view, value: String? -> view.update { textBreakStrategy = value } }
      // a name a rig finds the view by (the dev vectors screen); a screen reader meets the sibling text, which is the whole text
      Prop("label") { view, value: String? -> view.contentDescription = value }
      Prop("paragraphRtl") { view, value: Boolean? -> view.update { paragraphRtl = value } }
      Prop("hyphenationFrequency") { view, value: String? -> view.update { hyphenationFrequency = value } }
    }
  }
}
