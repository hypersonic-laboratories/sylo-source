/**
 * CardShell: the frame every request and artifact card in the chat shares, and the way it becomes
 * its receipt ("indicators become receipts"; the approval card's morph, made one
 * component so every card answers the same way).
 *
 *   <CardShell
 *     fresh={fresh}                                   // Appear on mount (seeded and scrolled-back cards sit still)
 *     outcome={request.answer?.outcome ?? null}       // null while it waits; a key of `receipts` once answered
 *     receipts={{ sent: { mark: 'lock', text: 'Code sent' }, declined: { mark: 'neutral', text: 'You said not now.' } }}
 *     beam={{ active: true, moving: ownsLight }}      // needs-you: the comet laps the card (top of the light arbiter)
 *   >
 *     …the card's content…
 *   </CardShell>
 *
 * - At rest: a panel on `bg.surface` with card elevation (content, never glass), radius
 *   28 for anything that asks your consent (a request, an approval), 24 for what Sylo made (an
 *   email, code, a fix: `radius.card`). With `glass`, over a picture or the Sylo sky, the panel is ./ground's glass instead (the phone cards).
 * - Answered: content leaves first (150 ms, 4 pt toward the receipt), the shell (a childless absolute layer, so
 *   animating its size re-lays out nothing else) settles from the panel to the receipt capsule's
 *   measured size on `settle`, and the receipt's words arrive as it lands. Then the height the row
 *   held closes to the receipt's on `settle` (the rows under it glide up), and when that spring rests,
 *   one commit swaps the held layout for the capsule itself at the identical size, so the swap is
 *   invisible. Reduce Motion: the row takes the receipt's height at once. Every receipt is measured up front, so the morph knows where it's going
 *   on its first frame.
 * - Reduce Motion: a 150 ms crossfade. A card that mounts already answered is just its receipt.
 * - Answered from its foot (a tall card's buttons), the receipt lands at the card's top: when that's
 *   above the header, the transcript scrolls up to it as the shell settles (RevealTopContext).
 * - A receipt follows its outcome in place ("Sent to Priya · Undo" → "Sent to Priya"); an outcome
 *   taken back (`null`: Undo) returns the card, waiting, as it was (it Appears again).
 * - At the end of the chat, the room the receipt frees stays: the turn holds its height (Messages:
 *   the hold), so the transcript never pulls down under your finger, until the conversation moves on.
 */
import { t } from "@lingui/core/macro";
import { type ComponentRef, type ReactNode, use, useLayoutEffect, useRef, useState } from "react";
import { type LayoutChangeEvent, Platform, StyleSheet, View } from "react-native";
import Animated, { cancelAnimation, useAnimatedStyle, useSharedValue, withDelay, withSpring, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { duration, ease, ms, radius, springs, useReducedMotion, useTheme } from "@/design";
import { Beam } from "@/fx";
import { useFontScale } from "../../../ui/useFontScale";
import { type AskPreview, keepReceipt, liveReceipt, newestRow, unkeepReceipt } from "../asks/kept";
import { openPreview } from "../asks/preview";
import { appearStyle } from "../motion";
import { RevealTopContext } from "../reveal";
import { useCardGround } from "./ground";
import { useWaitingHold } from "./hold";
import { Receipt, type ReceiptAction, type ReceiptMark, receiptCorner } from "./Receipt";

/** A receipt, described (the shell draws it: bare while it morphs inside the shell's own fill). */
export type ReceiptSpec = {
  mark: ReceiptMark;
  text: string;
  actions?: ReceiptAction[];
  onPress?: () => void;
  hint?: string;
  /** Not an ending yet (a yes held for its Undo, counting down): shown, never kept in the conversation (../asks/kept.ts). */
  passing?: boolean;
};

type Size = { w: number; h: number };
const GROUP = { role: "group" } as const;
type Stage = "card" | "morph" | "receipt";

export type CardShellProps<O extends string> = {
  children: ReactNode;
  /** null while the card waits; the key of its receipt once answered. */
  outcome: O | null;
  receipts: Record<O, ReceiptSpec>;
  fresh?: boolean;
  /** The needs-you comet around the card (only a card that waits on you has one). */
  beam?: { active: boolean; moving: boolean };
  /** Padding inside the panel (default 16). */
  pad?: number;
  /** `panel` (28: asks your consent) or `card` (24: something Sylo made). */
  shape?: "panel" | "card";
  /** The most height the card's body (padding included) may take: a child that can shrink (a scroller) gives way, the rest stays whole. */
  maxHeight?: number;
  /** Over a picture or the Sylo sky, glass (./ground): the card's white at 70% with a hairline rim, in place of its shadow. Plain everywhere else. */
  glass?: boolean;
  /**
   * An ask at the conversation's end (../asks/ChatAsks.tsx), by its own id: its ending is kept in the conversation under the row it stood under
   * (../asks/kept.ts), and drawn there once this card is gone, so what became of it never vanishes.
   */
  keep?: string;
  /** What the ask shows, kept with its ending: its receipt opens it, read only (../asks/AskPreviewSheet.tsx). */
  preview?: AskPreview;
  accessibilityLabel?: string;
};

export function CardShell<O extends string>({
  children,
  outcome,
  receipts,
  fresh = false,
  beam,
  pad = 16,
  shape = "panel",
  maxHeight,
  glass = false,
  keep,
  preview,
  accessibilityLabel,
}: CardShellProps<O>) {
  const corner = radius[shape];
  const { colors, elevation } = useTheme();
  const over = useCardGround("surface");
  // glass sits on the background by its rim: a shadow under a see-through card would darken the picture through it
  const ground =
    glass && over.glass ? { backgroundColor: over.ground, ...over.edge } : glass ? { backgroundColor: over.ground, boxShadow: elevation.card } : null;
  // where the corner lands: the receipt's own (half a one-line capsule at this text size)
  const landing = receiptCorner(useFontScale());
  const reduced = useReducedMotion();
  // a reward card waits for this one: nothing is drawn over a question the person has not answered
  useWaitingHold(beam);
  // a card that mounts answered is its receipt; one answered while you watch morphs into it
  const [stage, setStage] = useState<Stage>(() => (outcome ? "receipt" : "card"));
  const [shown, setShown] = useState<O | null>(outcome);
  const [revived, setRevived] = useState(false);
  // each return from a receipt mounts the card's views fresh: an Undo that lands mid-morph would
  // otherwise leave the morph's last animated values (no content, a receipt-sized shell) on them
  const [life, setLife] = useState(0);
  // the answer arrives as a prop (the store decided it): the morph starts in this very render
  if (outcome && stage === "card") {
    setShown(outcome);
    setStage("morph");
  }
  // taken back (Undo): the card returns, waiting, as it was
  if (!outcome && stage !== "card") {
    setStage("card");
    setShown(null);
    setRevived(true);
    setLife((n) => n + 1);
  }
  // the preview as the card showed it last, for the ending kept a moment later (the receipt's words change, what was asked doesn't)
  const previewRef = useRef(preview);
  if (preview !== undefined) previewRef.current = preview;
  // an ask keeps its ending in the conversation (../asks/kept.ts): written as it settles, taken back with an Undo; while this card is here it shows the
  // receipt itself, and the kept copy waits (set before paint, so the two are never both drawn, or neither, for a frame)
  const ending = outcome && !receipts[outcome].passing ? receipts[outcome] : undefined;
  const endingMark = ending?.mark;
  const endingText = ending?.text;
  useLayoutEffect(() => {
    if (keep === undefined) return;
    liveReceipt(keep, true);
    return () => liveReceipt(keep, false);
  }, [keep]);
  // when it ended, for the preview's time (its kept copy has its own)
  const endedAt = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    if (endingMark !== undefined) endedAt.current ??= Date.now();
    else endedAt.current = undefined;
    if (keep === undefined) return;
    if (endingMark !== undefined && endingText !== undefined) keepReceipt(keep, newestRow(), endingMark, endingText, Date.now(), previewRef.current);
    else if (revived && !outcome) unkeepReceipt(keep);
  }, [keep, endingMark, endingText, revived, outcome]);
  const card = useRef<Size>({ w: 0, h: 0 });
  const outerRef = useRef<ComponentRef<typeof View>>(null);
  const revealTop = use(RevealTopContext);
  const sizes = useRef<Partial<Record<O, Size>>>({});

  const m = useSharedValue(0);
  const c = useSharedValue(1);
  const r = useSharedValue(0);
  const from = useSharedValue<Size>({ w: 0, h: 0 });
  const to = useSharedValue<Size>({ w: 0, h: 0 });
  const holdH = useSharedValue(0);

  // the morph runs from what was measured; it lands by handing the row the capsule
  useLayoutEffect(() => {
    if (stage === "card") {
      // back from a receipt: a morph still landing never lands, and the next one starts clean
      cancelAnimation(m);
      cancelAnimation(c);
      cancelAnimation(r);
      m.set(0);
      c.set(1);
      r.set(0);
      holdH.set(0);
      return;
    }
    if (stage !== "morph" || !shown) return;
    // answered from its foot (a tall card's buttons), the receipt lands at the card's top: if that's
    // above the header, the list scrolls up to it as the shell settles
    outerRef.current?.measureInWindow((_x, y) => revealTop?.(y));
    const size = card.current;
    const target = sizes.current[shown];
    const done = () => setStage("receipt");
    const landed = (finished?: boolean) => {
      "worklet";
      if (finished) scheduleOnRN(done);
    };
    const quick = { duration: ms(duration.quick), easing: ease.out };
    if (!size.w || !target?.w) {
      // nothing measured (it never laid out): straight to the receipt, a frame later
      m.set(withTiming(1, { duration: 0 }, landed));
      return;
    }
    to.set(target);
    holdH.set(size.h);
    if (reduced) {
      c.set(withTiming(0, quick));
      r.set(withTiming(1, quick));
      m.set(withTiming(1, quick, landed));
      return;
    }
    // content leaves first and fast; the shell settles; the words arrive as it lands; then the room the card held closes on `settle`
    // (the row dropped to the receipt's height in one frame, and the rows under it jumped), and the capsule takes the row at its own height
    c.set(withTiming(0, quick));
    m.set(
      withSpring(1, springs.settle, (finished?: boolean) => {
        "worklet";
        if (finished) holdH.set(withSpring(to.get().h, springs.settle, landed));
      }),
    );
    r.set(withDelay(ms(100), withTiming(1, { duration: ms(duration.fast), easing: ease.out })));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage]);

  const shellStyle = useAnimatedStyle(() => {
    const k = m.get();
    const a = from.get();
    const b = to.get();
    if (!a.w) return { opacity: 0 };
    return {
      opacity: 1,
      width: a.w + (b.w - a.w) * k,
      height: a.h + (b.h - a.h) * k,
      // the corner eases from the card's own to the receipt's (radius never springs past): a one-line
      // capsule's full round, which a receipt that wraps keeps on its taller slab
      borderRadius: corner + (Math.min(b.h / 2, landing) - corner) * Math.min(1, k),
    };
  });
  // the content leaves toward where the receipt lands
  const leaves = -4;
  const contentStyle = useAnimatedStyle(() => ({ opacity: c.get(), transform: [{ translateY: reduced ? 0 : leaves * (1 - c.get()) }] }));
  const receiptStyle = useAnimatedStyle(() => ({ opacity: r.get() }));
  // while it morphs, the row keeps the card's height (the shell shrinks inside it)
  const outerStyle = useAnimatedStyle(() => (holdH.get() ? { height: holdH.get() } : {}));

  if (stage === "receipt" && shown) {
    const spec = receipts[outcome ?? shown];
    const seen = previewRef.current;
    // an ending of an ask opens what the ask showed (a receipt still counting down, or one that opens something of its own, keeps its own way)
    const opens =
      seen !== undefined && spec.onPress === undefined && !spec.passing && spec.mark !== "working"
        ? {
            onPress: () =>
              openPreview({ preview: seen, mark: spec.mark as Exclude<ReceiptMark, "working">, text: spec.text, at: endedAt.current ?? Date.now() }),
            hint: t`Shows what it was`,
          }
        : null;
    return <Receipt {...spec} {...opens} />;
  }

  const panel = (
    // the web reads a label only on something with a role: a group, so the card is announced as one thing with its words
    <View
      style={[styles.body, { padding: pad }, maxHeight === undefined ? null : { maxHeight }]}
      accessibilityLabel={accessibilityLabel}
      {...(Platform.OS === "web" && accessibilityLabel ? GROUP : null)}
    >
      {children}
    </View>
  );

  // on the web, glass lets go of its appear once it ends: an animation of opacity held past its end (`both`) is where a browser stops looking for
  // what to blur, so the glass blurred nothing behind it; the appear's last frame is the card's own resting style, so letting go changes nothing
  // seen. A phone blurs nothing, and Reanimated there keeps a `backwards` appear on its first frame (the card stayed invisible), so it holds as ever
  const lets = glass && Platform.OS === "web";
  const appear = fresh || revived ? (lets ? { ...appearStyle(reduced, 0), animationFillMode: "backwards" as const } : appearStyle(reduced, 0)) : null;

  return (
    <Animated.View style={appear}>
      <Animated.View
        key={life}
        ref={outerRef}
        style={[styles.outer, outerStyle]}
        onLayout={(e) => {
          if (stage !== "card") return;
          card.current = { w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height };
          // the shell IS the card's surface at rest, so the morph's first frame mounts nothing new
          from.set(card.current);
        }}
      >
        {/* at rest the shell and content are plain styles: a card brought back by Undo shows whole on
            its first frame (the values of the morph reset a frame later, on the UI thread) */}
        <Animated.View
          pointerEvents="none"
          style={[
            styles.shell,
            styles.atTop,
            ground ?? { backgroundColor: colors.bg.surface, boxShadow: elevation.card },
            stage === "card" ? [styles.whole, { borderRadius: corner }] : shellStyle,
          ]}
        />
        <Animated.View style={stage === "card" ? null : contentStyle} pointerEvents={stage === "card" ? "auto" : "none"}>
          {beam ? (
            <Beam
              variant="comet"
              radius={corner}
              active={beam.active && stage !== "receipt"}
              moving={beam.moving && stage === "card"}
              style={[styles.panel, { borderRadius: corner }]}
            >
              {panel}
            </Beam>
          ) : (
            <View style={[styles.panel, { borderRadius: corner }]}>{panel}</View>
          )}
        </Animated.View>

        {stage === "morph" && shown ? (
          <Animated.View style={[styles.over, styles.atTop, receiptStyle]} pointerEvents="none">
            <Receipt {...receipts[shown]} bare />
          </Animated.View>
        ) : null}

        {/* every receipt measured up front, so the morph knows its target on its first frame */}
        {stage === "card"
          ? (Object.keys(receipts) as O[]).map((o) => (
              <Unseen
                key={o}
                onLayout={(e) => {
                  sizes.current[o] = { w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height };
                }}
              >
                <Receipt {...receipts[o]} />
              </Unseen>
            ))
          : null}
      </Animated.View>
    </Animated.View>
  );
}

/**
 * Laid out for its size alone: never seen, heard or reached. On the web react-native-web drops the
 * native hiding props, so a measured receipt's Undo was a second, invisible Undo that Tab landed on
 * and a screen reader read: `aria-hidden` hides it there too, and `inert` takes it out of the tab order.
 */
function Unseen({ onLayout, children }: { onLayout: (e: LayoutChangeEvent) => void; children: ReactNode }) {
  const ref = useRef<ComponentRef<typeof View>>(null);
  useLayoutEffect(() => {
    if (Platform.OS === "web") (ref.current as unknown as HTMLElement | null)?.setAttribute("inert", "");
  }, []);
  return (
    <View ref={ref} style={styles.measure} pointerEvents="none" aria-hidden onLayout={onLayout}>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  outer: { alignSelf: "stretch" },
  shell: { position: "absolute", left: 0, borderCurve: "continuous" },
  atTop: { top: 0 },
  whole: { right: 0, bottom: 0 },
  panel: { borderCurve: "continuous" },
  body: { gap: 12 },
  over: { position: "absolute", left: 0, maxWidth: "100%" },
  measure: { position: "absolute", top: 0, left: 0, opacity: 0, maxWidth: "100%" },
});
