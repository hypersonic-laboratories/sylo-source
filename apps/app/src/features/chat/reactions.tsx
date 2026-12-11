/**
 * Reactions on a bubble: an emoji in a small thought bubble on the bubble's top corner, on the side away from whoever sent it, standing
 * mostly above it with two dots trailing off (./reaction-chip.ts has the numbers). Yours sit on Sylo's bubble in your bubbles' colour,
 * chosen from the bar that rises when you hold it (./MessageMenu.tsx); tap the chip to take it back. Sylo's sit on yours in its bubbles'
 * grey: only shown, as it's Sylo's to set and take back, and said in your bubble's label (./sylo-reaction.ts).
 *
 *   const chip = useReactionChip({ id, reaction, corner: "end", own, isUnder });
 *   <ReactionRoom chip={chip} />                                         // above the bubble, in its row
 *   <ReactionChip chip={chip} label="Your reaction" onPress={…} />       // in the bubble's own box
 *
 * The chip is drawn over the row above, in the free space beside that row's last bubble, and nothing moves for it. Only when it would touch
 * or cover what is above (a time, the words a reply answers, a card, a bubble wide enough to reach under it) does its own bubble move down
 * to make room, in one move, and back as the reaction goes. Which of the two is settled before the chip first shows, from each row's
 * measured bubble (./row-foot.ts); a row not measured yet counts as in the way. A reaction already there as its row mounts (the chat
 * opening, a row scrolled back into view) is simply there, chip and room.
 */

import { t } from "@lingui/core/macro";
import { type ComponentRef, use, useEffect, useLayoutEffect, useRef, useState } from "react";
import { I18nManager, Text as RNText, StyleSheet, View } from "react-native";
import Animated, { cubicBezier } from "react-native-reanimated";
import { cssEase, ms, useReducedMotion, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale } from "@/ui";
import { listedItems } from "./list-items";
import { asEmoji, type Reaction } from "./reaction";
import { CHIP_EMOJI, CHIP_RING, CHIP_ROOM, type ChipCorner, type ChipPart, chipNeedsRoom, chipPlace, type Extent } from "./reaction-chip";
import { KeepEndContext } from "./reveal";
import { rowFacts } from "./row-facts";
import { useFoot } from "./row-foot";
import { useThread } from "./thread-scope";

/** Dev only: a headless state opens the newest bubble's hold menu (`react-bar`). */
export const reactDev = { open: () => {} };

// everything leaves quicker than it came; a chip that needs room waits until most of it is open, so it never lands on what is above
const ROOM_OPENS = 200;
const ROOM_CLOSES = 160;
const LANDS = 180;
const LANDS_AFTER = 70;
const LEAVES = 130;
/** How long past the room's own move the transcript is kept at its end: the list hears of the last frames a moment late. */
const KEPT_FOR = 100;
// A plain ease-out, gentler at its start than the app's own: the rows under the bubble follow its move a frame behind (the list places
// them), and a slower first frame keeps that within the gap between two bubbles.
const ROOM_EASE = cubicBezier(0, 0, 0.58, 1);

// a chip lands from a little smaller and leaves to it, never from or to nothing: 0.9 is the floor
const CHIP_FROM = 0.9;
const LAND = { from: { opacity: 0, transform: [{ scale: CHIP_FROM }] }, to: { opacity: 1, transform: [{ scale: 1 }] } };
const LEAVE = { from: { opacity: 1, transform: [{ scale: 1 }] }, to: { opacity: 0, transform: [{ scale: CHIP_FROM }] } };
const FADE_IN = { from: { opacity: 0 }, to: { opacity: 1 } };
const FADE_OUT = { from: { opacity: 1 }, to: { opacity: 0 } };

/**
 * Whether a bubble's chip rises in: never the one there as its row mounts, and every one once it has changed (the same one back too).
 * One that comes while `isLoading` (the live chat's first sync brings reactions after the messages) counts as there at mount.
 */
export function useRisesIn(reaction: Reaction | undefined, isLoading = false): boolean {
  const [atMount, setAtMount] = useState(reaction);
  const [changed, setChanged] = useState(false);
  if (!changed && reaction !== atMount) {
    if (isLoading) setAtMount(reaction);
    else setChanged(true);
  }
  return changed || (!isLoading && reaction !== atMount);
}

/** A bubble's reaction as its chip and the room above it show it. */
export type Chip = {
  /** The emoji in the chip: the bubble's reaction, or the one just taken back while it leaves. None: no chip. */
  emoji: string | undefined;
  /** The bubble's corner it stands on. */
  corner: ChipCorner;
  /** `in`: it just landed or changed. `out`: it was taken back and is leaving. `still`: it was there as the row mounted. */
  phase: "in" | "out" | "still";
  /** It lands as its room opens, so a beat after it. */
  waits: boolean;
  /** The bubble has moved down to make room for it. */
  isOpen: boolean;
  /** The room moves to its new height; false, it is simply there or gone (a row mounting with its reaction, the first sync). */
  moves: boolean;
};

/**
 * Whether row `id`'s bubble makes room for its chip, or the chip is drawn over the row above. Undefined until the row has been laid out
 * (`own`): nothing shows before it is settled. Once there is room it stays while the reaction does, so the bubble never moves twice.
 */
function useChipRoom(id: string, corner: ChipCorner, hasReaction: boolean, own: Extent | null | undefined, isUnder: boolean): boolean | undefined {
  // only a bubble with a reaction asks what is over it: every other one would be told of each row's foot for nothing
  const over = useThread((s) => (hasReaction ? rowFacts(listedItems(s), id).over : null));
  const above = useFoot(over);
  // a bubble the platform can't measure (`null`) is given room, as one under a time or at the top of the chat is
  const needs = isUnder || over === null || own == null || chipNeedsRoom(above, own, corner, I18nManager.isRTL);
  const [kept, setKept] = useState(false);
  const isSettled = own !== undefined;
  if (hasReaction && isSettled && needs && !kept) setKept(true);
  if (!hasReaction && kept) setKept(false);
  if (!hasReaction) return false;
  return isSettled ? needs || kept : undefined;
}

/** `reaction` on row `id`'s bubble as its chip shows it, kept a moment after it is taken back so the chip can leave. */
export function useReactionChip({
  id,
  reaction,
  corner,
  isLoading = false,
  own,
  isUnder,
}: {
  id: string;
  reaction: Reaction | undefined;
  corner: ChipCorner;
  /** The live chat's first sync is still bringing reactions: one that comes now counts as there from the start. */
  isLoading?: boolean;
  /** The bubble across its row (./row-foot.ts): undefined before its first layout, null where it can't be measured. */
  own: Extent | null | undefined;
  /** Something of this row's own stands right over the bubble (the words a reply answers, a work ledger): the chip always gets room. */
  isUnder: boolean;
}): Chip {
  const emoji = reaction === undefined ? undefined : asEmoji(reaction);
  const rises = useRisesIn(emoji, isLoading);
  const hasRoom = useChipRoom(id, corner, emoji !== undefined, own, isUnder);
  const [last, setLast] = useState(emoji);
  const [leaving, setLeaving] = useState<string | undefined>(undefined);
  // the bubble had no reaction before this one, so room for it opens now; a change of emoji finds it open
  const [isFirst, setFirst] = useState(false);
  if (emoji !== last) {
    setLast(emoji);
    setLeaving(emoji === undefined && !isLoading ? last : undefined);
    setFirst(last === undefined);
  }
  // shown without room: room that comes later (the row above grew under it) opens as a landing one does
  const [wasBare, setWasBare] = useState(false);
  if (emoji !== undefined && hasRoom === false && !wasBare) setWasBare(true);
  if (emoji === undefined && wasBare) setWasBare(false);
  useEffect(() => {
    if (leaving === undefined) return;
    const t = setTimeout(() => setLeaving(undefined), LEAVES);
    return () => clearTimeout(t);
  }, [leaving]);
  if (hasRoom === undefined) return { emoji: undefined, corner, phase: "still", waits: false, isOpen: false, moves: false };
  const phase = emoji === undefined ? "out" : rises ? "in" : "still";
  return { emoji: emoji ?? leaving, corner, phase, waits: phase === "in" && isFirst && hasRoom, isOpen: hasRoom, moves: rises || wasBare };
}

/**
 * The room above a bubble for its reaction's chip: a sibling above the bubble, in its row. Always there, so the row's views never change
 * when a reaction lands, and empty until one does.
 */
export function ReactionRoom({
  chip,
  extra = 0,
}: {
  chip: Chip;
  /** More room, when what is above reaches down over the bubble's top edge (the words a reply answers, tucked under it). */
  extra?: number;
}) {
  const reduced = useReducedMotion();
  // at the end of the chat the bubble and what is under it stay where they are as the room opens: what is over it moves up
  const keepEnd = use(KeepEndContext);
  const room = useRef<ComponentRef<typeof Animated.View>>(null);
  const opens = chip.isOpen && chip.moves;
  useLayoutEffect(() => {
    if (!opens) return;
    // still shut here, so this is the bubble's top: the chip would stand that far above it
    const top = (room.current as { getBoundingClientRect?: () => { top: number } } | null)?.getBoundingClientRect?.().top;
    keepEnd?.(reduced ? KEPT_FOR : ROOM_OPENS + KEPT_FOR, top === undefined ? undefined : top - CHIP_ROOM);
    // once, as the room starts to open
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opens]);
  return (
    <Animated.View
      ref={room}
      pointerEvents="none"
      style={[
        { height: chip.isOpen ? CHIP_ROOM + extra : 0 },
        // one ease-out move, no overshoot; with Reduce Motion, and for a reaction already there, the room is simply there
        {
          transitionProperty: "height",
          transitionDuration: ms(chip.moves && !reduced ? (chip.isOpen ? ROOM_OPENS : ROOM_CLOSES) : 0),
          transitionTimingFunction: ROOM_EASE,
        } as object,
      ]}
    />
  );
}

/**
 * A reaction's chip, a child of the bubble's own box: on its corner, standing above the bubble. With `onPress` it is yours, a button that
 * takes the reaction back; without, it is Sylo's and only shown.
 */
export function ReactionChip({ chip, ...rest }: { chip: Chip; label?: string; onPress?: () => void }) {
  // a new emoji is a new chip, so it lands again
  return chip.emoji === undefined ? null : <Face key={chip.emoji} emoji={chip.emoji} phase={chip.phase} waits={chip.waits} corner={chip.corner} {...rest} />;
}

function Face({
  emoji,
  phase,
  waits,
  corner,
  label,
  onPress,
}: {
  emoji: string;
  phase: Chip["phase"];
  waits: boolean;
  corner: ChipCorner;
  label?: string;
  onPress?: () => void;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const place = chipPlace(corner, I18nManager.isRTL);
  const fill = { backgroundColor: onPress ? colors.bubble.meBg : colors.bubble.themBg };
  const at = (part: ChipPart) => ({ top: part.top, [corner]: part.outer, width: part.size, height: part.size, borderRadius: part.size / 2 });
  const motion =
    phase === "still"
      ? null
      : ({
          animationName: phase === "in" ? (reduced ? FADE_IN : LAND) : reduced ? FADE_OUT : LEAVE,
          animationDuration: ms(phase === "in" ? LANDS : LEAVES),
          animationDelay: ms(phase === "in" && waits && !reduced ? LANDS_AFTER : 0),
          animationTimingFunction: cssEase.out,
          animationFillMode: "both",
          transformOrigin: place.origin,
        } as object);
  const circle = [at(place.circle), styles.circle, fill, { borderColor: colors.bg.canvas }];
  const face = (
    <RNText style={styles.emoji} allowFontScaling={false}>
      {emoji}
    </RNText>
  );
  // the hit area grows up and outward only: toward the bubble it would cover its words
  const slop = { top: 8, bottom: 0, left: place.side === "left" ? 8 : 0, right: place.side === "right" ? 8 : 0 };
  return (
    <Animated.View
      // Sylo's takes no touches and is no element of its own: a screen reader hears it in the bubble's label
      pointerEvents={onPress && phase !== "out" ? "box-none" : "none"}
      {...(onPress ? null : ({ "aria-hidden": true, accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants" } as object))}
      style={[styles.chip, { top: place.box.top, [corner]: -place.box.past, width: place.box.width, height: place.box.height }, motion]}
    >
      {onPress ? (
        <PressableScale
          onPress={onPress}
          haptic="select"
          pressScale="pressSmall"
          accessibilityRole="button"
          accessibilityLabel={label ? t`${label}: ${emoji}` : emoji}
          accessibilityHint={t`Takes it back`}
          hitSlop={slop}
          containerStyle={[styles.part, at(place.circle)]}
          style={[styles.fill, styles.circle, fill, { borderColor: colors.bg.canvas, borderRadius: place.circle.size / 2 }]}
        >
          {face}
        </PressableScale>
      ) : (
        <View style={[styles.part, circle]}>{face}</View>
      )}
      {/* over the circle's ring, so the first dot joins the circle */}
      <View pointerEvents="none" style={[styles.part, at(place.dot), fill]} />
      <View pointerEvents="none" style={[styles.part, at(place.speck), fill]} />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  chip: { position: "absolute" },
  part: { position: "absolute" },
  circle: { borderWidth: CHIP_RING, alignItems: "center", justifyContent: "center" },
  fill: { width: "100%", height: "100%" },
  emoji: { fontSize: CHIP_EMOJI, lineHeight: CHIP_EMOJI + 4, textAlign: "center" },
});
