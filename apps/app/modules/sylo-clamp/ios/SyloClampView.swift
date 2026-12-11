import CoreText
import ExpoModulesCore
import UIKit

/// Draws a text cut to `limit` lines at a word, with a closing "…". The cut is decided in this view's own layout, built the first time the view draws at a size and again
/// whenever the size, the text, the type or the system's type size changes, always before the draw that shows it. The type is made the way React Native makes it for its own
/// text (the same size multiplier table, line height and baseline rule, TextKit container settings), so the layout here has the lines the sibling text was measured with.
final class SyloClampView: ExpoView {
  var text = ""
  var limit = 1
  var fontFamily: String?
  var fontSize: CGFloat = 14
  var fontWeight: String?
  var fontStyle: String?
  var lineHeight: CGFloat?
  var letterSpacing: CGFloat?
  var color = UIColor.black
  var textAlign: String?
  var underline = false
  var strikethrough = false
  var tabularNumbers = false
  var allowFontScaling = true
  var maxFontSizeMultiplier: CGFloat?
  var lineBreakStrategy: String?
  /// Whether the paragraph runs right to left (as Yoga resolves it for React Native's own text); nil: this view's own layout direction.
  var paragraphRtl: Bool?

  private var manager: NSLayoutManager?
  private var container: NSTextContainer?
  private var builtFor = ""

  /// What is drawn: the whole text, or the text up to the cut and a "…". Read through the accessibility tree, so a rig can hold it to the vectors.
  private(set) var shown = ""

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    backgroundColor = .clear
    isOpaque = false
    // a size change draws again, and the layout is rebuilt in that draw, before anything shows
    contentMode = .redraw
    isAccessibilityElement = true
    accessibilityTraits = .staticText
  }

  /// Props arrive one at a time: the layout is rebuilt once, at the next draw.
  func update(_ change: (SyloClampView) -> Void) {
    change(self)
    manager = nil
    setNeedsDisplay()
  }

  static func colour(argb: Double) -> UIColor {
    let v = UInt32(truncatingIfNeeded: Int64(argb))
    return UIColor(
      red: CGFloat((v >> 16) & 0xFF) / 255,
      green: CGFloat((v >> 8) & 0xFF) / 255,
      blue: CGFloat(v & 0xFF) / 255,
      alpha: CGFloat((v >> 24) & 0xFF) / 255)
  }

  override func traitCollectionDidChange(_ previous: UITraitCollection?) {
    super.traitCollectionDidChange(previous)
    manager = nil
    setNeedsDisplay()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    ensureLayout()
  }

  override func draw(_ rect: CGRect) {
    guard let container = ensureLayout(), let manager else { return }
    let glyphs = manager.glyphRange(for: container)
    manager.drawBackground(forGlyphRange: glyphs, at: .zero)
    manager.drawGlyphs(forGlyphRange: glyphs, at: .zero)
  }

  // MARK: type

  /// React Native's size multiplier for the system's text size (RCTAccessibilityManager), so the type here is the size its own text is measured at.
  private static func sizeMultiplier() -> CGFloat {
    switch UIApplication.shared.preferredContentSizeCategory {
    case .extraSmall: return 0.823
    case .small: return 0.882
    case .medium: return 0.941
    case .large: return 1.0
    case .extraLarge: return 1.118
    case .extraExtraLarge: return 1.235
    case .extraExtraExtraLarge: return 1.353
    case .accessibilityMedium: return 1.786
    case .accessibilityLarge: return 2.143
    case .accessibilityExtraLarge: return 2.643
    case .accessibilityExtraExtraLarge: return 3.143
    case .accessibilityExtraExtraExtraLarge: return 3.571
    default: return 1.0
    }
  }

  private func effectiveMultiplier() -> CGFloat {
    guard allowFontScaling else { return 1 }
    let m = SyloClampView.sizeMultiplier()
    if let cap = maxFontSizeMultiplier, cap >= 1 { return min(cap, m) }
    return m
  }

  private func weight() -> UIFont.Weight {
    switch fontWeight {
    case "100": return .ultraLight
    case "200": return .thin
    case "300": return .light
    case "500": return .medium
    case "600": return .semibold
    case "700", "bold": return .bold
    case "800": return .heavy
    case "900": return .black
    default: return .regular
    }
  }

  private func font() -> UIFont {
    let size = fontSize * effectiveMultiplier()
    let italic = fontStyle == "italic"
    var base: UIFont
    if let family = fontFamily, family.lowercased() == "ui-monospace" {
      base = UIFont.monospacedSystemFont(ofSize: size, weight: weight())
    } else if let family = fontFamily, family != "System", let named = UIFont(name: family, size: size) {
      base = named
    } else if let family = fontFamily, let match = UIFont.fontNames(forFamilyName: family).first, let named = UIFont(name: match, size: size) {
      base = named
    } else {
      base = UIFont.systemFont(ofSize: size, weight: weight())
    }
    if italic, let descriptor = base.fontDescriptor.withSymbolicTraits(base.fontDescriptor.symbolicTraits.union(.traitItalic)) {
      base = UIFont(descriptor: descriptor, size: size)
    }
    if tabularNumbers {
      let features: [[UIFontDescriptor.FeatureKey: Int]] = [[.type: kNumberSpacingType, .selector: kMonospacedNumbersSelector]]
      base = UIFont(descriptor: base.fontDescriptor.addingAttributes([.featureSettings: features]), size: size)
    }
    return base
  }

  private func alignment() -> NSTextAlignment {
    switch textAlign {
    case "left": return .left
    case "right": return .right
    case "center": return .center
    case "justify": return .justified
    default: return .natural
    }
  }

  private func attributes(_ font: UIFont) -> [NSAttributedString.Key: Any] {
    var attrs: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: color]
    if let spacing = letterSpacing { attrs[.kern] = spacing }
    let style = NSMutableParagraphStyle()
    style.alignment = alignment()
    if lineBreakStrategy == "push-out" { style.lineBreakStrategy = .pushOut }
    else if lineBreakStrategy == "hangul-word" { style.lineBreakStrategy = .hangulWordPriority }
    else if lineBreakStrategy == "standard" { style.lineBreakStrategy = .standard }
    if let lh = lineHeight {
      let height = lh * effectiveMultiplier()
      style.minimumLineHeight = height
      style.maximumLineHeight = height
      // React Native centres the text in a taller line by a baseline offset (RCTApplyBaselineOffset)
      if height >= font.lineHeight { attrs[.baselineOffset] = (height - font.lineHeight) / 2 }
    }
    style.baseWritingDirection = (paragraphRtl ?? (effectiveUserInterfaceLayoutDirection == .rightToLeft)) ? .rightToLeft : .leftToRight
    attrs[.paragraphStyle] = style
    if underline { attrs[.underlineStyle] = NSUnderlineStyle.single.rawValue }
    if strikethrough { attrs[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
    return attrs
  }

  // MARK: layout

  private func lay(_ content: String, width: CGFloat, attrs: [NSAttributedString.Key: Any]) -> (NSLayoutManager, NSTextContainer) {
    let container = NSTextContainer(size: CGSize(width: width, height: CGFloat.greatestFiniteMagnitude))
    container.lineFragmentPadding = 0
    container.lineBreakMode = .byTruncatingTail
    container.maximumNumberOfLines = limit
    let manager = NSLayoutManager()
    manager.usesFontLeading = false
    manager.addTextContainer(container)
    let storage = NSTextStorage(attributedString: NSAttributedString(string: content, attributes: attrs))
    storage.addLayoutManager(manager)
    manager.ensureLayout(for: container)
    return (manager, container)
  }

  /// The UTF-16 offset the platform's cut falls at in the last line, or nil when the whole text fits.
  private func overflowStart(_ manager: NSLayoutManager, _ container: NSTextContainer) -> Int? {
    let glyphs = manager.glyphRange(for: container)
    guard glyphs.length > 0 else { return nil }
    let truncated = manager.truncatedGlyphRange(inLineFragmentForGlyphAt: NSMaxRange(glyphs) - 1)
    guard truncated.location != NSNotFound, truncated.length > 0 else { return nil }
    return manager.characterIndexForGlyph(at: truncated.location)
  }

  private func lastLineWidth(_ manager: NSLayoutManager, _ container: NSTextContainer) -> CGFloat {
    let glyphs = manager.glyphRange(for: container)
    guard glyphs.length > 0 else { return 0 }
    return manager.lineFragmentUsedRect(forGlyphAt: NSMaxRange(glyphs) - 1, effectiveRange: nil).width
  }

  @discardableResult
  private func ensureLayout() -> NSTextContainer? {
    guard bounds.width > 0 else { return nil }
    // one device pixel of slack: the box was measured at a width rounded up, and Yoga rounds the edges of this view (an absolutely positioned child inside the padding) to the
    // pixel grid, so it can be a fraction narrower than the line it holds; TextKit would then wrap or cut a text that fits (the same slack the Android view has)
    let width = bounds.width + 1 / (window?.screen.scale ?? UIScreen.main.scale)
    let key = "\(width)|\(effectiveMultiplier())"
    if manager != nil, key == builtFor { return container }
    let (m, c) = makeLayout(width: width)
    manager = m
    container = c
    builtFor = key
    return c
  }

  /// The layout of the whole text when it fits `limit` lines in `width`; otherwise of the text up to the last cut that fits, and a "…". A word longer than the room has no cut
  /// that fits at any tier and keeps the platform's own cut.
  private func makeLayout(width: CGFloat) -> (NSLayoutManager, NSTextContainer) {
    let attrs = attributes(font())
    let whole = lay(text, width: width, attrs: attrs)
    shown = text
    accessibilityLabel = shown
    guard let platformEnd = overflowStart(whole.0, whole.1) else { return whole }
    let ns = text as NSString
    let end = min(platformEnd, ns.length)
    shown = ns.substring(to: end) + WordCut.ellipsis
    accessibilityLabel = shown
    if end <= 0 { return whole }
    var best = whole
    for tier in 0..<WordCut.tiers {
      let cuts = WordCut.candidates(ns, end: end, tier: tier)
      if cuts.isEmpty {
        if tier == 0 { break }
        continue
      }
      var found: (NSLayoutManager, NSTextContainer)?
      var foundAt = 0
      var tries = 0
      for k in cuts.indices.reversed() {
        let keep = WordCut.unhungLength(ns, end: cuts[k])
        if keep <= 0 { continue }
        let cutText = ns.substring(to: keep) + WordCut.ellipsis
        let candidate = lay(cutText, width: width, attrs: attrs)
        if overflowStart(candidate.0, candidate.1) == nil {
          found = candidate
          foundAt = cuts[k]
          shown = cutText
          accessibilityLabel = shown
          break
        }
        tries += 1
        if tries >= 8 { break }
      }
      if let found {
        best = found
        // a one-line cut that keeps under half of its line (a short word before a long code) is made again with more places to cut, while there are longer ones
        let poor = limit == 1 && tier < WordCut.tiers - 1 && lastLineWidth(found.0, found.1) < WordCut.poor * width
        if !poor || !WordCut.candidates(ns, end: end, tier: tier + 1).contains(where: { $0 > foundAt }) { return found }
      } else if limit != 1 {
        break
      }
    }
    return best
  }
}
