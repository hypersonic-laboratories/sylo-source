/**
 * One line of the list: the line is the note; under it, its topic, who wrote it and when. Press the line to open the fact in a sheet
 * (./FactDetail), which is where it is read, edited, marked and forgotten (the pages' FactRow, on what a note can truly say of itself).
 *
 *   Prefers the aisle seat on long flights
 *   ( ✈ Lisbon trip ) ( 📍 Lisbon )                             who or what it is about (./SubjectChips), where it names any
 *   Travel · Today, 9:41 AM
 *
 * - Nothing expands in the list: a press opens the sheet over it, and the line itself never moves. A sensitive fact's words are hidden: a press
 *   on them, or on Show, shows them (the sheet over the row follows), and the next press opens the sheet.
 * - Nothing is said to have happened until your Sylo says so. Forget turns the row to "Forgetting…" and the line stays listed. It takes no second
 *   press while it is on its way, so a double tap asks once.
 * - A source that only reads gets a line with nothing to press.
 * - On a page (`compact`) a fact is its words and its subjects alone: no chip and no line of who and when under every one. Where it came from is its mark
 *   at the end of its words ("[a]"), which opens the source, and the source is named once, under the list (./PageNotes). The sheet says who and when.
 *   A fact that has ended, been replaced or ends on a day still says so under it, so a past fact never reads as current.
 *
 *   Prefers the aisle seat on long flights [a]
 *   Works at Lumen [a]
 *   Replaced Nov 3
 */

import { t } from "@lingui/core/macro";
import { StyleSheet, View } from "react-native";
import { useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import { useFontScale } from "../../../ui/useFontScale";
import { CiteText } from "../CiteText";
import { SourceChip } from "../sources/SourceChip";
import { useSyloWords } from "../use-sylo-words";
import { FactDetail } from "./FactDetail";
import { HiddenFact, ShowFact } from "./HiddenFact";
import { SubjectChips } from "./SubjectChips";
import type { NotedDoing } from "./source";
import { useMepediaSource } from "./use-noted";
import { useRevealed } from "./use-revealed";
import { type NotedRowView, rowDoingWords } from "./view";

/** Where a fact on a page came from, as its mark says it: the source's letter in the list's key, what it is called, and the press that opens it. */
export type SourceMark = { readonly letter: string; readonly label: string; readonly onOpen: () => void };

export type NotedRowProps = {
  row: NotedRowView;
  first: boolean;
  /** The note and its subjects alone, with no line of topic, writer and time under it (All notes' sheet): the receipt still says who and when. */
  plain?: boolean;
  /** A page's row: the note and its subjects, with no chip and no line under it but its end where it has one; `mark` says where it came from at the end of its words. */
  compact?: boolean;
  mark?: SourceMark;
  name: string;
  doing?: NotedDoing;
  /** Whether the fact's sheet is open; `onToggle` opens it, and closes it. */
  open: boolean;
  onToggle: () => void;
};

export function NotedRow({ row, first, plain = false, compact = false, mark, name, doing, open, onToggle }: NotedRowProps) {
  useLanguageUpdates();
  const syloWords = useSyloWords();
  const { colors } = useTheme();
  // a source that only reads has nothing to open
  const reads = useMepediaSource().noted.does === undefined;
  // one line of meta, but every word at the largest sizes
  const wrap = useFontScale() >= AX_TOP;
  const said = doing === undefined ? undefined : rowDoingWords(doing, name);
  // a sensitive fact is hidden until the person shows it, on this visit only (rule 371), and shown for the sheet over it too
  const { shown, reveal } = useRevealed();
  const hidden = row.hidden !== undefined && !shown.has(row.id);

  const ruled = [styles.row, !first && styles.ruled, !first && { borderTopColor: colors.separator }];
  // the line under it: on a page, only when the fact has ended, been replaced or ends on a day ("Ended Nov 3"), which is what the fact says of
  // now and not where it came from; nothing more under a plain row
  const small = hidden
    ? (row.hidden?.meta ?? row.meta)
    : row.hidden !== undefined
      ? [t`Sensitive`, row.meta].filter((part) => part !== "").join(" · ")
      : compact
        ? row.end
        : plain
          ? undefined
          : row.meta;
  const words = (
    <>
      {compact ? (
        <Text variant="body" style={styles.text}>
          <HiddenFact hidden={hidden} variant="body">
            {syloWords(row.text)}
          </HiddenFact>
          {mark === undefined || hidden ? null : (
            <CiteText
              variant="footnote"
              accessibilityRole="link"
              accessibilityLabel={t`Source: ${{ source: mark.label }}`}
              accessibilityHint={t`Opens where this came from`}
              onPress={mark.onOpen}
              style={[styles.mark, { color: colors.text.link }]}
            >
              {` [${mark.letter}]`}
            </CiteText>
          )}
        </Text>
      ) : (
        <HiddenFact hidden={hidden} variant="body" style={styles.text}>
          {syloWords(row.text)}
        </HiddenFact>
      )}
      {hidden ? null : <SubjectChips chips={row.about} />}
      {compact ? null : <SourceChip line={row.line} />}
      {small === undefined ? null : (
        <Text variant="footnote" color="tertiary" numberOfLines={wrap ? undefined : 1} style={styles.tabular}>
          {small}
        </Text>
      )}
    </>
  );
  const label = hidden ? (row.hidden?.label ?? row.label) : row.label;
  const showIt = hidden ? (
    <View style={styles.show}>
      <ShowFact onPress={() => reveal(row.id)} />
    </View>
  ) : null;

  if (reads) {
    return (
      <View role="listitem" style={ruled}>
        <View accessible accessibilityLabel={label} style={styles.head}>
          {words}
        </View>
        {showIt}
      </View>
    );
  }

  return (
    <View role="listitem" style={ruled}>
      <PressableScale
        onPress={hidden ? () => reveal(row.id) : onToggle}
        pressScale="pressLarge"
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={label}
        accessibilityHint={hidden ? t`Shows this sensitive fact` : t`Opens this fact: where it came from, and what can be done with it`}
        style={styles.head}
      >
        {words}
      </PressableScale>
      {showIt}

      {said ? <Said words={said.words} problem={!said.busy} /> : null}

      {open ? <FactDetail row={row} name={name} onClose={onToggle} /> : null}
    </View>
  );
}

/** What is on its way for a line, or what became of the last thing asked: said where it is read, and aloud. */
export function Said({ words, problem }: { words: string; problem: boolean }) {
  return (
    <Text variant="footnote" color={problem ? "primary" : "secondary"} accessibilityLiveRegion="polite" aria-live="polite" style={styles.said}>
      {words}
    </Text>
  );
}

/** From this text size the meta line wraps instead of clipping (the pages' rows do the same). */
const AX_TOP = 1.35;

const styles = StyleSheet.create({
  // a hairline between the lines of one section
  ruled: { borderTopWidth: StyleSheet.hairlineWidth },
  // the pages' line row (FactRow): the line, 4 pt, then its small print
  row: { paddingVertical: 12 },
  head: { gap: 4 },
  text: { flexShrink: 1 },
  said: { marginTop: 8 },
  show: { flexDirection: "row", marginTop: 8 },
  tabular: { fontVariant: ["tabular-nums"] },
  mark: { fontVariant: ["tabular-nums"] },
});
