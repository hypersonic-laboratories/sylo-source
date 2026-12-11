/**
 * PageView: a document that opens with a `sylo-page` head (packages/protocol client/doc-page), drawn as a page to read: a kicker, a big title
 * whose last words take the accent, a lede, the credits, a drawing in the page's tone, a strip of numbers, an index of the sections, the sections
 * themselves, ways to go further, and the sources.
 *
 *   <PageView read={readPage(text)} scroller={ref} />        the reader (full screen, or docked beside the chat)
 *   <PagePreview read={readPage(excerpt)} />                   a card's first look (./PagePreview.tsx)
 *
 * - It is only ever the app's own components: no markup from the document reaches the screen, nothing is fetched, and a source opens only after
 *   the person has seen where it goes (ConfirmLink). The body's sections are DocumentMarkdown, the safe renderer the plain documents use.
 * - Light and dark follow the app (the canvas is the app's own); the tone's accent is held to 4.5:1 on it in both.
 * - The index and the section titles are real buttons: the index scrolls to a section, a title folds it. Everything works from the keyboard and
 *   a screen reader (titles are headings, a fold says expanded or collapsed).
 * - Motion is one rise on the head when it opens, cut under Reduce Motion.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { ledeParts, type PageRead, pageParts } from "@sylo/protocol/client/doc-page";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { Platform, Text as RNText, StyleSheet, View } from "react-native";
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { face, type Scheme, useTheme } from "@/design";
import { useReducedMotion } from "@/design/useReducedMotion";
import { openConfirmed } from "@/features/chat/ui/act";
import { ConfirmLink } from "@/features/chat/ui/ConfirmLink";
import { usePagePicture } from "@/features/mepedia/pictures";
import { openInChat } from "@/features/things/handoff";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import type { ScrollViewInstance } from "@/ui/rn-refs";
import { DocumentMarkdown } from "../DocumentMarkdown";
import { PageArt } from "./PageArt";
import { paletteOf, seedOf, toneOf } from "./tones";

const SERIF = Platform.select({ ios: "Georgia", android: "serif", default: 'Georgia, "Times New Roman", serif' });
const DISPLAY_CAP = 1.3;
const DISPLAY = face("700");

export type PageViewProps = {
  read: PageRead;
  /** The reader's scroll view, so the index can scroll to a section. */
  scroller?: RefObject<ScrollViewInstance | null>;
  /** Words the person taps under "Go further", sent to the composer. Defaults to the chat's own hand-off. */
  onAsk?: (words: string) => void;
  /** The document the page is: the picture of its subject, when the server has kept one, is looked up by it. */
  docId?: string;
};

/** What a template calls its index, and whether its sections are numbered. */
const shapeOf = (template: string) => {
  switch (template) {
    case "compare":
      return { index: t`In this comparison`, numbered: true };
    case "guide":
      return { index: t`The steps`, numbered: true };
    default:
      return { index: t`In this page`, numbered: true };
  }
};

export function PageView({ read, scroller, onAsk, docId }: PageViewProps) {
  useLanguageUpdates();
  const picture = usePagePicture(docId ?? "");
  const { colors, scheme } = useTheme();
  const { page, body } = read;
  const tone = paletteOf(scheme as Scheme, toneOf(page.tone, page.title));
  const shape = shapeOf(page.template);
  const { intro, sections } = useMemo(() => pageParts(body), [body]);
  const [folded, setFolded] = useState<ReadonlySet<number>>(new Set());
  const [link, setLink] = useState<string | null>(null);
  const spots = useRef<(View | null)[]>([]);
  const root = useRef<View | null>(null);
  const rise = useRise();

  const jump = (index: number) => {
    const node = spots.current[index];
    const inner = scroller?.current as unknown as { getInnerViewRef?: () => View | null; getInnerViewNode?: () => View | null } | null;
    const into = inner?.getInnerViewRef?.() ?? inner?.getInnerViewNode?.() ?? null;
    if (!node || !into) return;
    setFolded((f) => (f.has(index) ? new Set([...f].filter((i) => i !== index)) : f));
    (node as unknown as { measureLayout: (to: unknown, ok: (x: number, y: number) => void, fail?: () => void) => void }).measureLayout(into, (_x, y) =>
      scroller?.current?.scrollTo({ y: Math.max(0, y - 16), animated: true }),
    );
  };
  const toggle = (index: number) =>
    setFolded((f) => {
      const next = new Set(f);
      if (!next.delete(index)) next.add(index);
      return next;
    });
  const ask = onAsk ?? ((words: string) => openInChat(words, undefined, { here: true }));

  const title = page.title;
  const lead = page.accent !== undefined ? title.slice(0, title.length - page.accent.length) : title;
  const last = page.accent !== undefined ? title.slice(title.length - page.accent.length) : "";

  return (
    <View ref={root} style={styles.page}>
      <Animated.View style={[styles.head, rise]}>
        {page.kicker ? (
          <Text variant="mono.small" accessibilityRole="text" style={[styles.kicker, { color: tone.text }]}>
            {page.kicker.toUpperCase()}
          </Text>
        ) : null}
        <Text
          variant="display.xl"
          accessibilityRole="header"
          maxFontSizeMultiplier={DISPLAY_CAP}
          lineBreakStrategyIOS="push-out"
          style={[styles.title, { color: colors.text.primary }]}
        >
          {lead}
          {last ? <RNText style={{ color: tone.text, ...DISPLAY }}>{last}</RNText> : null}
        </Text>
        {page.lede ? (
          <Text variant="body.long" style={[styles.lede, { color: colors.text.primary }]}>
            {ledeParts(page.lede).map((part, i) => (
              <RNText key={i} style={part.em ? { fontFamily: SERIF, fontStyle: "italic", color: tone.text } : { fontFamily: SERIF }}>
                {part.text}
              </RNText>
            ))}
          </Text>
        ) : null}
        {page.credits ? (
          <Text variant="mono.small" color="tertiary" style={styles.credits}>
            {page.credits}
          </Text>
        ) : null}
      </Animated.View>

      <View style={[styles.art, { borderColor: colors.border.subtle }]}>
        <PageArt template={page.template} seed={seedOf(page.title)} tone={tone} picture={picture} />
      </View>
      <Text variant="mono.small" color="tertiary" style={styles.caption}>
        {picture === undefined ? t`ILLUSTRATION DRAWN FOR THIS PAGE` : t`PICTURE FROM THE WIKIPEDIA ARTICLE IN THE SOURCES`}
      </Text>

      {page.stats.length > 0 ? (
        <View style={[styles.stats, { borderColor: colors.text.primary }]} accessibilityRole="summary">
          {page.stats.map((stat, i) => (
            <View
              key={i}
              style={[
                styles.stat,
                page.stats.length === 4 ? styles.statHalf : null,
                (page.stats.length <= 3 ? i > 0 : page.stats.length === 4 && i % 2 === 1) ? { borderLeftColor: colors.border.default } : null,
              ]}
              accessible
              accessibilityLabel={t`${{ value: stat.value }}, ${{ label: stat.label }}`}
            >
              <Text
                variant="title.large"
                maxFontSizeMultiplier={DISPLAY_CAP}
                style={[styles.statValue, statSize(stat.value), { color: colors.text.primary }]}
                numberOfLines={1}
                adjustsFontSizeToFit
              >
                {stat.value}
              </Text>
              <Text variant="mono.small" color="tertiary" style={styles.statLabel}>
                {stat.label.toUpperCase()}
              </Text>
            </View>
          ))}
        </View>
      ) : null}

      {sections.length > 1 ? (
        <View style={styles.index} accessibilityRole="menu">
          <Text variant="mono.small" color="tertiary" style={styles.indexTitle}>
            {shape.index.toUpperCase()}
          </Text>
          <View style={styles.indexGrid}>
            {sections.map((section, i) => (
              <PressableScale
                key={i}
                onPress={() => jump(i)}
                accessibilityRole="button"
                accessibilityLabel={`${shape.numbered ? `${i + 1}. ` : ""}${section.title}`}
                accessibilityHint={t`Scrolls to the section`}
                hitSlop={4}
                style={styles.indexItem}
              >
                <View style={[styles.indexRow, { borderBottomColor: colors.border.default }]}>
                  <Text variant="mono.small" style={{ color: tone.text }}>
                    {String(i + 1).padStart(2, "0")}
                  </Text>
                  <Text variant="footnote" numberOfLines={2} style={[styles.indexName, { color: colors.text.primary }]}>
                    {section.title}
                  </Text>
                </View>
              </PressableScale>
            ))}
          </View>
        </View>
      ) : null}

      {intro ? (
        <View style={styles.intro}>
          <DocumentMarkdown source={intro} veil={colors.bg.canvas} />
        </View>
      ) : null}

      {sections.map((section, i) => {
        const open = !folded.has(i);
        return (
          <View key={i} ref={(node) => void (spots.current[i] = node)} collapsable={false} style={[styles.section, { borderTopColor: colors.border.default }]}>
            <View style={[styles.tab, { backgroundColor: tone.text }]} />
            <PressableScale
              onPress={() => toggle(i)}
              accessibilityRole="button"
              accessibilityState={{ expanded: open }}
              accessibilityLabel={`${shape.numbered ? `${i + 1}. ` : ""}${section.title}`}
              accessibilityHint={open ? t`Folds the section` : t`Opens the section`}
            >
              <View style={styles.sectionHead}>
                {shape.numbered ? (
                  <Text variant="mono.words" style={[styles.number, { color: tone.text }]}>
                    {String(i + 1).padStart(2, "0")}
                  </Text>
                ) : null}
                <Text
                  variant="title.2"
                  accessibilityRole="header"
                  maxFontSizeMultiplier={DISPLAY_CAP}
                  style={styles.sectionTitle}
                  lineBreakStrategyIOS="push-out"
                >
                  {section.title}
                </Text>
                <Text variant="mono.words" color="tertiary" aria-hidden style={styles.chevron}>
                  {open ? "–" : "+"}
                </Text>
              </View>
            </PressableScale>
            {open && section.text ? (
              <View style={styles.sectionBody}>
                <DocumentMarkdown source={section.text} veil={colors.bg.canvas} />
              </View>
            ) : null}
          </View>
        );
      })}

      {page.asks.length > 0 ? (
        <View style={styles.further}>
          <Text variant="mono.small" color="tertiary" style={styles.indexTitle}>
            <Trans>GO FURTHER</Trans>
          </Text>
          <View style={styles.pills}>
            {page.asks.map((words, i) => (
              <PressableScale
                key={i}
                onPress={() => ask(words)}
                accessibilityRole="button"
                accessibilityHint={t`Puts these words in your message to read and send`}
              >
                <View style={[styles.chip, { backgroundColor: colors.bg.sunken, borderColor: colors.border.default }]}>
                  <Text variant="subheadline.strong" style={{ color: colors.text.primary }}>
                    {words}
                  </Text>
                </View>
              </PressableScale>
            ))}
          </View>
        </View>
      ) : null}

      {page.sources.length > 0 ? (
        <View style={[styles.sources, { borderTopColor: colors.border.default }]}>
          <Text variant="mono.small" color="tertiary" style={styles.indexTitle}>
            <Trans>SOURCES</Trans>
          </Text>
          {page.sources.map((source, i) => (
            <PressableScale
              key={i}
              onPress={() => setLink(source.url)}
              accessibilityRole="link"
              accessibilityLabel={t`${{ title: source.title }}, ${{ host: source.host }}`}
              accessibilityHint={t`Shows where it goes, then opens it`}
            >
              <View style={styles.source}>
                <Text variant="subheadline" style={[styles.sourceTitle, { color: colors.text.primary }]} numberOfLines={2}>
                  {source.title}
                </Text>
                <Text variant="mono.small" color="tertiary" numberOfLines={1}>
                  {source.host}
                </Text>
              </View>
            </PressableScale>
          ))}
        </View>
      ) : null}
      {link !== null ? <ConfirmLink url={link} onOpen={() => openConfirmed(link)} onClose={() => setLink(null)} /> : null}
    </View>
  );
}

/** A stat's value is set smaller as it gets longer, so "43 weeks" and "4× Platinum" fit a third of a phone's width without a cut. */
function statSize(value: string) {
  const n = [...value].length;
  if (n <= 5) return null;
  if (n <= 7) return { fontSize: 21, lineHeight: 26 };
  return n <= 9 ? { fontSize: 17, lineHeight: 22 } : { fontSize: 15, lineHeight: 20 };
}

/** One rise on the head as the page opens: the words ease up 10 pt into place. Nothing under Reduce Motion. */
function useRise() {
  const reduced = useReducedMotion();
  const v = useSharedValue(reduced ? 1 : 0);
  useEffect(() => {
    if (!reduced) v.value = withTiming(1, { duration: 420, easing: Easing.out(Easing.cubic) });
  }, [reduced, v]);
  return useAnimatedStyle(() => ({ opacity: v.value, transform: [{ translateY: (1 - v.value) * 10 }] }));
}

const styles = StyleSheet.create({
  page: { alignSelf: "stretch", gap: 20 },
  head: { gap: 14 },
  kicker: { letterSpacing: 1.4, fontWeight: "500" },
  title: { textTransform: "uppercase", letterSpacing: -1.2, fontSize: 42, lineHeight: 44, fontWeight: "700" },
  lede: { fontFamily: SERIF, fontSize: 19, lineHeight: 29 },
  credits: { lineHeight: 19 },
  art: { alignSelf: "stretch", borderRadius: 4, overflow: "hidden", borderWidth: StyleSheet.hairlineWidth * 2 },
  stats: { flexDirection: "row", flexWrap: "wrap", borderTopWidth: 2, borderBottomWidth: StyleSheet.hairlineWidth * 2, paddingVertical: 14, rowGap: 14 },
  stat: {
    flexGrow: 1,
    flexBasis: "30%",
    minWidth: 96,
    paddingHorizontal: 12,
    gap: 4,
    borderLeftWidth: StyleSheet.hairlineWidth * 2,
    borderLeftColor: "transparent",
  },
  statHalf: { flexBasis: "45%" },
  statValue: { fontSize: 26, lineHeight: 30, letterSpacing: -0.5 },
  statLabel: { fontSize: 10.5, lineHeight: 14, letterSpacing: 0.8 },
  index: { gap: 10 },
  caption: { letterSpacing: 1, fontSize: 9.5, marginTop: -12 },
  indexGrid: { flexDirection: "row", flexWrap: "wrap", columnGap: 16 },
  indexItem: { flexBasis: "47%", flexGrow: 1 },
  indexRow: { flexDirection: "row", alignItems: "baseline", gap: 8, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth * 2 },
  indexName: { flex: 1, minWidth: 0 },
  tab: { position: "absolute", top: -2, left: 0, width: 28, height: 3 },
  indexTitle: { letterSpacing: 1.4 },
  pills: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  pill: { borderBottomWidth: 2, paddingBottom: 2 },
  intro: { alignSelf: "stretch" },
  section: { borderTopWidth: StyleSheet.hairlineWidth * 2, paddingTop: 18, gap: 12 },
  sectionHead: { flexDirection: "row", alignItems: "baseline", gap: 12 },
  number: { width: 28 },
  sectionTitle: { flex: 1, minWidth: 0 },
  chevron: { width: 20, textAlign: "right" },
  sectionBody: { alignSelf: "stretch" },
  further: { gap: 10 },
  chip: { borderRadius: 999, borderWidth: StyleSheet.hairlineWidth * 2, paddingHorizontal: 14, paddingVertical: 9 },
  sources: { borderTopWidth: StyleSheet.hairlineWidth * 2, paddingTop: 18, gap: 4 },
  source: { paddingVertical: 8, gap: 2 },
  sourceTitle: { fontWeight: "500" },
});
