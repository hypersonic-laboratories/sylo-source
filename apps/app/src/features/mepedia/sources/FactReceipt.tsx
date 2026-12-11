/**
 * What a fact's sheet says besides its words and what can be done to it (../noted/FactSheet): where it is from (one line, the place it was
 * first learned, drawn as a source is anywhere; it opens that source's own screen; ./from), how much it matters (three steps to tap), the pages
 * it is on, and, for a faded fact, that it is Faded and the way back. The sensitive mark is an act of the sheet (`SensitiveAct`).
 *
 *   From
 *   💬  Main chat                                     ›
 *       Message · Tue, 3:25 PM · 2 facts
 *       “my favourite beer is Guinness”                   the person's own words, hidden while the fact is
 *   How much it matters
 *   [ A little | Some | A lot ]
 *   Max’s guess
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { Href } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { radius, useTheme } from "@/design";
import type { Glyph } from "@/features/settings/parts";
import { useNow } from "@/features/things/useNow";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useAgentName } from "@/state/onboarding";
import { Button, PressableScale, Segmented, SheetCard, SheetSection, Text } from "@/ui";
import { ROW_TARGET } from "@/ui/hit-area";
import { factDetailView, stepValue } from "../noted/fact-detail";
import { useLeaveSheet } from "../noted/leave-sheet";
import { SubjectChips } from "../noted/SubjectChips";
import type { NotedDoing, NotedLine } from "../noted/source";
import { useMepediaSource, useNotedState } from "../noted/use-noted";
import type { SubjectChipView } from "../noted/view";
import { PageRow, ROW_GAP } from "../PageRow";
import { usePages } from "../pages/use-pages";
import { rowSecond } from "../pages/view";
import { type FromRow, fromRows } from "./from";
import { SourceEmoji } from "./SourceEmoji";
import { useMessageWords } from "./use-message-words";
import { useSourceFinder, useSourcesState, useThreadTitle } from "./use-sources";
import { IMPORTANCE_STEPS, sensitiveLine, sensitiveWords } from "./weight";

/** The three steps, as the control's options: its id is the step's place, its hint says what a tap does. */
const weights = () =>
  IMPORTANCE_STEPS.map((step, i) => {
    const label = step.label;
    const lower = label.toLowerCase();
    return { id: i, label, hint: t`Sets how much this fact matters to ${lower}` };
  });

/** Where the fact is from, in one line (the first place it was learned), and how many others it also rests on. `leave` closes the sheet, then goes. */
export function FactCame({ line, revealed, leave }: { line: NotedLine; revealed: boolean; leave: (then: () => void) => void }) {
  useLanguageUpdates();
  const { sources, noted } = useMepediaSource();
  const now = useNow();
  const { openRoute } = useLeaveSheet();
  const threadTitle = useThreadTitle();
  const refs = line.sources ?? [];
  const find = useSourceFinder(
    sources,
    refs.map((ref) => ref.source),
  );

  // a fact a turn kept itself has no quote: the message it is from says what it rests on, where that may be shown (./message-words)
  const state = useSourcesState(sources);
  const universe = useMemo(
    () => ({ sources: state.sources, complete: !state.more && (state.status === "ready" || state.status === "stale") }),
    [state.sources, state.more, state.status],
  );
  const words = useMessageWords(
    refs.flatMap((ref) => find(ref.source) ?? []),
    useNotedState(noted).lines,
    universe,
  );
  const views = fromRows(line, find, now, words, threadTitle);
  const first = views[0];
  if (first === undefined || sources === undefined) return null;
  return (
    <SheetSection title={t`From`} {...(views.length > 1 ? { note: t`and ${{ more: views.length - 1 }} more` } : null)}>
      <SheetCard rows>
        <SourceLine view={first} showQuote={revealed} go={(href) => leave(() => openRoute(href as Href))} />
      </SheetCard>
    </SheetSection>
  );
}

/**
 * The pages the fact is on, and what else it is about: each page a row that opens it (the sheet goes down first), and the subjects the fact names that
 * no page above already names, as chips (people, places, plans), so the sheet says where the fact lives in Mepedia as well as where it came from.
 * Nothing where the fact is on no page.
 */
export function FactPages({ line, about, leave }: { line: NotedLine; about: readonly SubjectChipView[]; leave: (then: () => void) => void }) {
  useLanguageUpdates();
  const { pages: source } = useMepediaSource();
  const { openRoute } = useLeaveSheet();
  const { pages } = usePages(source);
  const on = useMemo(() => pages.filter((page) => page.lines.some((each) => each.id === line.id)), [pages, line.id]);
  // a subject the fact's own page already names is said once, by the page
  const also = useMemo(() => about.filter((chip) => !on.some((page) => page.name.trim().toLowerCase() === chip.name.trim().toLowerCase())), [about, on]);
  if (on.length === 0 && also.length === 0) return null;
  return (
    <>
      {on.length > 0 ? (
        <SheetSection title={on.length === 1 ? t`Page` : t`Pages`}>
          <SheetCard rows>
            {on.map((page) => (
              <PageRow
                key={page.id}
                page={page}
                size={LEAD}
                inset={ROW_INSET}
                detail={rowSecond(page, source)}
                hint={t`Opens the page`}
                onOpen={() => leave(() => openRoute(`/mepedia/${page.id}` as Href))}
              />
            ))}
          </SheetCard>
        </SheetSection>
      ) : null}
      {also.length > 0 ? (
        <SheetSection title={t`About`}>
          <SubjectChips chips={also} />
        </SheetSection>
      ) : null}
    </>
  );
}

/**
 * How much the fact matters: three words to tap, and whose word the one shown is. Always there where your Sylo keeps facts: a fact it hasn't
 * rated reads "Not set yet", and a step tapped while no connection can carry it is shown at once and kept to go when it is back.
 */
export function FactWeight({ line, doing }: { line: NotedLine; doing?: NotedDoing }) {
  useLanguageUpdates();
  const { noted } = useMepediaSource();
  const name = useAgentName();
  const weighs = useNotedState(noted).weighs === true;
  const { weight } = factDetailView({ line, doing, weighs, acts: noted.does !== undefined, name, revealed: true });
  if (weight === undefined) return null;
  return (
    <SheetSection title={t`How much it matters`} note={weight.by}>
      <Segmented
        label={t`How much it matters`}
        options={weights()}
        value={weight.step}
        onChange={
          weight.locked
            ? undefined
            : (i) => {
                const value = stepValue(i);
                if (value !== undefined) noted.does?.weigh(line, { importance: value });
              }
        }
        disabled={weight.locked}
      />
    </SheetSection>
  );
}

/** For a fact that is already Faded (it was before this sheet had no way to fade one): that it is, and the way back. */
export function FactFaded({ line, doing }: { line: NotedLine; doing?: NotedDoing }) {
  useLanguageUpdates();
  const { noted } = useMepediaSource();
  const name = useAgentName();
  const weighs = useNotedState(noted).weighs === true;
  if (line.faded !== true) return null;
  const weighing = doing?.kind === "weighing";
  return (
    <SheetSection>
      <Text variant="callout" color="secondary">
        <Trans>Faded. It’s left out of lists and of what {name} brings up.</Trans>
      </Text>
      {weighs && noted.does ? (
        <Button
          label={weighing ? t`Bringing it back…` : t`Bring it back`}
          variant="secondary"
          haptic="select"
          loading={weighing}
          onPress={() => noted.does?.weigh(line, { faded: false })}
          accessibilityHint={t`Puts this fact back in lists and in what it brings up`}
        />
      ) : null}
    </SheetSection>
  );
}

function SourceLine({ view, showQuote, go }: { view: FromRow; showQuote: boolean; go: (href: string) => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const words = (
    <>
      <View style={styles.lead}>
        <SourceEmoji emoji={view.emoji} size={20} />
      </View>
      <View style={styles.lineWords}>
        <Text variant="callout">{view.name}</Text>
        {view.detail === "" ? null : (
          <Text variant="footnote" color="tertiary">
            {view.detail}
          </Text>
        )}
      </View>
    </>
  );
  return (
    <View>
      <PressableScale
        onPress={() => go(view.href)}
        pressScale="pressLarge"
        accessibilityRole="link"
        accessibilityLabel={view.detail === "" ? view.name : t`${{ name: view.name }}. ${{ detail: view.detail }}`}
        accessibilityHint={t`Opens this source`}
        style={styles.line}
      >
        {words}
        <SymbolView
          name={{ ios: "chevron.right", android: "chevron_right", web: "chevron_right" } as Glyph}
          size={12}
          weight="semibold"
          tintColor={colors.text.tertiary}
        />
      </PressableScale>
      {showQuote && view.quote !== undefined ? (
        <View style={[styles.quote, { backgroundColor: colors.bg.sunken }]}>
          <Text variant="footnote" color="secondary" selectable>
            {view.asked === true ? t`You asked: “${{ quote: view.quote }}”` : t`“${{ quote: view.quote }}”`}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

/**
 * The mark: Mark sensitive hides the fact until it is shown and keeps it out of exports; Unmark sensitive undoes that. The one line that says
 * what Sensitive does is this button's own note, directly under it (on a marked fact it explains the state the button undoes).
 */
export function SensitiveAct({ line, doing }: { line: NotedLine; doing?: NotedDoing }) {
  const { colors } = useTheme();
  const { noted } = useMepediaSource();
  const weighs = useNotedState(noted).weighs === true;
  if (!weighs || noted.does === undefined) return null;
  const words = sensitiveWords(line.sensitive === true);
  // the mark is busy while it is the thing being changed: a step of importance that is kept or on its way leaves it be
  const busy = doing?.kind === "weighing" && (doing.pending === undefined || doing.pending.sensitive !== undefined);
  const marked = line.sensitive === true;
  return (
    <View style={styles.sensitive}>
      <Button
        label={words.label}
        variant="secondary"
        haptic="select"
        loading={busy}
        leading={
          <SymbolView
            name={{ ios: marked ? "eye" : "eye.slash", android: marked ? "visibility" : "visibility_off", web: marked ? "visibility" : "visibility_off" }}
            size={18}
            weight="medium"
            tintColor={colors.text.primary}
          />
        }
        onPress={() => noted.does?.weigh(line, { sensitive: !marked })}
        accessibilityHint={words.hint}
      />
      <Text variant="footnote" color="tertiary">
        {sensitiveLine()}
      </Text>
    </View>
  );
}

// the two cards a fact's sheet has (From, Page) share one row: a 32 pt lead centred at the card's own inset, then the words
const LEAD = 32;
const ROW_INSET = 14;

const styles = StyleSheet.create({
  sensitive: { gap: 6, marginBottom: 6 },
  line: { flexDirection: "row", alignItems: "center", gap: ROW_GAP, paddingHorizontal: ROW_INSET, paddingVertical: 10, minHeight: ROW_TARGET },
  lead: { width: LEAD, height: LEAD, alignItems: "center", justifyContent: "center" },
  lineWords: { flex: 1, gap: 1 },
  // a soft tinted block, never a bar down its edge (owner: no side markers)
  quote: {
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: radius.tag,
    borderCurve: "continuous",
    marginStart: ROW_INSET + LEAD + ROW_GAP,
    marginEnd: ROW_INSET,
    marginBottom: 10,
  },
});
