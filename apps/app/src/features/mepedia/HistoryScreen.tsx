/**
 * A page's history (/mepedia/[id]/history): how the page came to be, newest first, and how it read
 * at any point (the article's History; on the phone, the page's "Last changed" row).
 *
 *   History                                          the article's serif
 *   How Maya’s page came to be, newest first. Pick a change to read the page as it was then.
 *   ● Today, 8:04 AM                                 a change: when, who, what, from where
 *     Sylo added “Passport renewal in progress…”
 *     canada.ca · Checked her renewal             ›
 *   ○ Sep 12 …
 *
 *   ?v=<when> (a change picked): the page as it read then
 *   Maya, on Sep 12, 2026                            its lines then (a line corrected since says what it
 *   ┃ As it read after this change: 3 lines.         said before), its overview then, its picture if it
 *   [ Back to the page today ]                       had one; nothing is made up for the past
 *
 * Every revision is one of the page's own: a line kept (its source), your correction (what it said
 * before), the picture, your overview. The dot is your blue for your changes (blue is you), quiet for
 * Sylo's. Content, never glass; the list doesn't animate when it opens.
 *
 * Dev (headless): /mepedia/maya/history · ?v=<ms> (the page as of then) · ?state=imported · ?y=<offset>.
 */

import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type Href, router, useLocalSearchParams, useNavigation } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useEffect, useRef } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { layout, radius, useTheme } from "@/design";
import { useDevScroll } from "@/dev/useDevScroll";
import { date, dayLabel, dayWords, stamp } from "@/features/things/time";
import { useNow } from "@/features/things/useNow";
import { useLanguageUpdates } from "@/i18n/Provider";
import { usePageColumn } from "@/nav/frame";
import { NavVeil } from "@/nav/NavVeil";
import { PageTop, pageTopInset } from "@/nav/PageTop";
import { ScrollEdge } from "@/nav/TabTitle";
import { useScrollEdge, withEdgeSizes } from "@/nav/useScrollEdge";
import { useAgentName } from "@/state/onboarding";
import { Button, PressableScale, Text } from "@/ui";
import type { ScrollViewInstance } from "@/ui/rn-refs";
import { Skeleton } from "@/ui/Skeleton";
import { ARTICLE_TITLE, TITLE_MAX } from "./article";
import { PageBones } from "./MepediaBones";
import { useMepediaSource, useNotedState } from "./noted/use-noted";
import type { PageEntry, PagesSource } from "./pages/source";
import { usePages } from "./pages/use-pages";
import { isSensitive, notesUnread, pageShows } from "./pages/view";
import { type Change, history, lineSource, OVERVIEW_LINE, PHOTO_LINE, pageAsOf } from "./refs";
import { YOU } from "./types";
import { previewNote, sourceChip } from "./words";

export function HistoryScreen() {
  // the tab's layout leads here only where the pages keep a history
  const source = useMepediaSource().pages;
  return source?.has.history ? <History source={source} /> : null;
}

function History({ source }: { source: PagesSource }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const pageColumn = usePageColumn();
  const insets = useSafeAreaInsets();
  const name = useAgentName();
  const now = useNow();
  const params = useLocalSearchParams<{ id: string; v?: string; state?: string; y?: string }>();
  const scrollRef = useRef<ScrollViewInstance>(null);
  const edge = useScrollEdge();
  const devScroll = useDevScroll(params.y, scrollRef);
  useEffect(() => {
    if (__DEV__ && params.state === "imported") source.devLoad?.("imported");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const { pages, loading, partial } = usePages(source);
  const page = pages.find((p) => p.id === params.id);
  // as the page itself reads it (PageScreen): a link straight here before the notes are read shows the bones, and a read that stopped says so,
  // never "isn't here anymore" for a page still on its way
  const noted = useNotedState(useMepediaSource().noted);
  const unread = notesUnread(noted.status, noted.lines.length, partial);
  const navigation = useNavigation();
  const back = () => (navigation.getState()?.index ? navigation.goBack() : router.replace(`/mepedia/${params.id}` as Href));
  const at = params.v ? Number(params.v) : null;
  const title = page ? page.name : t`Mepedia`;

  if (pageShows(page, loading, unread) === "waits") {
    return (
      <View style={[styles.fill, styles.waits, { backgroundColor: colors.bg.canvas, paddingTop: pageTopInset(insets) }]}>
        <View style={[styles.column, pageColumn]}>
          <PageTop label={t`Back to ${title}`} onBack={back} hang style={styles.back} />
          <Skeleton loading label={t`Opening the page`} bones={<PageBones />} />
        </View>
      </View>
    );
  }
  if (!page) {
    return (
      <View style={[styles.fill, styles.missing, { backgroundColor: colors.bg.canvas, paddingTop: insets.top + 96 }]}>
        <Text variant="title.3" align="center">
          {unread ? t`This page couldn’t be read just now.` : <Trans>This page isn’t here anymore.</Trans>}
        </Text>
        <Button label={t`Back to Mepedia`} block={false} onPress={() => router.replace("/mepedia")} style={styles.missingButton} />
      </View>
    );
  }

  // a hidden sensitive line's history says only that it exists (refs.ts), as the page does
  const visible = (line: string) => {
    if (line === PHOTO_LINE || line === OVERVIEW_LINE) return true;
    const found = page.lines.find((f) => f.id === line);
    return found === undefined || !isSensitive(found, source.has);
  };
  const changes = history(page, visible);

  const body = at !== null ? <AsOf page={page} at={at} now={now} name={name} /> : <Changes page={page} changes={changes} now={now} name={name} />;

  const scroll = (
    <ScrollView
      ref={scrollRef}
      onScroll={edge.onScroll}
      scrollEventThrottle={16}
      {...withEdgeSizes(edge, devScroll)}
      style={styles.fill}
      contentContainerStyle={[styles.content, { paddingTop: pageTopInset(insets), paddingBottom: insets.bottom + 24 }]}
    >
      <View style={[styles.column, pageColumn]}>
        <PageTop label={at ? t`Back to the history` : t`Back to ${title}`} onBack={back} hang style={styles.back} />
        {body}
        {source.samples ? (
          <>
            <View style={[styles.rule, { backgroundColor: colors.separator }]} />
            <Text variant="footnote" color="tertiary">
              {`${t`A sample page, so you can see how Mepedia works.`} ${previewNote(name)}`}
            </Text>
          </>
        ) : null}
      </View>
    </ScrollView>
  );

  return (
    <View style={[styles.fill, { backgroundColor: colors.bg.canvas }]}>
      {scroll}
      <NavVeil bottom={insets.bottom} />
      <ScrollEdge progress={edge.progress} />
    </View>
  );
}

/** The list: every change, newest first, each one opening the page as it read right after it. */
function Changes({ page, changes, now, name }: { page: PageEntry; changes: Change[]; now: number; name: string }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const pageName = page.name;
  const lede =
    page.id === YOU
      ? t`How your page came to be, newest first. Pick a change to read the page as it was then.`
      : t`How ${pageName}’s page came to be, newest first. Pick a change to read the page as it was then.`;
  return (
    <>
      <Text accessibilityRole="header" maxFontSizeMultiplier={TITLE_MAX.article} style={[ARTICLE_TITLE, { color: colors.text.primary }]}>
        <Trans>History</Trans>
      </Text>
      <Text variant="body" color="secondary" style={styles.lede}>
        {lede}
      </Text>
      <View style={styles.list}>
        {changes.map((c, i) => {
          const s = c.line === OVERVIEW_LINE ? null : lineSource(page, c.line);
          const who = c.who === "you" ? t`You` : name;
          const when = `${dayLabel(c.at, now)}, ${stamp(c.at)}`;
          return (
            <PressableScale
              key={`${c.line}-${c.at}`}
              onPress={() => router.push(`/mepedia/${page.id}/history?v=${c.at}` as Href)}
              pressScale="pressLarge"
              accessibilityRole="link"
              accessibilityLabel={`${when}. ${who} ${lower(c.text)}.${s ? ` ${sourceChip(s, now)}.` : ""}`}
              accessibilityHint={t`Shows the page as it read after this change`}
              style={[styles.change, i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.separator }]}
            >
              <View
                style={[styles.dot, c.who === "you" ? { backgroundColor: colors.accent.solid } : { borderColor: colors.text.tertiary, borderWidth: 1.5 }]}
              />
              <View style={styles.changeBody}>
                <Text variant="footnote" color="tertiary" style={styles.tabular}>
                  {when}
                </Text>
                <Text variant="body">
                  <Text variant="body" style={styles.who}>
                    {who}
                  </Text>
                  {` ${lower(c.text)}`}
                </Text>
                {s ? (
                  <Text variant="footnote" color="secondary" style={styles.tabular}>
                    {c.line === PHOTO_LINE ? t`The picture · ${sourceChip(s, now)}` : sourceChip(s, now)}
                  </Text>
                ) : null}
              </View>
              <SymbolView
                name={{ ios: "chevron.right", android: "chevron_right", web: "chevron_right" }}
                size={12}
                weight="semibold"
                tintColor={colors.text.tertiary}
                style={styles.chevron}
              />
            </PressableScale>
          );
        })}
      </View>
    </>
  );
}

/** The page as it read at `at`: its lines then, its overview then, whether it had its picture. */
function AsOf({ page, at, now, name }: { page: PageEntry; at: number; now: number; name: string }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const then = pageAsOf(page, at);
  const title = page.name;
  const lines = then.facts.filter((f) => !f.sensitive);
  const hidden = then.facts.length - lines.length;
  const day = dayWords(at, now);
  const time = stamp(at);
  const total = page.lines.length;
  const earlier = then.photo
    ? plural(then.facts.length, {
        one: `An earlier version: one line and the picture, against ${total} today.`,
        other: `An earlier version: # lines and the picture, against ${total} today.`,
      })
    : plural(then.facts.length, {
        one: `An earlier version: one line, against ${total} today.`,
        other: `An earlier version: # lines, against ${total} today.`,
      });
  const changed = date(page.updatedAt ?? page.at, now);
  return (
    <>
      <Text accessibilityRole="header" maxFontSizeMultiplier={TITLE_MAX.article} style={[ARTICLE_TITLE, { color: colors.text.primary }]}>
        {title}
      </Text>
      <Text variant="subheadline" color="secondary" style={[styles.asOf, styles.tabular]}>
        {t`As it read on ${day}, ${time}`}
      </Text>
      <View style={[styles.banner, { backgroundColor: colors.bg.sunken }]}>
        <Text variant="subheadline">{earlier}</Text>
        <Button
          label={t`Back to the page today`}
          variant="secondary"
          block={false}
          haptic="select"
          onPress={() => router.dismissTo(`/mepedia/${page.id}` as Href)}
          style={styles.bannerButton}
        />
      </View>

      <Text variant="headline" accessibilityRole="header" style={styles.thenHead}>
        <Trans>Overview, then</Trans>
      </Text>
      <Text variant="body.long" style={styles.thenLead}>
        {then.lead}
      </Text>

      <Text variant="headline" accessibilityRole="header" style={styles.thenHead}>
        {t`What ${name} knew, then`}
      </Text>
      {lines.length ? (
        lines.map((f) => (
          <View key={f.id} style={styles.thenLine}>
            <View style={[styles.bullet, { backgroundColor: colors.text.tertiary }]} />
            <View style={styles.changeBody}>
              <Text variant="body">{f.text}</Text>
              <Text variant="footnote" color="tertiary" style={styles.tabular}>
                {sourceChip(f.source, now)}
              </Text>
            </View>
          </View>
        ))
      ) : (
        <Text variant="body" color="secondary">
          <Trans>Nothing yet: the page began after this.</Trans>
        </Text>
      )}
      {hidden ? (
        <Text variant="footnote" color="tertiary" style={styles.hiddenNote}>
          {plural(hidden, { one: "One sensitive line stays hidden here, as on the page.", other: "# sensitive lines stay hidden here, as on the page." })}
        </Text>
      ) : null}
      <Text variant="footnote" color="tertiary" style={styles.hiddenNote}>
        {t`Each date is when ${name} kept the line. The page last changed ${changed}.`}
      </Text>
    </>
  );
}

/** "Added “…”" → "added “…”" (after the name, mid-sentence). */
function lower(s: string): string {
  return s.charAt(0).toLowerCase() + s.slice(1);
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { paddingHorizontal: layout.gutter.compact, paddingTop: 8, paddingBottom: 32 },
  column: { width: "100%", alignSelf: "center" },
  back: { marginBottom: 16 },
  missing: { alignItems: "center", paddingHorizontal: layout.gutter.compact },
  waits: { paddingHorizontal: layout.gutter.compact },
  missingButton: { marginTop: 20 },
  lede: { marginTop: 8 },
  list: { marginTop: 20 },
  change: { flexDirection: "row", alignItems: "flex-start", gap: 12, paddingVertical: 12 },
  dot: { width: 10, height: 10, borderRadius: 5, marginTop: 4 },
  changeBody: { flex: 1, minWidth: 0, gap: 3 },
  who: { fontWeight: "600" },
  chevron: { width: 12, height: 12, marginTop: 4 },
  asOf: { marginTop: 6 },
  // a tinted panel, never a bar down its edge (owner: no side markers)
  banner: { marginTop: 18, padding: 14, borderRadius: radius.tile, borderCurve: "continuous", gap: 12 },
  bannerButton: { alignSelf: "flex-start" },
  thenHead: { marginTop: 24 },
  thenLead: { marginTop: 6 },
  thenLine: { flexDirection: "row", alignItems: "flex-start", gap: 12, paddingVertical: 8 },
  bullet: { width: 5, height: 5, borderRadius: 2.5, marginTop: 9 },
  hiddenNote: { marginTop: 12 },
  rule: { height: StyleSheet.hairlineWidth, marginTop: 36, marginBottom: 12 },
  tabular: { fontVariant: ["tabular-nums"] },
});
