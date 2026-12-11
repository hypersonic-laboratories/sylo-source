/**
 * Toast: a short, polite note that floats above the footer.
 * Open 350 / close 250 (`out`), 16 pt rise + scale .97; lives >= 5 s (30 s under VoiceOver), paused
 * while touched; announced politely, never takes focus. Reduce Motion: a crossfade, 200 in
 * and 150 out (the calm twin is opacity alone, at most 200 ms).
 *
 * With an action (Undo), the action carries a fuse (./Fuse.tsx, polish #18): a small ring beside its words that burns down over the toast's life, so
 * the time left to take it back is seen, not guessed. A touch that holds the toast fills the ring again and stops it (the life starts over when the
 * finger lets go, as it always has); the ring burns down again from there.
 *
 *   const [note, setNote] = useState<string | null>(null);
 *   <Toast message={note} onDone={() => setNote(null)} bottom={insets.bottom + 84} />
 *
 * Assistive tech: the words and the action are separate elements (the touch-pause Pressable is not
 * one), so VoiceOver can reach Undo; the words are the polite live region (Android; iOS announces).
 *
 * Accessibility sizes: with an action, the words take the full width and the action sits under
 * them at the end (layouts reflow to stacked rows), so "Archived 3 emails" never breaks
 * mid-word to leave room for Undo. The glyph grows with the words, as a symbol set in their text style
 * does, and sits on their first line.
 *
 * One at a time: a message that replaces another waits for the old one to go (its sink, 250 ms) and then comes in, so two never stand in one
 * place with their words over each other; one cleared and then given back before it has gone comes back from where it was.
 *
 * Its motion is shared values, not layout animations, on every platform: the toast carries a shadow, so its rise and sink land on whole device
 * pixels (`snapPx`: Android caches a shadow's mask per subpixel offset), and it stays drawn through its going.
 *
 * Composition: Animated.View (motion; absolute) > Pressable (pause on touch) >
 *   Line(glyph, Text) · action (beside it, or under it at accessibility sizes)
 */
import { t } from "@lingui/core/macro";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { useEffect, useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, View } from "react-native";
import Animated, { Easing, ReduceMotion, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { distance, duration, scale, snapPx, tween } from "../design/motion";
import { screenReaderEnabled } from "../design/screenReader";
import { FloatScope, useTheme } from "../design/theme";
import { radius, z } from "../design/tokens";
import { typeScale } from "../design/typography";
import { useReducedMotion } from "../design/useReducedMotion";
import { Fuse } from "./Fuse";
import { PressableScale } from "./PressableScale";
import { Text } from "./Text";
import { toastVoice } from "./toast-voice";
import { useFontScale } from "./useFontScale";

export type ToastProps = {
  message: string | null;
  onDone: () => void;
  /** Distance from the bottom of the parent (pt). */
  bottom: number;
  symbol?: SymbolViewProps["name"];
  /** One action (e.g. Undo). With an action the toast lives 6 s (30 s under VoiceOver). */
  action?: { label: string; onPress: () => void };
  /** Told when a finger comes onto the toast and when it lets go (also false when the toast goes), for a caller whose own timer must wait as the toast does. */
  onHold?: (held: boolean) => void;
  /** A failure: the words are an assertive live region and go out at high priority, so a person mid-speech in a screen reader still hears them. */
  assertive?: boolean;
  /** Dev only: how long it stays (ms), so a gallery can hold it for a look. Ignored in release. */
  life?: number;
};

const LIFE = 5000;
/** Above this text scale an action moves under the words (as the accessory's one-liner switch). */
const AX_STACK = 1.35;
const LIFE_UNDO = 6000;
const LIFE_VO = 30000;
/** The glyph beside the words at 1x (they are 15 pt subheadline). */
const GLYPH = 17;

/**
 * The web's beat is the one it had from Reanimated's built-in layout animations (FadeInDown and FadeOutDown: a rise of 25 from below, a sink of
 * as much as it goes, no scale); the phones rise the motion token's toast travel from .97, and sink half of it to .99. A crossfade under Reduce
 * Motion everywhere.
 */
const WEB = Platform.OS === "web";

/** How far a toast rises as it comes in: 25 on the web (its built-in beat), the motion token's toast travel elsewhere. */
const RISE = WEB ? 25 : distance.toast;

/**
 * Where a toast sits over a bar that is drawn above the page (a tab's nav stack: `useSafeAreaInsets().bottom` inside a tab), so that
 * its rise in starts clear of the bar: the bar, the rise, and a gap. A toast set only `bar + 12` over it comes in from under the bar,
 * its top cut by it until it lands.
 *
 *   <Toast message={note} onDone={…} bottom={toastOver(insets.bottom)} />
 */
export function toastOver(bar: number): number {
  return bar + RISE + 8;
}

/** Where a toast starts as it comes in, and where it ends as it goes, for a rise of `travel` (0 under Reduce Motion: a crossfade). */
function beat(travel: number) {
  return {
    from: { y: travel, scale: travel && !WEB ? scale.press : 1 },
    // why: exits ~70% of the enter, leave the way it came with less travel, never delayed
    to: { y: WEB ? travel : travel / 2, scale: travel && !WEB ? scale.exitMenu : 1 },
    in: travel ? duration.medium : duration.crossfade,
    out: travel ? duration.fast : duration.quick,
  };
}

/** What is drawn: the message, with the glyph and the action it came with (kept through its going, when the caller has let them go). */
type Shown = { text: string; symbol?: SymbolViewProps["name"]; action?: ToastProps["action"] };

/** A toast lies over the page: on the Sylo sky it takes its own opaque ground (FloatScope), so the words under it never show through. */
export function Toast(props: ToastProps) {
  return (
    <FloatScope>
      <ToastLayer {...props} />
    </FloatScope>
  );
}

function ToastLayer({ message, onDone, bottom, symbol, action, life, onHold, assertive = false }: ToastProps) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const fontScale = useFontScale();
  // why: a fixed 17 pt glyph read as a speck beside 54 pt words at AX5; centred on the first line,
  // so a message that wraps keeps it at its start (1x one line: the same place as before)
  const glyph = Math.round(GLYPH * fontScale);
  const glyphTop = (typeScale.subheadline.lineHeight * fontScale - glyph) / 2;
  const [held, setHeld] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // why refs: callers pass inline callbacks; the life timer must not restart on every parent render
  const doneRef = useRef(onDone);
  const actionRef = useRef(action);
  const holdRef = useRef(onHold);
  const symbolRef = useRef(symbol);
  useEffect(() => {
    doneRef.current = onDone;
    actionRef.current = action;
    holdRef.current = onHold;
    symbolRef.current = symbol;
  });
  useEffect(() => {
    if (!held) return;
    holdRef.current?.(true);
    return () => holdRef.current?.(false);
  }, [held]);

  const travel = reduced ? 0 : RISE;
  const { from, to, in: inMs, out: outMs } = beat(travel);
  // what is on screen: the caller's message, or the one it replaced or cleared until that one has gone
  const [shown, setShown] = useState<Shown | null>(message ? { text: message, symbol, action } : null);
  // nothing drawn and a message: it comes in at once (its first frame at its start, below and clear)
  if (shown === null && message) setShown({ text: message, symbol, action });
  const [leaving, setLeaving] = useState(false);
  const y = useSharedValue(from.y);
  const opacity = useSharedValue(0);
  const size = useSharedValue(from.scale);
  // the caller's message as the last going ends: the next one to show, if any
  const wanted = useRef(message);
  useEffect(() => {
    wanted.current = message;
  });

  const arrive = (fresh: boolean) => {
    const cfg = tween(inMs, "out");
    if (fresh) {
      y.set(from.y);
      opacity.set(0);
      size.set(from.scale);
    }
    y.set(withTiming(0, cfg));
    size.set(withTiming(1, cfg));
    opacity.set(withTiming(1, cfg));
  };
  // gone: the message the caller has now comes in (a replacement), or nothing is drawn
  const gone = () => {
    setLeaving(false);
    const next = wanted.current;
    setShown(next ? { text: next, symbol: symbolRef.current, action: actionRef.current } : null);
  };
  const go = () => {
    setLeaving(true);
    const cfg = tween(outMs, "out");
    y.set(withTiming(to.y, cfg));
    size.set(withTiming(to.scale, cfg));
    opacity.set(withTiming(0, cfg, (done) => done && scheduleOnRN(gone)));
  };

  // a message coming on screen rises in from its start
  const shownText = shown?.text ?? null;
  useEffect(() => {
    if (shownText !== null) arrive(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownText]);
  // the caller cleared or replaced it: the one on screen goes first (a replacement comes in after it); given back before it has gone, it returns
  useEffect(() => {
    if (shownText === null) return;
    if (message === shownText) {
      if (leaving) {
        setLeaving(false);
        arrive(false);
      }
      return;
    }
    if (!leaving) go();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [message, shownText, leaving]);

  const motion = useAnimatedStyle(() => ({ opacity: opacity.get(), transform: [{ translateY: snapPx(y.get()) }, { scale: size.get() }] }));
  // the time left to use the action, as a share of the toast's life (./Fuse.tsx): whole while it is held, burning down while it lives
  const left = useSharedValue(1);

  useEffect(() => {
    if (!message) return;
    if (held) {
      left.set(withTiming(1, tween(duration.quick)));
      return;
    }
    let cancelled = false;
    void screenReaderEnabled().then((vo) => {
      if (cancelled) return;
      const act = actionRef.current;
      const said = act ? t`${message}. ${{ action: act.label }} is available.` : message;
      if (vo) toastVoice(assertive).speak(said);
      const ms = __DEV__ && life ? life : vo ? LIFE_VO : act ? LIFE_UNDO : LIFE;
      timer.current = setTimeout(() => doneRef.current(), ms);
      // the fuse burns at the clock's pace, from whole: the life starts over each time (a new message, or a finger letting go)
      left.set(1);
      left.set(withTiming(0, { duration: ms, easing: Easing.linear, reduceMotion: ReduceMotion.Never }));
    });
    return () => {
      cancelled = true;
      if (timer.current) clearTimeout(timer.current);
    };
  }, [message, held, life, assertive, left]);

  if (shown === null) return null;
  // while it is the caller's, its glyph and action are the caller's own; going, what it came with
  const live = !leaving && message === shown.text;
  const glyphName = live ? symbol : shown.symbol;
  const act = live ? action : shown.action;
  const stacked = !!act && fontScale > AX_STACK;
  return (
    <Animated.View style={[styles.wrap, { bottom }, motion]} pointerEvents={leaving ? "none" : "box-none"}>
      <Pressable
        onPressIn={() => setHeld(true)}
        onPressOut={() => setHeld(false)}
        // not an element of its own: grouped, it swallowed the Undo button, which VoiceOver then
        // couldn't reach in the 30 s it waits; on the web not a tab stop either (Undo is)
        accessible={false}
        tabIndex={-1}
        style={[styles.toast, stacked && styles.stacked, { backgroundColor: theme.colors.bg.surfaceRaised, boxShadow: theme.elevation.lift }]}
      >
        <View
          style={styles.line}
          accessible
          accessibilityRole="text"
          accessibilityLabel={shown.text}
          accessibilityLiveRegion={toastVoice(assertive).liveRegion}
        >
          {glyphName ? (
            <SymbolView name={glyphName} size={glyph} tintColor={theme.colors.text.secondary} weight="medium" style={{ marginTop: glyphTop }} />
          ) : null}
          <Text variant="subheadline" color="primary" style={styles.text}>
            {shown.text}
          </Text>
        </View>
        {act ? (
          <PressableScale
            onPress={() => {
              act.onPress();
              onDone();
            }}
            haptic="commit"
            accessibilityLabel={act.label}
            containerStyle={[styles.actionHit, stacked && styles.actionUnder]}
            style={styles.action}
          >
            <Fuse left={left} color={theme.colors.text.link} />
            <Text variant="subheadline.strong" style={{ color: theme.colors.text.link }}>
              {act.label}
            </Text>
          </PressableScale>
        ) : null}
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: "absolute", start: 16, end: 16, alignItems: "center", zIndex: z.toast },
  toast: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 12,
    paddingHorizontal: 16,
    minHeight: 44,
    borderRadius: radius.bubble,
    borderCurve: "continuous",
    maxWidth: 520,
  },
  stacked: { flexDirection: "column", alignItems: "stretch", gap: 4 },
  line: { flexDirection: "row", alignItems: "flex-start", gap: 10, flexShrink: 1 },
  text: { flexShrink: 1 },
  actionHit: { marginEnd: -8, flexShrink: 0 },
  // stacked: the action keeps its end edge, under the words (and its own 44 pt hit)
  actionUnder: { alignSelf: "flex-end", marginBottom: -8 },
  action: { minHeight: 44, minWidth: 44, paddingHorizontal: 8, flexDirection: "row", gap: 6, alignItems: "center", justifyContent: "center" },
});
