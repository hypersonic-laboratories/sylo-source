/**
 * A page (/mepedia/[id]): one person, place or plan in your life, laid out the way an
 * encyclopedia lays out an article (the founder's brief: Wikipedia), every line sourced and every
 * source one tap from the thing it came from.
 *
 *   Maya                                    serif title
 *   ● Person · Your daughter                the kind's colour beside its name
 *   Page   Talk                     ⤴       Talk opens Chat with "About Maya: "; ⤴ exports Markdown
 *   **Maya** is your daughter.[1] She turns 12 on November 3 … [2][3]      the lead: links + citations
 *   ┌ Maya ─────────────────────┐           the infobox: the picture from memory when there is one
 *   │ At a glance · In Tasks    │           (none when there isn't), the lines at a glance, open loops
 *   └───────────────────────────┘
 *   ⌄ What I know        5                  every line + its source; tap one: receipt, Correct in chat, Forget
 *   ⌄ Sources            4                  the numbered sources; each opens the thing itself
 *   🕘 Last changed 8:04 AM by Sylo ›        the page's History screen: every change, and the page as it read
 *   Relevance 0.84 ▕██████░░▏                how much current, sure context (relevance.ts)
 *   Related information                     cards: the page's disc (its kind's colour), name, relation
 *   ( Hold to forget Maya )                 a hold (every delete is one), then Undo on the map
 *
 * - A source opens the thing itself (refs.ts): a check or an errand opens its thing in Things; your
 *   words open the conversation; a calendar item or your own edit opens its source page.
 * - Sections start closed, as Wikipedia's do on a phone; a link to a line (`?open=`) opens its section.
 * - Correct in chat hands a line to Chat, over the message box. Forget (a line) happens at once, in place, with Undo in a Toast (6 s,
 *   30 s with VoiceOver). Forgetting the whole page is a hold, then it goes back to Mepedia, where the Toast
 *   offers Undo. Nothing leaves the phone in this
 *   build; forgetting for real on the pod, with a receipt, comes later.
 * - Export is what you see: a sensitive line, its citation and its source go out (and show) only
 *   once you show it (markdown.ts, refs.ts).
 * - No system bar on any platform (as on every tab): the page draws a glass back circle at its top (nav/PageTop) and the header fade over it.
 * - What it draws comes from the pages source (pages/source.ts) by way of pages/view.ts `pageView`:
 *   the lead, the infobox, a line's receipt, Sources, the history row, relevance, Talk, Export and
 *   the sample footnote are each there only where the source has them. A page of notes is its name,
 *   its kind, its notes with when each was noted, and the pages a note names with it.
 * - Where the page's lines are the list's notes (`source.notes`, a build with a backend), each is drawn
 *   and changed as the list does it (noted/PageNotes): its receipt, Correct in chat, Forget with its
 *   put-back, and the list's words for what didn't happen. Forgetting
 *   the page is a hold under a sentence that says, before anything goes, how many notes go and which
 *   other pages lose one with them; the page then shows them going, and once they have gone, goes back
 *   to the map, where the bar offers them back for ten minutes.
 * - A fact shows once. Where the page's article is drawn, a sentence or its citation opens the fact it cites (the choice of two where it
 *   cites two), and "Also noted" lists only the notes no sentence or row cites, the sensitive ones among them.
 *
 * Dev (headless): /mepedia/<id> · ?world=<world> (noted/use-noted `setDevPages`) · ?open=<line> (that line's receipt, its section open) · ?show=1 (sensitive lines shown) · ?sections=all · ?autoplay=forget|page|sections · ?state=imported
 * (two lines brought in from ChatGPT on your page) · ?y=<offset>|end · ?rm=1.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type Href, router, useLocalSearchParams, useNavigation } from "expo-router";
import { SymbolView } from "expo-symbols";
import { type ComponentRef, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import Animated, { LayoutAnimationConfig } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { haptic, layout, radius, setA11yOverride, useReducedMotion, useTheme } from "@/design";
import { useDevScroll } from "@/dev/useDevScroll";
import { openMessage } from "@/features/chat/open-message";
import { openConfirmed } from "@/features/chat/ui/act";
import { ConfirmLink } from "@/features/chat/ui/ConfirmLink";
import { openInChat } from "@/features/things/handoff";
import { useListMotion } from "@/features/things/motion";
import { setDevClock } from "@/features/things/time";
import { useNow } from "@/features/things/useNow";
import { useLanguageUpdates } from "@/i18n/Provider";
import { usePageColumn } from "@/nav/frame";
import { NavVeil } from "@/nav/NavVeil";
import { PageTop, pageTopInset } from "@/nav/PageTop";
import { ScrollEdge } from "@/nav/TabTitle";
import { useScrollEdge, withEdgeSizes } from "@/nav/useScrollEdge";
import { useAgentName } from "@/state/onboarding";
import { Button, HoldToForget, PressableScale, Text } from "@/ui";
import type { ScrollViewInstance } from "@/ui/rn-refs";
import { Skeleton } from "@/ui/Skeleton";
import { Toast, toastOver } from "@/ui/Toast";
import { useFontScale } from "../../ui/useFontScale";
import { PageContactChip } from "../people/PageContactChip";
import { useOwnBirthday } from "../settings/details/use-own-birthday";
import { ARTICLE_TITLE, TITLE_MAX } from "./article";
import { ConnectionsSection } from "./ConnectionChips";
import { correctFactDraft } from "./correct-in-chat";
import { EditSheet } from "./EditSheet";
import { FactRow } from "./FactRow";
import { HistorySheet } from "./HistorySheet";
import { pageHistory } from "./history";
import { Infobox } from "./Infobox";
import { Lead } from "./Lead";
import { PageBones } from "./MepediaBones";
import { fileName, pageMarkdown } from "./markdown";
import { NoteLine } from "./NoteLine";
import { NotesOver } from "./noted/NotesOver";
import { type FactFocus, PageNotes, usePageForget, usePreferenceIds } from "./noted/PageNotes";
import { useStarterIds } from "./noted/starter";
import { setDevPages, useMepediaSource, useNotedState } from "./noted/use-noted";
import { boxOf, ownedView, youWord } from "./own-names";
import { showsBar } from "./pages/bar";
import { alsoNoted, citedNotes } from "./pages/cited";
import { valueDraft } from "./pages/edit-chat";
import type { PagesSource } from "./pages/source";
import { usePages, usePageThings, useWritten } from "./pages/use-pages";
import { HISTORY_SHEET, linesStartOpen, notesUnread, pageShows, pageView, refHref } from "./pages/view";
import { citedSourceIds, contextOf, standingWords, type WrittenBoxRow, type WrittenRef, writtenView } from "./pages/written-view";
import { kindColor } from "./palette";
import { RelevanceMeter } from "./RelevanceMeter";
import { PHOTO_LINE, sourceHref } from "./refs";
import { Section } from "./Section";
import { shareMarkdown } from "./share";
import { useGoToSource } from "./sources/go";
import { PageImportance } from "./sources/PageImportance";
import { useSourceQuotes } from "./sources/use-source-quotes";
import { sourceScreen, useMessageSource, useSourceFinder, useSourcesState, useThreadTitle, useWatchSources } from "./sources/use-sources";
import { YOU } from "./types";
import { useOwnNames } from "./use-own-names";
import {
  FACTS_SHOWN,
  THIN_OVER,
  WrittenBones,
  WrittenBox,
  WrittenMeta,
  WrittenProse,
  WrittenRefs,
  WrittenSection,
  WrittenThin,
  WrittenUpdated,
  WrittenWay,
} from "./WrittenParts";
import { ALSO_NOTED, factsNote, PREFERENCES, sourcesNote } from "./words";

/** The page's sections: its lines, the person's preferences among them (their own page), and where they came from. */
type SectionId = "facts" | "likes" | "refs";
type ViewRef = ComponentRef<typeof View>;

export function PageScreen() {
  // dev, in the sample-data build only: `?world=<world>` opens the page on pages worked out from made-up notes, as the tab's own `?world=` does
  const { world } = useLocalSearchParams<{ world?: string }>();
  useLayoutEffect(() => setDevPages(world), [world]);
  // the tab's layout leads every page route back to the list where the source has no pages
  const source = useMepediaSource().pages;
  return source === undefined ? null : <Page source={source} />;
}

function Page({ source }: { source: PagesSource }) {
  useLanguageUpdates();
  const { colors, scheme } = useTheme();
  const pageColumn = usePageColumn();
  const insets = useSafeAreaInsets();
  const fontScale = useFontScale();
  const name = useAgentName();
  const names = useOwnNames();
  const own = { birthday: useOwnBirthday() };
  const reduced = useReducedMotion();
  const motion = useListMotion();
  const params = useLocalSearchParams<{
    id: string;
    open?: string;
    show?: string;
    sections?: string;
    autoplay?: string;
    y?: string;
    rm?: string;
    at?: string;
    state?: string;
  }>();
  useState(() => setDevClock(params.at));
  const now = useNow();
  const { pages, undoable, partial, loading } = usePages(source);
  // the notes the pages are drawn from, where they couldn't all be read: a page not found among them may still be there
  const noted = useNotedState(useMepediaSource().noted);
  // the starter notes say nothing the page's box doesn't: they are never listed under "Also noted"
  const starters = useStarterIds(noted.lines, useSourcesState(useMepediaSource().sources).sources);
  const unread = notesUnread(noted.status, noted.lines.length, partial);
  const found = pages.find((p) => p.id === params.id);
  // a page whose notes are forgotten from here stays drawn while the screen slides away, never "isn't here anymore" for a beat (ItemScreen's `last`)
  const last = useRef(found);
  const forgotten = useRef(false);
  if (found) last.current = found;
  const page = found ?? (forgotten.current ? last.current : undefined);
  // the page's written article, where the source's pages have them: read while the page is shown, and kept current
  const written = useWritten(source, page?.id);
  // the sources the article's citations stand for are named from the sources list (read where it doesn't hold one yet)
  useWatchSources(useMepediaSource().sources);
  const messageSource = useMessageSource(useMepediaSource().sources);
  const threadTitle = useThreadTitle();
  const citedIds = citedSourceIds(
    page?.article,
    contextOf(noted.lines, !noted.more, undefined).note,
    page?.lines.map((line) => line.id),
  );
  const findSource = useSourceFinder(useMepediaSource().sources, citedIds);
  const quotes = useSourceQuotes(citedIds.flatMap((id) => findSource(id) ?? []));
  // the facts a sentence, a citation or a link to a line asks to open
  const [factFocus, setFactFocus] = useState<FactFocus | undefined>(() => (params.open ? { ids: [params.open] } : undefined));
  const [lit, setLit] = useState<number | null>(null);
  // a web page a reference names, waiting on the person's Open: nothing leaves the app on a tap alone
  const [leaving, setLeaving] = useState<string | null>(null);
  const refsY = useRef(0);
  const things = usePageThings(source);
  const [open, setOpen] = useState<string | null>(params.open ?? null);
  const [sheet, setSheet] = useState(false);
  const [history, setHistory] = useState(false);
  // dev `?show=1`: the sensitive lines already shown
  const [shown, setShown] = useState<Set<string>>(() => {
    if (!__DEV__ || params.show !== "1" || !source.has.sensitive) return new Set();
    const lines = source.getState().pages.find((p) => p.id === params.id)?.lines ?? [];
    return new Set(lines.filter((f) => f.sensitive).map((f) => f.id));
  });
  // sections start closed (Wikipedia on a phone); a link to a line opens "What I know"
  // a page whose source has nothing but its lines opens with them: there is no other section to keep closed
  const [sections, setSections] = useState<Set<SectionId>>(() => {
    if (__DEV__ && params.sections === "all") return new Set<SectionId>(["facts", "likes", "refs"]);
    const asked = !!(params.open || params.autoplay === "forget");
    return new Set<SectionId>(linesStartOpen(source.has, asked) ? ["facts"] : []);
  });
  const [note, setNote] = useState<string | null>(null);
  const scrollRef = useRef<ScrollViewInstance>(null);
  const edge = useScrollEdge();
  const columnRef = useRef<ViewRef>(null);
  const openRow = useRef<ViewRef>(null);
  const landed = useRef(false);
  const sectionsY = useRef(0);
  const columnY = useRef(0);
  const devScroll = useDevScroll(params.y, scrollRef);
  const navigation = useNavigation();
  // Back walks the pages you came through; a page that arrived alone (web's first load of
  // /mepedia/<id>) puts the map in its place instead of falling through to the tabs' history
  const back = () => (navigation.getState()?.index ? navigation.goBack() : router.replace("/mepedia"));

  const does = source.does;
  const notes = source.notes;
  const ids = useMemo(() => page?.lines.map((line) => line.id) ?? [], [page]);
  const forgetting = usePageForget(notes, ids);
  // the person's own page draws the facts that are preferences as a section of their own, in the same rows
  const preferences = usePreferenceIds(page?.id === YOU ? notes : undefined, ids, names.person);
  // with the other hooks, above the returns for a page still on its way or gone: a hook after them runs for some renders and not others
  const goToSource = useGoToSource();
  // the page's notes asked to go: once the page is gone with them, back to the map, where the bar offers them back
  const [asked, setAsked] = useState(false);
  useEffect(() => {
    if (asked && found === undefined) back();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked, found]);
  useEffect(() => {
    if (!__DEV__) return;
    if (params.rm === "1") setA11yOverride({ reduceMotion: true });
    // `?state=imported`: your page with two lines brought in from ChatGPT
    if (params.state === "imported") source.devLoad?.("imported");
    const id = params.id;
    const target = AUTOPLAY_LINE[id] ?? page?.lines.find((f) => !f.sensitive)?.id;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const at = (ms: number, run: () => void) => timers.push(setTimeout(run, ms));
    const undo = () => {
      haptic("commit");
      does?.undo();
    };
    if (!does) return () => timers.forEach(clearTimeout);
    // why these beats: the page settles, the receipt opens, the change lands, the Toast reads, Undo puts it back
    if (params.autoplay === "forget" && target) {
      at(1500, () => setOpen(target));
      at(3500, () => forgetLine(does, id, target));
      at(7000, undo);
    }
    if (params.autoplay === "page")
      at(2500, () => {
        haptic("heavy");
        forgotten.current = true;
        forgetPage(does, id, back);
      });
    // `?autoplay=sections`: the accordion, filmed: open What I know, then Sources, then fold What I know
    if (params.autoplay === "sections") {
      at(1500, () => setSections(new Set<SectionId>(["facts"])));
      at(3500, () => setSections(new Set<SectionId>(["facts", "likes", "refs"])));
      at(5500, () => setSections(new Set<SectionId>(["refs"])));
    }
    return () => timers.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const backButton = <PageTop label={t`Back`} onBack={back} hang style={styles.back} />;

  // opened before the notes are read (a subject pressed in Chat): the page's bones, never "isn't here" for a page still on its way
  if (pageShows(page, loading, unread) === "waits") {
    return (
      // the loaded page's own top and column: its back button stays where it is when the page arrives
      <View style={[styles.fill, styles.waits, { backgroundColor: colors.bg.canvas, paddingTop: pageTopInset(insets) }]}>
        <View style={[styles.column, pageColumn]}>
          {backButton}
          <Skeleton loading label={t`Opening the page`} bones={<PageBones />} />
        </View>
      </View>
    );
  }
  if (!page) {
    return (
      <View style={[styles.fill, styles.missing, { backgroundColor: colors.bg.canvas, paddingTop: insets.top + 96 }]}>
        <Text variant="title.3" align="center">
          {unread ? t`This page couldn’t be read just now.` : t`This page isn’t here anymore.`}
        </Text>
        <Button label={t`Back to Mepedia`} block={false} onPress={() => router.replace("/mepedia")} style={styles.missingButton} />
      </View>
    );
  }

  const view = pageView(page, pages, source, things, shown, now, name, partial);
  const { you, title, numberOf } = view;
  const writtenAs = writtenView(
    page,
    pages,
    source,
    contextOf(noted.lines, !noted.more, written.articles?.messageAt.bind(written.articles), findSource, {
      messageSource,
      threadTitle,
      quotes,
      pageNoteIds: ids,
    }),
    now,
    name,
    names.person,
  );
  const article = ownedView(writtenAs, page, names);
  const reading = standingWords(written.standing, name);
  const pageNotes = noted.lines.filter((line) => ids.includes(line.id));
  const entries = pageHistory({
    notes: pageNotes,
    ...(written.standing.kind === "read" ? { article: written.standing.read } : {}),
    names: { person: names.person === "" ? youWord() : names.person, sylo: name },
  });
  // a fact shows once: the notes no sentence or row cites are listed under the prose; the rest open from their sentence
  const also = alsoNoted(pageNotes, citedNotes(page.article, article !== undefined, source.has.citations)).filter((id) => !starters.has(id));
  const factsTitle = article ? ALSO_NOTED.title : view.linesTitle;
  // the preferences have their section until a written article's sections say the facts, and never repeat a cited one: the facts section holds the rest
  const liked = new Set(article !== undefined && article.sections.length > 0 ? [] : preferences);
  const likes = (article ? also : ids).filter((id) => liked.has(id));
  const plain = (list: readonly string[]) => (liked.size === 0 ? list : list.filter((id) => !liked.has(id)));
  // an article that is a line or two over a page of facts says so, and offers to write it
  const thin = article !== undefined && article.sections.length === 0 && written.articles !== undefined && also.length > THIN_OVER;
  const boxFor = (written_: typeof writtenAs) => boxOf(page, written_, names, now, title, { ...own, related: view.connections });

  // a line leaving, a receipt or a section opening: everything below settles into place together
  const reflow = motion.settle;
  const openPage = (id: string) => router.push(`/mepedia/${id}` as Href);
  const openThing = (id: string) => router.navigate(`/things/${id}` as Href);
  const openSource = (line: string) => {
    const s = line === PHOTO_LINE ? page.photo?.source : page.lines.find((x) => x.id === line)?.source;
    const href = s && sourceHref(s);
    if (href) router.push(href);
  };
  const openRef = (n: number) => {
    const ref = view.sources?.refs.find((r) => r.n === n);
    const href = ref && refHref(ref.ref);
    if (href) router.push(href);
  };
  /** A citation of the article followed: its reference opens, scrolled to, and lights for a moment. */
  const citeTo = (n: number) => {
    setSections((was) => new Set(was).add("refs"));
    setLit(n);
    setTimeout(() => setLit(null), 1600);
    requestAnimationFrame(() => scrollRef.current?.scrollTo({ y: Math.max(0, columnY.current + sectionsY.current + refsY.current - 24), animated: !reduced }));
  };
  /** A source opened: where it is (Chat on its message, its page, or its own screen); a web page asks first; a deleted one says so and goes nowhere. */
  const openWritten = (ref: WrittenRef) => {
    if (ref.web) {
      setLeaving(ref.web.url);
      return;
    }
    if (ref.message !== undefined) {
      openMessage({ seq: ref.message });
      return;
    }
    if (ref.source === undefined) return;
    const listed = findSource(ref.source);
    if (listed === undefined) router.push(sourceScreen(ref.source));
    else goToSource(listed);
  };
  const openFacts = (ids: string[]) => setFactFocus({ ids, ...(article?.marks ? { marks: article.marks } : {}) });
  const toggle = (id: SectionId) => {
    const next = new Set(sections);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSections(next);
  };
  /**
   * A link to a line (Recently learned, a source's kept rows, Chat's View) promises "the page at this
   * line": once the line has laid out, the page scrolls (at once, while it's still pushing in) so the
   * line and its receipt sit where the page's top was, under the bar. Not under a dev `?y=`.
   */
  const landAt = () => {
    if (landed.current || params.y) return;
    landed.current = true;
    // refs, not the layout event's target: on the web that target is no view to measure (it threw)
    requestAnimationFrame(() =>
      columnRef.current?.measureInWindow((_cx, columnTop) =>
        openRow.current?.measureInWindow((_rx, rowTop) => {
          // at rest the column's top is where the line should land; its offset is content − window
          const y = columnY.current + rowTop - 2 * columnTop;
          if (rowTop > columnTop) scrollRef.current?.scrollTo({ y, animated: false });
        }),
      ),
    );
  };
  // the page's history is its own screen (every change, and the page as it read at any of them)
  const showHistory = () => view.history && router.push(view.history.href as Href);

  const exportPage = async () => {
    const savedAs = fileName(page);
    const how = await shareMarkdown(pageMarkdown(page, pages, now, shown), savedAs);
    if (how === "downloaded") setNote(t`Saved ${savedAs}`);
  };

  // the page's history and its export: in the segment bar, or on the kind's line where the page has no second segment
  const pageTools = (
    <>
      {entries.length ? (
        <PressableScale
          onPress={() => setHistory(true)}
          haptic="select"
          pressScale="pressSmall"
          accessibilityLabel={HISTORY_SHEET.word}
          accessibilityHint={HISTORY_SHEET.about}
          hitSlop={8}
          containerStyle={styles.toolHit}
          style={styles.tool}
        >
          <SymbolView
            name={{ ios: "clock.arrow.circlepath", android: "history", web: "history" }}
            size={18}
            weight="regular"
            tintColor={colors.text.secondary}
          />
        </PressableScale>
      ) : null}
      {view.exports ? (
        <PressableScale
          onPress={exportPage}
          haptic="select"
          pressScale="pressSmall"
          accessibilityLabel={view.exports.label}
          accessibilityHint={view.exports.hint}
          hitSlop={8}
          containerStyle={styles.toolHit}
          style={styles.tool}
        >
          <SymbolView name={{ ios: "square.and.arrow.up", android: "share", web: "ios_share" }} size={18} weight="regular" tintColor={colors.text.secondary} />
        </PressableScale>
      ) : null}
    </>
  );

  const scroll = (
    <KeyboardAwareScrollView
      ref={scrollRef as never}
      // the keyboard-aware scroller composes this worklet handler with its own
      onScroll={edge.worklet as never}
      {...withEdgeSizes(edge, devScroll)}
      bottomOffset={insets.bottom + 24}
      keyboardShouldPersistTaps="handled"
      style={styles.fill}
      contentContainerStyle={[styles.content, { paddingTop: pageTopInset(insets), paddingBottom: insets.bottom + 24 }]}
    >
      {/* a page that opens at a line (or with its sections open) arrives still: nothing present at mount animates */}
      <LayoutAnimationConfig skipEntering>
        <View ref={columnRef} style={[styles.column, pageColumn]} onLayout={(e) => (columnY.current = e.nativeEvent.layout.y)}>
          {backButton}
          <Text
            accessibilityRole="header"
            lineBreakStrategyIOS="push-out"
            maxFontSizeMultiplier={TITLE_MAX.article}
            style={[ARTICLE_TITLE, { color: colors.text.primary }]}
          >
            {title}
          </Text>
          <View style={styles.kindRow}>
            <View style={styles.kindFit}>
              <View style={styles.kind} accessible accessibilityLabel={view.kindLabel}>
                {/* on the first line's middle, so it stays beside "Person" when the line wraps at large sizes */}
                <View
                  style={[
                    styles.dot,
                    { marginTop: (KIND_LINE * fontScale - DOT) / 2, backgroundColor: you ? colors.bubble.meBg : kindColor(page.kind, scheme) },
                  ]}
                />
                <Text variant="subheadline" color="secondary" style={styles.kindText}>
                  {view.kindLine}
                </Text>
              </View>
            </View>
            {showsBar({ talk: view.talk !== undefined }) ? null : pageTools}
          </View>
          {/* a person page the person linked to one of their contacts: the chip, with Unlink (features/people; only with people) */}
          {you || page.own !== undefined ? null : <PageContactChip page={page} />}

          {/* Wikipedia's Article · Talk, ours: the page you're on, and Talk, which takes it to Chat; only where there's more than the page (pages/bar) */}
          {showsBar({ talk: view.talk !== undefined }) ? (
            <View style={[styles.tabs, { borderColor: colors.separator }]}>
              <View style={[styles.tab, { borderBottomColor: colors.text.primary }]} accessible accessibilityRole="header" accessibilityLabel={t`Page`}>
                <Text variant="subheadline.strong">
                  <Trans>Page</Trans>
                </Text>
              </View>
              {view.talk ? (
                <PressableScale
                  onPress={() => openInChat(view.talk!.draft)}
                  haptic="select"
                  pressScale="pressSmall"
                  accessibilityLabel={view.talk.label}
                  accessibilityHint={view.talk.hint}
                  style={styles.tabPlain}
                >
                  <Text variant="subheadline" style={{ color: colors.text.link }}>
                    {view.talk.word}
                  </Text>
                </PressableScale>
              ) : null}
              <View style={styles.tabsFill} />
              {pageTools}
            </View>
          ) : null}

          {view.lead ? (
            <View style={styles.lead}>
              <Lead page={page} pages={pages} numberOf={numberOf} onPage={openPage} onThing={openThing} onCite={openRef} />
            </View>
          ) : null}

          {/* the page's written article (pages/written-view.ts): its edit, or the article, or its bones while read, or why it can't be */}
          {written.articles ? (
            <Animated.View layout={reflow} style={styles.lead}>
              {article ? (
                <View style={styles.written}>
                  <WrittenMeta view={article} />
                  <WrittenWay onPress={() => setSheet(true)} />
                  {article.lead.length ? <WrittenProse blocks={article.lead} onPage={openPage} onCite={citeTo} onFacts={openFacts} /> : null}
                  {thin ? <WrittenThin count={also.length} name={name} title={title} /> : null}
                  <WrittenBox
                    page={page}
                    box={boxFor(writtenAs)}
                    onPage={openPage}
                    onCite={citeTo}
                    onFacts={openFacts}
                    {...(written.articles ? { onChange: (row: WrittenBoxRow) => openInChat(valueDraft(page, row)) } : {})}
                  />
                  {article.sections.map((section, i) => (
                    <WrittenSection key={`${section.title}-${i}`} title={section.title}>
                      <WrittenProse blocks={section.blocks} onPage={openPage} onCite={citeTo} onFacts={openFacts} />
                    </WrittenSection>
                  ))}
                </View>
              ) : (
                <View style={styles.written}>
                  {/* before an article exists (a page is made of notes at once; its article comes a few minutes later) the box still shows: its name, its picture, what is known */}
                  <WrittenBox
                    page={page}
                    box={boxFor(undefined)}
                    onPage={openPage}
                    onCite={citeTo}
                    onChange={(row: WrittenBoxRow) => openInChat(valueDraft(page, row))}
                  />
                  {reading.bones ? (
                    <WrittenBones label={reading.bones} />
                  ) : reading.says ? (
                    <Text variant="footnote" color="secondary">
                      {reading.says}
                    </Text>
                  ) : null}
                </View>
              )}
            </Animated.View>
          ) : null}

          {/* the box and everything under it settle with a change above them (a forgotten line leaves
            the box and the lead’s citations too): filmed, what you were reading jumped 39 pt in a frame */}
          {view.infobox ? (
            <Animated.View layout={reflow} style={styles.infobox}>
              <Infobox
                page={page}
                visible={view.visible}
                numberOf={numberOf}
                loops={view.infobox.loops}
                now={now}
                onPage={openPage}
                onThing={openThing}
                onCite={openRef}
              />
            </Animated.View>
          ) : null}

          <PageImportance page={page} articles={written.articles} name={name} />

          {/* the sheets a sentence, a citation or a link to a line opens */}
          {notes && view.rows.length ? (
            <PageNotes source={notes} ids={ids} name={name} now={now} listed={[]} {...(factFocus ? { focus: factFocus } : {})} />
          ) : null}

          {/* who and what the page is connected to comes before its facts: the people in a life are not under hundreds of lines */}
          <Animated.View layout={reflow}>
            <ConnectionsSection groups={view.connections} onOpen={openPage} grow={page.id} />
          </Animated.View>

          <Animated.View layout={reflow} style={styles.sections} onLayout={(e) => (sectionsY.current = e.nativeEvent.layout.y)}>
            {notes && likes.length > 0 ? (
              <Section title={PREFERENCES.title} count={likes.length} note={PREFERENCES.note} open={sections.has("likes")} onToggle={() => toggle("likes")}>
                <PageNotes source={notes} ids={ids} name={name} now={now} listed={likes} compact limit={FACTS_SHOWN} />
              </Section>
            ) : null}
            <Section
              title={factsTitle}
              count={article && notes ? plain(also).length : page.lines.length - likes.length}
              note={article && notes ? ALSO_NOTED.note : factsNote()}
              open={sections.has("facts")}
              onToggle={() => toggle("facts")}
              empty={article !== undefined && notes !== undefined && plain(also).length === 0}
            >
              {notes && view.rows.length ? (
                <PageNotes
                  source={notes}
                  ids={ids}
                  name={name}
                  now={now}
                  listed={article ? plain(also) : likes.length ? plain(ids) : undefined}
                  compact
                  limit={FACTS_SHOWN}
                />
              ) : view.rows.length ? (
                view.rows.map(({ line: f, source: from, sensitive, cite }, i) => (
                  <Animated.View
                    key={f.id}
                    layout={reflow}
                    entering={motion.enter}
                    exiting={motion.exit}
                    ref={f.id === params.open ? openRow : undefined}
                    onLayout={f.id === params.open ? landAt : undefined}
                  >
                    {i > 0 ? <View style={[styles.separator, { backgroundColor: colors.separator }]} /> : null}
                    {from && does ? (
                      <FactRow
                        fact={f}
                        source={from}
                        sensitive={sensitive}
                        now={now}
                        open={open === f.id}
                        onToggle={() => setOpen(open === f.id ? null : f.id)}
                        onForget={() => forgetLine(does, page.id, f.id)}
                        onCorrectInChat={() => openInChat(correctFactDraft(), { kind: "fact", label: f.text })}
                        shown={shown.has(f.id)}
                        onShow={() => setShown(new Set(shown).add(f.id))}
                        onThing={openThing}
                        cite={cite}
                        onSource={() => openSource(f.id)}
                      />
                    ) : (
                      <NoteLine line={f} now={now} />
                    )}
                  </Animated.View>
                ))
              ) : (
                <Text variant="body" color="secondary" style={styles.sectionNote}>
                  {view.none}
                </Text>
              )}
              {view.hiddenNote ? (
                <Animated.View layout={reflow}>
                  <Text variant="footnote" color="tertiary" style={styles.sectionNote}>
                    {view.hiddenNote}
                  </Text>
                </Animated.View>
              ) : null}
            </Section>

            {/* what follows a section that changes height moves with its lines (the same `settle` beat),
              instead of snapping up over lines still sliding (filmed: a section ran over a forgotten
              line’s neighbours) */}
            {/* the written article's references: a note opens on its page; a message says which conversation it was */}
            {article?.refs ? (
              <Animated.View layout={reflow} onLayout={(e) => (refsY.current = e.nativeEvent.layout.y)}>
                <Section
                  title={article.refs.title}
                  count={article.refs.rows.length}
                  note={sections.has("refs") ? (article.refs.leftOut === undefined ? sourcesNote() : `${sourcesNote()} ${article.refs.leftOut}`) : undefined}
                  open={sections.has("refs")}
                  onToggle={() => toggle("refs")}
                >
                  <WrittenRefs groups={article.refs.groups} lit={lit} onOpen={openWritten} />
                </Section>
              </Animated.View>
            ) : null}

            {view.sources ? (
              <Animated.View layout={reflow}>
                <Section
                  title={view.sources.title}
                  count={view.sources.refs.length}
                  note={sections.has("refs") ? sourcesNote() : undefined}
                  open={sections.has("refs")}
                  onToggle={() => toggle("refs")}
                >
                  {view.sources.refs.map((r) => (
                    <PressableScale
                      key={r.n}
                      onPress={() => {
                        const href = refHref(r.ref);
                        if (href) router.push(href);
                      }}
                      pressScale="pressLarge"
                      accessibilityRole="link"
                      accessibilityLabel={r.label}
                      accessibilityHint={r.hint}
                      style={styles.ref}
                    >
                      <Text variant="footnote" style={[styles.refN, styles.tabular, { color: colors.text.link }]}>
                        {`${r.n}.`}
                      </Text>
                      <Text variant="subheadline" style={styles.refText}>
                        {r.words}
                      </Text>
                      <SymbolView
                        name={{ ios: "chevron.right", android: "chevron_right", web: "chevron_right" }}
                        size={11}
                        weight="semibold"
                        tintColor={colors.text.tertiary}
                        style={styles.refChevron}
                      />
                    </PressableScale>
                  ))}
                </Section>
              </Animated.View>
            ) : null}
          </Animated.View>

          {/* the written article closes on when it last changed, the way an encyclopedia page does */}
          {article ? (
            <Animated.View layout={reflow}>
              <WrittenUpdated view={article} />
            </Animated.View>
          ) : null}

          <Animated.View layout={reflow}>
            {view.history?.latest ? (
              <PressableScale
                onPress={showHistory}
                pressScale="pressLarge"
                accessibilityLabel={view.history.latest.label}
                accessibilityHint={view.history.hint}
                style={[styles.edited, { backgroundColor: colors.bg.sunken }]}
              >
                <SymbolView
                  name={{ ios: "clock.arrow.circlepath", android: "history", web: "history" }}
                  size={17}
                  weight="regular"
                  tintColor={colors.text.secondary}
                />
                <Text variant="subheadline" color="secondary" style={styles.editedText}>
                  <Text variant="subheadline.strong" color="secondary">
                    {view.history.latest.strong}
                  </Text>
                  {view.history.latest.rest}
                </Text>
                <SymbolView
                  name={{ ios: "chevron.right", android: "chevron_right", web: "chevron_right" }}
                  size={11}
                  weight="semibold"
                  tintColor={colors.text.tertiary}
                />
              </PressableScale>
            ) : null}

            {/* how much current, sure context there is (relevance.ts): the figure, its bar, what it's made of */}
            {view.relevance ? (
              <View style={[styles.relevance, { backgroundColor: colors.bg.sunken }]}>
                <RelevanceMeter track={colors.bg.canvas} value={view.relevance.value} about={view.relevance.about} />
              </View>
            ) : null}

            {view.edits?.forgetPage || view.forgetNotes || view.footnote ? <View style={[styles.rule, { backgroundColor: colors.separator }]} /> : null}
            {/* a page of notes: the sentence says how many go, and which other pages lose one, before the hold */}
            {view.forgetNotes && notes ? (
              <View style={styles.forget}>
                <Text variant="footnote" color="secondary" style={styles.forgetBody}>
                  {view.forgetNotes.body}
                </Text>
                <HoldToForget
                  // a hold is for the notes shown: any of them changing, coming or going starts it again
                  key={forgetting.turn}
                  // any of its notes on its way (one forgotten from its row, or all of them): "Forgetting…", never the page's name alone
                  label={forgetting.going ? t`Forgetting…` : view.forgetNotes.label}
                  action={view.forgetNotes.action}
                  hint={view.forgetNotes.hint}
                  disabled={forgetting.going || forgetting.count === 0}
                  onConfirm={() => {
                    forgotten.current = true;
                    setAsked(true);
                    forgetting.forget();
                  }}
                />
              </View>
            ) : null}
            {/* forgetting a whole page is a hold (as every delete is), and the map offers Undo */}
            {view.edits?.forgetPage && does ? (
              <View style={styles.forget}>
                <HoldToForget
                  label={view.edits.forgetPage.label}
                  action={view.edits.forgetPage.action}
                  hint={view.edits.forgetPage.hint}
                  onConfirm={() => {
                    forgotten.current = true;
                    forgetPage(does, page.id, back);
                  }}
                />
              </View>
            ) : null}
            {view.footnote ? (
              <Text variant="footnote" color="tertiary">
                {view.footnote}
              </Text>
            ) : null}
          </Animated.View>
        </View>
      </LayoutAnimationConfig>
    </KeyboardAwareScrollView>
  );

  const toast = notes ? (
    <NotesOver source={notes} bottom={insets.bottom + 12} toastBottom={toastOver(insets.bottom)} />
  ) : (
    <Toast
      message={undoable?.pageId === page.id ? undoable.message : note}
      action={
        undoable?.pageId === page.id
          ? {
              label: t`Undo`,
              onPress: () => {
                haptic("commit");
                does?.undo();
              },
            }
          : undefined
      }
      onDone={() => {
        does?.dismissUndo();
        setNote(null);
      }}
      bottom={toastOver(insets.bottom)}
    />
  );

  // Edit on a written article: change, add, picture or fix the words, all through Chat
  const editSheet = (
    <>
      {sheet ? <EditSheet page={page} onClose={() => setSheet(false)} /> : null}
      {history ? <HistorySheet entries={entries} now={now} onClose={() => setHistory(false)} /> : null}
    </>
  );
  const leave = leaving ? <ConfirmLink url={leaving} onOpen={() => openConfirmed(leaving)} onClose={() => setLeaving(null)} /> : null;
  return (
    <View style={[styles.fill, { backgroundColor: colors.bg.canvas }]}>
      {scroll}
      <NavVeil bottom={insets.bottom} />
      <ScrollEdge progress={edge.progress} />
      {toast}
      {editSheet}
      {leave}
    </View>
  );
}

/** Forget a line: at once, with Undo; `commit` on the causal frame. */
function forgetLine(does: NonNullable<PagesSource["does"]>, pageId: string, factId: string) {
  haptic("commit");
  does.forget(pageId, factId);
}

/** Forget a page: it goes, and you go back to the map, where the Toast offers Undo (the hold gave the `heavy`). */
function forgetPage(does: NonNullable<PagesSource["does"]>, pageId: string, back: () => void) {
  does.forgetPage(pageId);
  back();
}

/** The kind's dot, and the line it sits on (subheadline's 20 pt line, which grows with the text). */
const DOT = 8;
const KIND_LINE = 20;

/** Dev autoplay: the line to forget per page (else the first unhidden line). */
const AUTOPLAY_LINE: Record<string, string> = { maya: "cello", sam: "running", you: "airport" };

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { paddingHorizontal: layout.gutter.compact, paddingTop: 8, paddingBottom: 32 },
  column: { width: "100%", alignSelf: "center" },
  back: { marginBottom: 16 },
  kind: { flexDirection: "row", alignItems: "flex-start", gap: 8, marginTop: 6 },
  // with the bar gone the tools sit at the end of the kind's line, 44 pt each way, without a row of their own
  kindRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  kindFit: { flexShrink: 1 },
  dot: { width: DOT, height: DOT, borderRadius: DOT / 2 },
  kindText: { flexShrink: 1 },
  tabs: { flexDirection: "row", alignItems: "stretch", gap: 20, marginTop: 16, borderBottomWidth: StyleSheet.hairlineWidth },
  // at least layout.hit wide, so a one-word tab is a target as wide as it is tall (its word stays centred over the underline)
  tab: { paddingVertical: 10, minWidth: layout.hit, alignItems: "center", borderBottomWidth: 2, marginBottom: -StyleSheet.hairlineWidth },
  // pressed like every control; the web's focus ring takes the face's small corner, 4 pt clear of the word
  tabPlain: {
    minHeight: layout.hit,
    // the 4 pt side margins are taken back from the hit box, so the face asks for 8 pt more than the 44 it must reach
    minWidth: layout.hit + 8,
    justifyContent: "center",
    paddingHorizontal: 4,
    marginHorizontal: -4,
    borderRadius: radius.tag,
    borderCurve: "continuous",
  },
  tabsFill: { flex: 1 },
  // the row stretches the hit area; its face centres on the labels' line (above the 2 pt underline)
  toolHit: { justifyContent: "center", paddingBottom: 2, minHeight: layout.hit },
  tool: { minWidth: layout.hit, minHeight: layout.hit, alignItems: "flex-end", justifyContent: "center" },
  lead: { marginTop: 16 },
  written: { gap: 16 },
  infobox: { marginTop: 20 },
  sections: { marginTop: 20 },
  separator: { height: StyleSheet.hairlineWidth },
  sectionNote: { marginTop: 10 },
  ref: { flexDirection: "row", alignItems: "flex-start", gap: 10, paddingVertical: 9 },
  refN: { width: 22, paddingTop: 1 },
  refText: { flex: 1, minWidth: 0 },
  refChevron: { width: 11, height: 11, marginTop: 5 },
  edited: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginTop: 28,
    paddingVertical: 14,
    paddingHorizontal: 14,
    borderRadius: radius.row,
    borderCurve: "continuous",
  },
  editedText: { flex: 1, minWidth: 0 },
  rule: { height: StyleSheet.hairlineWidth, marginTop: 36, marginBottom: 12 },
  forget: { marginTop: 4, marginBottom: 16 },
  forgetBody: { marginBottom: 12 },
  relevance: { marginTop: 12, padding: 14, borderRadius: radius.row, borderCurve: "continuous" },
  missing: { alignItems: "center", paddingHorizontal: layout.gutter.compact },
  waits: { paddingHorizontal: layout.gutter.compact },
  missingButton: { marginTop: 20 },
  tabular: { fontVariant: ["tabular-nums"] },
});
