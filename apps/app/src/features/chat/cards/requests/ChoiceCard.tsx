/**
 * ChoiceCard: a question with a few real answers (2–5) under the reply (KyKu's
 * offer_choices). No panel and no beam: typing stays open (a typed answer answers it too), and the
 * answered chips ARE the receipt, in place.
 *
 *   What are you in the mood for?                       subheadline 600
 *   (   Thai    ) (   Pizza   )                         glass capsules ≥ 44 pt, 16 × 10, `select`
 *   (About 35 min) (About 25 min)                       an option's detail in caption under its label
 *   (   Sushi   ) (Surprise me)
 *
 * - The chips are even (ui/EvenOptions): all on one line where they fit, else full rows of equal chips, else one to a row; never a ragged last row, and
 *   never a sideways scroll (an option past the edge cannot be picked). No chip is ever wider than its column: the width a label takes is a guess, so every box
 *   between the row and the words is clamped to the row (chipFit) and a label that does not fit wraps inside its chip, and a line wraps onto more rows
 *   (choice-fit.render.test.ts draws every dev state at every width and text size, with the guess right and wrong). Multi's Done counts as one of them,
 *   and stays once answered (stepped back at 60% with the passed chips), so the group keeps its shape.
 *
 *   answered:  (✓ Thai) ink   ( Pizza ) ( Sushi ) ( Surprise me )  hairline at 60%
 *   typed:     every chip at 60%, and "You answered in your own words."
 *   multi:     each chip carries a check ring and toggles; "Done" answers with all of them
 *
 *   <ChoiceCard turn={turn} request={choice} at={at} answer={answer} name="Sylo" />
 *   choiceDev.pick(['thai'])   // dev: taps those chips (multi: toggles them, then Done)
 *
 * - Content is never glass, chips may be: the waiting chips are glass; a glass layer is
 *   never faded: the ink of a chosen chip fades in OVER it, and a chip that steps back
 *   drops its glass for a hairline first, then fades to 60%.
 * - One chip layout for every state (./choice-layout.ts: chipBox, chipRadius, chipSlots): waiting, tapped, answered and an answer seeded on a reload share the
 *   padding (16 either side, 10 above and below), the corner and the rule for the width, so a reload looks exactly as the tap left it. A chip's geometry never
 *   depends on whether it is chosen: a single choice reserves its check's room in EVERY state, in front of the words (the check, unseen but laid out, while waiting; and the same room
 *   behind centred words) so the words never move when the check arrives, in every width worked out from the words (chipWidths), so the chip measures, wraps and is as wide before a tap as after,
 *   its neighbours stay where they are and nothing below it moves, whatever the label, the text size or the width (choice-geometry.render.test.ts draws every dev
 *   state before and after a tap). The swap is hidden: the old words leave (80 ms), the ink fades in under them, and the words come back in the new ink with the check
 *   (120 ms, 90 ms after the tap), never mid-grey on mid-grey.
 * - A label that wraps is a rounded rectangle, not a pill (a pill's corner clips a tall label), and when any label in the question wraps, all of them start
 *   at the start edge (a short one beside a long one is not centred), where no label wraps they are centred.
 * - Answered, the block is one element: "What are you in the mood for? You chose Thai."
 * - Arrival: the question and the chips Appear, 40 ms apart (a fresh card only). Reduce Motion: fades.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { SymbolView } from "expo-symbols";
import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import { announce, cssEase, duration, haptic, type Style, typeScale, useReducedMotion, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import type { ChoiceRequest } from "@/mock/cards/types";
import { EvenOptions, Glass, labelWidth, PressableScale, Text } from "@/ui";
import { useFontScale } from "../../../../ui/useFontScale";
import { appearStyle } from "../../motion";
import { useThreadStore } from "../../thread-scope";
import { nameList } from "../name-list";
import { FRESH_CARD, type RequestCardProps } from "../props";
import {
  CHIP_CHECK_GAP,
  CHIP_TICK,
  CHIP_TICK_GAP,
  CHOICE_OVERFLOW,
  type ChoiceAlign,
  checkSize,
  chipBox,
  chipFit,
  chipRadius,
  chipSlots,
  chipWidths,
  choiceAlign,
  choiceLayout,
  markBox,
  rowAlign,
  textAlign,
} from "./choice-layout";

/** Dev only: tap chips on the waiting question (`pick` answers: multi toggles each, then Done; `toggle` only toggles). */
export const choiceDev = { pick: (_ids: string[]) => {}, toggle: (_ids: string[]) => {} };

type ChipState = "idle" | "toggled" | "chosen" | "passed";

const CHECK_GAP = CHIP_CHECK_GAP;
/** A multi choice's check ring. */
const TICK = CHIP_TICK;
/** One line of a chip's label (before the text size scales it): the height of the box its check or ring sits in. */
const LABEL_LINE = typeScale["subheadline.strong"].lineHeight;
/** Done's padding on each side of its word. */
const DONE_PAD = 20;

const FADE = { transitionProperty: "opacity", transitionDuration: duration.quick, transitionTimingFunction: cssEase.out } as unknown as Style;
/** The answered chip's words: out in 80 ms, back in the new ink 90 ms after the tap, over 120 ms. */
const SWAP_OUT = 80;
const SWAP_GAP = 90;
const SWAP_IN = 120;
const OUT = { transitionProperty: "opacity", transitionDuration: SWAP_OUT, transitionTimingFunction: cssEase.out } as unknown as Style;

/** What a question says once the server closed it unanswered (the idle tail, a stop, a sixth question): words, since its buttons answer nothing now. */
export const CLOSED_WORDS = () => t`This question closed. Tell me your answer in words.`;

export function ChoiceCard({ turn, request, at, answer }: RequestCardProps<ChoiceRequest>) {
  useLanguageUpdates();
  const reduced = useReducedMotion();
  const [fresh] = useState(() => !answer && Date.now() - at < FRESH_CARD);
  // an answer given while you watch animates in; one that was already there just sits
  const [answeredAtMount] = useState(() => !!answer);
  const [toggled, setToggled] = useState<string[]>([]);
  const toggledRef = useRef(toggled);
  useEffect(() => {
    toggledRef.current = toggled;
  });
  const settled = !!answer;
  const chosen = answer?.outcome === "done" ? (answer.picked ?? []) : [];
  // a question closed before an answer (it ran out, or was withdrawn) stays where it stood and says so: it never just disappears
  const closed = answer?.outcome === "expired";
  const typed = settled && answer?.outcome !== "done" && !closed;
  const labels = request.options.filter((o) => chosen.includes(o.id)).map((o) => o.label);

  const store = useThreadStore();
  const answerWith = (ids: string[]) => store.getState().answer(turn.id, request.id, "done", ids);
  const tap = (id: string) => {
    if (settled) return;
    if (!request.multi) {
      answerWith([id]);
      return;
    }
    setToggled((t) => (t.includes(id) ? t.filter((x) => x !== id) : [...t, id]));
  };
  const done = () => {
    if (settled) return;
    if (!toggled.length) {
      announce(t`Choose at least one first.`);
      return;
    }
    haptic("commit");
    answerWith(request.options.filter((o) => toggled.includes(o.id)).map((o) => o.id));
  };

  useEffect(() => {
    if (!__DEV__ || settled) return;
    choiceDev.pick = (ids) => {
      if (!request.multi) {
        if (ids[0]) tap(ids[0]);
        return;
      }
      ids.forEach((id, i) => setTimeout(() => setToggled((t) => (t.includes(id) ? t : [...t, id])), i * 420));
      setTimeout(
        () => {
          const picked = request.options.filter((o) => toggledRef.current.includes(o.id)).map((o) => o.id);
          if (picked.length) answerWith(picked);
        },
        ids.length * 420 + 520,
      );
    };
    choiceDev.toggle = (ids) => ids.forEach((id, i) => setTimeout(() => setToggled((t) => (t.includes(id) ? t : [...t, id])), i * 420));
    return () => {
      choiceDev.pick = () => {};
      choiceDev.toggle = () => {};
    };
  });

  // each chip's own width, near enough to choose the group's shape by: its longer line and the chip's chrome. It takes no state: a single choice's check has its
  // room set aside on every chip (./choice-layout.ts: chipChrome), so the shape, every chip's width and its wrap are the same before a tap as after it
  const fontScale = useFontScale();
  // Done stays once answered, so the group keeps its shape and nothing moves (no grid turning into a sideways line)
  const withDone = !!request.multi;
  const own = chipWidths(request.options, !!request.multi, fontScale, { label: typeScale["subheadline.strong"].fontSize, detail: typeScale.caption.fontSize });
  const widths = [
    ...own,
    ...(withDone ? [labelWidth(t`Done`, { size: typeScale["subheadline.strong"].fontSize, scale: fontScale, chrome: DONE_PAD * 2 })] : []),
  ];
  const stateOf = (id: string): ChipState => (!settled ? (toggled.includes(id) ? "toggled" : "idle") : chosen.includes(id) ? "chosen" : "passed");
  const said = closed ? CLOSED_WORDS() : typed ? t`You answered in your own words.` : t`You chose ${{ choices: nameList(labels) }}.`;

  return (
    <View
      style={styles.block}
      // answered, the block is one element that says what you said; waiting, each chip is its own control
      accessible={settled}
      accessibilityLabel={settled ? t`${{ question: request.question }} ${said}` : undefined}
    >
      <Animated.View style={fresh ? appearStyle(reduced, 0) : null}>
        <Text variant="subheadline" style={styles.question}>
          {request.question}
        </Text>
      </Animated.View>
      <EvenOptions widths={widths} overflow={CHOICE_OVERFLOW} wrap>
        {(fill, cell) => {
          // one rule for the whole question (./choice-layout.ts)
          const align = choiceAlign(own, cell, fill);
          return [
            ...request.options.map((o, i) => (
              <Animated.View
                key={o.id}
                style={[chipFit, fill ? styles.fill : null, fresh ? appearStyle(reduced, Math.min(i + 1, 6) * duration.stagger) : null]}
              >
                <Chip
                  label={o.label}
                  detail={o.detail}
                  state={stateOf(o.id)}
                  multi={!!request.multi}
                  fill={fill}
                  align={align}
                  fontScale={fontScale}
                  onPress={() => tap(o.id)}
                />
              </Animated.View>
            )),
            ...(withDone
              ? [
                  <Animated.View
                    key="done"
                    style={[
                      chipFit,
                      fill ? styles.fill : null,
                      fresh ? appearStyle(reduced, Math.min(request.options.length + 1, 6) * duration.stagger) : null,
                    ]}
                  >
                    <DoneChip count={toggled.length} fill={fill} settled={settled} fontScale={fontScale} onPress={done} />
                  </Animated.View>,
                ]
              : []),
          ];
        }}
      </EvenOptions>
      {typed || closed ? (
        <Animated.View style={answeredAtMount ? null : appearStyle(reduced, 0, 4)}>
          <Text variant="caption" color="tertiary">
            {closed ? CLOSED_WORDS() : t`You answered in your own words.`}
          </Text>
        </Animated.View>
      ) : null}
    </View>
  );
}

function Chip({
  label,
  detail,
  state,
  multi,
  fill,
  align,
  fontScale,
  onPress,
}: {
  label: string;
  detail?: string;
  state: ChipState;
  multi: boolean;
  /** In a grid: it fills its cell. */
  fill: boolean;
  align: ChoiceAlign;
  /** The text size, read once for the question (ChoiceCard) and handed down. */
  fontScale: number;
  onPress: () => void;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const radiusNow = chipRadius(fontScale);
  const round = { borderRadius: radiusNow };
  const chosen = state === "chosen";
  const passed = state === "passed";
  const toggled = state === "toggled";
  const waiting = state === "idle" || toggled;
  // the swap is hidden (never through muddy in-between colours): the old words leave,
  // the ink comes in under them, and the words come back in the new ink once it's there. `inked`
  // flips while the words are away, so the check's arrival moves nothing that's seen.
  const [inked, setInked] = useState(chosen);
  const [inkedAtMount] = useState(chosen);
  useEffect(() => {
    if (!chosen || inked) return;
    const t = setTimeout(() => setInked(true), SWAP_GAP);
    return () => clearTimeout(t);
  }, [chosen, inked]);
  // a fade only (no travel: the words come back where they were), the same under Reduce Motion
  const back = inkedAtMount ? null : { ...appearStyle(true, 0), animationDuration: SWAP_IN };
  return (
    <Animated.View style={[FADE, chipFit, fill ? styles.fill : null, { opacity: passed ? 0.6 : 1 }]}>
      <PressableScale
        onPress={waiting ? onPress : undefined}
        disabled={!waiting}
        haptic={waiting ? "select" : undefined}
        accessibilityRole={multi ? "checkbox" : "button"}
        accessibilityState={multi ? { checked: toggled || chosen } : undefined}
        accessibilityLabel={detail ? t`${label}, ${detail}` : label}
        accessibilityHint={multi ? undefined : t`Answers with this`}
        containerStyle={[chipFit, fill ? styles.fill : null]}
        style={[styles.chip, chipFit, round, fill ? styles.fill : null, chipBox(multi, align)]}
      >
        {/* glass while it waits (never faded: it goes before the chip steps back) */}
        {waiting ? <Glass style={[StyleSheet.absoluteFill, styles.round, round]} /> : null}
        {/* the hairline a chip steps back to */}
        {passed ? (
          <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.round, round, { boxShadow: `inset 0 0 0 1px ${colors.border.default}` }]} />
        ) : null}
        {/* the multi choice's toggle tint, and the chosen chip's ink, fade in over the glass */}
        <Animated.View
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            styles.round,
            round,
            FADE,
            { opacity: toggled ? 1 : 0, backgroundColor: colors.accent.subtle, boxShadow: `inset 0 0 0 1px ${colors.accent.border}` },
          ]}
        />
        <Animated.View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, styles.round, round, FADE, { opacity: chosen ? 1 : 0, backgroundColor: colors.bg.inverse }]}
        />

        {inked && multi ? (
          // back in the new ink: the inverted tick, then the words
          <Animated.View style={[styles.row, styles.words, back]}>
            <Tick on ink fontScale={fontScale} />
            <Words label={label} detail={detail} ink={colors.text.inverse} quiet={colors.text.disabled} align={align} />
          </Animated.View>
        ) : inked ? (
          // back in the new ink: the check in its slot in front of the name; the detail keeps its line
          <Animated.View style={[styles.words, back]}>
            <MarkedWords
              label={label}
              detail={detail}
              marked
              ink={colors.text.inverse}
              quiet={colors.text.disabled}
              tint={colors.text.inverse}
              align={align}
              fontScale={fontScale}
            />
          </Animated.View>
        ) : multi ? (
          // the words as they wait; chosen, they leave first (80 ms) so the ink never shows half-read
          <Animated.View style={[styles.row, styles.words, OUT, { opacity: chosen ? 0 : 1 }]}>
            <Tick on={toggled} ink={false} fontScale={fontScale} />
            <Words label={label} detail={detail} ink={colors.text.primary} quiet={colors.text.tertiary} align={align} />
          </Animated.View>
        ) : (
          // the same slots and the same room as the chosen chip's, the check's slot empty
          <Animated.View style={[styles.words, OUT, { opacity: chosen ? 0 : 1 }]}>
            <MarkedWords
              label={label}
              detail={detail}
              marked={false}
              ink={colors.text.primary}
              quiet={colors.text.tertiary}
              tint={colors.text.primary}
              align={align}
              fontScale={fontScale}
            />
          </Animated.View>
        )}
      </PressableScale>
    </Animated.View>
  );
}

/** A chip's words: its label, and its detail under it (on ink, the quieter step of the inverse ramp). */
function Words({ label, detail, ink, quiet, align }: { label: string; detail?: string; ink: string; quiet: string; align: ChoiceAlign }) {
  return (
    <View style={styles.words}>
      <Text variant="subheadline.strong" style={[styles.label, textAlign(align), { color: ink }]}>
        {label}
      </Text>
      {detail ? (
        <Text variant="caption" style={[styles.label, textAlign(align), { color: quiet }]}>
          {detail}
        </Text>
      ) : null}
    </View>
  );
}

/**
 * A single choice's words with the room for its check on both sides of the name (./choice-layout.ts: chipSlots): the lead slot is in front of the name, always,
 * and holds the check, drawn once `marked` and laid out, unseen, before, so the name is in the same place waiting and chosen and the check is never against its first
 * letter. Centred words have a slot of the same width behind them. The two states are one layout: the words have the same room, wrap the same and the chip is the
 * same size either way. The detail sits under the name in the same slots.
 */
function MarkedWords({
  label,
  detail,
  marked,
  ink,
  quiet,
  tint,
  align,
  fontScale,
}: {
  label: string;
  detail?: string;
  marked: boolean;
  ink: string;
  quiet: string;
  /** The check's colour once chosen. */
  tint: string;
  align: ChoiceAlign;
  fontScale: number;
}) {
  const { lead, trail } = chipSlots(align, fontScale);
  const size = checkSize(fontScale);
  // the check is laid out in both slots whatever the state, so each is as wide as the check really is; only the lead's is drawn, and only once chosen (the unseen
  // ones are plain boxes of the check's size: no image to mount for a mark nobody sees). The slot is one line of the label tall with the check centred in it, so the
  // check is beside the label's first line however many lines it wraps to.
  const slot = (width: number, shown: boolean) =>
    width > 0 ? (
      <View style={[{ minWidth: width, flexShrink: 0 }, markBox(LABEL_LINE, fontScale)]}>
        {shown ? (
          <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ width: size, height: size }}>
            <SymbolView
              name={{ ios: "checkmark", android: "check", web: "check" }}
              size={size}
              weight="bold"
              tintColor={tint}
              style={{ width: size, height: size }}
            />
          </View>
        ) : (
          <View style={{ width: size, height: size }} />
        )}
      </View>
    ) : null;
  return (
    <View style={styles.words}>
      <View style={[styles.lead, rowAlign(align)]}>
        {slot(lead, marked)}
        <Text variant="subheadline.strong" style={[styles.label, textAlign(align), { color: ink }]}>
          {label}
        </Text>
        {slot(trail, false)}
      </View>
      {detail ? (
        <View style={[styles.line, rowAlign(align)]}>
          <View style={{ width: lead, flexShrink: 0 }} />
          <Text variant="caption" style={[styles.label, textAlign(align), { color: quiet }]}>
            {detail}
          </Text>
          <View style={{ width: trail, flexShrink: 0 }} />
        </View>
      ) : null}
    </View>
  );
}

/** A multi choice's check ring: empty, then the accent disc with a check (on ink, the inverse). */
function Tick({ on, ink, fontScale }: { on: boolean; ink: boolean; fontScale: number }) {
  const { colors } = useTheme();
  const fill = ink ? colors.text.inverse : colors.accent.solid;
  // in a box one line of the label tall, so the ring is beside the label's first line however many lines it wraps to
  return (
    <View style={markBox(LABEL_LINE, fontScale)}>
      <Animated.View style={[styles.tick, FADE_FILL, { borderColor: on ? fill : colors.border.strong, backgroundColor: on ? fill : "transparent" }]}>
        <Animated.View style={[FADE, { opacity: on ? 1 : 0 }]}>
          <SymbolView
            name={{ ios: "checkmark", android: "check", web: "check" }}
            size={9}
            weight="bold"
            tintColor={ink ? colors.bg.inverse : colors.text.inverse}
          />
        </Animated.View>
      </Animated.View>
    </View>
  );
}
const FADE_FILL = {
  transitionProperty: ["backgroundColor", "borderColor"],
  transitionDuration: duration.quick,
  transitionTimingFunction: cssEase.out,
} as unknown as Style;

/**
 * Multi's "Done": an ink capsule at the chips' size, unavailable-looking until one is chosen. Once the card is answered it stays where it
 * was, stepped back with the passed chips (60%, no longer a control), so the chips keep their places.
 */
function DoneChip({ count, fill, settled, fontScale, onPress }: { count: number; fill: boolean; settled: boolean; fontScale: number; onPress: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const ready = count > 0 && !settled;
  const round = { borderRadius: chipRadius(fontScale) };
  return (
    <Animated.View style={[FADE, chipFit, fill ? styles.fill : null, { opacity: settled ? 0.6 : 1 }]}>
      <PressableScale
        onPress={settled ? undefined : onPress}
        disabled={settled}
        accessibilityRole="button"
        accessibilityLabel={ready ? t`Done, ${count} chosen` : t`Done`}
        accessibilityHint={ready ? t`Answers with what you chose` : t`Choose at least one first`}
        accessibilityState={{ disabled: !ready }}
        containerStyle={[chipFit, fill ? styles.fill : null]}
        style={[
          styles.chip,
          chipFit,
          round,
          chipBox(false, "center"),
          styles.done,
          fill ? styles.fill : null,
          FADE_FILL,
          { backgroundColor: ready ? colors.bg.inverse : colors.bg.muted },
        ]}
      >
        <Text variant="subheadline.strong" style={[styles.doneLabel, { color: ready ? colors.text.inverse : colors.text.disabled }]}>
          <Trans>Done</Trans>
        </Text>
      </PressableScale>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  block: { gap: 10 },
  question: { fontWeight: "600" },
  // in a grid, a chip fills its cell: a row's chips are one width and one height
  fill: { flexGrow: 1 },
  // the chip's padding, room and words are chipBox's; its corner is chipRadius's
  chip: { borderCurve: "continuous", overflow: "hidden" },
  round: { borderCurve: "continuous" },
  // a multi choice's ring beside its words, at the first line (`choiceLayout.lead`)
  row: { ...choiceLayout.lead, gap: CHECK_GAP },
  // a single choice's line of words between its two slots: no gap of its own, the slots are the room
  line: { ...choiceLayout.row },
  // the same row with its check at the first line of a label that wraps
  lead: { ...choiceLayout.lead },
  // a chip's words take no more than the chip has and wrap there (./choice-layout.ts)
  words: choiceLayout.words,
  label: choiceLayout.label,
  tick: { width: TICK, height: TICK, borderRadius: TICK / 2, borderWidth: 1.5, alignItems: "center", justifyContent: "center", marginEnd: CHIP_TICK_GAP },
  done: { paddingStart: DONE_PAD, paddingEnd: DONE_PAD },
  doneLabel: { fontWeight: "600" },
});
