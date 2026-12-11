/**
 * The receipts under a reply for what happened to a note in it: one capsule each, small and settled like an approval's receipt, with the
 * way back beside the words. `TurnReceipts` stacks a reply's (your Sylo may change up to five notes in one); `KeptCapsule` draws one.
 *
 *   ( ＋  Remembered                            Remove )     live: what your Sylo noted, changed or forgot (./noted/live.ts),
 *   (     Prefers the aisle seat on long flights      )     with the note's words whole
 *   ( ✎  Changed  …                              Undo )
 *   ( −  Forgot   …                          Put back )
 *   ( ＋  Added to Mepedia               Undo   View )      the sample chat's (./noted/sample.ts): a title and its two actions
 *   ( ＋  Saved to Personal Info · Address              › )     a detail your Sylo kept (./noted/detail-receipts.ts): the whole capsule opens it
 *
 * Which of the two a reply has is not this file's to know: it draws a `ReceiptView` and calls back what was pressed
 * (./noted/use-receipts.ts picks).
 *
 * - The shape is a card Receipt's, number for number: a 24 pt mark concentric with the 40 pt capsule's round end (8 pt in), 10 between
 *   the mark and the words. A capsule with only a title is 40 pt and round; one with a note's words under it keeps the same corners
 *   (20, concentric with the mark) and grows down.
 * - A note's words are shown whole. Past three lines they fold behind "Show all", which shows all of them and stays that way: nothing
 *   of a note is ever dropped, and nothing a way back acts on is out of reach.
 * - It lands at the end of its thread, where a reply lands, and what it says then changes in place: Remove becomes "Removing…", then
 *   "Removed" with Put back; a way back that runs out leaves the words where they were. A capsule with another under it keeps the
 *   tallest height it has had, so the ones under it never move up; the last one's room is the turn's own to keep (./Messages.tsx
 *   holds a turn's height and lets it go when the list is still). It grows only for what the person pressed on it: "Show all", a
 *   note shown as it reads now, a sentence saying why a press did nothing.
 * - A press counts only after what the capsule says has shown for a rest (./cards/rest.ts): a receipt lands, and changes, under a
 *   finger that may be on its way to something else, and the button it finds may not be the one it aimed at. So a double tap on
 *   Remove can't also press the Put back that takes its place.
 * - Something on its way says so where the action was, and takes no press.
 * - When what it says changes, the title and the action fade in where the old ones were (150 ms, no travel, the same with Reduce
 *   Motion): a swap that reads as one thing becoming another, with nothing moving. A capsule there as its row mounts is simply there:
 *   whether a part fades is decided once, as that part mounts (`Part`), so drawing the capsule again never starts a fade on words
 *   that didn't change.
 * - A capsule that grows pushes down what is under it, in its own reply and in later ones: every receipt's actions rest again
 *   (./noted/grown.ts).
 * - From AX2-size text the actions move under the words (beside them they left the words ~30 pt).
 * - Who or what the note is about sits under its words, as the list draws it: a chip each in its kind's colour and glyph, at most
 *   three, the main one first, a long name ending in an ellipsis inside its chip and the chips wrapping before any is cut to nothing.
 *   A chip whose page stands is a button that opens it in Mepedia (34 pt to press, its slop taking it past the chip's 22), and ends in
 *   a small chevron so the eye can tell it from one whose page no device knows to stand (a forgotten note's subject that nothing else
 *   names), which is only drawn. Its press rests as the actions'
 *   do, and nothing about it moves: Reduce Motion changes nothing here.
 * - A screen reader hears the receipt as one sentence (what happened, the note, who or what it is about, what became of it), then each
 *   chip that opens a page as a button named for it ("Open Ana, person"), then each action as a button with what it does. The chat's
 *   mirror announces a receipt as it lands and as it changes (./link.ts); on the web the line is a live region.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { SymbolView } from "expo-symbols";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { type LayoutChangeEvent, Platform, type StyleProp, StyleSheet, useWindowDimensions, View, type ViewStyle } from "react-native";
import Animated from "react-native-reanimated";
import { duration, haptic, ms, typeScale, useTheme } from "@/design";
import { SHOW_FACT, sensitiveFact } from "@/features/mepedia/noted/hidden-words";
import { SubjectChip } from "@/features/mepedia/noted/SubjectChips";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import { useFontScale } from "../../ui/useFontScale";
import { unbroken } from "./cards/parts";
import { newPressRest } from "./cards/rest";
import { appearStyle } from "./motion";
import { receiptGrew, restedSinceGrowth } from "./noted/grown";
import type { ReceiptAct, ReceiptChip, ReceiptMark, ReceiptView } from "./noted/receipt";
import { useReceipts } from "./noted/use-receipts";
import { gapBetween } from "./row-gap";
import type { AssistantItem } from "./store";

/** The capsule's height and the mark inside it: concentric, as Receipt's. */
const CAPSULE = 40;
const MARK = 24;
const INSET = (CAPSULE - MARK) / 2;
/** From here (AX2 and up) the actions sit under the words. */
const STACK_SCALE = 2;
/** A note's words fold past this many lines. */
const FOLD_LINES = 3;
/** A subject's chip is 22 pt tall: its slop takes the press to 34 (6 over and under), and 3 either side leaves the 6 between chips. */
// a capsule action is 40 dp tall: 4 dp each side brings its touch target to 48 dp
const ACT_SLOP = { top: 4, bottom: 4, left: 4, right: 4 };
const CHIP_SLOP = { top: 6, bottom: 6, left: 3, right: 3 };
/** The widest a subject's chip grows before its name ends in an ellipsis. */
const CHIP_MAX = 180;
/** After the name of a chip that opens a page, as the list's rows end in one: what a press does, for the eye. */
const CHEVRON = { ios: "chevron.forward", android: "chevron_right", web: "chevron_right" } as const;
/** What a capsule says changing in place: a fade where it stands, with or without Reduce Motion (it never travels). */
const SWAP = { ...appearStyle(true), animationDuration: ms(duration.quick) };

const MARKS: Record<
  Exclude<ReceiptMark, "box">,
  {
    ios: "plus" | "pencil" | "minus" | "checkmark" | "list.bullet";
    android: "add" | "edit" | "remove" | "check" | "list";
    web: "add" | "edit" | "remove" | "check" | "list";
  }
> = {
  plus: { ios: "plus", android: "add", web: "add" },
  pencil: { ios: "pencil", android: "edit", web: "edit" },
  minus: { ios: "minus", android: "remove", web: "remove" },
  check: { ios: "checkmark", android: "check", web: "check" },
  list: { ios: "list.bullet", android: "list", web: "list" },
};

/** A reply's receipts, in the order they came. */
export function TurnReceipts({ turn }: { turn: AssistantItem }) {
  const receipts = useReceipts(turn);
  const [rest] = useState(newPressRest);
  // what each capsule says now, as the rest knows it: a capsule new to the stack, or one that reads otherwise, rests from here
  const readings = receipts.map((each) => `${each.id}=${each.view.reading}`).join("\n");
  useEffect(() => {
    rest.drew(
      receipts.map((each) => ({ cardId: each.id, reading: each.view.reading })),
      Date.now(),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readings, rest]);
  if (receipts.length === 0) return null;
  return (
    <View style={[styles.stack, { gap: gapBetween("card", "card") }]}>
      {receipts.map((each, i) => (
        <KeptCapsule
          key={each.id}
          view={each.view}
          keepsHeight={i < receipts.length - 1}
          onMoved={() => rest.moved(Date.now())}
          onAct={(key) => {
            // not while a receipt anywhere on the page has only just grown: this one may have slid under the finger
            if (!restedSinceGrowth(Date.now())) return;
            // for the capsule as it was drawn, and only once it has rested
            if (!rest.takes({ cardId: each.id, reading: each.view.reading }, Date.now())) return;
            // taking something back is a commit, as on every receipt; View only goes somewhere
            if (key !== "view") haptic("commit");
            each.act(key);
          }}
          onOpen={(chip) => {
            // a subject's page opens on the same terms as an action: the capsule as drawn, once it has rested
            if (!restedSinceGrowth(Date.now())) return;
            if (!rest.takes({ cardId: each.id, reading: each.view.reading }, Date.now())) return;
            each.open(chip);
          }}
          onShow={each.show}
        />
      ))}
    </View>
  );
}

/**
 * A part of the capsule that fades in when it takes another's place (the title, the actions). Whether it fades is decided once, as
 * the part mounts, and kept for as long as it is drawn: the parts a capsule is first drawn with are simply there, and a part given
 * the fade only on a later draw would start it then, on words that hadn't changed (the capsule draws again as soon as it has
 * measured itself).
 */
function Part({ fades, style, children }: { fades: boolean; style?: StyleProp<ViewStyle>; children: ReactNode }) {
  const [swap] = useState(fades ? SWAP : null);
  return <Animated.View style={[style, swap]}>{children}</Animated.View>;
}

export function KeptCapsule({
  view,
  keepsHeight = false,
  onAct,
  onOpen,
  onShow,
  onMoved,
}: {
  view: ReceiptView;
  /** Another capsule sits under this one: it never gets shorter, so that one never moves up. */
  keepsHeight?: boolean;
  onAct: (key: ReceiptAct["key"]) => void;
  /** A subject's chip was pressed: its page opens. */
  onOpen?: (chip: ReceiptChip) => void;
  /** The words of a hidden sensitive note were asked for (a press on them, or on Show). */
  onShow?: () => void;
  /** The capsule moved on the page (one above it grew, or its own words opened): what is under a finger may have slid there. */
  onMoved?: () => void;
}) {
  useLanguageUpdates();
  const { colors, elevation } = useTheme();
  const { width: windowWidth } = useWindowDimensions();
  const fontScale = useFontScale();
  const stacked = fontScale >= STACK_SCALE;
  // the mark and the actions centre on the title's line, which grows with the text size
  const lineShift = Math.max(0, (typeScale.footnote.lineHeight * (fontScale - 1)) / 2);
  const [open, setOpen] = useState(false);
  const [folded, setFolded] = useState(0);
  const [whole, setWhole] = useState(0);
  const long = view.text !== undefined && whole > folded + 1;
  const showIt = () => {
    // the words take room under the finger: the actions rest again
    onMoved?.();
    onShow?.();
  };
  // the tallest it has been at this width and text size: with a capsule under it, it never comes back down (a new text size starts over: its words are laid out again)
  const [tallest, setTallest] = useState({ width: 0, height: 0, scale: fontScale, window: windowWidth });
  const top = useRef<number | undefined>(undefined);
  const tall = useRef<number | undefined>(undefined);
  const onLayout = (e: LayoutChangeEvent) => {
    const { y, width, height } = e.nativeEvent.layout;
    if (top.current !== undefined && Math.abs(y - top.current) > 0.5) onMoved?.();
    top.current = y;
    // taller than it was: everything under it on the page slid down, in later replies too
    if (tall.current !== undefined && height > tall.current + 0.5) receiptGrew(Date.now());
    tall.current = height;
    // free to be as tall as its words (nothing is under it), or at another width or text size: its height now is the one to keep from here
    const otherPlace = Math.abs(width - tallest.width) > 0.5 || tallest.scale !== fontScale || tallest.window !== windowWidth;
    const isFresh = !keepsHeight || otherPlace;
    const moved = Math.abs(height - tallest.height) > 0.5 || otherPlace;
    const grew = height > tallest.height + 0.5;
    if (isFresh ? moved : grew) {
      setTallest({ width, height, scale: fontScale, window: windowWidth });
    }
  };
  // what it was at another text size or window width (a rotation) is no floor now (its first frame there is as tall as its words)
  const floor = keepsHeight && tallest.scale === fontScale && tallest.window === windowWidth ? Math.max(CAPSULE, tallest.height) : CAPSULE;
  const tone = view.quiet ? colors.text.secondary : colors.text.primary;
  // only a part that takes another's place after the capsule is there fades in: one drawn with its row is simply there
  const isThere = useRef(false);
  useEffect(() => {
    isThere.current = true;
  }, []);
  const acting = view.pending ?? view.acts.map((act) => act.key).join(" ");
  // a chip that opens its page ends in a small chevron; one that opens nothing is the list's plain chip (its label says the rest)
  const opensMark = <SymbolView name={CHEVRON} size={8} weight="semibold" tintColor={colors.text.tertiary} />;

  return (
    <View
      onLayout={onLayout}
      style={[styles.capsule, stacked ? styles.capsuleStacked : null, { backgroundColor: colors.bg.surface, boxShadow: elevation.card, minHeight: floor }]}
    >
      <HeadTap opens={view.opens} label={view.label} stacked={stacked} onPress={() => onAct("view")}>
        <View
          style={[
            styles.mark,
            { marginTop: INSET + lineShift },
            // a to-do's own checkbox, empty: the box Tasks draws for it (an outline, never a disc)
            view.mark === "box" ? [styles.box, { borderColor: colors.border.strong }] : { backgroundColor: view.quiet ? colors.bg.muted : colors.bg.inverse },
          ]}
          aria-hidden
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          {view.mark === "box" ? null : (
            <SymbolView name={MARKS[view.mark]} size={11} weight="bold" tintColor={view.quiet ? colors.text.secondary : colors.text.inverse} />
          )}
        </View>
        <View style={styles.words}>
          {/* one sentence for a screen reader: what happened, the note, what became of it */}
          {/* when the head is itself a button with this label, its words are not a second stop */}
          <View accessible={view.opens === undefined} accessibilityLabel={view.opens === undefined ? view.label : undefined}>
            <Part key={view.title} fades={isThere.current}>
              <Text variant="footnote" lineBreakStrategyIOS="push-out" style={[styles.title, { color: tone }]}>
                {unbroken(view.title, true)}
              </Text>
            </Part>
            {view.hidden !== undefined ? (
              <Text variant="footnote" onPress={showIt} style={[styles.note, { color: colors.text.secondary }]}>
                {sensitiveFact()}
              </Text>
            ) : null}
            {view.text !== undefined ? (
              <View>
                <Text
                  variant="footnote"
                  numberOfLines={open ? undefined : FOLD_LINES}
                  onLayout={(e) => {
                    if (!open) setFolded(e.nativeEvent.layout.height);
                  }}
                  style={[styles.note, { color: colors.text.secondary }]}
                >
                  {view.text}
                </Text>
                {/* the whole of it, unseen, to know whether three lines hide anything */}
                <Text
                  variant="footnote"
                  style={[styles.note, styles.unseen]}
                  onLayout={(e) => setWhole(e.nativeEvent.layout.height)}
                  accessibilityElementsHidden
                  importantForAccessibility="no-hide-descendants"
                  aria-hidden
                >
                  {view.text}
                </Text>
              </View>
            ) : null}
            {view.line !== undefined ? (
              <Text
                variant="footnote"
                lineBreakStrategyIOS="push-out"
                {...(Platform.OS === "web" ? { "aria-live": "polite" as const } : null)}
                style={[styles.line, { color: colors.text.secondary }]}
              >
                {view.line}
              </Text>
            ) : null}
          </View>
          {view.hidden !== undefined ? (
            <PressableScale
              onPress={showIt}
              pressScale="pressSmall"
              accessibilityRole="button"
              accessibilityLabel={SHOW_FACT.label}
              accessibilityHint={SHOW_FACT.hint}
              style={styles.more}
            >
              <Text variant="footnote" style={[styles.actionText, { color: colors.accent.text }]}>
                {SHOW_FACT.label}
              </Text>
            </PressableScale>
          ) : null}
          {long && !open ? (
            <PressableScale
              onPress={() => {
                // it grows under the finger: the actions rest again
                onMoved?.();
                setOpen(true);
              }}
              pressScale="pressSmall"
              accessibilityRole="button"
              accessibilityLabel={t`Show all`}
              accessibilityHint={t`Shows the whole fact`}
              style={styles.more}
            >
              <Text variant="footnote" style={[styles.actionText, { color: colors.accent.text }]}>
                <Trans>Show all</Trans>
              </Text>
            </PressableScale>
          ) : null}
          {view.chips !== undefined && view.chips.length > 0 ? (
            <View style={styles.chips}>
              {view.chips.map((chip) =>
                chip.opens ? (
                  <PressableScale
                    key={chip.key}
                    onPress={() => onOpen?.(chip)}
                    pressScale="pressSmall"
                    hitSlop={CHIP_SLOP}
                    accessibilityRole="button"
                    accessibilityLabel={chip.label}
                    accessibilityHint={chip.hint}
                    containerStyle={styles.chip}
                  >
                    <SubjectChip name={chip.name} kind={chip.kind} main={chip.main} maxWidth={CHIP_MAX} end={opensMark} />
                  </PressableScale>
                ) : (
                  // heard with the receipt's sentence: no page to open, so nothing to press
                  <View key={chip.key} style={styles.chip} aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                    <SubjectChip name={chip.name} kind={chip.kind} main={chip.main} maxWidth={CHIP_MAX} />
                  </View>
                ),
              )}
            </View>
          ) : null}
        </View>
      </HeadTap>
      {/* a capsule with a way back of its own (a to-do's Undo) has its press on the head alone: two things at its end would crowd the one it offers */}
      {view.opens !== undefined && view.acts.length === 0 ? (
        <View
          style={[styles.opensMark, { marginTop: INSET + lineShift }]}
          aria-hidden
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <SymbolView name={CHEVRON} size={11} weight="semibold" tintColor={colors.text.tertiary} />
        </View>
      ) : null}
      {view.pending !== undefined ? (
        <Part key={acting} fades={isThere.current} style={[styles.actions, stacked ? styles.actionsStacked : { marginTop: lineShift }]}>
          <View style={styles.action}>
            <Text variant="footnote" style={{ color: colors.text.secondary }}>
              {view.pending}
            </Text>
          </View>
        </Part>
      ) : view.acts.length > 0 ? (
        <Part key={acting} fades={isThere.current} style={[styles.actions, stacked ? styles.actionsStacked : { marginTop: lineShift }]}>
          {view.acts.map((act) => (
            <PressableScale
              key={act.key}
              onPress={() => onAct(act.key)}
              pressScale="pressSmall"
              accessibilityRole="button"
              accessibilityLabel={act.label}
              accessibilityHint={act.hint}
              hitSlop={ACT_SLOP}
              style={styles.action}
            >
              <Text variant="footnote" style={[styles.actionText, { color: colors.accent.text }]}>
                {act.label}
              </Text>
            </PressableScale>
          ))}
        </Part>
      ) : null}
    </View>
  );
}

/** The capsule's head: a plain row, or, for a receipt that opens what it is about, one button for the whole of it. */
function HeadTap({
  opens,
  label,
  stacked,
  onPress,
  children,
}: {
  opens: { hint: string } | undefined;
  label: string;
  stacked: boolean;
  onPress: () => void;
  children: ReactNode;
}) {
  // beside the actions it takes the room they leave; stacked (a column) it is only as tall as its words, never the height the list row's container offers
  if (opens === undefined) return <View style={[styles.head, stacked ? styles.noGrow : null]}>{children}</View>;
  return (
    <PressableScale
      onPress={onPress}
      pressScale="pressSmall"
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={opens.hint}
      containerStyle={[styles.headHit, stacked ? styles.noGrow : null]}
      style={styles.headFace}
    >
      {children}
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  box: { width: 22, height: 22, marginHorizontal: 1, borderRadius: 7, borderWidth: 1.5 },
  // as wide as its widest capsule and no wider than the row: a reply's capsules share their edges, and one alone hugs its words
  stack: { alignSelf: "flex-start", maxWidth: "100%" },
  capsule: {
    alignSelf: "stretch",
    flexDirection: "row",
    alignItems: "flex-start",
    paddingStart: INSET,
    paddingEnd: 8,
    minHeight: CAPSULE,
    // a 40 pt capsule's round end, and the same corner on a taller one: concentric with the mark (12 + 8)
    borderRadius: MARK / 2 + INSET,
    borderCurve: "continuous",
  },
  // large text: the words, then the actions under them
  capsuleStacked: { flexDirection: "column", alignItems: "stretch", paddingBottom: 4 },
  // it takes the room the actions leave, so they sit at the capsule's far end in a stack
  head: { flexDirection: "row", alignItems: "flex-start", gap: 10, flexGrow: 1, flexShrink: 1 },
  headHit: { flexGrow: 1, flexShrink: 1, alignSelf: "stretch" },
  noGrow: { flexGrow: 0 },
  headFace: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  opensMark: { width: 20, alignItems: "center", justifyContent: "flex-start", height: MARK },
  mark: { width: MARK, height: MARK, borderRadius: MARK / 2, alignItems: "center", justifyContent: "center" },
  // one line sits centred in the 40 (11 over and under an 18 pt line); more keep the same 11
  words: { flexShrink: 1, paddingVertical: 11, paddingEnd: 8 },
  title: { fontWeight: "500" },
  note: { marginTop: 2 },
  line: { marginTop: 4 },
  unseen: { position: "absolute", top: 0, start: 0, end: 0, opacity: 0, pointerEvents: "none", userSelect: "none" },
  // a word under the note: 28 pt with 8 of slop each way to hit, and the capsule's own 11 under its line
  more: { alignSelf: "flex-start", minHeight: 28, marginTop: 2, marginBottom: -5, justifyContent: "center" },
  actions: { flexDirection: "row", alignItems: "center" },
  // under the words, the first action's word on the words' left edge (its 8 pt of hit area hangs out)
  actionsStacked: { marginStart: MARK + 10 - 8 },
  action: { minHeight: CAPSULE, paddingHorizontal: 8, justifyContent: "center" },
  actionText: { fontWeight: "600" },
  // under the note's words, as the list draws a line's subjects: they wrap before any is cut to nothing
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 6 },
  chip: { maxWidth: "100%" },
});
