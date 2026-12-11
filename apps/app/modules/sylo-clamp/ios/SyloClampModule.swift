// A text cut to a number of lines at a word, drawn by the view that lays it out. The cut is made in this view's own layout (built the first time it draws at a size, and
// again whenever the size, the text, the type or the system's type size changes, always before the draw that shows it), so no frame JavaScript did not run in can show
// a half word: the platform's own clamp cuts at the letter the last line runs out on. JavaScript passes the text, the line limit and the type; ui/ClampedText.tsx reaches
// it, never directly.
import ExpoModulesCore
import UIKit

public class SyloClampModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SyloClamp")

    View(SyloClampView.self) {
      Prop("text") { (view: SyloClampView, value: String?) in view.update { $0.text = value ?? "" } }
      Prop("limit") { (view: SyloClampView, value: Int?) in view.update { $0.limit = max(1, value ?? 1) } }
      Prop("fontFamily") { (view: SyloClampView, value: String?) in view.update { $0.fontFamily = value } }
      Prop("fontSize") { (view: SyloClampView, value: Double?) in view.update { $0.fontSize = CGFloat(value ?? 14) } }
      Prop("fontWeight") { (view: SyloClampView, value: String?) in view.update { $0.fontWeight = value } }
      Prop("fontStyle") { (view: SyloClampView, value: String?) in view.update { $0.fontStyle = value } }
      Prop("lineHeight") { (view: SyloClampView, value: Double?) in view.update { $0.lineHeight = value.map { CGFloat($0) } } }
      Prop("letterSpacing") { (view: SyloClampView, value: Double?) in view.update { $0.letterSpacing = value.map { CGFloat($0) } } }
      // an ARGB colour as the number React Native's processColor gives (0xAARRGGBB)
      Prop("color") { (view: SyloClampView, value: Double?) in view.update { $0.color = SyloClampView.colour(argb: value ?? 0xFF00_0000) } }
      Prop("textAlign") { (view: SyloClampView, value: String?) in view.update { $0.textAlign = value } }
      Prop("underline") { (view: SyloClampView, value: Bool?) in view.update { $0.underline = value ?? false } }
      Prop("strikethrough") { (view: SyloClampView, value: Bool?) in view.update { $0.strikethrough = value ?? false } }
      Prop("tabularNumbers") { (view: SyloClampView, value: Bool?) in view.update { $0.tabularNumbers = value ?? false } }
      Prop("allowFontScaling") { (view: SyloClampView, value: Bool?) in view.update { $0.allowFontScaling = value ?? true } }
      Prop("maxFontSizeMultiplier") { (view: SyloClampView, value: Double?) in view.update { $0.maxFontSizeMultiplier = value.map { CGFloat($0) } } }
      // a name a rig finds the view by (the dev vectors screen)
      Prop("label") { (view: SyloClampView, value: String?) in view.accessibilityIdentifier = value }
      Prop("paragraphRtl") { (view: SyloClampView, value: Bool?) in view.update { $0.paragraphRtl = value } }
      Prop("lineBreakStrategy") { (view: SyloClampView, value: String?) in view.update { $0.lineBreakStrategy = value } }
    }
  }
}
