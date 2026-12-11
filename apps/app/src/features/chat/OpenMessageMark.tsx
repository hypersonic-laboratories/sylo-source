/**
 * The mark on a bubble Chat opened (./open-message-mark.ts): a tint drawn inside the bubble, over its own colour and under its
 * words, so it never changes the bubble's size. `MarkedWords` draws the quote's words with a soft background behind them.
 */
import { type ComponentRef, type ReactNode, use, useEffect, useRef } from "react";
import { Text as NativeText, StyleSheet, View } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";

import { cssEase, duration, ms, radius, useReducedMotion, useTheme, withAlpha } from "@/design";

import { hasQuote, markRuns } from "./open-message-find";
import { MARK_FADE_MS, registerCard, useMessageMark } from "./open-message-mark";
import { RevealRangeContext } from "./reveal";

export type MarkSide = "you" | "sylo";

/** What the mark is drawn in over a bubble of `side`: a darker blue over yours (its white words keep their contrast), the accent over your Sylo's. */
export function useMarkColors(side: MarkSide) {
  const { colors } = useTheme();
  return side === "you"
    ? { fill: "rgba(0,0,0,.28)", words: "rgba(0,0,0,.4)" }
    : { fill: withAlpha(colors.accent.solid, 0.2), words: withAlpha(colors.accent.solid, 0.3) };
}

/** The bubble's own corners, so the mark follows its tail. `pointed`: the tail corner is drawn (the last bubble of a run). */
export function markCorners(side: MarkSide, pointed: boolean) {
  const corner = pointed ? radius.tag : radius.bubble;
  return side === "you" ? { borderBottomEndRadius: corner } : { borderBottomStartRadius: corner };
}

export function MarkOverlay({ id, side, pointed }: { id: string; side: MarkSide; pointed: boolean }) {
  const fading = useMessageMark((s) => (s.mark?.id === id ? s.mark.fading : null));
  return fading === null ? null : <MarkFill side={side} pointed={pointed} fading={fading} />;
}

/** The tint itself: easing out when `fading`; the page of an older message keeps them on. */
export function MarkFill({ side, pointed, fading = false }: { side: MarkSide; pointed: boolean; fading?: boolean }) {
  const reduced = useReducedMotion();
  const colors = useMarkColors(side);
  // the entrance is on a wrapper: a layout animation would otherwise overwrite the opacity the fade-out sets
  return (
    <Animated.View pointerEvents="none" entering={reduced ? undefined : FadeIn.duration(ms(duration.quick))} style={styles.mark}>
      <Animated.View
        style={[
          styles.mark,
          { backgroundColor: colors.fill },
          markCorners(side, pointed),
          { opacity: fading ? 0 : 1, transitionProperty: "opacity", transitionDuration: ms(MARK_FADE_MS), transitionTimingFunction: cssEase.out } as object,
        ]}
      />
    </Animated.View>
  );
}

/**
 * A card, marked while a status that points at it has just taken the person there (./needs.ts): a soft accent wash and a hairline in the accent over
 * the card's own shape, easing out as a bubble's mark does. The card's `id` is the ask's; `corner` is its own radius. With no mark on it, a plain
 * wrapper that draws nothing.
 */
export function CardMark({ id, corner = radius.panel, children }: { id: string; corner?: number; children: ReactNode }) {
  const fading = useMessageMark((s) => (s.mark?.id === id ? s.mark.fading : null));
  const reduced = useReducedMotion();
  const { colors } = useTheme();
  const box = useRef<ComponentRef<typeof View>>(null);
  const revealRange = use(RevealRangeContext);
  // brought into view when the chat has scrolled to its row (./open-message-host.ts): a card at the foot of a tall row is below the screen otherwise
  useEffect(() => {
    if (id === "" || revealRange === null) return;
    return registerCard(id, () => box.current?.measureInWindow((_x, y, _w, height) => revealRange(y, y + height)));
  }, [id, revealRange]);
  return (
    <View ref={box} collapsable={false}>
      {children}
      {fading === null ? null : (
        <Animated.View pointerEvents="none" entering={reduced ? undefined : FadeIn.duration(ms(duration.quick))} style={styles.mark}>
          <Animated.View
            style={[
              styles.mark,
              {
                borderRadius: corner,
                backgroundColor: withAlpha(colors.accent.solid, 0.14),
                borderWidth: 2,
                borderColor: withAlpha(colors.accent.solid, 0.7),
                opacity: fading ? 0 : 1,
                transitionProperty: "opacity",
                transitionDuration: ms(MARK_FADE_MS),
                transitionTimingFunction: cssEase.out,
              } as object,
            ]}
          />
        </Animated.View>
      )}
    </View>
  );
}

/** The quote of the mark on row `id`, when its words hold it: the rest of the time, nothing to draw but the tint. */
export function useMarkedQuote(id: string, words: string): string | undefined {
  const quote = useMessageMark((s) => (s.mark?.id === id ? s.mark.quote : undefined));
  return hasQuote(words, quote) ? quote : undefined;
}

/** `words` with `quote` marked (the first exact match), in the Text it is drawn in. */
export function MarkedWords({ words, quote, side }: { words: string; quote: string; side: MarkSide }) {
  const colors = useMarkColors(side);
  return (
    <>
      {markRuns(words, quote).map((run) => (
        <NativeText key={run.start} style={run.marked ? { backgroundColor: colors.words } : undefined}>
          {run.text}
        </NativeText>
      ))}
    </>
  );
}

const styles = StyleSheet.create({
  mark: { position: "absolute", top: 0, bottom: 0, left: 0, right: 0, borderRadius: radius.bubble, borderCurve: "continuous" },
});
