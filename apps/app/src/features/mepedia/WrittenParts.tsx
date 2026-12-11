/**
 * A page's written article, as the phone's page and the wide web's article draw it: the lead and sections as prose with their links and
 * citations, the box of facts at a glance, the references, what of the page is the person's, the bones while it is read, and the person's
 * own edit of it, with its citation picker and the removal of the article behind a hold.
 *
 *   **Ana Souza** is a product designer at Lumen Works.[1] She lives in Porto.[2]       WrittenProse: links open pages, [n] the reference
 *   ┌ Ana Souza ──────────────┐                                                     WrittenBox: the article's facts, never invented
 *   │ At a glance             │
 *   │ Role   Designer [1]     │
 *   └─────────────────────────┘
 *   1. “I started my Sylo today” · Chat · Oct 8       WrittenRefs: a source opens its own screen
 *
 * Every word comes from pages/written-view.ts, worked out from the article as the store reads it: these draw what they are handed. A part
 * the source hasn't (`infobox`, `citations`) comes as nothing, and nothing stands in its place.
 *
 * - Readable in order: a paragraph is one text with its links and citations inside it (each a link to a screen reader), the box reads
 *   a row as one sentence, a reference as one, then what pressing it does.
 * - Every control is 34 pt or more to press; what appears does so without travel where Reduce Motion is on.
 */

import { t } from "@lingui/core/macro";
import { SymbolView } from "expo-symbols";
import { Fragment, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Platform, Text as RNText, StyleSheet, TextInput, View } from "react-native";
import Animated from "react-native-reanimated";
import { announce, haptic, layout, radius, typeScale, useTheme } from "@/design";
import { openInChat } from "@/features/things/handoff";
import { useListMotion } from "@/features/things/motion";
import { clockNow, dayWords } from "@/features/things/time";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, HoldToForget, PressableScale, Text } from "@/ui";
import type { TextInputInstance } from "@/ui/rn-refs";
import { SkeletonText } from "@/ui/Skeleton";
import { SECTION_TITLE, TITLE_MAX } from "./article";
import { CiteText } from "./CiteText";
import type { NotedLine } from "./noted/source";
import { PictureControl } from "./PictureControl";
import { noteOf, sentencesOf } from "./pages/cited";
import type { ArticleRead, PageEntry, PagesArticles, WrittenStanding } from "./pages/source";
import { readDraft } from "./pages/written";
import {
  draftProblem,
  EDIT,
  editOver,
  insertCitation,
  type RefusalView,
  referenceLabel,
  refusalOf,
  thinWords,
  type WrittenBlock,
  type WrittenBoxRow,
  type WrittenRef,
  type WrittenRefGroup,
  type WrittenRun,
  type WrittenView,
} from "./pages/written-view";
import { SourceLine } from "./sources/SourceLine";

const MONO = Platform.select({ ios: "Menlo", android: "monospace", default: 'ui-monospace, Menlo, Consolas, "Liberation Mono", monospace' });
/** The least a control here is to press. */
const TARGET = 34;

// ───────────────────────────────────────────── prose

/** On the web, a drag that selected words ends in a click on them: that is no press on the sentence. */
const selecting = (): boolean => Platform.OS === "web" && (globalThis.getSelection?.()?.toString() ?? "") !== "";

/**
 * Runs inside one text: a page's name opens its page, a citation its fact (or its reference where it names no fact); bold as written.
 * Where `onFacts` is given, each sentence that cites a fact opens it too: the fact, or the choice between those it cites.
 */
function Runs({
  runs,
  variant,
  onPage,
  onCite,
  onFacts,
}: {
  runs: readonly WrittenRun[];
  variant: "body.long" | "subheadline" | "body";
  onPage: (id: string) => void;
  onCite: (n: number) => void;
  onFacts?: (ids: string[]) => void;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const one = (run: WrittenRun, i: number) => {
    const facts = (run.refs ?? []).flatMap((ref) => noteOf(ref) ?? []);
    return run.cite !== undefined ? (
      <CiteText
        key={i}
        variant="footnote"
        accessibilityRole="link"
        accessibilityLabel={referenceLabel(run.cite)}
        accessibilityHint={onFacts && facts.length ? t`Opens the fact` : undefined}
        onPress={() => (onFacts && facts.length ? onFacts(facts) : onCite(run.cite as number))}
        style={[styles.cite, { color: colors.text.link }]}
      >
        {run.text}
      </CiteText>
    ) : run.page !== undefined ? (
      <Text key={i} variant={variant} accessibilityRole="link" onPress={() => onPage(run.page as string)} style={{ color: colors.text.link }}>
        {run.text}
      </Text>
    ) : run.bold ? (
      <Text key={i} variant={variant} style={styles.bold}>
        {run.text}
      </Text>
    ) : (
      <Fragment key={i}>{run.text}</Fragment>
    );
  };
  if (onFacts === undefined) return <>{runs.map(one)}</>;
  return (
    <>
      {sentencesOf(runs).map((sentence, i) =>
        sentence.facts.length === 0 ? (
          <Fragment key={i}>{sentence.runs.map(one)}</Fragment>
        ) : (
          // a plain nested text inherits the paragraph's type; a press on its words (not a link or a number inside it) opens the fact
          <RNText key={i} onPress={() => (selecting() ? undefined : onFacts(sentence.facts))}>
            {sentence.runs.map(one)}
          </RNText>
        ),
      )}
    </>
  );
}

/** An article's prose: paragraphs, list items, the headings under a section, quotes and code, as it is written. */
export function WrittenProse({
  blocks,
  onPage,
  onCite,
  onFacts,
}: {
  blocks: readonly WrittenBlock[];
  onPage: (id: string) => void;
  onCite: (n: number) => void;
  /** A sentence or a citation asks for its fact. */
  onFacts?: (ids: string[]) => void;
}) {
  const { colors } = useTheme();
  return (
    <View style={styles.prose}>
      {blocks.map((block, i) => {
        switch (block.kind) {
          case "code":
            return (
              <Text key={i} variant="footnote" selectable style={[styles.code, { backgroundColor: colors.bg.sunken, fontFamily: MONO }]}>
                {block.text}
              </Text>
            );
          case "heading":
            return (
              <Text key={i} variant="headline" accessibilityRole="header">
                <Runs runs={block.runs} variant="body" onPage={onPage} onCite={onCite} {...(onFacts ? { onFacts } : {})} />
              </Text>
            );
          case "item":
            return (
              <View key={i} style={[styles.item, { paddingStart: 4 + block.depth * 16 }]}>
                <Text variant="body.long" color="secondary" style={styles.mark}>
                  {block.mark}
                </Text>
                <Text variant="body.long" selectable style={styles.itemText}>
                  <Runs runs={block.runs} variant="body.long" onPage={onPage} onCite={onCite} {...(onFacts ? { onFacts } : {})} />
                </Text>
              </View>
            );
          case "quote":
            return (
              <Text key={i} variant="body.long" color="secondary" selectable style={styles.quote}>
                <Runs runs={block.runs} variant="body.long" onPage={onPage} onCite={onCite} {...(onFacts ? { onFacts } : {})} />
              </Text>
            );
          default:
            return (
              <Text key={i} variant="body.long" selectable lineBreakStrategyIOS="push-out">
                <Runs runs={block.runs} variant="body.long" onPage={onPage} onCite={onCite} {...(onFacts ? { onFacts } : {})} />
              </Text>
            );
        }
      })}
    </View>
  );
}

/** A section of the article under its serif heading. */
export function WrittenSection({ title, children }: { title: string; children: ReactNode }) {
  const { colors } = useTheme();
  return (
    <View style={styles.section}>
      <View style={[styles.sectionHead, { borderBottomColor: colors.separator }]}>
        <Text accessibilityRole="header" maxFontSizeMultiplier={TITLE_MAX.section} style={[SECTION_TITLE, { color: colors.text.primary }]}>
          {title}
        </Text>
      </View>
      {children}
    </View>
  );
}

/** What of the article is the person's, and that part of it no longer reads, quietly under the lead. */
export function WrittenMeta({ view }: { view: Pick<WrittenView, "yours" | "unreadable"> }) {
  const { colors } = useTheme();
  if (!view.yours && !view.unreadable) return null;
  return (
    <View style={styles.meta}>
      {view.yours ? (
        <View accessible accessibilityLabel={view.yours.label} style={styles.yours}>
          <SymbolView name={{ ios: "pin", android: "push_pin", web: "push_pin" }} size={11} weight="semibold" tintColor={colors.text.tertiary} />
          <Text variant="footnote" color="tertiary" style={styles.yoursText}>
            {view.yours.text}
          </Text>
        </View>
      ) : null}
      {view.unreadable ? (
        <Text variant="footnote" color="secondary">
          {view.unreadable}
        </Text>
      ) : null}
    </View>
  );
}

/** Rows a page's list of facts shows before "Show all N" (../noted/PageNotes `limit`). */
export const FACTS_SHOWN = 8;
/** Facts left out of an article of no sections past which it says it is short for what is kept (`WrittenThin`). */
export const THIN_OVER = 20;

/** Under an article of a line or two over a page of facts: that it is short for what is kept, and the ask that has your Sylo write it, through Chat. */
export function WrittenThin({ count, name, title }: { count: number; name: string; title: string }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const words = thinWords(count, name);
  return (
    <View style={[styles.thin, { backgroundColor: colors.bg.sunken }]}>
      <Text variant="footnote" color="secondary">
        {words.says}
      </Text>
      <PressableScale
        onPress={() => openInChat(words.draft, { kind: "document", label: title })}
        haptic="select"
        pressScale="pressSmall"
        accessibilityRole="button"
        accessibilityHint={words.hint}
        style={styles.thinAsk}
      >
        <Text variant="subheadline.strong" style={{ color: colors.text.link }}>
          {words.ask}
        </Text>
      </PressableScale>
    </View>
  );
}

/** When the article last changed: one quiet line at its very end, as an encyclopedia closes a page. */
export function WrittenUpdated({ view }: { view: Pick<WrittenView, "meta"> }) {
  return (
    <Text variant="caption" color="tertiary" style={styles.updated}>
      {view.meta}
    </Text>
  );
}

// ───────────────────────────────────────────── the box

type BoxHandlers = { onPage: (id: string) => void; onCite: (n: number) => void; onFacts?: (ids: string[]) => void };

/**
 * One row of the box. Where the row can be changed through Chat, pressing it (not a link or a number inside it) offers "Change this",
 * a button under the value that opens Chat with a request for that row.
 */
function BoxRowView({
  row,
  first,
  onPage,
  onCite,
  onFacts,
  onChange,
}: BoxHandlers & { row: WrittenBoxRow; first: boolean; onChange?: (row: WrittenBoxRow) => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const [offered, setOffered] = useState(false);
  const rowLabel = row.label;
  const body = (
    <>
      <Text variant="footnote" style={[styles.boxLabel, { color: colors.text.secondary }]}>
        {row.label}
      </Text>
      <View style={styles.boxValue}>
        <Text variant="subheadline">
          <Runs runs={row.runs} variant="subheadline" onPage={onPage} onCite={onCite} />
          {row.cites.map((n) => (
            <CiteText
              key={n}
              variant="caption"
              accessibilityRole="link"
              accessibilityLabel={referenceLabel(n)}
              onPress={() => (onFacts && row.facts?.length ? onFacts(row.facts) : onCite(n))}
              style={[styles.boxCite, { color: colors.text.link }]}
            >
              {` [${n}]`}
            </CiteText>
          ))}
        </Text>
        {row.when ? (
          <Text variant="caption" color="tertiary">
            {row.when}
          </Text>
        ) : null}
      </View>
    </>
  );
  const edge = !first && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.separator };
  if (!onChange) {
    return (
      <View accessible accessibilityLabel={row.said} style={[styles.boxRow, edge]}>
        {body}
      </View>
    );
  }
  return (
    <View>
      <PressableScale
        onPress={() => setOffered(!offered)}
        pressScale="pressLarge"
        accessibilityRole="button"
        accessibilityLabel={row.said}
        accessibilityHint={offered ? t`Hides the change offer` : t`Offers to change this through Chat`}
        accessibilityState={{ expanded: offered }}
        style={[styles.boxRow, edge]}
      >
        {body}
      </PressableScale>
      {offered ? (
        <View style={[styles.boxRow, styles.changeRow]}>
          <View style={styles.boxLabel} />
          <Button
            label={t`Change this`}
            variant="secondary"
            block={false}
            haptic="select"
            accessibilityLabel={t`Change ${rowLabel}`}
            accessibilityHint={t`Opens Chat with a request for you to send`}
            onPress={() => {
              setOffered(false);
              onChange(row);
            }}
            style={styles.changeHit}
          />
        </View>
      ) : null}
    </View>
  );
}

/**
 * The box's rows: label, value with its links, when it held, its citations; each read as one sentence. The private rows (a birthday, a
 * phone number) stay out of sight behind "Show private details" until the person asks for them.
 */
export function WrittenBoxRows({
  rows,
  hidden = [],
  onChange,
  onPage,
  onCite,
  onFacts,
}: BoxHandlers & { rows: readonly WrittenBoxRow[]; hidden?: readonly WrittenBoxRow[]; onChange?: (row: WrittenBoxRow) => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const [shown, setShown] = useState(false);
  return (
    <>
      {rows.map((row, i) => (
        <BoxRowView
          key={`${row.key}-${i}`}
          row={row}
          first={i === 0}
          onPage={onPage}
          onCite={onCite}
          {...(onFacts ? { onFacts } : {})}
          {...(onChange ? { onChange } : {})}
        />
      ))}
      {hidden.length > 0 ? (
        <>
          {shown
            ? hidden.map((row, i) => (
                <BoxRowView
                  key={`${row.key}-${i}`}
                  row={row}
                  first={false}
                  onPage={onPage}
                  onCite={onCite}
                  {...(onFacts ? { onFacts } : {})}
                  {...(onChange ? { onChange } : {})}
                />
              ))
            : null}
          <PressableScale
            onPress={() => setShown(!shown)}
            pressScale="pressLarge"
            accessibilityRole="button"
            accessibilityLabel={shown ? t`Hide private details` : t`Show private details`}
            accessibilityState={{ expanded: shown }}
            style={[styles.boxRow, { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.separator }]}
          >
            <Text variant="footnote" style={{ color: colors.text.link }}>
              {shown ? t`Hide private details` : t`Show private details`}
            </Text>
          </PressableScale>
        </>
      ) : null}
    </>
  );
}

/** The phone's box: the page's picture over the article's facts at a glance. Its name is the page's heading, just above, and is not said again. */
export function WrittenBox({
  page,
  box,
  onPage,
  onCite,
  onFacts,
  onChange,
}: {
  page: Pick<PageEntry, "id" | "name" | "kind" | "photo" | "own" | "serverId">;
  box: NonNullable<WrittenView["box"]>;
  onPage: (id: string) => void;
  onCite: (n: number) => void;
  onFacts?: (ids: string[]) => void;
  /** A row changed through Chat, where your Sylo writes the article. */
  onChange?: (row: WrittenBoxRow) => void;
}) {
  const { colors } = useTheme();
  return (
    <View style={[styles.box, { backgroundColor: colors.bg.surface, borderColor: colors.border.subtle }]}>
      {/* the page's picture, changed here: a kind's own mark stands until the person adds one */}
      <View style={page.photo === undefined ? styles.boxAvatarCompact : styles.boxAvatar}>
        <PictureControl page={page} size={64} compact />
      </View>
      <View style={[styles.band, { backgroundColor: colors.bg.sunken }]} accessible accessibilityRole="header">
        <Text variant="footnote" style={styles.bold}>
          {box.title}
        </Text>
      </View>
      <WrittenBoxRows
        rows={box.rows}
        hidden={box.hidden}
        onPage={onPage}
        onCite={onCite}
        {...(onFacts ? { onFacts } : {})}
        {...(onChange ? { onChange } : {})}
      />
    </View>
  );
}

// ───────────────────────────────────────────── the references

/**
 * The references, in their groups: the person's own first, then what is from the web under its title. A reference shows its number, what
 * it is, and opens where it opens anything: a source's screen, a web page after asking. A followed citation lights its reference for a moment.
 */
export function WrittenRefs({
  groups,
  lit,
  onOpen,
  onLayout,
}: {
  groups: readonly WrittenRefGroup[];
  lit?: number | null;
  onOpen: (ref: WrittenRef) => void;
  onLayout?: (n: number, y: number) => void;
}) {
  // one column, the groups' titles among the rows, so each row's place is measured from the same top
  return (
    <View role="list">
      {groups.map((group) => (
        <Fragment key={group.title ?? "own"}>
          {group.title ? (
            <Text variant="footnote" color="secondary" style={styles.refGroup} accessibilityRole="header">
              {group.title}
            </Text>
          ) : null}
          {group.rows.map((ref) => (
            <WrittenRefRow key={ref.n} item={ref} lit={lit === ref.n} onOpen={onOpen} onLayout={onLayout} />
          ))}
        </Fragment>
      ))}
    </View>
  );
}

/** One reference: a source's or a web page's, drawn as every source row is (../sources/SourceLine); pressable where it opens anything. */
function WrittenRefRow({
  item: ref,
  lit,
  onOpen,
  onLayout,
}: {
  item: WrittenRef;
  lit: boolean;
  onOpen: (ref: WrittenRef) => void;
  onLayout?: ((n: number, y: number) => void) | undefined;
}) {
  const opens = ref.web !== undefined || ref.source !== undefined || ref.message !== undefined;
  return (
    <SourceLine
      emoji={ref.emoji}
      quote={ref.quote}
      title={ref.words}
      pieces={ref.pieces}
      label={ref.label}
      hint={ref.hint}
      lead={ref.plain ? undefined : ref.n}
      lit={lit}
      external={ref.web !== undefined}
      onPress={opens ? () => onOpen(ref) : undefined}
      onLayout={(e) => onLayout?.(ref.n, e.nativeEvent.layout.y)}
    />
  );
}

// ───────────────────────────────────────────── while it is read

/** The article's bones while it is read: a few lines of prose in the lead's own measure. */
export function WrittenBones({ label }: { label: string }) {
  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel={label} style={styles.bones}>
      <SkeletonText variant="body" lines={3} widths={["96%", "88%", "54%"]} />
    </View>
  );
}

// ───────────────────────────────────────────── the person's edit

/** What is being done to a page's article at `version`: a plain call, worked out again whenever the version moves. */
function doingAt(articles: PagesArticles, page: string, version: number) {
  return version < 0 ? undefined : articles.doing(page);
}

type EditorProps = {
  page: Pick<PageEntry, "id" | "name" | "kind">;
  standing: WrittenStanding;
  articles: PagesArticles;
  /** What the articles hold now, as `useWritten` gives it: the field reads what became of a save again whenever it moves. */
  version: number;
  /** The page's own notes, newest first: what a citation may name. */
  notes: readonly NotedLine[];
  name: string;
  onClose: () => void;
};

/**
 * The whole article in a field, as it is kept, saved over the version drawn: done closes it; changed keeps the draft beside the newer
 * page; gone keeps it to write again; a refusal says why in a sentence and shows the line it names. A citation is chosen from the page's
 * own notes, never typed. The article can be removed from here, behind a hold, and its notes stay.
 */
export function WrittenEditor({ page, standing, articles, version, notes, name, onClose }: EditorProps) {
  useLanguageUpdates();
  const { colors, elevation } = useTheme();
  const motion = useListMotion();
  const read: ArticleRead | undefined = standing.kind === "read" ? standing.read : undefined;
  // what the edit goes over: the article as the person read it (or as their kept draft was written over), never quietly the page as it is
  // now, so a write of your Sylo's meanwhile is refused as changed and shown, not written over (pages/written-view `editOver`)
  const [over, setOver] = useState<ArticleRead | undefined>(() => (articles.draft(page.id) === undefined ? read : articles.draftOver(page.id)));
  const kept = over?.article ?? "";
  const [text, setText] = useState(() => articles.draft(page.id) ?? kept);
  const [selection, setSelection] = useState({ start: text.length, end: text.length });
  const [placed, setPlaced] = useState<{ start: number; end: number } | undefined>(undefined);
  const [picking, setPicking] = useState(false);
  const [asked, setAsked] = useState<{ what: "save" | "remove"; text: string } | undefined>(undefined);
  // each removal asked gets a fresh hold: one that completed stays done, so a removal turned down (not connected, changed) could never be held again
  const [removals, setRemovals] = useState(0);
  const input = useRef<TextInputInstance>(null);
  const doing = doingAt(articles, page.id, version);
  const moved = editOver(over, read, text, doing);
  if (moved !== over) {
    // nothing of the person's is lost: an untouched field follows the page; a refusal as changed has shown them the newer words
    if (text === kept) setText(moved?.article ?? "");
    setOver(moved);
  }
  const problem = useMemo(() => (text.trim() === "" ? undefined : draftProblem(readDraft(text), text)), [text]);
  const answer: RefusalView | undefined = asked === undefined ? undefined : refusalOf(doing, asked.text, name);
  const saving = asked !== undefined && doing?.kind === "saving";
  const changed = text !== kept;

  // what the person writes is held (in memory) until saved or discarded
  useEffect(() => {
    articles.keepDraft(page.id, changed ? text : undefined, over);
  }, [articles, page.id, text, changed, over]);

  // done: the page shows what was saved (or that it is its notes again), and the field closes
  useEffect(() => {
    if (asked === undefined || doing?.kind !== "done") return;
    articles.keepDraft(page.id, undefined);
    articles.settle(page.id);
    haptic("success");
    announce(asked.what === "remove" ? EDIT.removed : EDIT.saved);
    onClose();
  }, [asked, doing, articles, page.id, onClose]);

  // a refusal or another answer is said once, as it lands
  const said = answer?.says;
  useEffect(() => {
    if (said !== undefined) announce(said, { assertive: true, shownIn: "live-region" });
  }, [said]);

  const save = () => {
    if (saving || problem !== undefined || !changed) return;
    articles.settle(page.id);
    setAsked({ what: "save", text });
    articles.save(page, over, text);
  };
  const remove = () => {
    if (over === undefined) return;
    articles.settle(page.id);
    setAsked({ what: "remove", text });
    setRemovals((n) => n + 1);
    articles.remove(over);
  };
  const discard = () => {
    articles.keepDraft(page.id, undefined);
    articles.settle(page.id);
    onClose();
  };
  const cite = (line: NotedLine) => {
    // the web's field knows where its cursor is even once a press elsewhere took the focus; a phone's says so as it moves
    const field = input.current as unknown as { selectionStart?: unknown; selectionEnd?: unknown } | null;
    const at =
      typeof field?.selectionStart === "number" && typeof field.selectionEnd === "number"
        ? { start: field.selectionStart, end: field.selectionEnd }
        : selection;
    const next = insertCitation(text, at, line.id);
    setText(next.text);
    setPicking(false);
    setPlaced({ start: next.cursor, end: next.cursor });
    setSelection({ start: next.cursor, end: next.cursor });
    setTimeout(() => input.current?.focus(), 30);
  };
  const shown = problem ?? answer;
  const lineN = shown?.line?.n ?? 0;
  const lineText = shown?.line?.text ?? "";
  const goTo = (n: number) => {
    const before =
      text
        .split("\n")
        .slice(0, n - 1)
        .join("\n").length + (n > 1 ? 1 : 0);
    setPlaced({ start: before, end: before });
    input.current?.focus();
  };

  return (
    <View style={styles.editor}>
      <TextInput
        ref={input}
        value={text}
        onChangeText={(value) => {
          setText(value);
          if (asked !== undefined && doing?.kind !== "saving") setAsked(undefined);
        }}
        multiline
        editable={!saving}
        selection={placed}
        onSelectionChange={(e) => {
          setSelection(e.nativeEvent.selection);
          setPlaced(undefined);
        }}
        accessibilityLabel={EDIT.field.label}
        accessibilityHint={EDIT.help}
        autoCorrect={false}
        autoCapitalize="sentences"
        selectionColor={colors.accent.solid}
        style={[
          typeScale.footnote,
          styles.field,
          { fontFamily: MONO, color: colors.text.primary, backgroundColor: colors.bg.surface, boxShadow: elevation.fieldFocus },
        ]}
      />
      <Text variant="footnote" color="tertiary">
        {EDIT.help}
      </Text>

      {shown ? (
        <Animated.View entering={motion.enter} accessibilityLiveRegion="polite" style={[styles.answer, { backgroundColor: colors.status.dangerSubtle }]}>
          <Text variant="subheadline">{shown.says}</Text>
          {shown.line ? (
            <PressableScale
              onPress={() => goTo(shown.line?.n ?? 1)}
              pressScale="pressSmall"
              accessibilityRole="button"
              accessibilityLabel={t`Line ${lineN}: ${lineText}`}
              accessibilityHint={t`Puts the cursor on that line`}
              style={[styles.line, { backgroundColor: colors.bg.surface, borderColor: colors.status.dangerText }]}
            >
              <Text variant="caption" color="secondary">{t`Line ${lineN}`}</Text>
              <Text variant="footnote" style={{ fontFamily: MONO }}>
                {shown.line.text === "" ? " " : shown.line.text}
              </Text>
            </PressableScale>
          ) : null}
          {/* changed meanwhile: the newer words, to read beside the draft (the page under the field is the newer one too) */}
          {doing?.kind === "failed" && doing.why === "changed" && read !== undefined ? (
            <View style={[styles.line, { backgroundColor: colors.bg.surface, borderColor: colors.separator }]}>
              <Text variant="caption" color="secondary">
                {EDIT.newer}
              </Text>
              <Text variant="footnote" selectable style={{ fontFamily: MONO }}>
                {read.article}
              </Text>
            </View>
          ) : null}
        </Animated.View>
      ) : null}

      <View style={styles.actions}>
        <Button label={saving ? EDIT.saving : EDIT.save} block={false} dimmed={saving || problem !== undefined || !changed} onPress={save} />
        <Button label={EDIT.close} block={false} variant="secondary" haptic={null} onPress={onClose} />
        <View style={styles.fill} />
        <Small label={EDIT.cite.label} hint={EDIT.cite.hint} on={picking} toggles onPress={() => setPicking(!picking)} />
      </View>

      {picking ? (
        <Animated.View entering={motion.enter} role="list" style={[styles.picker, { borderColor: colors.separator }]}>
          {notes.length === 0 ? (
            <Text variant="footnote" color="secondary" style={styles.pickerNone}>
              {EDIT.cite.none}
            </Text>
          ) : (
            notes.map((line) => (
              <PressableScale
                key={line.id}
                onPress={() => cite(line)}
                pressScale="pressLarge"
                accessibilityRole="button"
                accessibilityLabel={`${line.text}. ${dayWords(line.at, clockNow())}`}
                accessibilityHint={EDIT.cite.pick}
                style={styles.pick}
              >
                <Text variant="subheadline" numberOfLines={2}>
                  {line.text}
                </Text>
                <Text variant="caption" color="tertiary">
                  {dayWords(line.at, clockNow())}
                </Text>
              </PressableScale>
            ))
          )}
        </Animated.View>
      ) : null}

      {changed ? <Small label={EDIT.discard.label} hint={EDIT.discard.hint} onPress={discard} /> : null}

      {read !== undefined ? (
        <View style={[styles.remove, { borderTopColor: colors.separator }]}>
          <Text variant="footnote" color="secondary">
            {EDIT.remove.body}
          </Text>
          <HoldToForget
            key={removals}
            label={asked?.what === "remove" && saving ? EDIT.remove.going : EDIT.remove.label}
            action={EDIT.remove.action}
            hint={EDIT.remove.hint}
            disabled={saving}
            onConfirm={remove}
          />
        </View>
      ) : null}
    </View>
  );
}

/** The way into the edit: the ways to ask for a change to the page, through Chat. */
export function WrittenWay({ onPress }: { onPress: () => void }) {
  return <Small label={EDIT.edit.label} hint={EDIT.edit.hint} icon onPress={onPress} />;
}

function Small({
  label,
  hint,
  onPress,
  on = false,
  icon = false,
  toggles = false,
}: {
  label: string;
  hint: string;
  onPress: () => void;
  on?: boolean;
  icon?: boolean;
  /** Opens and closes something (the citation picker): a screen reader hears whether it is open, either way. */
  toggles?: boolean;
}) {
  const { colors } = useTheme();
  const ink = on ? colors.accent.text : colors.text.primary;
  return (
    <PressableScale
      onPress={onPress}
      haptic="select"
      pressScale="pressSmall"
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={toggles ? { expanded: on } : undefined}
      containerStyle={styles.smallHit}
      style={[styles.small, { backgroundColor: on ? colors.accent.subtle : colors.bg.sunken }]}
    >
      {icon ? <SymbolView name={{ ios: "pencil", android: "edit", web: "edit" }} size={13} weight="semibold" tintColor={ink} /> : null}
      <Text variant="footnote" style={[styles.bold, { color: ink }]}>
        {label}
      </Text>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  bold: { fontWeight: "600" },
  cite: { fontSize: typeScale.caption.fontSize, fontVariant: ["tabular-nums"] },
  prose: { gap: 12 },
  item: { flexDirection: "row", gap: 8 },
  mark: { minWidth: 14 },
  itemText: { flex: 1, minWidth: 0 },
  // set in from both sides in the quieter colour: a quote reads as one without a bar down its edge (owner: no side markers)
  quote: { paddingHorizontal: 16 },
  code: { padding: 12, borderRadius: radius.tag, borderCurve: "continuous", overflow: "hidden" },
  section: { marginTop: 28, gap: 12 },
  sectionHead: { paddingBottom: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  meta: { gap: 4, marginTop: 8 },
  updated: { marginTop: 12 },
  yours: { flexDirection: "row", alignItems: "center", gap: 6 },
  yoursText: { flexShrink: 1 },
  box: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.card, borderCurve: "continuous", paddingTop: 14, paddingBottom: 6, overflow: "hidden" },
  band: { marginTop: 12, marginBottom: 2, paddingVertical: 7, paddingHorizontal: 14 },
  boxRow: { flexDirection: "row", gap: 12, paddingVertical: 9, marginHorizontal: 14, minHeight: layout.hit },
  boxAvatar: { alignSelf: "center", marginBottom: 10 },
  // a box with no picture leads with a small disc and a link, at the rows' edge
  boxAvatarCompact: { alignSelf: "stretch", marginHorizontal: 16, marginBottom: 2 },
  thin: { gap: 2, paddingHorizontal: 12, paddingVertical: 10, borderRadius: radius.tile, borderCurve: "continuous" },
  thinAsk: { alignSelf: "flex-start", minHeight: TARGET, justifyContent: "center" },
  changeRow: { paddingTop: 0, paddingBottom: 6 },
  changeHit: { alignSelf: "flex-start" },
  boxLabel: { width: "34%", fontWeight: "600", paddingTop: 1 },
  boxValue: { flex: 1, minWidth: 0, gap: 2 },
  boxCite: { fontSize: typeScale.caption2.fontSize, fontVariant: ["tabular-nums"] },
  refGroup: { fontWeight: "600", paddingTop: 12, paddingBottom: 2 },
  bones: { marginTop: 4 },
  editor: { gap: 12 },
  field: { minHeight: 220, padding: 14, borderRadius: radius.row, borderCurve: "continuous", textAlignVertical: "top" },
  answer: { gap: 10, padding: 12, borderRadius: radius.row, borderCurve: "continuous" },
  // a full thin outline, never a bar down its edge (owner: no side markers)
  line: { gap: 2, padding: 10, minHeight: TARGET, borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.tag, borderCurve: "continuous" },
  actions: { flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" },
  fill: { flex: 1 },
  picker: { borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth },
  pickerNone: { paddingVertical: 10 },
  pick: { paddingVertical: 8, minHeight: 44, justifyContent: "center", gap: 2 },
  remove: { marginTop: 8, paddingTop: 16, gap: 12, borderTopWidth: StyleSheet.hairlineWidth },
  // the pill is drawn TARGET tall; the press reaches layout.hit (44) and the margin takes the extra back, so nothing around it moves
  smallHit: { alignSelf: "flex-start", justifyContent: "center", minHeight: layout.hit, marginVertical: -(layout.hit - TARGET) / 2 },
  small: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: TARGET, paddingHorizontal: 12, borderRadius: radius.full, borderCurve: "continuous" },
});
