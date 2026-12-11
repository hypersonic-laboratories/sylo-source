/**
 * StrikeTitle: a to-do's title in the list, struck through once it is done (polish #17). Ticked while on screen, the title fades from primary to
 * secondary (BURST.greyFromMs to greyToMs) and a 1 pt line draws through each of its lines from where the line starts, on `settle` (a second line a
 * `stagger` after the first), so the strike lands just after the check has drawn itself in the box beside it (./CheckBurst.tsx). A title that is done
 * when it appears (the Done group, a list drawn again) is simply struck. Un-ticking takes the strike away quietly (`untickMs`) and the title is primary
 * again at once.
 *
 *   <StrikeTitle done={done}>{(props) => <Text variant="headline" {...props}>{title}</Text>}</StrikeTitle>
 *
 * The child draws the title with the colour and the line-reading props it is given; it is drawn twice only while the colour fades (a primary copy over
 * the secondary title, fading out), so every frame of the fade is opacity, and the words never move (the copy has the box's own width, so it wraps the
 * same). The strikes are views with nothing in them, under the reading start (`transformOrigin`), scaled across: transform and opacity only.
 * Purpose: state (it is done, and it reads as done in the Done group). Reduce Motion: the title and the strike cross-fade in `calmMs`, no travel.
 * Decorative: the row's label already says it is done.
 */
import { type ReactNode, useEffect, useState } from "react";
import { I18nManager, StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withDelay, withSpring, withTiming } from "react-native-reanimated";

import { spring, tween, useReducedMotion, useTheme } from "@/design";
import type { TextColorRole } from "@/design/tokens";

import { BURST } from "./burst";
import { STRIKE, type StrikeLine, useStrikeLines } from "./strike-lines";

/** What the title's own Text is given: its colour, and what reads its lines. */
export type StrikeTitleProps = { color: TextColorRole } & Record<string, unknown>;

type Phase = "still" | "in" | "out";

const HIDDEN = { accessible: false, accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants", "aria-hidden": true } as const;

export function StrikeTitle({
  done,
  type,
  children: title,
}: {
  done: boolean;
  /** The title's size and line height, for reading where its lines are on the phones. */
  type: { fontSize: number; lineHeight: number };
  children: (props: StrikeTitleProps) => ReactNode;
}) {
  const reduced = useReducedMotion();
  const { colors } = useTheme();
  // a change of `done` while this is drawn plays; one it was drawn with doesn't. Settled in the render that sees it, so the title is never drawn grey
  // for a frame before the primary copy over it fades out
  const [seen, setSeen] = useState(done);
  const [phase, setPhase] = useState<Phase>("still");
  if (seen !== done) {
    setSeen(done);
    setPhase(done ? "in" : "out");
  }
  useEffect(() => {
    if (phase === "still") return;
    const over = phase === "in" ? (reduced ? BURST.calmMs : BURST.greyToMs + BURST.strikeStaggerMs * 2) : BURST.untickMs;
    const t = setTimeout(() => setPhase("still"), over + 50);
    return () => clearTimeout(t);
  }, [phase, reduced]);
  const struck = done || phase === "out";
  const strike = useStrikeLines(struck, type);
  return (
    <View style={styles.box} {...strike.box}>
      {title({ color: done ? "secondary" : "primary", ...strike.text })}
      {phase === "in" ? (
        <Greying reduced={reduced}>
          <View style={StyleSheet.absoluteFill} pointerEvents="none" {...HIDDEN}>
            {title({ color: "primary" })}
          </View>
        </Greying>
      ) : null}
      {struck && strike.lines
        ? strike.lines.map((line, i) => (
            // a title's lines are drawn again in order; a line's index is what it is
            <Strike key={i} line={line} index={i} phase={phase} reduced={reduced} color={colors.text.secondary} />
          ))
        : null}
    </View>
  );
}

/** The primary copy over the title, fading out: the title's colour change, as opacity. */
function Greying({ reduced, children }: { reduced: boolean; children: ReactNode }) {
  const alpha = useSharedValue(1);
  useEffect(() => {
    alpha.set(reduced ? withTiming(0, tween(BURST.calmMs)) : withDelay(BURST.greyFromMs, withTiming(0, tween(BURST.greyToMs - BURST.greyFromMs))));
  }, [alpha, reduced]);
  const style = useAnimatedStyle(() => ({ opacity: alpha.get() }));
  return (
    <Animated.View style={[StyleSheet.absoluteFill, style]} pointerEvents="none">
      {children}
    </Animated.View>
  );
}

function Strike({ line, index, phase, reduced, color }: { line: StrikeLine; index: number; phase: Phase; reduced: boolean; color: string }) {
  // drawn while it is being ticked: from nothing (or, under Reduce Motion, from clear); otherwise there already
  const [from] = useState(() => (phase === "in" ? (reduced ? { grow: 1, alpha: 0 } : { grow: 0, alpha: 1 }) : { grow: 1, alpha: 1 }));
  const grow = useSharedValue(from.grow);
  const alpha = useSharedValue(from.alpha);
  useEffect(() => {
    if (phase === "in") {
      if (reduced) alpha.set(withTiming(1, tween(BURST.calmMs)));
      else grow.set(withDelay(BURST.greyFromMs + index * BURST.strikeStaggerMs, withSpring(1, spring("settle"))));
    } else if (phase === "out") alpha.set(withTiming(0, tween(BURST.untickMs)));
  }, [phase, reduced, index, grow, alpha]);
  const style = useAnimatedStyle(() => ({ opacity: alpha.get(), transform: [{ scaleX: grow.get() }] }));
  return (
    <Animated.View
      pointerEvents="none"
      {...HIDDEN}
      style={[
        styles.strike,
        { left: line.x, top: line.y, width: line.width, backgroundColor: color, transformOrigin: I18nManager.isRTL ? "right center" : "left center" },
        style,
      ]}
    />
  );
}

const styles = StyleSheet.create({
  // the title's own box: it shrinks with the row as the title did, and the strikes are placed in it
  box: { flexShrink: 1, minWidth: 0 },
  strike: { position: "absolute", height: STRIKE },
});
