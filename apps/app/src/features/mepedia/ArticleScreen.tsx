/**
 * A page as a full article, on the wide web (pages mode; "Read article" from the panel, any link
 * between pages): the founder's reference, on our own sample world. The phone keeps PageScreen.
 *
 *   ◉ Mepedia                              ⤴ Share  🕘 History  ✎ Edit  🗑 Forget   ✕
 *     The Encyclopedia of You
 *   ───────────────────────────────────────────────────────────────────────────────
 *   ‹ Maya                                                ┌─ (kind colour) ─────────┐
 *   Passport Canada                                       │   (picture / its disc)  │
 *   ● Organization   Updated 1 day ago · 1 source         │       ORGANIZATION      │
 *   ─────────────────────────────────────────             │ ▒ OVERVIEW ▒▒▒▒▒▒▒▒▒▒▒▒ │
 *   **Passport Canada** has Maya’s passport renewal…[1]    │ Renewal   Maya’s, …[1]  │
 *   Everyday context ─────────────────────────────        └─────────────────────────┘
 *   Current notes ────────────────────────────────         ABOUT THIS PAGE
 *   Connections   PEOPLE (● Maya)                           Identifier  org/passportca
 *   References    1. ↑ canada.ca · Oct 4, 2026 · Checked her renewal · Open
 *
 * - Every link carries context: a page's name opens its article (with `from`, so the article says
 *   where you came from and Back walks there), a thing opens in Things, a citation scrolls to its
 *   reference (it lights for a moment) and the reference's ↑ goes back up, as Wikipedia does.
 * - Share: a dialog that saves the article as Markdown or copies it as text: what you see, so hidden
 *   sensitive lines (and their sources) stay out. History: the page's own screen (HistoryScreen).
 *   Edit: press a line to correct it in Chat or forget it (with Undo), or rewrite the overview in Chat. Forget: the page, with a hold (every delete is one), then Undo on the map.
 * - ✕ closes the article to the map, with this page picked. The bar stays at the top as you read.
 * - Content, never glass. The serif is the article's voice (article.ts); its own small
 *   labels are set in small caps, the encyclopedia's way, and nowhere else in the app.
 * - What it draws comes from the pages source (pages/source.ts) by way of pages/view.ts `pageView`:
 *   Share, History, Edit and Forget, the lead and its citations, the box's rows, the two
 *   sections of lines, References, About this page and the sample footnote are each there only where
 *   the source has them. A page of notes is its name, its kind, its notes and its connections, beside
 *   its disc and kind.
 * - Where the page's lines are the list's notes (`source.notes`), they are drawn and changed as the
 *   list does it (noted/PageNotes), and Forget is the dialog's sentence (how many notes go, and which
 *   other pages lose one) over a hold; the article shows them going, and once they are gone, closes to
 *   the map, where the bar offers them back.
 * - A fact shows once. Where the page's article is drawn, a sentence or its citation opens the fact it cites (the choice of two where it
 *   cites two), and "Also noted" under the prose lists only the notes no sentence or row cites, the sensitive ones among them.
 *
 * Dev (headless): /mepedia/<id> at ≥ 1024 px on the web · ?world=<world> (noted/use-noted `setDevPages`) · ?edit=1 · ?share=1 · ?forget=1 · ?cite=<n>
 * (scrolls to reference n) · ?show=1 (sensitive lines shown) · ?from=<id> · ?y=<offset>.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Image } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
import { type Href, router, useLocalSearchParams } from "expo-router";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { Fragment, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type LayoutChangeEvent, ScrollView, StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withDelay, withTiming } from "react-native-reanimated";
import Svg, { Path } from "react-native-svg";
import { copyLabel, copyRoom } from "@/core/platform/copy-feedback";
import { useCopy } from "@/core/platform/use-copy";
import { duration, haptic, radius, syloLight, tween, typeScale, useReducedMotion, useTheme } from "@/design";
import { NAV_GLYPH_VIEWBOX, syloNavGlyphs } from "@/design/glyphs/sylo-nav";
import { useDevScroll } from "@/dev/useDevScroll";
import { openMessage } from "@/features/chat/open-message";
import { openConfirmed } from "@/features/chat/ui/act";
import { ConfirmLink } from "@/features/chat/ui/ConfirmLink";
import { openInChat } from "@/features/things/handoff";
import { setDevClock } from "@/features/things/time";
import { useNow } from "@/features/things/useNow";
import { useLanguageUpdates } from "@/i18n/Provider";
import { FRAME } from "@/nav/frame";
import { useAgentName } from "@/state/onboarding";
import { Button, DeclineButton, HoldToForget, PressableScale, Text } from "@/ui";
import type { ScrollViewInstance } from "@/ui/rn-refs";
import { Skeleton } from "@/ui/Skeleton";
import { Toast } from "@/ui/Toast";
import { useOwnBirthday } from "../settings/details/use-own-birthday";
import { ARTICLE_TITLE_WIDE, leadRuns, referenceParts, SECTION_TITLE, SMALL_CAPS, WORDMARK } from "./article";
import { CiteText } from "./CiteText";
import { ConnectionChips } from "./ConnectionChips";
import { correctFactDraft } from "./correct-in-chat";
import { Dialog } from "./Dialog";
import { EditSheet, editArticleDraft } from "./EditSheet";
import { HistorySheet } from "./HistorySheet";
import { pageHistory } from "./history";
import { PageBones } from "./MepediaBones";
import { fileName, pageMarkdown } from "./markdown";
import { NotesOver } from "./noted/NotesOver";
import { type FactFocus, PageNotes, usePageForget, usePreferenceIds } from "./noted/PageNotes";
import { setDevPages, useMepediaSource, useNotedState } from "./noted/use-noted";
import { boxOf, ownedView, youWord } from "./own-names";
import { PictureControl } from "./PictureControl";
import { alsoNoted, citedNotes } from "./pages/cited";
import { valueDraft } from "./pages/edit-chat";
import type { PageEntry, PagesDoes, PagesSource } from "./pages/source";
import { usePages, usePageThings, useWritten } from "./pages/use-pages";
import { citeLabel, HISTORY_SHEET, type LineRow, notesUnread, type PageView, pageShows, pageView, refHref } from "./pages/view";
import { citedSourceIds, contextOf, EDIT, standingWords, type WrittenBoxRow, type WrittenRef, writtenView } from "./pages/written-view";
import { kindColor } from "./palette";
import { RelevanceHelp } from "./RelevanceHelp";
import { shareMarkdown } from "./share";
import { useGoToSource } from "./sources/go";
import { PageImportance } from "./sources/PageImportance";
import { useSourceQuotes } from "./sources/use-source-quotes";
import { sourceScreen, useMessageSource, useSourceFinder, useThreadTitle, useWatchSources } from "./sources/use-sources";
import { YOU } from "./types";
import { useOwnNames } from "./use-own-names";
import { FACTS_SHOWN, THIN_OVER, WrittenBones, WrittenBoxRows, WrittenMeta, WrittenProse, WrittenRefs, WrittenThin, WrittenUpdated } from "./WrittenParts";
import { ALSO_NOTED, factsNote, factWords, PREFERENCES, sourceChip, sourcesNote } from "./words";

/** The infobox column, and the gap between the columns. */
const SIDE = 312;
const GUTTER = 48;

export function ArticleScreen() {
  // dev, in the sample-data build only: `?world=<world>` opens the page on pages worked out from made-up notes, as the tab's own `?world=` does
  const { world } = useLocalSearchParams<{ world?: string }>();
  useLayoutEffect(() => setDevPages(world), [world]);
  // the tab's layout leads every page route back to the list where the source has no pages
  const source = useMepediaSource().pages;
  return source === undefined ? null : <Article source={source} />;
}

function Article({ source }: { source: PagesSource }) {
  useLanguageUpdates();
  const { colors, scheme } = useTheme();
  const name = useAgentName();
  const names = useOwnNames();
  const own = { birthday: useOwnBirthday() };
  const reduced = useReducedMotion();
  // the content area beside the sidebar (measured: the window's width includes the sidebar's)
  const [areaW, setAreaW] = useState(0);
  const params = useLocalSearchParams<{
    id: string;
    from?: string;
    edit?: string;
    share?: string;
    forget?: string;
    cite?: string;
    open?: string;
    show?: string;
    y?: string;
    at?: string;
  }>();
  useState(() => setDevClock(params.at));
  const now = useNow();
  const { pages, undoable, partial, loading } = usePages(source);
  // the notes the pages are drawn from, where they couldn't all be read: a page not found among them may still be there
  const noted = useNotedState(useMepediaSource().noted);
  const unread = notesUnread(noted.status, noted.lines.length, partial);
  const page = pages.find((p) => p.id === params.id);
  const from = pages.find((p) => p.id === params.from);
  const fromName = from?.name ?? "";
  // the page's written article, where the source's pages have them: read while the article is shown, and kept current; its edit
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
  // the facts a sentence, a citation or a reference asks to open (noted/PageNotes)
  const [factFocus, setFactFocus] = useState<FactFocus | undefined>(undefined);
  const things = usePageThings(source);
  const hasArticle = page?.article !== undefined;
  const does = source.does;
  const notes = source.notes;
  const ids = useMemo(() => page?.lines.map((line) => line.id) ?? [], [page]);
  // looked up once per line of the notes, not searched: the you page names hundreds of them
  const idSet = useMemo(() => new Set(ids), [ids]);
  const forgetting = usePageForget(notes, ids);
  // the person's own page draws the facts that are preferences as a section of their own, in the same rows
  const preferences = usePreferenceIds(page?.id === YOU ? notes : undefined, ids, names.person);
  // with the other hooks, above the returns for a page still on its way or gone: a hook after them runs for some renders and not others
  const goToSource = useGoToSource();
  // the page's notes asked to go: once the page is gone with them, the article closes to the map, where the bar offers them back
  const [asked, setAsked] = useState(false);
  useEffect(() => {
    if (asked && page === undefined) router.dismissTo("/mepedia" as Href);
  }, [asked, page]);
  const [editing, setEditing] = useState(() => __DEV__ && params.edit === "1");
  // the overview's field, open (inside Edit)
  const [dialog, setDialog] = useState<"share" | "forget" | "edit" | "changes" | null>(() =>
    __DEV__ && params.share === "1" ? "share" : __DEV__ && params.forget === "1" ? "forget" : null,
  );
  const [shown, setShown] = useState<Set<string>>(() => {
    if (!__DEV__ || params.show !== "1" || !source.has.sensitive) return new Set();
    return new Set(
      source
        .getState()
        .pages.find((p) => p.id === params.id)
        ?.lines.filter((f) => f.sensitive)
        .map((f) => f.id) ?? [],
    );
  });
  const [note, setNote] = useState<string | null>(null);
  // quiet: the page's note says "Copied as text", so the plain "Copied" isn't said as well
  const { phase: copyPhase, copy: writeCopy } = useCopy(undefined, { quiet: true });
  const [lit, setLit] = useState<number | null>(null);
  // a web page a reference names, waiting on the person's Open: nothing leaves the app on a tap alone
  const [leaving, setLeaving] = useState<string | null>(null);
  // a written article's reference, lit by a followed citation, lets go after a moment (the samples' own lets go as its glow ends)
  useEffect(() => {
    if (lit === null || !hasArticle) return;
    const t = setTimeout(() => setLit(null), 1800);
    return () => clearTimeout(t);
  }, [lit, hasArticle]);
  const scrollRef = useRef<ScrollViewInstance>(null);
  const devScroll = useDevScroll(params.y, scrollRef);
  // where each reference and the lead sit in the scroll (for a citation's jump and ↑ back)
  const refY = useRef(new Map<number, number>());
  const leadY = useRef(0);
  const refsTop = useRef(0);

  /** A citation followed: its reference scrolls up under the bar and lights for a moment. */
  const jumpTo = (n: number) => {
    const y = refY.current.get(n);
    if (y === undefined) return;
    scrollRef.current?.scrollTo({ y: Math.max(0, refsTop.current + y - 96), animated: !reduced });
    setLit(n);
  };
  /** A reference's ↑: back up to the text. */
  const upTo = () => scrollRef.current?.scrollTo({ y: Math.max(0, leadY.current - 96), animated: !reduced });

  // dev: a citation followed, as a click would
  useEffect(() => {
    if (!__DEV__ || !params.cite) return;
    const t = setTimeout(() => jumpTo(Number(params.cite)), 1200);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // opened before the notes are read (a subject pressed in Chat): the page's bones, never "isn't here" for a page still on its way
  // why: every state below measures the area: react-native-web's layout observer fires only when a View mounts or resizes, so the
  // page's View, taking the DOM node of the waiting one (the same size), would never report its width and the article stayed blank
  const measure = (e: LayoutChangeEvent) => setAreaW(Math.round(e.nativeEvent.layout.width));
  if (pageShows(page, loading, unread) === "waits") {
    return (
      <View style={[styles.fill, styles.waits, { backgroundColor: colors.bg.canvas }]} onLayout={measure}>
        <Skeleton loading label={t`Opening the page`} bones={<PageBones />} style={styles.waitsColumn} />
      </View>
    );
  }
  if (!page) {
    return (
      <View style={[styles.fill, styles.missing, { backgroundColor: colors.bg.canvas }]} onLayout={measure}>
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
  // your own two pages are drawn under the names held now, and every page has a box
  const article = ownedView(writtenAs, page, names);
  const box = boxOf(page, writtenAs, names, now, title, { ...own, related: view.connections });
  const reading = standingWords(written.standing, name);
  const pageNotes = noted.lines.filter((line) => idSet.has(line.id));
  const entries = pageHistory({
    notes: pageNotes,
    ...(written.standing.kind === "read" ? { article: written.standing.read } : {}),
    names: { person: names.person === "" ? youWord() : names.person, sylo: name },
  });
  // the article's edit, in the bar: Edit where it has one, Write this page where your Sylo keeps none
  const writes = written.articles === undefined || !article ? undefined : EDIT.edit;
  // a fact shows once: the notes no sentence or row cites are listed under the prose; the rest open from their sentence
  const cited = citedNotes(page.article, article !== undefined, source.has.citations);
  const uncited = alsoNoted(pageNotes, cited);
  // a written article's sections say the facts: the preferences are a section of their own only before there are any, and never repeat a cited fact
  const liked = new Set(article !== undefined && article.sections.length > 0 ? [] : preferences);
  const likes = uncited.filter((id) => liked.has(id));
  const also = uncited.filter((id) => !liked.has(id));
  // an article that is a line or two over a page of facts (the first one, before your Sylo has written more) says so, and offers to write it
  const thin = article !== undefined && article.sections.length === 0 && written.articles !== undefined && uncited.length > THIN_OVER;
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
  const hue = you ? colors.bubble.meBg : kindColor(page.kind, scheme);
  const frameW = Math.min(FRAME.maxWidth, Math.max(0, areaW - FRAME.gutter * 2));

  // a box value can be changed through Chat where your Sylo writes the article
  const changeValue = article && written.articles ? (row: WrittenBoxRow) => openInChat(valueDraft(page, row)) : undefined;
  const openPage = (id: string) => router.push(`/mepedia/${id}?from=${page.id}` as Href);
  const openThing = (id: string) => router.navigate(`/things/${id}` as Href);
  const close = () => router.dismissTo("/mepedia" as Href);
  const back = () => (router.canGoBack() ? router.back() : router.replace(`/mepedia/${params.from}` as Href));

  const exportPage = async () => {
    const savedAs = fileName(page);
    const how = await shareMarkdown(pageMarkdown(page, pages, now, shown), savedAs);
    setDialog(null);
    if (how === "downloaded") setNote(t`Saved ${savedAs}`);
  };
  const copyPage = async () => {
    // the dialog stays when the device refused the copy: its button then says Tap to copy
    if (!(await writeCopy(pageMarkdown(page, pages, now, shown)))) {
      return;
    }
    setDialog(null);
    setNote(t`Copied as text`);
  };
  const forgetPage = () => {
    does?.forgetPage(page.id);
    setDialog(null);
    router.dismissTo("/mepedia" as Href);
  };

  return (
    <View style={[styles.fill, { backgroundColor: colors.bg.canvas }]} onLayout={measure}>
      {/* laid out once the content area is known (one frame), so the columns never start too wide */}
      {areaW ? (
        <ScrollView
          ref={scrollRef}
          style={styles.fill}
          // the bar that offers notes back never sits on the article's last rows
          contentContainerStyle={styles.scroll}
          stickyHeaderIndices={[0]}
          {...devScroll}
        >
          <ArticleBar
            width={frameW}
            view={view}
            editing={editing}
            onShare={() => setDialog("share")}
            history={view.history ? { word: view.history.word, about: view.history.about } : entries.length ? HISTORY_SHEET : undefined}
            onHistory={() => (view.history ? router.push(view.history.href as Href) : setDialog("changes"))}
            onEdit={() => {
              setEditing(!editing);
            }}
            onForget={() => setDialog("forget")}
            onClose={close}
            {...(writes === undefined ? {} : { write: { ...writes, onPress: () => setDialog("edit") } })}
          />

          <View style={[styles.frame, { width: frameW }]}>
            <View style={styles.main}>
              {from ? (
                <PressableScale
                  onPress={back}
                  pressScale="pressSmall"
                  accessibilityRole="link"
                  accessibilityLabel={from.id === YOU ? t`Back to your page` : t`Back to ${fromName}`}
                  containerStyle={styles.backHit}
                  style={styles.back}
                >
                  <SymbolView
                    name={{ ios: "chevron.left", android: "chevron_left", web: "chevron_left" }}
                    size={13}
                    weight="semibold"
                    tintColor={colors.text.link}
                  />
                  <Text variant="subheadline" style={{ color: colors.text.link }}>
                    {from.name}
                  </Text>
                </PressableScale>
              ) : null}
              <Text accessibilityRole="header" style={[ARTICLE_TITLE_WIDE, { color: colors.text.primary }]}>
                {title}
              </Text>
              <View style={styles.meta}>
                <View style={[styles.chip, { backgroundColor: colors.bg.sunken }]}>
                  <View style={[styles.dot, { backgroundColor: hue }]} />
                  <Text variant="footnote" style={styles.chipText}>
                    {view.kind}
                  </Text>
                </View>
                {view.meta ? (
                  <Text variant="subheadline" color="secondary" style={[styles.metaText, styles.tabular]}>
                    {view.meta}
                  </Text>
                ) : null}
                {/* editing: the overview's own way in, on this row (so nothing below moves when editing starts) */}
                {editing && view.edits?.rewrite ? (
                  <Small
                    label={view.edits.rewrite.label}
                    icon={{ ios: "bubble.left", android: "chat_bubble", web: "chat_bubble" }}
                    onPress={() => openInChat(editArticleDraft(), { kind: "document", label: title })}
                    hint={view.edits.rewrite.hint}
                  />
                ) : null}
              </View>
              <View style={[styles.rule, { backgroundColor: colors.separator }]} />

              {view.lead ? (
                <View onLayout={(e) => (leadY.current = e.nativeEvent.layout.y)}>
                  <LeadBlock page={page} pages={pages} numberOf={numberOf} leadBy={view.leadBy} onPage={openPage} onThing={openThing} onCite={jumpTo} />
                </View>
              ) : null}

              {/* the page's written article (pages/written-view.ts): its edit, or the article, or its bones while read, or why it can't be */}
              {written.articles ? (
                <View onLayout={(e) => (leadY.current = e.nativeEvent.layout.y)}>
                  {article ? (
                    <View style={styles.written}>
                      {article.lead.length ? <WrittenProse blocks={article.lead} onPage={openPage} onCite={jumpTo} onFacts={openFacts} /> : null}
                      <WrittenMeta view={article} />
                      {thin ? <WrittenThin count={uncited.length} name={name} title={title} /> : null}
                      {article.sections.map((section, i) => (
                        <ArticleSection key={`${section.title}-${i}`} title={section.title}>
                          <WrittenProse blocks={section.blocks} onPage={openPage} onCite={jumpTo} onFacts={openFacts} />
                        </ArticleSection>
                      ))}
                    </View>
                  ) : reading.bones ? (
                    <WrittenBones label={reading.bones} />
                  ) : reading.says ? (
                    <Text variant="footnote" color="secondary">
                      {reading.says}
                    </Text>
                  ) : null}
                </View>
              ) : null}

              {/* the sheets a sentence or a citation opens; and the notes the prose doesn't say (all of them, where there is no prose) */}
              {notes && page.lines.length ? (
                <PageNotes source={notes} ids={ids} name={name} now={now} listed={[]} {...(factFocus ? { focus: factFocus } : {})} />
              ) : null}
              {/* who and what the page is connected to comes before its lists of facts: the people in a life are not under hundreds of lines */}
              {view.connections.length ? (
                <ArticleSection title={t`Connections`}>
                  <ConnectionChips groups={view.connections} onOpen={openPage} grow={page.id} />
                </ArticleSection>
              ) : null}
              {notes && likes.length > 0 ? (
                <ArticleSection title={PREFERENCES.title} note={PREFERENCES.note}>
                  <PageNotes source={notes} ids={ids} name={name} now={now} listed={likes} compact limit={FACTS_SHOWN} />
                </ArticleSection>
              ) : null}
              {notes && page.lines.length && also.length ? (
                <ArticleSection title={article ? ALSO_NOTED.title : view.linesTitle} note={article ? ALSO_NOTED.note : factsNote()}>
                  <PageNotes source={notes} ids={ids} name={name} now={now} listed={also} compact limit={FACTS_SHOWN} />
                </ArticleSection>
              ) : null}
              {(notes ? [] : view.sections).map((section) => (
                <ArticleSection key={section.title} title={section.title}>
                  {section.rows.map((row) => (
                    <ArticleLine
                      key={row.line.id}
                      page={page}
                      row={row}
                      view={view}
                      does={does}
                      now={now}
                      editing={editing}
                      shown={shown.has(row.line.id)}
                      onShow={() => setShown(new Set(shown).add(row.line.id))}
                      onCite={jumpTo}
                    />
                  ))}
                </ArticleSection>
              ))}
              {!page.lines.length ? (
                <Text variant="body" color="secondary" style={styles.empty}>
                  {view.none}
                </Text>
              ) : null}

              {/* the written article's references, numbered as its citations: a followed one lights here */}
              {article?.refs ? (
                <View onLayout={(e) => (refsTop.current = e.nativeEvent.layout.y)}>
                  <ArticleSection
                    title={article.refs.title}
                    note={article.refs.leftOut === undefined ? sourcesNote() : `${sourcesNote()} ${article.refs.leftOut}`}
                  >
                    <WrittenRefs groups={article.refs.groups} lit={lit} onOpen={openWritten} onLayout={(n, y) => refY.current.set(n, y)} />
                  </ArticleSection>
                </View>
              ) : null}

              {view.sources?.refs.length ? (
                <View onLayout={(e) => (refsTop.current = e.nativeEvent.layout.y)}>
                  <ArticleSection title={view.sources.references} note={sourcesNote()}>
                    {view.sources.refs.map(({ n, ref: r }) => (
                      <Reference
                        key={n}
                        n={n}
                        parts={referenceParts(r.source, now)}
                        lit={lit === r.n}
                        onUp={upTo}
                        onOpen={() => {
                          const href = refHref(r);
                          if (href) router.push(href);
                        }}
                        onLayout={(y) => refY.current.set(r.n, y)}
                        onLitDone={() => setLit(null)}
                      />
                    ))}
                  </ArticleSection>
                </View>
              ) : null}

              {view.footnote ? (
                <>
                  <View style={[styles.rule, styles.footRule, { backgroundColor: colors.separator }]} />
                  <Text variant="footnote" color="tertiary">
                    {view.footnote}
                  </Text>
                </>
              ) : null}

              {/* the written article closes on when it last changed, the way an encyclopedia page does */}
              {article ? (
                <>
                  {view.footnote ? null : <View style={[styles.rule, styles.footRule, { backgroundColor: colors.separator }]} />}
                  <WrittenUpdated view={article} />
                </>
              ) : null}
            </View>

            <View style={styles.side}>
              <InfoCard page={page} view={view} onPage={openPage} onThing={openThing} onCite={jumpTo}>
                <WrittenBoxRows
                  rows={box.rows}
                  hidden={box.hidden}
                  {...(changeValue ? { onChange: changeValue } : {})}
                  onPage={openPage}
                  onCite={jumpTo}
                  onFacts={openFacts}
                />
              </InfoCard>
              <PageImportance page={page} articles={written.articles} name={name} />
              {view.about ? <About about={view.about} /> : null}
              {article?.about ? <About about={article.about} /> : null}
            </View>
          </View>
        </ScrollView>
      ) : null}

      {dialog === "edit" ? (
        <EditSheet
          page={page}
          onClose={() => setDialog(null)}
          {...(view.edits?.forgetPage || (view.forgetNotes && notes) ? { onForget: () => setDialog("forget") } : {})}
        />
      ) : null}
      {dialog === "changes" ? <HistorySheet entries={entries} now={now} onClose={() => setDialog(null)} /> : null}
      {dialog === "share" && view.exports ? (
        <Dialog title={view.exports.share} onClose={() => setDialog(null)}>
          <Text variant="body" color="secondary">
            {view.exports.save}
          </Text>
          <View style={styles.dialogActions}>
            <Button label={t`Save as Markdown`} onPress={exportPage} haptic="select" />
            <Button label={copyLabel(copyPhase, t`Copy as text`)} swap={copyRoom(t`Copy as text`)} variant="secondary" onPress={copyPage} haptic="select" />
          </View>
        </Dialog>
      ) : null}
      {dialog === "forget" && view.forgetNotes && notes ? (
        <Dialog title={view.forgetNotes.ask} onClose={() => setDialog(null)}>
          <Text variant="body" color="secondary">
            {view.forgetNotes.body}
          </Text>
          <View style={styles.dialogActions}>
            <HoldToForget
              // a hold is for the notes shown: any of them changing, coming or going starts it again
              key={forgetting.turn}
              label={t`Hold to forget`}
              action={view.forgetNotes.action}
              disabled={forgetting.going || forgetting.count === 0}
              onConfirm={() => {
                setAsked(true);
                forgetting.forget();
                setDialog(null);
              }}
            />
            <DeclineButton label={t`Not now`} onPress={() => setDialog(null)} />
          </View>
        </Dialog>
      ) : null}
      {dialog === "forget" && view.edits?.forgetPage ? (
        <Dialog title={view.edits.forgetPage.ask} onClose={() => setDialog(null)}>
          <Text variant="body" color="secondary">
            {view.edits.forgetPage.body}
          </Text>
          <View style={styles.dialogActions}>
            <HoldToForget label={t`Hold to forget`} action={view.edits.forgetPage.action} onConfirm={forgetPage} />
            <DeclineButton label={t`Not now`} onPress={() => setDialog(null)} />
          </View>
        </Dialog>
      ) : null}

      {notes ? <NotesOver source={notes} bottom={24} /> : null}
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
        bottom={24}
      />
      {leaving ? <ConfirmLink url={leaving} onOpen={() => openConfirmed(leaving)} onClose={() => setLeaving(null)} /> : null}
    </View>
  );
}

// ───────────────────────────────────────────── the bar

type BarProps = {
  width: number;
  /** What the page offers: Share where it exports, History where it keeps one, Edit and Forget where it can be changed. */
  view: PageView;
  editing: boolean;
  onShare: () => void;
  /** The way in to the page's history, where it has one: the sample pages' own screen, or the sheet of what the page holds. */
  history?: { word: string; about: string };
  onHistory: () => void;
  onEdit: () => void;
  onForget: () => void;
  onClose: () => void;
  /** The written article's edit (pages/written-view.ts `EDIT`): the ways to ask for a change, through Chat. */
  write?: { label: string; hint: string; onPress: () => void };
};

/** The encyclopedia's masthead and the page's actions; it stays at the top while you read. */
function ArticleBar({ width, view, editing, onShare, history, onHistory, onEdit, onForget, onClose, write }: BarProps) {
  useLanguageUpdates();
  const { colors } = useTheme();
  // a sample page's Forget, or a page of notes': either opens its dialog
  const forget = view.edits?.forgetPage ?? view.forgetNotes;
  const forgetAction = forget?.action ?? "";
  return (
    <View style={[styles.bar, { backgroundColor: colors.bg.canvas, borderBottomColor: colors.separator }]}>
      <View style={[styles.barRow, { width }]}>
        <View style={styles.brand} accessible accessibilityRole="header" accessibilityLabel={t`Mepedia, the encyclopedia of you`}>
          <Globe />
          <View>
            <Text style={[WORDMARK, { color: colors.text.primary }]}>
              <Trans>Mepedia</Trans>
            </Text>
            <Text variant="caption" color="tertiary">
              <Trans>The Encyclopedia of You</Trans>
            </Text>
          </View>
        </View>
        <View style={styles.actions}>
          {view.exports ? (
            <BarAction
              icon={{ ios: "square.and.arrow.up", android: "ios_share", web: "ios_share" }}
              label={t`Share`}
              onPress={onShare}
              hint={view.exports.copy}
            />
          ) : null}
          {history ? (
            <BarAction
              icon={{ ios: "clock.arrow.circlepath", android: "history", web: "history" }}
              label={history.word}
              onPress={onHistory}
              hint={history.about}
            />
          ) : null}
          {write ? <BarAction icon={{ ios: "pencil", android: "edit", web: "edit" }} label={write.label} onPress={write.onPress} hint={write.hint} /> : null}
          {view.edits ? (
            <BarAction
              icon={editing ? { ios: "checkmark", android: "check", web: "check" } : { ios: "pencil", android: "edit", web: "edit" }}
              label={editing ? t`Done` : t`Edit`}
              onPress={onEdit}
              hint={editing ? t`Stops editing` : view.edits.edit.hint}
              on={editing}
            />
          ) : null}
          {forget ? (
            <BarAction
              icon={{ ios: "trash", android: "delete", web: "delete" }}
              label={t`Forget`}
              onPress={onForget}
              hint={t`${forgetAction}, with a hold`}
              danger
            />
          ) : null}
          {view.exports || history || view.edits || forget || write ? <View style={[styles.barSep, { backgroundColor: colors.separator }]} /> : null}
          <PressableScale
            onPress={onClose}
            haptic="select"
            pressScale="pressSmall"
            accessibilityLabel={t`Close the article`}
            accessibilityHint={t`Back to the map, with this page picked`}
            style={[styles.close, { backgroundColor: colors.bg.sunken }]}
          >
            <SymbolView name={{ ios: "xmark", android: "close", web: "close" }} size={14} weight="semibold" tintColor={colors.text.secondary} />
          </PressableScale>
        </View>
      </View>
    </View>
  );
}

/** The masthead's mark: the Mepedia glyph in white on a disc of Sylo Light (the logo's own stops). */
function Globe() {
  return (
    <View style={styles.globe}>
      <LinearGradient
        colors={syloLight.logo.colors as [string, string, ...string[]]}
        locations={syloLight.logo.locations as [number, number, ...number[]]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={StyleSheet.absoluteFill}
      />
      {/* a positioned box of its own, so it paints over the gradient on the web too */}
      <View>
        <Svg width={20} height={20} viewBox={NAV_GLYPH_VIEWBOX}>
          <Path d={syloNavGlyphs.mepedia.selected} fill="#FFFFFF" />
        </Svg>
      </View>
    </View>
  );
}

function BarAction({
  icon,
  label,
  onPress,
  hint,
  danger = false,
  on = false,
}: {
  icon: SymbolViewProps["name"];
  label: string;
  onPress: () => void;
  hint: string;
  danger?: boolean;
  on?: boolean;
}) {
  const { colors } = useTheme();
  const ink = danger ? colors.status.dangerText : on ? colors.accent.text : colors.text.primary;
  return (
    <PressableScale
      onPress={onPress}
      haptic="select"
      pressScale="pressSmall"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={on ? { selected: true } : undefined}
      style={[styles.action, on && { backgroundColor: colors.accent.subtle }]}
    >
      <SymbolView name={icon} size={16} weight="medium" tintColor={ink} />
      <Text variant="subheadline.strong" style={{ color: ink }}>
        {label}
      </Text>
    </PressableScale>
  );
}

// ───────────────────────────────────────────── the article

function ArticleSection({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  const { colors } = useTheme();
  return (
    <View style={styles.section}>
      <View style={[styles.sectionHead, { borderBottomColor: colors.separator }]}>
        <Text accessibilityRole="header" {...H2} style={[SECTION_TITLE, { color: colors.text.primary }]}>
          {title}
        </Text>
      </View>
      <View style={styles.sectionBody}>
        {note === undefined ? null : (
          <Text variant="footnote" color="tertiary" style={styles.sectionNote}>
            {note}
          </Text>
        )}
        {children}
      </View>
    </View>
  );
}

/**
 * The lead: Sylo's paragraph with its links and citations (a citation scrolls to its reference).
 */
function LeadBlock({
  page,
  pages,
  numberOf,
  leadBy,
  onPage,
  onThing,
  onCite,
}: {
  page: PageEntry;
  pages: readonly PageEntry[];
  numberOf: (line: string) => number | undefined;
  /** Your own words for it, said under it (pages/view.ts). */
  leadBy?: string;
  onPage: (id: string) => void;
  onThing: (id: string) => void;
  onCite: (n: number) => void;
}) {
  const { colors } = useTheme();
  const runs = leadRuns(page, pages);
  const lead = page.lead ?? [];
  return (
    <View>
      <Text variant="body.long" selectable>
        {lead.map((sentence, i) => {
          const cites = [...new Set((sentence.cites ?? []).map(numberOf).filter((n): n is number => !!n))];
          return (
            <Fragment key={i}>
              {i > 0 ? " " : ""}
              {runs[i].map((run, j) =>
                run.page || run.thing ? (
                  <Text
                    key={j}
                    variant="body.long"
                    accessibilityRole="link"
                    onPress={() => (run.page ? onPage(run.page) : onThing(run.thing!))}
                    style={{ color: colors.text.link }}
                  >
                    {run.text}
                  </Text>
                ) : run.bold ? (
                  <Text key={j} variant="body.long" style={styles.bold}>
                    {run.text}
                  </Text>
                ) : (
                  <Fragment key={j}>{run.text}</Fragment>
                ),
              )}
              {cites.map((n) => (
                <CiteText
                  key={`c${n}`}
                  variant="footnote"
                  accessibilityRole="link"
                  accessibilityLabel={t`Source ${n}`}
                  onPress={() => onCite(n)}
                  style={[styles.cite, { color: colors.text.link }]}
                >
                  {`[${n}]`}
                </CiteText>
              ))}
            </Fragment>
          );
        })}
      </Text>
      {leadBy ? (
        <Text variant="footnote" color="tertiary" style={styles.leadBy}>
          {leadBy}
        </Text>
      ) : null}
    </View>
  );
}

/**
 * A line of the article with its citation. Editing, the line itself is the way in: a mark sits at
 * its end, and a press opens its two acts under it (Correct in chat, which hands the line to Chat; Forget,
 * which takes it out, with Undo). Nothing moves when editing starts: the mark rides the line's own text.
 * A sensitive line stays hidden until you show it, its citation and source with it.
 */
function ArticleLine({
  page,
  row,
  view,
  does,
  now,
  editing,
  shown,
  onShow,
  onCite,
}: {
  page: PageEntry;
  /** The line, whether it is sensitive, its citation (pages/view.ts). */
  row: LineRow;
  view: PageView;
  does: PagesDoes | undefined;
  now: number;
  editing: boolean;
  shown: boolean;
  onShow: () => void;
  onCite: (n: number) => void;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const [acting, setActing] = useState(false);
  const { line: fact, cite } = row;
  const words = view.edits?.line;
  if (row.sensitive && !shown && view.hidden) {
    return (
      <View style={styles.line}>
        <View style={[styles.bullet, { backgroundColor: colors.text.tertiary }]} />
        <View style={styles.lineBody}>
          <Text variant="body" color="secondary" style={styles.hidden}>
            {view.hidden.words}
          </Text>
          {row.source ? (
            <Text variant="footnote" color="tertiary">
              {sourceChip(row.source, now)}
            </Text>
          ) : null}
        </View>
        <Small label={view.hidden.show} onPress={onShow} hint={view.hidden.hint} />
      </View>
    );
  }
  const text = (
    <Text variant="body" selectable={!editing}>
      {factWords(fact.text, now)}
      {cite ? (
        <CiteText
          variant="footnote"
          accessibilityRole="link"
          accessibilityLabel={row.citeLabel}
          onPress={() => onCite(cite)}
          style={[styles.cite, { color: colors.text.link }]}
        >
          {` [${cite}]`}
        </CiteText>
      ) : null}
      {editing ? (
        <Text variant="footnote" style={{ color: colors.text.link }}>
          {"  ✎"}
        </Text>
      ) : null}
    </Text>
  );
  return (
    <View style={styles.line}>
      <View style={[styles.bullet, { backgroundColor: colors.text.tertiary }]} />
      {editing && words ? (
        <View style={styles.lineBody}>
          <PressableScale
            onPress={() => setActing(!acting)}
            pressScale="pressLarge"
            accessibilityState={{ expanded: acting }}
            accessibilityLabel={`${factWords(fact.text, now)}. ${words.press}`}
            accessibilityHint={words.pressHint}
            style={styles.lineEdit}
          >
            {text}
          </PressableScale>
          {acting && does ? (
            <View style={styles.lineActs}>
              <Small
                label={t`Correct in chat`}
                icon={{ ios: "bubble.left", android: "chat_bubble", web: "chat_bubble" }}
                onPress={() => openInChat(correctFactDraft(), { kind: "fact", label: fact.text })}
                hint={t`Opens Chat with this line over the message, to say what is wrong`}
              />
              <Small
                label={words.forget}
                danger
                onPress={() => {
                  haptic("commit");
                  does.forget(page.id, fact.id);
                }}
                hint={words.forgetHint}
              />
            </View>
          ) : null}
        </View>
      ) : (
        <View style={styles.lineBody}>{text}</View>
      )}
    </View>
  );
}

/** A reference: ↑ back to the text, what kind of source, its date and title, its words, and Open. */
function Reference({
  n,
  parts,
  lit,
  onUp,
  onOpen,
  onLayout,
  onLitDone,
}: {
  n: number;
  parts: ReturnType<typeof referenceParts>;
  lit: boolean;
  onUp: () => void;
  onOpen: () => void;
  onLayout: (y: number) => void;
  onLitDone: () => void;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  // a followed citation lights its reference, then lets it go (a tint, `fast` in, a slow fade out)
  const glow = useSharedValue(0);
  useEffect(() => {
    if (!lit) return;
    glow.set(withTiming(1, tween(duration.fast)));
    glow.set(withDelay(1400, withTiming(0, tween(duration.emphasis))));
    const t = setTimeout(onLitDone, 2200);
    return () => clearTimeout(t);
  }, [lit, glow, onLitDone]);
  const tint = useAnimatedStyle(() => ({ opacity: glow.get() }));
  const at = parts.quote && parts.mark ? parts.quote.indexOf(parts.mark) : -1;
  return (
    <View style={styles.ref} onLayout={(e) => onLayout(e.nativeEvent.layout.y)}>
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.refTint, { backgroundColor: colors.accent.subtle }, tint]} />
      <Text variant="subheadline" style={[styles.refN, styles.tabular]}>{`${n}.`}</Text>
      <PressableScale onPress={onUp} pressScale="pressSmall" accessibilityRole="link" accessibilityLabel={t`Back to the text`} hitSlop={8} style={styles.up}>
        <SymbolView name={{ ios: "arrow.up", android: "arrow_upward", web: "arrow_upward" }} size={12} weight="semibold" tintColor={colors.text.link} />
      </PressableScale>
      <View style={styles.refBody}>
        <Text variant="subheadline" style={styles.tabular}>
          <Text variant="subheadline.strong">{parts.type}</Text>
          {` · ${parts.date} · ${parts.title}`}
        </Text>
        {parts.quote ? (
          <Text variant="subheadline" color="secondary" style={styles.refQuote}>
            {at >= 0 ? (
              <>
                {"“"}
                {parts.quote.slice(0, at)}
                <Text variant="subheadline" style={{ backgroundColor: colors.accent.subtle, color: colors.text.primary }}>
                  {parts.mark}
                </Text>
                {parts.quote.slice(at + parts.mark!.length)}
                {"”"}
              </>
            ) : parts.unquoted ? (
              parts.quote
            ) : (
              `“${parts.quote}”`
            )}
          </Text>
        ) : null}
      </View>
      <PressableScale
        onPress={onOpen}
        pressScale="pressSmall"
        accessibilityRole="link"
        accessibilityLabel={t`Open source ${n}`}
        hitSlop={8}
        containerStyle={styles.openHit}
        style={styles.open}
      >
        <Text variant="subheadline.strong" style={{ color: colors.text.link }}>
          <Trans>Open</Trans>
        </Text>
      </PressableScale>
    </View>
  );
}

// ───────────────────────────────────────────── the infobox

function InfoCard({
  page,
  view,
  onPage,
  onThing,
  onCite,
  children,
}: {
  page: PageEntry;
  /** Its rows, where the source has them (pages/view.ts): fields only, never a sentence of the article. */
  view: PageView;
  onPage: (id: string) => void;
  onThing: (id: string) => void;
  onCite: (n: number) => void;
  /** Rows of a written article's box, under the card's own (pages/written-view.ts). */
  children?: ReactNode;
}) {
  const { colors } = useTheme();
  const { numberOf } = view;
  const rows = view.infobox?.rows ?? [];
  return (
    <View style={[styles.card, { backgroundColor: colors.bg.surface, borderColor: colors.border.subtle }]}>
      <View style={styles.cardTop}>
        {page.photo ? (
          <View style={styles.cardPhoto}>
            <Image
              source={page.photo.file}
              style={StyleSheet.absoluteFill}
              contentFit="cover"
              transition={0}
              accessible
              accessibilityLabel={page.photo.caption}
            />
            {/* a picture gets a 1 pt inside outline where it meets the surface */}
            <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.cardPhotoRim, { boxShadow: `inset 0 0 0 1px ${colors.border.subtle}` }]} />
          </View>
        ) : (
          <PictureControl page={page} size={96} compact />
        )}
      </View>
      {rows.map((f, i) => {
        const b = f.box!;
        const linked = b.page ?? b.thing;
        const n = numberOf(f.id);
        return (
          <View key={f.id} style={[styles.boxRow, i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.separator }]}>
            <Text variant="footnote" color="secondary" style={styles.boxLabel}>
              {b.label}
            </Text>
            <Text variant="subheadline" style={styles.boxValue}>
              {linked ? (
                <Text
                  variant="subheadline"
                  accessibilityRole="link"
                  onPress={() => (b.page ? onPage(b.page) : onThing(b.thing!))}
                  style={{ color: colors.text.link }}
                >
                  {b.value}
                </Text>
              ) : (
                b.value
              )}
              {n ? (
                <CiteText
                  variant="caption"
                  accessibilityRole="link"
                  accessibilityLabel={citeLabel(n)}
                  onPress={() => onCite(n)}
                  style={[styles.boxCite, { color: colors.text.link }]}
                >
                  {` [${n}]`}
                </CiteText>
              ) : null}
            </Text>
          </View>
        );
      })}
      {children}
    </View>
  );
}

/** Under the card: the page's identifier, its dates, its sources and its relevance (what it's made of), as the view lists them. */
function About({ about }: { about: NonNullable<PageView["about"]> }) {
  const { colors } = useTheme();
  const row = (label: string, value: string, help = false) => (
    <View style={styles.aboutRow}>
      <View style={styles.aboutLabel}>
        <Text variant="footnote" color="tertiary">
          {label}
        </Text>
        {/* what relevance is, on hover, focus or a click (RelevanceHelp) */}
        {help ? <RelevanceHelp /> : null}
      </View>
      <Text variant="footnote" style={[styles.aboutValue, styles.tabular]}>
        {value}
      </Text>
    </View>
  );
  return (
    <View style={styles.about}>
      <Text style={[SMALL_CAPS, { color: colors.text.tertiary }]}>{about.title}</Text>
      {about.rows.map((each) => (
        <Fragment key={each.label}>{row(each.label, each.value, each.help)}</Fragment>
      ))}
    </View>
  );
}

// ───────────────────────────────────────────── small parts

/** A second-level heading (react-native-web renders it <h2>; native ignores the level). */
const H2 = { "aria-level": 2 } as object;

function Small({
  label,
  onPress,
  icon,
  danger = false,
  hint,
  style,
}: {
  label: string;
  onPress: () => void;
  icon?: SymbolViewProps["name"];
  danger?: boolean;
  hint?: string;
  style?: object;
}) {
  const { colors } = useTheme();
  const ink = danger ? colors.status.dangerText : colors.text.primary;
  return (
    <PressableScale
      onPress={onPress}
      haptic="select"
      pressScale="pressSmall"
      accessibilityLabel={label}
      accessibilityHint={hint}
      hitSlop={{ top: 5, bottom: 5, left: 4, right: 4 }}
      containerStyle={style}
      style={[styles.small, { backgroundColor: colors.bg.sunken }]}
    >
      {icon ? <SymbolView name={icon} size={13} weight="semibold" tintColor={ink} /> : null}
      <Text variant="footnote" style={[styles.smallText, { color: ink }]}>
        {label}
      </Text>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  scroll: { paddingBottom: 64 },
  missing: { alignItems: "center", justifyContent: "center", padding: 32 },
  missingButton: { marginTop: 20 },
  waits: { alignItems: "center", paddingTop: 96, paddingHorizontal: 32 },
  waitsColumn: { width: "100%", maxWidth: FRAME.maxWidth },
  // the bar
  bar: { alignItems: "center", borderBottomWidth: StyleSheet.hairlineWidth },
  barRow: { flexDirection: "row", alignItems: "center", gap: 16, minHeight: 72, paddingVertical: 12 },
  brand: { flexDirection: "row", alignItems: "center", gap: 12, flex: 1, minWidth: 0 },
  globe: { width: 36, height: 36, borderRadius: 18, overflow: "hidden", alignItems: "center", justifyContent: "center" },
  actions: { flexDirection: "row", alignItems: "center", gap: 4 },
  action: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 36, paddingHorizontal: 12, borderRadius: radius.full, borderCurve: "continuous" },
  barSep: { width: StyleSheet.hairlineWidth, height: 24, marginHorizontal: 8 },
  close: { width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center" },
  // the columns
  frame: { alignSelf: "center", flexDirection: "row", alignItems: "flex-start", gap: GUTTER, paddingTop: 28 },
  main: { flex: 1, minWidth: 0 },
  side: { width: SIDE, gap: 20 },
  backHit: { alignSelf: "flex-start", marginBottom: 8 },
  back: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: 32 },
  meta: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10, minHeight: 32, marginTop: 10 },
  metaText: { flexShrink: 1 },
  chip: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 26, paddingHorizontal: 10, borderRadius: radius.full, borderCurve: "continuous" },
  chipText: { fontWeight: "600" },
  dot: { width: 8, height: 8, borderRadius: 4 },
  rule: { height: StyleSheet.hairlineWidth, marginTop: 18, marginBottom: 18 },
  written: { gap: 12 },
  footRule: { marginTop: 40 },
  bold: { fontWeight: "600" },
  cite: { fontSize: typeScale.caption.fontSize, fontVariant: ["tabular-nums"] },
  leadBy: { marginTop: 8 },
  section: { marginTop: 36 },
  sectionHead: { paddingBottom: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  sectionBody: { paddingTop: 10 },
  sectionNote: { paddingBottom: 6 },
  empty: { marginTop: 24 },
  line: { flexDirection: "row", alignItems: "flex-start", gap: 12, paddingVertical: 7 },
  // editing: the line's own face takes the press (a corner for the focus ring and the press)
  lineEdit: { borderRadius: radius.tag, borderCurve: "continuous", marginHorizontal: -4, paddingHorizontal: 4 },
  lineActs: { flexDirection: "row", flexWrap: "wrap", gap: 8, paddingTop: 8 },
  bullet: { width: 5, height: 5, borderRadius: 2.5, marginTop: 9 },
  lineBody: { flex: 1, minWidth: 0, gap: 2 },
  hidden: { fontStyle: "italic" },
  ref: { flexDirection: "row", alignItems: "flex-start", gap: 10, paddingVertical: 10, paddingHorizontal: 8, marginHorizontal: -8 },
  refTint: { borderRadius: radius.tile, borderCurve: "continuous" },
  refN: { width: 24, textAlign: "right" },
  up: { width: 20, height: 20, alignItems: "center", justifyContent: "center" },
  refBody: { flex: 1, minWidth: 0, gap: 4 },
  refQuote: { fontStyle: "italic" },
  openHit: { alignSelf: "flex-start" },
  open: { minHeight: 20, justifyContent: "center" },
  // the infobox
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.card, borderCurve: "continuous", overflow: "hidden", paddingBottom: 6 },
  cardTop: { alignItems: "center", paddingTop: 20, paddingBottom: 12, paddingHorizontal: 16 },
  cardPhoto: { width: "100%", aspectRatio: 1, borderRadius: radius.tile, borderCurve: "continuous", overflow: "hidden" },
  cardPhotoRim: { borderRadius: radius.tile, borderCurve: "continuous" },
  boxRow: { flexDirection: "row", gap: 12, paddingVertical: 9, marginHorizontal: 16 },
  boxLabel: { width: "36%", fontWeight: "600", paddingTop: 1 },
  boxValue: { flex: 1, minWidth: 0 },
  boxCite: { fontSize: typeScale.caption2.fontSize, fontVariant: ["tabular-nums"] },
  about: { gap: 6, paddingHorizontal: 4 },
  aboutRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  aboutLabel: { width: 96, flexDirection: "row", alignItems: "center", gap: 4 },
  aboutValue: { flex: 1, minWidth: 0 },
  // small controls and the editor
  small: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 30, paddingHorizontal: 12, borderRadius: radius.full, borderCurve: "continuous" },
  smallText: { fontWeight: "600" },
  // dialogs
  dialogActions: { gap: 10 },
  tabular: { fontVariant: ["tabular-nums"] },
});
