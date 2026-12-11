/**
 * The Work Ledger: Sylo's work, watchable while it happens, then folded into a
 * receipt in the same place (principle 5: indicators become receipts).
 *
 * Running: each step Appears (8 pt, 250 ms); its StepMark goes dashed → spinning arc → drawn check;
 * the running line carries the darker shimmer band (the screen's ONE working loop while the ledger
 * is visible; only the running row has it); a finished line settles muted → ink left to right (400 ms)
 * and says what it did ("Checking fares" → "Checked fares": ./step-tense); browser
 * sub-actions tick in under the step; sources show as letter discs (no favicons are fetched).
 * A step that finishes as soon as it appears still shows its working face for DWELL_MS (./dwell), so
 * no label flickers past unread; one that runs past ELAPSED_AFTER_MS shows its seconds beside it.
 *
 * Done (`turn.completed`): the fold, transforms only. While `folding`, the layout does NOT change:
 * the steps lift away in place (150 ms, 4 pt up, toward the pill), the pill rises in over them
 * (60 ms later), and the content below glides up by the fold distance on `settle` (the owner moves
 * it). When that spring lands, ONE commit swaps to the folded layout and resets the glide, so the
 * swap is invisible (a layout change racing a UI-thread transform would flash for a frame).
 * "Worked 27s · 6 steps · 3 sites" with stacked discs; work done on the person's Mac says so: "Worked 40s · 6 steps · on your Mac", each
 * of its steps with its app's letter disc ("N" for Notes) where a site would have its own. Tapping the pill opens the record again (steps
 * Appear 40 ms apart, first six; the chevron flips); closing it folds the same way. No per-step
 * haptics. The Activity record will hang off the pill. Every time shown comes from the events.
 *
 * Large text (xxLarge up): the shimmer and the ink settle are one-line effects, and a step's label
 * is what the step is, so its words wrap instead (still muted while it runs, ink once done; the
 * StepMark's arc says it's running). The mark and the site's disc sit level with the first line, and
 * the pill's words wrap rather than run past the column.
 */

import { i18n } from "@lingui/core";
import { plural, t } from "@lingui/core/macro";
import { SymbolView } from "expo-symbols";
import { type ComponentRef, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import { cssEase, duration, radius, typeScale, useReducedMotion, useTheme } from "@/design";
import { appWord } from "@/features/yourmac/model";
import { InkSettle, ShimmerText, StepMark } from "@/fx";
import { useLanguageUpdates } from "@/i18n/Provider";
import { DiscStack, LetterDisc, PressableScale, SiteChip, Text } from "@/ui";
import { useFontScale } from "../../ui/useFontScale";
import { unbroken } from "./cards/parts";
import { useDwell, useElapsed } from "./dwell";
import { appearStyle, leaveStyle, tickStyle } from "./motion";
import { doneWords } from "./step-tense";
import type { AssistantItem, LedgerStep } from "./store";

const FRESH = 700; // ms: an item younger than this animates in; older ones (scrolled back, seeded) don’t
/** From xxLarge text (1.235) the longest labels no longer fit one line: they wrap as plain words. */
const WRAP_SCALE = 1.2;
const MARK = 18; // the StepMark's box
const DISC = 16; // a site's disc, on the 16 / 24 / 32 / 40 scale
const LABEL_LH = 20; // subheadline's line height at 1×
export const REOPEN_GAP = 14; // pt between the pill and the re-opened steps
export const PILL_H = 34;

/** Dev only: a headless state presses the newest finished ledger's pill (`ledger-open`). */
export const ledgerDev = { toggle: () => {} };

export type WorkLedgerProps = {
  turn: AssistantItem;
  ownsLoop: boolean;
  /** The owner is gliding the content below up; the steps are leaving and the pill is landing. */
  folding: boolean;
  /** Ask the owner to fold by `dy` pt (closing the re-opened record). */
  onFoldRequest?: (dy: number) => void;
  /** Opening the record moved what's below by `dy` pt (measured in the commit that opened it): the owner starts it where it was and settles it home. */
  onUnfold?: (dy: number) => void;
  /** Live heights (the steps while they run, the pill), written here, read by the owner's glide when the fold starts. */
  measuredRef?: { current: { steps: number; pill: number } };
  /** Once every step is done, how far the fold will be (the steps' height less the pill's), kept by the owner as state: the fold's glide
   *  then starts in the same commit as the steps' leave, which a distance read from a ref could not. */
  onSettled?: (dy: number) => void;
};

export function WorkLedger({ turn, ownsLoop, folding, onFoldRequest, onUnfold, measuredRef, onSettled }: WorkLedgerProps) {
  const reduced = useReducedMotion();
  const finished = turn.phase === "done" || turn.phase === "stopped" || turn.phase === "failed";
  const [open, setOpen] = useState(false);
  const [reopened, setReopened] = useState(false);
  const stepsH = useRef(0);
  const rootRef = useRef<ComponentRef<typeof View>>(null);
  const closedH = useRef(0);
  const showSteps = !finished || open || folding;
  // first fold: the pill lands over the leaving steps; closing a re-opened record: it's already there
  const pillOverlay = folding && !reopened;
  // the pill is mounted (invisible) as soon as the last step lands, so the fold's frame only changes
  // styles: mounting native views on that frame would stall the main thread mid-animation
  const allDone = turn.steps.length > 0 && turn.steps.every((s) => s.state !== "running") && (turn.phase === "writing" || finished);
  // the fold's distance, handed to the owner as soon as the steps stop changing (and again if a layout after that moves it)
  const settle = () => {
    if (!allDone || finished || !measuredRef || !onSettled) return;
    const { steps, pill } = measuredRef.current;
    if (steps > 0) onSettled(Math.max(1, steps - pill));
  };
  useEffect(settle);

  const toggle = () => {
    setReopened(true);
    if (open) {
      onFoldRequest?.(REOPEN_GAP + stepsH.current);
      setOpen(false);
    } else {
      closedH.current = heightOf(rootRef.current);
      setOpen(true);
    }
  };
  // the real height change, not a steps measure: a row that remounted never measured its steps
  useLayoutEffect(() => {
    if (!open || !closedH.current) return;
    const dy = heightOf(rootRef.current) - closedH.current;
    closedH.current = 0;
    if (dy > 1) onUnfold?.(dy);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  useEffect(() => {
    if (__DEV__ && finished) ledgerDev.toggle = toggle;
  });

  const domains = unique(turn.steps.map((s) => s.site?.domain).filter((d): d is string => !!d));
  // any step done on the person's Mac: the receipt says where the work was
  const onMac = turn.steps.some((s) => s.kind === "device");
  // while writing, the pill is mounted hidden: the last text event stands in for the end (render reads no clock)
  const workedS = Math.max(1, Math.round((turn.workedMs ?? (turn.completedAt ?? turn.textAt) - turn.startedAt) / 1000));
  // a restored turn the server never timed: no duration, rather than a wrong one
  const untimed = turn.workedMs === null;
  const n = turn.steps.length;
  // the receipt says how the work ended: you stopped it, it couldn't finish, or it worked
  const bare = turn.phase === "stopped" ? t`Stopped` : turn.phase === "failed" ? t`Couldn’t finish` : t`Worked`;
  const timed = (secondsWords: string) =>
    turn.phase === "stopped"
      ? t`Stopped after ${secondsWords}`
      : turn.phase === "failed"
        ? t`Couldn’t finish after ${secondsWords}`
        : t`Worked ${secondsWords}`;
  const head = untimed ? bare : timed(t`${workedS}s`);
  const headSpoken = untimed ? bare : timed(plural(workedS, { one: "# second", other: "# seconds" }));
  const stepsWords = plural(n, { one: "# step", other: "# steps" });
  const sitesWords = plural(domains.length, { one: "# site", other: "# sites" });
  const onMacWords = t`on your Mac`;
  // no-break spaces before each "·" and inside "6 steps": when the words wrap (large text), a dot
  // never starts a line and a count never leaves its unit
  const dot = "\u00A0· ";
  const nb = "\u00A0";

  return (
    <View ref={rootRef} style={styles.ledger}>
      {finished || allDone ? (
        <PillSlot
          completedAt={turn.completedAt}
          hidden={!finished}
          overlay={pillOverlay || !finished}
          onHeight={(h) => {
            if (measuredRef) measuredRef.current.pill = h;
            settle();
          }}
        >
          <Pill
            domains={domains}
            onMac={onMac}
            label={[
              head,
              stepsWords.replace(/ /g, nb),
              ...(domains.length ? [sitesWords.replace(/ /g, nb)] : []),
              ...(onMac ? [onMacWords.replace(/ /g, nb)] : []),
            ].join(dot)}
            a11y={[headSpoken, stepsWords, ...(domains.length ? [`${sitesWords}: ${domains.join(", ")}`] : []), ...(onMac ? [onMacWords] : [])].join(", ")}
            open={open}
            onToggle={toggle}
          />
        </PillSlot>
      ) : null}
      {showSteps ? (
        <Animated.View
          pointerEvents={folding ? "none" : "auto"}
          style={[finished && reopened ? styles.reopened : null, folding ? leaveStyle(reduced) : null]}
          onLayout={(e) => {
            if (folding) return;
            stepsH.current = e.nativeEvent.layout.height;
            if (measuredRef && !finished) measuredRef.current.steps = e.nativeEvent.layout.height;
            settle();
          }}
        >
          {turn.steps.map((s, i) => (
            <StepRow
              key={s.id}
              step={s}
              last={i === n - 1}
              ownsLoop={ownsLoop}
              // re-opened rows Appear in order, 40 ms apart, capped at 6
              enterDelay={reopened && open ? Math.min(i, 5) * duration.stagger : -1}
            />
          ))}
        </Animated.View>
      ) : null}
    </View>
  );
}

/** A view's height as committed (read in a layout effect, before paint). */
function heightOf(node: ComponentRef<typeof View> | null) {
  return (node as { getBoundingClientRect?: () => { height: number } } | null)?.getBoundingClientRect?.().height ?? 0;
}

/** The pill rises in only when the turn has just finished (a seeded or scrolled-back receipt is still). */
function PillSlot({
  completedAt,
  hidden,
  overlay,
  onHeight,
  children,
}: {
  completedAt: number | null;
  hidden: boolean;
  overlay: boolean;
  onHeight: (h: number) => void;
  children: ReactNode;
}) {
  const reduced = useReducedMotion();
  const [fresh] = useState(() => completedAt === null || Date.now() - completedAt < FRESH);
  // why: 60 ms after the steps start leaving, so the receipt lands as they fold into it
  return (
    <Animated.View
      pointerEvents={hidden ? "none" : "auto"}
      accessibilityElementsHidden={hidden}
      importantForAccessibility={hidden ? "no-hide-descendants" : "auto"}
      style={[overlay ? styles.pillOverlay : null, hidden ? styles.hidden : fresh ? appearStyle(reduced, 60) : null]}
      onLayout={(e) => onHeight(e.nativeEvent.layout.height)}
    >
      {children}
    </Animated.View>
  );
}

type StepRowProps = { step: LedgerStep; last: boolean; ownsLoop: boolean; enterDelay: number };

function StepRow({ step, last, ownsLoop, enterDelay }: StepRowProps) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const fontScale = useFontScale();
  const wraps = fontScale >= WRAP_SCALE;
  // the first line's height at this text size: the mark and the disc sit level with its middle
  const line = LABEL_LH * Math.max(1, fontScale);
  const [fresh] = useState(() => Date.now() - step.startedAt < FRESH);
  // what the row shows: a step that finished as soon as it appeared keeps its working face for the dwell, so its words are read
  const state = useDwell(step.state);
  const running = state === "running";
  const seconds = useElapsed(step.startedAt, running);
  // the label settles into ink when its step finishes while you watch (never when a finished step
  // mounts: seeded, scrolled back, re-opened), and stays settled after FRESH, so a later layout pass
  // never replays it. Derived from the change itself (the shown state leaving "running"), so render reads no clock.
  const [shownState, setShownState] = useState(state);
  const [settling, setSettling] = useState(false);
  if (shownState !== state) {
    setShownState(state);
    if (shownState === "running") setSettling(true);
  }
  useEffect(() => {
    if (!settling) return;
    const t = setTimeout(() => setSettling(false), FRESH);
    return () => clearTimeout(t);
  }, [settling]);
  const enter = enterDelay >= 0 ? appearStyle(reduced, enterDelay) : fresh ? appearStyle(reduced) : null;
  // on the person's Mac, a step declined is one they said no to in the Mac's own panel
  const declined = step.kind === "device" ? t`You said no` : t`Stopped`;
  // done, the words say what it did ("Checked fares"), in English; every other language keeps the step's own words
  const did = state === "done" ? doneWords(step.label, i18n.locale) : step.label;
  const label =
    state === "failed" ? t`Couldn’t finish: ${{ step: lower(step.label) }}` : state === "declined" ? t`${declined}: ${{ step: lower(step.label) }}` : did;
  const a11y = `${running ? t`In progress` : state === "done" ? t`Done` : state === "failed" ? t`Failed` : declined}: ${did}${
    step.actions.length ? `. ${step.actions.map((a) => a.text).join(", ")}` : ""
  }`;

  return (
    <Animated.View style={[styles.row, enter]} accessible accessibilityLabel={a11y}>
      <View style={[styles.markCol, { paddingTop: (line - MARK) / 2 }]}>
        <StepMark state={state} fresh={fresh} />
        {!last ? <View style={[styles.thread, { backgroundColor: colors.separator }]} /> : null}
      </View>
      <View style={[styles.body, last ? null : styles.bodyGap]}>
        <View style={[styles.labelRow, wraps ? styles.labelRowWrap : null]}>
          <View style={styles.flex}>
            {wraps ? (
              <Text variant="subheadline" color={running ? "tertiary" : "primary"} lineBreakStrategyIOS="push-out">
                {unbroken(running ? step.label : label, true)}
              </Text>
            ) : running ? (
              <ShimmerText text={step.label} variant="subheadline" color="tertiary" active={ownsLoop} />
            ) : (
              <InkSettle text={label} play={settling} />
            )}
          </View>
          {seconds === null ? null : (
            // a step that has run a while says for how long, quietly (not read out: the row's name is its words)
            <Text
              variant="caption"
              color="tertiary"
              style={[styles.tabular, wraps ? { marginTop: (line - typeScale.caption.lineHeight * Math.max(1, fontScale)) / 2 } : null]}
              accessible={false}
            >
              {t`${seconds}s`}
            </Text>
          )}
          {step.site ? (
            wraps ? (
              <LetterDisc domain={step.site.domain} size={DISC} style={{ marginTop: (line - DISC) / 2 }} />
            ) : (
              <SiteChip domain={step.site.domain} />
            )
          ) : step.app ? (
            <LetterDisc domain={appWord(step.app)} size={DISC} style={wraps ? { marginTop: (line - DISC) / 2 } : undefined} />
          ) : null}
        </View>
        {step.actions.length ? <Ticker actions={step.actions} /> : null}
      </View>
    </Animated.View>
  );
}

/** Sub-actions, chained: "Opened tap.pt → Filled Toronto to Lisbon → Chose Oct 12 – 15". */
function Ticker({ actions }: { actions: LedgerStep["actions"] }) {
  return (
    <View style={styles.ticker}>
      {actions.map((a, i) => (
        <TickerItem key={`${i}-${a.text}`} text={a.text} at={a.at} arrow={i < actions.length - 1} />
      ))}
    </View>
  );
}

function TickerItem({ text, at, arrow }: { text: string; at: number; arrow: boolean }) {
  const reduced = useReducedMotion();
  const [fresh] = useState(() => Date.now() - at < FRESH);
  return (
    <Animated.View style={[styles.tickerItem, fresh ? tickStyle(reduced) : null]}>
      <Text variant="footnote" color="tertiary">
        {text}
      </Text>
      {/* the arrow trails its action, so a wrapped chain never starts a line with one */}
      {arrow ? (
        <Text variant="footnote" color="tertiary" style={styles.arrow} accessible={false}>
          →
        </Text>
      ) : null}
    </Animated.View>
  );
}

function Pill({
  domains,
  onMac,
  label,
  a11y,
  open,
  onToggle,
}: {
  domains: string[];
  onMac: boolean;
  label: string;
  a11y: string;
  open: boolean;
  onToggle: () => void;
}) {
  useLanguageUpdates();
  const { colors, elevation } = useTheme();
  return (
    <PressableScale
      onPress={onToggle}
      haptic="select"
      accessibilityLabel={a11y}
      accessibilityHint={open ? t`Hides the steps` : t`Shows the steps`}
      accessibilityState={{ expanded: open }}
      containerStyle={styles.pillHit}
      style={[styles.pill, { backgroundColor: colors.bg.sunken, boxShadow: elevation.pill }]}
    >
      {domains.length ? (
        <DiscStack domains={domains} size={DISC} ring={colors.bg.sunken} />
      ) : onMac ? (
        <SymbolView name={{ ios: "laptopcomputer", android: "laptop_mac", web: "laptop_mac" }} size={16} tintColor={colors.text.tertiary} />
      ) : (
        <SymbolView name={{ ios: "checkmark.circle", android: "check_circle", web: "check_circle" }} size={16} tintColor={colors.text.tertiary} />
      )}
      {/* wraps at large text sizes rather than running past the column (the words are the receipt) */}
      <Text variant="footnote" color="secondary" style={[styles.tabular, styles.pillLabel]} lineBreakStrategyIOS="push-out">
        {label}
      </Text>
      <Animated.View
        style={{
          transform: [{ rotate: open ? "180deg" : "0deg" }],
          // the control leads the content: the chevron lands well before the rows finish
          transitionProperty: "transform",
          transitionDuration: duration.fast,
          transitionTimingFunction: cssEase.out,
        }}
      >
        <SymbolView name={{ ios: "chevron.down", android: "expand_more", web: "expand_more" }} size={11} weight="semibold" tintColor={colors.text.tertiary} />
      </Animated.View>
    </PressableScale>
  );
}

function unique(xs: string[]) {
  return xs.filter((x, i) => xs.indexOf(x) === i);
}

function lower(s: string) {
  return s.charAt(0).toLowerCase() + s.slice(1);
}

const styles = StyleSheet.create({
  ledger: { alignSelf: "stretch" },
  reopened: { marginTop: REOPEN_GAP },
  pillOverlay: { position: "absolute", top: 0, start: 0, zIndex: 1 },
  hidden: { opacity: 0 },
  row: { flexDirection: "row", gap: 12 },
  markCol: { width: MARK, alignItems: "center" },
  thread: { width: 1, flex: 1, marginTop: 4, marginBottom: -1, borderRadius: 1 },
  body: { flex: 1, minWidth: 0 },
  bodyGap: { paddingBottom: 14 },
  labelRow: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: LABEL_LH },
  labelRowWrap: { alignItems: "flex-start" },
  flex: { flex: 1, minWidth: 0 },
  ticker: { flexDirection: "row", flexWrap: "wrap", marginTop: 2 },
  tickerItem: { flexDirection: "row" },
  arrow: { marginHorizontal: 5 },
  // maxWidth: at large text the words wrap, and the pill stays inside the column (without it, the
  // fit-content width ran ~16 pt past the gutter, to the screen's edge)
  pillHit: { alignSelf: "flex-start", maxWidth: "100%" },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: PILL_H,
    paddingStart: 8,
    paddingEnd: 12,
    borderRadius: radius.full,
    borderCurve: "continuous",
  },
  tabular: { fontVariant: ["tabular-nums"] },
  pillLabel: { flexShrink: 1 },
});
