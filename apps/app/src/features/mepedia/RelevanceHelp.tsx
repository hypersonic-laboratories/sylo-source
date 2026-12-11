/**
 * The small "?" beside "Relevance" (the founder: "a small little question mark next to relevance,
 * with a hover state explaining what the relevance score is and how it works, very short"): wherever
 * relevance shows (the web's panel and the phone's page, through RelevanceMeter, and the article's
 * About this page).
 *
 *   Relevance (?)                          0.84
 *              ╭──────────────────────────────────────────────╮
 *              │ How much current, sure context I have about    │   two short lines, nothing else
 *              │ this page. It drops as lines age or were kept  │
 *              │ unsure.                                        │
 *              ╰──────────────────────────────────────────────╯
 *
 * - The web: hover shows it (after a breath, so a passing pointer doesn't flash it), keyboard focus
 *   shows it, a click pins it (touch screens); Escape or a click elsewhere puts it away. A tooltip,
 *   never a dialog: nothing traps focus.
 * - The phone: a tap shows it, a tap anywhere puts it away (a transparent layer over the screen).
 * - A 44 pt hit area round a 16 pt mark: its slop on the phones, an invisible box round it on the web,
 *   which ignores a slop (WebHit). VoiceOver: the meter's own element carries the same words as its hint
 *   (RelevanceMeter), so the "?" adds nothing to hear; on the web it's a button whose description is the words.
 * - It fades in (`quick`), the same under Reduce Motion (a fade is state, not travel).
 */

import { t } from "@lingui/core/macro";
import { SymbolView } from "expo-symbols";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import { Modal, Platform, Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, { FadeIn, ReduceMotion } from "react-native-reanimated";
import { duration, FloatScope, layout, radius, useTheme } from "@/design";
import { WebHit } from "@/features/feed/WebHit";
import { useLanguageUpdates } from "@/i18n/Provider";
import { lastWordsTogether, PressableScale, Text } from "@/ui";
import { useEscape } from "@/ui/escape";
import { useFontScale } from "../../ui/useFontScale";

/** What relevance is and how it moves, in Sylo's words (relevance.ts is the arithmetic): two sentences, a line each. */
const lines = () => [t`How much current, sure context I have about this page.`, t`It drops as lines age or were kept unsure.`] as const;
export const relevanceHint = () => lines().join(" ");

/** The mark (pt), its hit area's slop to 44, the bubble's widest (each sentence on one line at the default size) and its gap from the mark. */
const MARK = 16;
const SLOP = (layout.hit - MARK) / 2;
const WEB_SLOP = { top: SLOP, bottom: SLOP, left: SLOP, right: SLOP };
const BUBBLE_W = 364;
const GAP = 8;
/** How far left of the mark the bubble starts (the word "Relevance" and a breath), so it reads from the label. */
const LEAD = 96;
/** ms the pointer rests on the mark before the words show (web). */
const HOVER_DELAY = 120;

export function RelevanceHelp() {
  return Platform.OS === "web" ? <WebHelp /> : <PhoneHelp />;
}

function Mark() {
  const { colors } = useTheme();
  // it grows with the text beside it (up to twice), as a symbol in a line of text does
  const size = Math.round(MARK * Math.min(2, Math.max(1, useFontScale())));
  return (
    <View style={[styles.mark, { width: size, height: size }]} pointerEvents="none">
      <SymbolView name={{ ios: "questionmark.circle", android: "help", web: "help" }} size={size} weight="medium" tintColor={colors.text.tertiary} />
    </View>
  );
}

function Bubble({ width, style }: { width: number; style?: object }) {
  const { colors, elevation } = useTheme();
  // a sentence a line where they fit; narrower (a phone), one paragraph, which is two lines there
  const split = width >= BUBBLE_W;
  return (
    <Animated.View
      entering={FadeIn.duration(duration.quick).reduceMotion(ReduceMotion.Never)}
      pointerEvents="none"
      style={[styles.bubble, { backgroundColor: colors.bg.surfaceRaised, borderColor: colors.border.subtle, boxShadow: elevation.pill }, style]}
      {...(Platform.OS === "web" ? ({ role: "tooltip" } as object) : null)}
    >
      {split ? (
        lines().map((line) => (
          <Text key={line} variant="footnote">
            {line}
          </Text>
        ))
      ) : (
        <Text variant="footnote">{lastWordsTogether(relevanceHint())}</Text>
      )}
    </Animated.View>
  );
}

/** The phone: a tap shows the words under (or over) the mark; a tap anywhere puts them away. */
function PhoneHelp() {
  useLanguageUpdates();
  const { width, height } = useWindowDimensions();
  const mark = useRef<ComponentRef<typeof View>>(null);
  const [at, setAt] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const open = () => mark.current?.measureInWindow((x, y, w, h) => setAt({ x, y, w, h }));
  const w = Math.min(BUBBLE_W, width - layout.gutter.compact * 2);
  // under the mark when there's room for two lines and more below it, else over it; from the label's start
  const below = at ? at.y + at.h + GAP + 96 < height : true;
  const left = at ? Math.max(layout.gutter.compact, Math.min(at.x - LEAD, width - w - layout.gutter.compact)) : 0;
  return (
    <View ref={mark} collapsable={false}>
      <PressableScale
        onPress={open}
        haptic="select"
        pressScale="pressSmall"
        hitSlop={SLOP}
        accessibilityLabel={t`What relevance means`}
        accessibilityHint={relevanceHint()}
      >
        <Mark />
      </PressableScale>
      {at ? (
        <Modal transparent visible animationType="none" onRequestClose={() => setAt(null)} statusBarTranslucent>
          <FloatScope>
            <Pressable style={StyleSheet.absoluteFill} onPress={() => setAt(null)} accessibilityLabel={t`Close`} />
            <Bubble width={w} style={{ position: "absolute", left, width: w, ...(below ? { top: at.y + at.h + GAP } : { bottom: height - at.y + GAP }) }} />
          </FloatScope>
        </Modal>
      ) : null}
    </View>
  );
}

/** The web: hover (after a breath), focus, or a click to pin it; Escape or a click elsewhere puts it away. */
function WebHelp() {
  useLanguageUpdates();
  const root = useRef<ComponentRef<typeof View>>(null);
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [shift, setShift] = useState(0);
  const [w, setW] = useState(BUBBLE_W);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const open = hover || focus || pinned;

  // keep the words inside the window: from the label's start, nudged in from either edge
  useEffect(() => {
    if (!open) return;
    const el = root.current as unknown as HTMLElement | null;
    if (!el?.getBoundingClientRect) return;
    const r = el.getBoundingClientRect();
    const bw = Math.min(BUBBLE_W, window.innerWidth - 32);
    setW(bw);
    setShift(Math.max(16, Math.min(r.left - LEAD, window.innerWidth - bw - 16)) - r.left);
  }, [open]);

  // Escape puts it away, and nothing under it (the globe's pick) with it (@/ui/escape)
  useEscape(open, () => {
    setPinned(false);
    setHover(false);
    setFocus(false);
  });
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      const el = root.current as unknown as HTMLElement | null;
      if (el && !el.contains(e.target as Node)) setPinned(false);
    };
    document.addEventListener("pointerdown", down, true);
    return () => document.removeEventListener("pointerdown", down, true);
  }, [open]);
  useEffect(() => () => clearTimeout(timer.current), []);

  return (
    <View ref={root} style={styles.anchor}>
      <PressableScale
        onPress={() => setPinned((p) => !p)}
        onHoverIn={() => {
          clearTimeout(timer.current);
          timer.current = setTimeout(() => setHover(true), HOVER_DELAY);
        }}
        onHoverOut={() => {
          clearTimeout(timer.current);
          setHover(false);
        }}
        onFocus={() => setFocus(true)}
        onBlur={() => setFocus(false)}
        pressScale="pressSmall"
        hitSlop={SLOP}
        accessibilityLabel={t`What relevance means`}
        accessibilityHint={relevanceHint()}
        style={styles.face}
      >
        <WebHit slop={WEB_SLOP} />
        <Mark />
      </PressableScale>
      {open ? <Bubble width={w} style={{ position: "absolute", bottom: MARK + GAP, left: shift, width: w, zIndex: 20 }} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  anchor: { position: "relative", zIndex: 20 },
  face: { borderRadius: radius.full },
  mark: { alignItems: "center", justifyContent: "center" },
  bubble: { paddingVertical: 9, paddingHorizontal: 12, borderRadius: 12, borderCurve: "continuous", borderWidth: StyleSheet.hairlineWidth },
});
