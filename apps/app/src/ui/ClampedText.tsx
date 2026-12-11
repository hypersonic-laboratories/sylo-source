/**
 * ClampedText, iOS and Android: a text cut to `limit` lines (one or more) at a word, with a closing "…" (the rule is in clamp.ts). The platform's own clamp ends the last
 * line at the letter it runs out on ("a tiny leathe…"), and a cut made in JavaScript after layout cannot be right in a frame JavaScript does not run in (a window
 * resize, a split screen, a fold, an animation's commit): the platform lays that frame out and draws it. So the cut is made by a native view (modules/sylo-clamp) inside
 * its own layout pass, when the platform gives it its size, before the draw that shows it. No JavaScript runs in between and nothing is measured by twins or searched.
 *
 * The platform's own text stays in the flow, drawn in no colour that shows: it gives the wrapper its size (the room the text has, so a chip or a centred title that hugs its words
 * grows back when its row widens), it keeps the caller's props, touches and accessibility, and it is what a screen reader reads: the whole text. The native view is drawn
 * over it, the same box inside the same padding, out of the touch and accessibility trees. The layout styles (size, flex, margin, position, transform, opacity) are the
 * wrapper's, as they were the text's, and so are its background, border and shadow; everything else (the type, the padding) stays with the text.
 *
 * A text the view cannot draw as the platform would (a shadow, a decoration colour, a Dynamic Type ramp) keeps the platform's own clamp.
 */
import { type Ref, useMemo } from "react";
import { type ColorValue, I18nManager, Platform, processColor, Text as RNText, StyleSheet, View } from "react-native";

import { SyloClampText } from "../../modules/sylo-clamp";
import type { ClampedTextProps } from "./ClampedText.types";
import { apart, nativeType, padsOf, transformed } from "./clampStyle";

/**
 * The platform's text, drawn so that nothing of it shows: its box is the room, its words are what a screen reader reads, and its own clamp (a letter cut) is never seen.
 * Not a `transparent` colour: the platform leaves a fully transparent colour out of the text's attributes and draws the default one.
 *  - Android: the view is drawn at one part in a hundred. Not at none: Android's "High contrast text" setting draws every glyph again in opaque black with a white outline
 *    unless its paint has no alpha at all, which a colour of `#00000001` does not (the double draw: the platform's letter cut over the native view's word cut), and a view at
 *    alpha 0 is "not visible to the user" for the accessibility tree, so TalkBack would leave out the one node that carries the caller's label, role and actions.
 *  - iOS: a colour of one part in 255 of black, which no setting forces opaque. Not an alpha of 0: VoiceOver leaves out a view that is not drawn.
 */
const UNSEEN_ANDROID = { opacity: 0.01 } as const;
const UNSEEN_IOS = { color: "#00000001" } as const;

/** The native view's box: the text's own box, out of touches and out of the accessibility tree. */
const OVER = { position: "absolute", left: 0, top: 0, right: 0, bottom: 0 } as const;

const FILL = { flex: 1 } as const;

/** The platforms whose native view draws the cut. iOS is not one yet: its half has only been typechecked, never run (see ClampedText.native.test.ts). */
const NATIVE_CLAMP: readonly string[] = ["android"];

export function ClampedText({ text, limit, textStyle, cap, rest }: ClampedTextProps) {
  const flat = StyleSheet.flatten(textStyle);
  const { outer, inner } = apart(flat);
  const { onLayout: outerLayout, ref: outerRef, ...ownProps } = rest;
  const type = useMemo(() => nativeType(inner, rest as Record<string, unknown>, (c) => processColor(c as ColorValue)), [inner, rest]);
  const pads = useMemo(() => padsOf(inner), [inner]);
  const ref = useMemo(() => (node: RNText | null) => setRef(outerRef, node), [outerRef]);

  // a text the native view cannot draw as the platform would keeps the platform's own clamp, and so does one where there is no native view: the web, a binary without the
  // module, and iOS, whose half has not run on a simulator yet (the vectors screen /clamp-vectors holds it; the platform joins `NATIVE_CLAMP` when it passes)
  const Cut = NATIVE_CLAMP.includes(Platform.OS) ? SyloClampText : null;
  if (Cut === null || type === null || pads === undefined) {
    return (
      <View style={outer} onLayout={outerLayout}>
        <RNText {...ownProps} ref={ref} numberOfLines={limit} maxFontSizeMultiplier={cap} style={inner}>
          {text}
        </RNText>
      </View>
    );
  }

  const { transform, ...drawn } = type;
  return (
    <View style={outer} onLayout={outerLayout}>
      <RNText
        {...ownProps}
        ref={ref}
        numberOfLines={limit}
        maxFontSizeMultiplier={cap}
        style={[inner, Platform.OS === "android" ? UNSEEN_ANDROID : UNSEEN_IOS]}
      >
        {text}
      </RNText>
      <View pointerEvents="none" style={[OVER, pads]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Cut style={FILL} text={transformed(text, transform)} limit={limit} maxFontSizeMultiplier={cap} paragraphRtl={paragraphRtl(flat)} {...drawn} />
      </View>
    </View>
  );
}

/** Whether the paragraph runs right to left, as Yoga resolves it for the text: its own `direction`, else the app's. */
function paragraphRtl(style: { direction?: string } | undefined): boolean {
  return style?.direction === "rtl" || (style?.direction !== "ltr" && I18nManager.isRTL);
}

function setRef<T>(ref: Ref<T> | undefined, node: T | null): void {
  if (typeof ref === "function") ref(node);
  else if (ref) (ref as { current: T | null }).current = node;
}
