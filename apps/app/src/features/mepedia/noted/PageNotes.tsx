/**
 * A page's notes, where a page's lines are the list's notes (../pages/source `notes`): each drawn as the list draws it (./NotedRow), and
 * changed as the list changes it: the same fact sheet, the same Edit and Forget with its put-back, and the same words for
 * what is on its way and what didn't happen. Mepedia's page, its wide article and the panel beside the globe each draw one.
 *
 *   Ana likes the back room at Casa Lume
 *   ( 👤 Ana ) ( 📍 Casa Lume )
 *   Today, 9:41 AM
 *   ─────────────────────────────────────────
 *   Ana is vegetarian
 *   ( 👤 Ana )
 *   Oct 8
 *
 * - The notes are the page's, in the page's order, read from the list as it is now: a note the list no longer holds isn't drawn.
 * - `listed` draws only some of them (a written page's "Also noted": the rest are in its sentences), and `focus` opens any one's sheet, or a
 *   choice between several, whether it is listed or not: a sentence or a footnote asks for its fact this way.
 * - A press on a row's acts just after the rows moved does nothing, as in the list (features/chat/cards/rest.ts).
 * - On a page (`compact`) the rows are the facts alone, each with its source's letter at the end of its words, and the sources are named once under
 *   them, each opening where it is (./page-marks). A long list (`limit`) shows its first rows and "Show all N": the rest are not drawn until asked.
 *
 *   Wants products that earn recurring revenue [a]
 *   Exercises early in the morning [a]
 *   ( Show all 54 )
 *   From  [a] 📥 Imported a paste · Nov 17 · 54 facts  ›
 */

import { t } from "@lingui/core/macro";
import type { ListedSource } from "@sylo/protocol/client/frames";
import { router } from "expo-router";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { StyleSheet, View } from "react-native";
import { useTheme } from "@/design";
import { dayWords } from "@/features/things/time";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, DetailSheet, PressableScale, Text } from "@/ui";
import { ROW_TARGET } from "@/ui/hit-area";
import { inFootnoteOrder } from "../pages/cited";
import { useGoToSource } from "../sources/go";
import { SourceEmoji } from "../sources/SourceEmoji";
import { sourceScreen, useSourcesState, useThreadTitle, useWatchSources } from "../sources/use-sources";
import { sourceEmojiOf, sourceLabel } from "../sources/view";
import { noteCount } from "../words";
import { FactDetail } from "./FactDetail";
import { HiddenFact } from "./HiddenFact";
import { NotedRow, type SourceMark } from "./NotedRow";
import { sourceMarks } from "./page-marks";
import type { NotedLine, NotedSource, NotedState } from "./source";
import { useMepediaSource, useNotedState } from "./use-noted";
import { useRevealed } from "./use-revealed";
import { preferenceIds, rowsOf } from "./view";

/** Facts a screen asks to see: one opens its sheet, several ask which. A new object is a new ask, so the same fact can be asked for again. */
export type FactFocus = {
  readonly ids: readonly string[];
  /** The footnote number of each fact (note id -> number): a choice between several lists them in that order, each with its number. */
  readonly marks?: Readonly<Record<string, number>>;
  /** What the choice says over the list where it isn't a sentence's ("Kept 11 facts"): the default is the sentence's. */
  readonly heading?: { readonly title: string; readonly line?: string };
};

export function PageNotes({
  source,
  ids,
  name,
  now,
  focus,
  listed,
  compact = false,
  limit,
}: {
  source: NotedSource;
  ids: readonly string[];
  name: string;
  now: number;
  /** Notes to open, as a sentence or a reference of a written article asks (../WrittenParts): one opens with its receipt, several ask which. */
  focus?: FactFocus;
  /** The ids of the notes to draw as rows; absent, every one. */
  listed?: readonly string[];
  /** A page's rows: each fact with its source's letter, and the sources named once under them (./NotedRow `compact`). */
  compact?: boolean;
  /** How many rows show before "Show all N"; absent, every one. */
  limit?: number;
}) {
  useLanguageUpdates();
  const state = useNotedState(source);
  const sources = useMepediaSource().sources;
  useWatchSources(sources);
  const listedSources = useSourcesState(compact ? sources : undefined);
  const threadTitle = useThreadTitle();
  const goToSource = useGoToSource();
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<string | undefined>(undefined);
  const [choosing, setChoosing] = useState<readonly string[] | undefined>(undefined);
  const byId = useMemo(() => new Map(state.lines.map((line) => [line.id, line])), [state.lines]);
  const lines = useMemo(
    () =>
      ids.flatMap((id) => {
        const line = byId.get(id);
        return line === undefined ? [] : [line];
      }),
    [ids, byId],
  );
  const rows = useMemo(() => rowsOf(lines, now, name), [lines, now, name]);
  const shown = useMemo(() => (listed === undefined ? rows : rows.filter((row) => listed.includes(row.id))), [rows, listed]);
  useEffect(() => {
    if (focus === undefined) return;
    const held = focus.ids.filter((id) => byId.has(id));
    setChoosing(held.length > 1 ? held : undefined);
    setOpen(held.length === 1 ? held[0] : undefined);
    // an ask is acted on once, as it comes: the notes moving under it do not ask again
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus]);

  // a long list shows its first rows: the rest are not drawn (nor read for their sources' names) until "Show all"
  const folded = !all && limit !== undefined && shown.length > limit + 1;
  const total = shown.length;
  const drawn = folded ? shown.slice(0, limit) : shown;
  const marks = useMemo(() => (compact ? sourceMarks(shown.map((row) => row.line)) : undefined), [compact, shown]);
  const key = useMemo(
    () =>
      (marks?.sources ?? []).map((marked) => {
        const found = listedSources.sources.find((each) => each.source === marked.source);
        const label = found === undefined ? t`A source` : sourceLabel(found, threadTitle);
        const open = () => (found === undefined ? router.push(sourceScreen(marked.source)) : goToSource(found));
        return { ...marked, found, label, open };
      }),
    // the thread titles and the press are read as drawn; the key follows the rows and the sources list
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [marks, listedSources.sources],
  );
  const markOf = (id: string): SourceMark | undefined => {
    const letter = marks?.byLine.get(id);
    const marked = letter === undefined ? undefined : key.find((each) => each.letter === letter);
    return marked === undefined ? undefined : { letter: marked.letter, label: marked.label, onOpen: marked.open };
  };

  const shut = () => setOpen(undefined);
  // a fact asked for that the list doesn't draw (a sentence's, or one folded away) opens its sheet here, on the same terms as a row's
  const apart = open === undefined ? undefined : drawn.some((row) => row.id === open) ? undefined : rows.find((row) => row.id === open);
  const asked = useMemo(() => {
    const wanted = choosing === undefined ? [] : rows.filter((row) => choosing.includes(row.id));
    const order = inFootnoteOrder(
      wanted.map((row) => row.id),
      focus?.marks,
    );
    return order.flatMap((id) => wanted.filter((row) => row.id === id));
  }, [choosing, rows, focus]);
  return (
    <>
      {drawn.length ? (
        <View role="list">
          {drawn.map((row, i) => (
            <NotedRow
              key={row.id}
              row={row}
              first={i === 0}
              compact={compact}
              {...(compact ? { mark: markOf(row.id) } : {})}
              name={name}
              doing={state.doing?.get(row.id)}
              open={open === row.id}
              onToggle={() => setOpen(open === row.id ? undefined : row.id)}
            />
          ))}
        </View>
      ) : null}
      {folded ? (
        <View style={styles.more}>
          <Button label={t`Show all ${total}`} onPress={() => setAll(true)} variant="secondary" size="card" block={false} haptic="select" />
        </View>
      ) : null}
      {compact && drawn.length && key.length ? <SourceKey sources={key} now={now} /> : null}
      {apart ? <FactDetail row={apart} name={name} onClose={shut} /> : null}
      {asked.length > 1 ? (
        <WhichFact
          rows={asked}
          marks={focus?.marks}
          heading={focus?.heading}
          onPick={(id) => {
            setChoosing(undefined);
            setOpen(id);
          }}
          onClose={() => setChoosing(undefined)}
        />
      ) : null}
    </>
  );
}

/**
 * The sources of a page's listed facts, each named once under the rows with its letter: what it is, its day, and how many of the rows rest on it.
 * A press opens it where every source opens (../sources/go).
 */
function SourceKey({
  sources,
  now,
}: {
  sources: readonly {
    letter: string;
    label: string;
    count: number;
    found?: ListedSource | undefined;
    open: () => void;
    source: string;
  }[];
  now: number;
}) {
  const { colors } = useTheme();
  return (
    <View role="list" style={[styles.key, { borderTopColor: colors.separator }]}>
      {sources.map((each) => {
        const day = each.found === undefined ? undefined : dayWords(each.found.at, now);
        const facts = noteCount(each.count);
        const pieces = [each.label, day, facts].filter((piece): piece is string => piece !== undefined).join(" · ");
        return (
          <PressableScale
            key={each.source}
            onPress={each.open}
            pressScale="pressSmall"
            accessibilityRole="link"
            accessibilityLabel={t`Source ${{ letter: each.letter }}: ${{ pieces }}`}
            accessibilityHint={t`Opens where these facts came from`}
            style={styles.keyRow}
          >
            <Text variant="footnote" style={[styles.keyLetter, { color: colors.text.link }]}>
              {`[${each.letter}]`}
            </Text>
            {each.found === undefined ? null : <SourceEmoji emoji={sourceEmojiOf(each.found)} size={14} />}
            <Text variant="footnote" color="secondary" numberOfLines={1} style={styles.keyWords}>
              {pieces}
            </Text>
          </PressableScale>
        );
      })}
    </View>
  );
}

/** A sentence that cites more than one fact: which one to open. */
function WhichFact({
  rows,
  marks,
  heading,
  onPick,
  onClose,
}: {
  rows: readonly { id: string; text: string; hidden?: unknown }[];
  /** The footnote number of each fact, drawn before it as the page's text draws it. */
  marks: Readonly<Record<string, number>> | undefined;
  heading: FactFocus["heading"];
  onPick: (id: string) => void;
  onClose: () => void;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const { shown } = useRevealed();
  return (
    <DetailSheet label={t`Which fact`} onDismiss={onClose}>
      <Text variant="title.3">{heading?.title ?? t`Which fact?`}</Text>
      <Text variant="callout" color="secondary">
        {heading === undefined ? t`This sentence rests on more than one.` : heading.line}
      </Text>
      <View role="list">
        {rows.map((row, i) => (
          <PressableScale
            key={row.id}
            onPress={() => onPick(row.id)}
            pressScale="pressLarge"
            accessibilityRole="button"
            accessibilityHint={t`Opens this fact`}
            style={[styles.which, i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.separator }]}
          >
            {marks?.[row.id] !== undefined ? (
              <Text variant="footnote" style={[styles.mark, { color: colors.text.link }]} accessibilityLabel={t`Footnote ${{ mark: marks[row.id] }}`}>
                {`[${marks[row.id]}]`}
              </Text>
            ) : null}
            <HiddenFact hidden={row.hidden !== undefined && !shown.has(row.id)} variant="body" style={styles.words}>
              {row.text}
            </HiddenFact>
          </PressableScale>
        ))}
      </View>
    </DetailSheet>
  );
}

const styles = StyleSheet.create({
  more: { flexDirection: "row", paddingTop: 8 },
  // the sources, once, under the rows: a hairline, then a row for each
  key: { marginTop: 12, paddingTop: 4, borderTopWidth: StyleSheet.hairlineWidth },
  keyRow: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: ROW_TARGET },
  keyLetter: { minWidth: 24, fontVariant: ["tabular-nums"] },
  keyWords: { flexShrink: 1 },
  which: { flexDirection: "row", alignItems: "baseline", gap: 8, paddingVertical: 12, minHeight: ROW_TARGET },
  // numbers of different widths ([2], [10]) still line the facts up
  mark: { minWidth: 28, fontVariant: ["tabular-nums"] },
  words: { flex: 1 },
});

const NO_STATE: NotedState = { status: "ready", lines: [], more: false };
const never = () => () => undefined;
const none = () => NO_STATE;

/**
 * Forgetting a page's notes, all of them: the notes `ids` names as the list holds them now, how many, a number that goes up whenever any
 * of them reads otherwise or one comes or goes (a hold over them starts again, so it is always for the notes shown), whether any is on
 * its way to being forgotten, and the forget itself: through the list, each note with its own put-back. Nothing where `source` is none.
 */
export function usePageForget(source: NotedSource | undefined, ids: readonly string[]): { count: number; turn: number; going: boolean; forget: () => void } {
  const state = useSyncExternalStore(source?.subscribe ?? never, source?.getState ?? none, source?.getState ?? none);
  const lines = useMemo(() => {
    const wanted = new Set(ids);
    return state.lines.filter((line) => wanted.has(line.id));
  }, [state.lines, ids]);
  const last = useRef<{ lines: readonly NotedLine[]; turn: number }>({ lines, turn: 0 });
  if (last.current.lines !== lines && (last.current.lines.length !== lines.length || last.current.lines.some((line, i) => line !== lines[i]))) {
    last.current = { lines, turn: last.current.turn + 1 };
  }
  const going = lines.some((line) => state.doing?.get(line.id)?.kind === "forgetting");
  const does = source?.does;
  return { count: lines.length, turn: last.current.turn, going, forget: () => does?.forgetMany(lines) };
}

/** The ids among `ids` of the preferences the list holds now (`preferenceIds`); none where `source` is none. */
export function usePreferenceIds(source: NotedSource | undefined, ids: readonly string[], person: string): readonly string[] {
  const state = useSyncExternalStore(source?.subscribe ?? never, source?.getState ?? none, source?.getState ?? none);
  return useMemo(() => preferenceIds(state.lines, ids, person), [state.lines, ids, person]);
}
