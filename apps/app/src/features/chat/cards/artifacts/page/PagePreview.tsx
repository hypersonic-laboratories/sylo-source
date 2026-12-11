/**
 * PagePreview: a page's first look on a card in the chat, drawn from the head of its excerpt (which a card has, and which may stop inside the
 * head): a strip of the page's drawing, its kicker, its title with the accent, and the start of its lede. The same parts as PageView, smaller;
 * nothing tappable (the card is one press target), and the card's own fade clips it.
 */
import type { PageRead } from "@sylo/protocol/client/doc-page";
import { Platform, Text as RNText, StyleSheet, View } from "react-native";

import { face, type Scheme, useTheme } from "@/design";
import { usePagePicture } from "@/features/mepedia/pictures";
import { Text } from "@/ui";

import { PageArt } from "./PageArt";
import { paletteOf, seedOf, toneOf } from "./tones";

const SERIF = Platform.select({ ios: "Georgia", android: "serif", default: 'Georgia, "Times New Roman", serif' });

/** The wash a page's card is fading into. */
export const pagePaper = (read: PageRead, scheme: Scheme): string => paletteOf(scheme, toneOf(read.page.tone, read.page.title)).paper;

/** `docId` is the document the page is: the picture of its subject, when the server has kept one, is looked up by it. */
export function PagePreview({ read, docId }: { read: PageRead; docId?: string }) {
  const picture = usePagePicture(docId ?? "");
  const { colors, scheme } = useTheme();
  const { page } = read;
  const tone = paletteOf(scheme as Scheme, toneOf(page.tone, page.title));
  const lead = page.accent !== undefined ? page.title.slice(0, page.title.length - page.accent.length) : page.title;
  const last = page.accent !== undefined ? page.title.slice(page.title.length - page.accent.length) : "";
  return (
    <View style={[styles.box, { backgroundColor: tone.paper }]}>
      <View style={styles.art}>
        <PageArt template={page.template} seed={seedOf(page.title)} tone={tone} height={110} picture={picture} />
      </View>
      {page.kicker ? (
        <Text variant="mono.small" numberOfLines={1} style={[styles.kicker, { color: tone.text }]}>
          {page.kicker.toUpperCase()}
        </Text>
      ) : null}
      <Text variant="title.2" numberOfLines={3} style={[styles.title, { color: colors.text.primary }]} lineBreakStrategyIOS="push-out">
        {lead}
        {last ? <RNText style={{ color: tone.text, ...face("700") }}>{last}</RNText> : null}
      </Text>
      {page.lede ? (
        <Text variant="subheadline" numberOfLines={4} style={[styles.lede, { color: colors.text.secondary }]}>
          {page.lede.replace(/\*/g, "")}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: 8, padding: 14, paddingBottom: 18 },
  art: { borderRadius: 8, overflow: "hidden", marginBottom: 4 },
  kicker: { fontSize: 10.5, lineHeight: 14, letterSpacing: 1.2 },
  title: { textTransform: "uppercase", letterSpacing: -0.4, fontWeight: "700" },
  lede: { fontFamily: SERIF, lineHeight: 21 },
});
