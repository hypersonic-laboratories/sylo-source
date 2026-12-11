/**
 * StatusLine: a one-line status that swaps like a thought, not a ticker.
 *
 *   <StatusLine text="Searching flights on tap.pt…" shimmer={ownsLoop} />
 *
 * - Holds every line >= 2000 ms (`thinkHold`); faster updates coalesce to the latest.
 * - Swap: the old line rises −8 pt and fades in 150 ms; the new one rises from +8 pt after a 50 ms gap
 *   (`swap` curve). Lines are stacked absolutely in a fixed-height row, so nothing around it twitches.
 *   Each line is its own keyed layer running a Reanimated CSS animation (UI thread); no layout
 *   animations, so the swap can't be thrown off by a parent's reflow.
 * - `shimmer` runs the darker ShimmerText band only when the ambient priority gives this line the
 *   loop; otherwise the words sit still in their muted role.
 * - The first line is simply there (nothing present at mount animates), and so are the first words after none.
 * - Reduce Motion: the swap is an opacity crossfade, no travel. Announced politely to VoiceOver
 *   (announce(): iOS ignores liveRegion), ONCE: when the same status is drawn in several places (the
 *   Chat header and both accessory copies), only the one that owns it passes `announce`.
 * - Accessibility sizes: the row's height follows the scaled line height (never a fixed caption box).
 * - `seen={false}` while the line is off screen (its tab hidden): a change it couldn't show lands as a
 *   cut, and so does one that arrives in the beat after it comes back (BACK_MS), so a status that moved
 *   on while you were away (Chat's "Done" → "Ready") never plays its swap at you on your return.
 */
import { useEffect, useRef, useState } from "react";
import { type ColorValue, StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import { cssEase, distance, duration } from "../design/motion";
import type { ViewStyleProp } from "../design/styles";
import type { TextColorRole } from "../design/tokens";
import { type TypeToken, typeScale } from "../design/typography";
import { announce, useReducedMotion } from "../design/useReducedMotion";
import { useFontScale } from "../ui/useFontScale";
import { heldWait } from "./held-wait";
import { ShimmerText } from "./ShimmerText";

/**
 * Hold each value for at least `hold` ms; changes inside the window coalesce to the latest. `atOnce` names the changes that skip the wait: they
 * are taken in the render that sees them, not by a timer, which on a busy JS thread (a long chat drawing) ran a second or more late.
 */
export function useHeldValue<T>(value: T, hold: number = duration.thinkHold, atOnce?: (shown: T, next: T) => boolean): T {
  const [shown, setShown] = useState(value);
  const since = useRef(0);
  // set during the render: React draws again at once with the new value, before anything is committed
  const jump = !Object.is(value, shown) && atOnce !== undefined && atOnce(shown, value);
  if (jump) {
    since.current = Date.now();
    setShown(value);
  }
  useEffect(() => {
    if (Object.is(value, shown)) return;
    const wait = heldWait({ shown, next: value, since: since.current, now: Date.now(), hold, atOnce });
    const t = setTimeout(() => {
      since.current = Date.now();
      setShown(value);
    }, wait);
    return () => clearTimeout(t);
  }, [value, shown, hold, atOnce]);
  return jump ? value : shown;
}

const RISE_IN = { from: { opacity: 0, transform: [{ translateY: distance.base }] }, to: { opacity: 1, transform: [{ translateY: 0 }] } };
const RISE_OUT = { from: { opacity: 1, transform: [{ translateY: 0 }] }, to: { opacity: 0, transform: [{ translateY: -distance.base }] } };
const FADE_IN = { from: { opacity: 0 }, to: { opacity: 1 } };
const FADE_OUT = { from: { opacity: 1 }, to: { opacity: 0 } };

/** The widest (pt) a line that is leaving may be: wider than any status the header or the tab accessory holds. */
const OUT_MAX = 480;

/** The beat after the line comes back on screen, in which a change is a catch-up (a cut), not news (a swap). */
const BACK_MS = 400;

/** `still`: drawn as it is (the first line, or a catch-up), no swap in. */
type Layer = { key: number; text: string; out: boolean; still?: boolean };

export type StatusLineProps = {
  text: string;
  shimmer?: boolean;
  variant?: TypeToken;
  color?: TextColorRole;
  align?: "start" | "center";
  /** Minimum life of a line (ms). */
  hold?: number;
  /** Cap Dynamic Type for chrome lines (e.g. 1.3 in the tab accessory, which can't grow taller). */
  maxFontSizeMultiplier?: number;
  /** A raw colour over the role (e.g. iOS PlatformColor inside system glass, which adapts per trait). */
  ink?: ColorValue;
  /** Speak changes (iOS announce, Android live region). False on every copy but the one that owns the status. */
  announce?: boolean;
  /** Speak the first line too (a line drawn afresh as its glass opens is news, unlike one that is simply there at mount). */
  announceFirst?: boolean;
  /** False while the line is off screen (its screen not focused): changes land as cuts (see above). */
  seen?: boolean;
  /** Called once a swap is over: the line that left is gone and only the new one is drawn (a glass around the line closes in then, not before). */
  onSettled?: () => void;
  style?: ViewStyleProp;
};

export function StatusLine({
  text,
  shimmer = false,
  variant = "caption",
  color = "tertiary",
  align = "center",
  hold,
  maxFontSizeMultiplier,
  ink,
  announce: speaks = true,
  announceFirst = false,
  seen = true,
  onSettled,
  style,
}: StatusLineProps) {
  const reduced = useReducedMotion();
  const shown = useHeldValue(text, hold);
  const seq = useRef(1);
  const [layers, setLayers] = useState<Layer[]>([{ key: 0, text: shown, out: false, still: true }]);

  // the first words after none have nothing to swap from: they are drawn in the render that sees them, not one effect later (on a long chat
  // that hop was a second or more, with their glass already open and empty). A glass around the line is what reveals them
  if (shown !== "" && layers.every((l) => l.text === "")) setLayers([{ key: seq.current++, text: shown, out: false, still: true }]);

  // the swap's end is told to whoever asked (kept in a ref: the timer below outlives the render that made it)
  const settled = useRef(onSettled);
  settled.current = onSettled;

  // when the line last came back on screen (this effect runs before the swap's, in the same commit)
  const backAt = useRef(0);
  const wasSeen = useRef(seen);
  useEffect(() => {
    if (seen && !wasSeen.current) backAt.current = Date.now();
    wasSeen.current = seen;
  }, [seen]);

  useEffect(() => {
    const cut = !seen || Date.now() - backAt.current < BACK_MS;
    setLayers((ls) => {
      const live = ls.find((l) => !l.out);
      if (live?.text === shown) return ls;
      if (cut) return [{ key: seq.current++, text: shown, out: false, still: true }];
      return [...ls.filter((l) => !l.out).map((l) => ({ ...l, out: true })), { key: seq.current++, text: shown, out: false }];
    });
    const t = setTimeout(
      () => {
        setLayers((ls) => ls.filter((l) => !l.out));
        settled.current?.();
      },
      duration.quick + duration.swapGap + 60,
    );
    return () => clearTimeout(t);
  }, [shown, seen]);

  // status changes are spoken politely (the first line is simply there, like its look)
  const spoken = useRef(announceFirst ? "" : shown);
  useEffect(() => {
    if (spoken.current === shown) return;
    spoken.current = shown;
    if (speaks && shown !== "") announce(shown, { shownIn: "live-region" });
  }, [shown, speaks]);

  const fontScale = useFontScale();
  const t = typeScale[variant];
  const cap = maxFontSizeMultiplier ?? t.maxFontSizeMultiplier;
  const scale = Math.max(1, cap ? Math.min(fontScale, cap) : fontScale);
  const lh = Math.ceil(t.lineHeight * scale);
  return (
    <View style={[{ minHeight: lh }, style]} accessible accessibilityLabel={shown} accessibilityLiveRegion={speaks ? "polite" : "none"}>
      {layers.map((l) => (
        <Animated.View
          key={l.key}
          style={[
            StyleSheet.absoluteFill,
            styles.line,
            { justifyContent: align === "center" ? "center" : "flex-start" },
            l.still && !l.out
              ? null
              : {
                  animationName: l.out ? (reduced ? FADE_OUT : RISE_OUT) : reduced ? FADE_IN : RISE_IN,
                  animationDuration: duration.quick,
                  animationDelay: l.out ? 0 : duration.swapGap,
                  animationFillMode: "both",
                  animationTimingFunction: cssEase.swap,
                },
          ]}
        >
          <ShimmerText
            text={l.text}
            variant={variant}
            color={color}
            ink={ink}
            active={shimmer && !l.out}
            maxFontSizeMultiplier={maxFontSizeMultiplier}
            style={l.out ? styles.leaving : undefined}
          />
        </Animated.View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  line: { flexDirection: "row", alignItems: "center" },
  // a line on its way out keeps the width of its words: the box is already the new line's size, and the old words must not shrink to "Wo…"
  leaving: { maxWidth: OUT_MAX, flexShrink: 0 },
});
