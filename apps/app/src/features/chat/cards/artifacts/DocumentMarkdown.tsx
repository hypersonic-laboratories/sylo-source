/**
 * DocumentMarkdown: a document's Markdown as a page to read. Headings (four sizes), paragraphs, lists as deep as they are written (bullets,
 * numbers, task boxes), tables, fenced code, quotes, rules and links, in the app's own type and colours, light and dark.
 *
 *   <DocumentMarkdown source={body} veil={colors.bg.canvas} />            the reader
 *   <DocumentMarkdown source={excerpt} veil={colors.bg.surface} blocks={5} />   a card's preview: its first five blocks
 *
 * - Plain and safe: it parses with `document` set (fx/markdown.ts), so raw HTML never reaches the screen as markup and an image is its
 *   words, never a fetch. Nothing here loads from the network. A link opens in the in-app browser if it is http(s), dials if it is tel:,
 *   and is not a link otherwise (fx/StreamingText `openLink`).
 * - One parser and one table as the chat's, so a table that scrolls there scrolls here: sideways on a phone when its columns cannot
 *   share the width at their narrowest, with the soft edge that says there is more.
 * - Every block is a real selectable <Text>, so Dynamic Type, VoiceOver and text selection work as they do everywhere. Headings are
 *   headings to a screen reader; a list item reads its number (a bullet is silent); a table reads cell by cell.
 */

import { t } from "@lingui/core/macro";
import { LinearGradient } from "expo-linear-gradient";
import { createContext, useContext, useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { useTheme } from "@/design";
import { space } from "@/design/tokens";
import type { TypeToken } from "@/design/typography";
import { SidewaysScroll } from "@/features/chat/SidewaysScroll";
import { FileLinks, openFileLink } from "@/fx/file-link";
import { type Block, parseBlocks, type TextBlock } from "@/fx/markdown";
import { type Ink, openLink, renderSpans, TableView, wellOn } from "@/fx/StreamingText";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Text } from "@/ui";

const HEADING: Record<1 | 2 | 3 | 4, TypeToken> = { 1: "title.1", 2: "title.2", 3: "title.3", 4: "headline" };
/** A card's page is small: its headings are one step down, so the first words of a long report still fit under its title. */
const COMPACT_HEADING: Record<1 | 2 | 3 | 4, TypeToken> = { 1: "title.3", 2: "headline", 3: "headline", 4: "subheadline.strong" };
/** Past 2× a document's headings stop growing: a long word in a title.1 broke inside itself at the largest sizes. */
const HEADING_CAP = 2;
const BULLETS = ["•", "◦", "▪"] as const;
/** A well's corners on the page (its code, its quotes): one size, the reader's own notices' (DocumentReader). */
const WELL_CORNER = 12;
const INDENT = 22;

export type DocumentMarkdownProps = {
  source: string;
  /** The colour under the text, for the table's soft edge. */
  veil: string;
  /** Only the first n blocks (a card's preview). */
  blocks?: number;
  selectable?: boolean;
  /** A card's preview: smaller headings, and nothing selectable (the page is one press target). */
  compact?: boolean;
  /**
   * The folder this document lies in, in the form a file link takes (`~/proj/docs`): a link in it to another file (`[next](b.md)`) is read from here, not from
   * the folder of the screen that opened it. Only the document's own links, never a card's preview.
   */
  linksFrom?: string;
};

/** Where a relative link to a file in this document is read from, set by the page that shows a whole file. */
const LinksFrom = createContext<string | undefined>(undefined);

/** What a tap on a link in the document does: the app's own, told the folder the document is in. */
function useOpen(): ((href: string) => void) | undefined {
  const from = useContext(LinksFrom);
  const openFile = useContext(FileLinks);
  return useMemo(
    () => (from === undefined ? undefined : (href: string) => (openFileLink(openFile, href, from) ? undefined : openLink(href))),
    [from, openFile],
  );
}

/** The space above a block: a section opens more air than a paragraph, a list's items sit together. */
function gapBefore(b: Block, prev: Block | undefined) {
  if (!prev) return 0;
  if (prev.kind === "h") return b.kind === "h" ? 8 : 10;
  if (b.kind === "h") return b.level <= 2 ? 32 : 24;
  if (b.kind === "li" && prev.kind === "li") return 8;
  if (b.kind === "li" || prev.kind === "li") return 14;
  if (prev.kind === "p" && prev.leadIn) return 6;
  if (b.kind === "hr" || prev.kind === "hr") return 24;
  if (b.kind === "code" || b.kind === "table" || prev.kind === "code" || prev.kind === "table") return 18;
  return 16;
}

/** A card's preview: the title and the lead, up to the first section under it, never ending on a heading or on a table the card would show half of. */
function preview(all: readonly Block[], limit: number): Block[] {
  const lead = all.findIndex((b, i) => i > 0 && b.kind === "h" && all.slice(0, i).some((x) => x.kind !== "h"));
  const cut = all.slice(0, Math.min(limit, lead < 0 ? all.length : lead));
  while (cut.length > 1 && (cut[cut.length - 1]?.kind === "h" || cut[cut.length - 1]?.kind === "table")) cut.pop();
  return cut;
}

export function DocumentMarkdown({ source, veil, blocks: limit, selectable = true, compact = false, linksFrom }: DocumentMarkdownProps) {
  const { colors } = useTheme();
  // a preview is given the start of a document, cut where it was
  const all = useMemo(() => parseBlocks(source, { document: true, partial: limit !== undefined }), [source, limit]);
  const shown = limit === undefined ? all : preview(all, limit);
  return (
    <LinksFrom.Provider value={linksFrom}>
      <View style={styles.column}>
        {shown.map((b, i) => (
          <View key={i} style={{ marginTop: gapBefore(b, shown[i - 1]) }}>
            <BlockView block={b} veil={veil} selectable={selectable} colors={colors} compact={compact} />
          </View>
        ))}
      </View>
    </LinksFrom.Provider>
  );
}

function BlockView({ block, veil, selectable, colors, compact }: { block: Block; veil: string; selectable: boolean; colors: Ink["colors"]; compact: boolean }) {
  switch (block.kind) {
    case "h":
      return <Heading block={block} colors={colors} selectable={selectable} compact={compact} />;
    case "p":
      return <Paragraph block={block} colors={colors} selectable={selectable} veil={veil} />;
    case "li":
      return <Item block={block} colors={colors} selectable={selectable} />;
    case "hr":
      return <View accessibilityRole="none" style={[styles.hr, { backgroundColor: colors.border.default }]} />;
    case "code":
      return <CodeBlock block={block} selectable={selectable} veil={veil} />;
    case "table":
      return <TableView block={block} color="primary" veil={veil} selectable={selectable} stickyFirst />;
  }
}

function Heading({
  block,
  colors,
  selectable,
  compact,
}: {
  block: Extract<Block, { kind: "h" }>;
  colors: Ink["colors"];
  selectable: boolean;
  compact: boolean;
}) {
  const variant = (compact ? COMPACT_HEADING : HEADING)[block.level];
  const open = useOpen();
  return (
    <Text variant={variant} accessibilityRole="header" selectable={selectable} maxFontSizeMultiplier={HEADING_CAP} lineBreakStrategyIOS="push-out">
      {renderSpans(block.spans, { variant, color: "primary", colors, open })}
    </Text>
  );
}

function Paragraph({ block, colors, selectable, veil }: { block: TextBlock & { kind: "p" }; colors: Ink["colors"]; selectable: boolean; veil: string }) {
  const { isDark } = useTheme();
  const open = useOpen();
  const ink: Ink = { variant: "body.long", color: block.quote ? "secondary" : "primary", colors, open };
  const text = (
    <Text variant="body.long" color={ink.color} selectable={selectable} lineBreakStrategyIOS="push-out" style={block.quote ? styles.quoteText : null}>
      {renderSpans(block.spans, ink)}
    </Text>
  );
  // a quote is a recessed well on the page, never a bar down its side
  return block.quote ? <View style={[styles.quote, { backgroundColor: wellOn(colors, isDark, veil) }]}>{text}</View> : text;
}

function Item({ block, colors, selectable }: { block: Extract<Block, { kind: "li" }>; colors: Ink["colors"]; selectable: boolean }) {
  useLanguageUpdates();
  const open = useOpen();
  const ink: Ink = { variant: "body.long", color: "primary", colors, open };
  const marker = block.ordered || block.task ? block.marker : BULLETS[Math.min(block.depth, BULLETS.length - 1)];
  const spoken = block.task ? (block.marker === "☑" ? t`Done` : t`Not done`) : block.ordered ? block.marker.replace(".", "") : undefined;
  return (
    <View style={[styles.item, { marginLeft: block.depth * INDENT }]}>
      <View style={[styles.marker, block.ordered ? styles.markerNumber : null]}>
        {/* a bullet says nothing to a screen reader; a number or a box does */}
        <Text
          variant="body.long"
          color={block.ordered ? "secondary" : "tertiary"}
          accessibilityLabel={spoken}
          importantForAccessibility={spoken ? "yes" : "no"}
          aria-hidden={spoken ? undefined : true}
          style={styles.tabular}
        >
          {marker}
        </Text>
      </View>
      <Text variant="body.long" selectable={selectable} lineBreakStrategyIOS="push-out" style={styles.itemText}>
        {renderSpans(block.spans, ink)}
      </Text>
    </View>
  );
}

function CodeBlock({ block, selectable, veil }: { block: Extract<Block, { kind: "code" }>; selectable: boolean; veil: string }) {
  const { colors, isDark } = useTheme();
  return (
    <View style={[styles.code, { backgroundColor: wellOn(colors, isDark, veil) }]}>
      {block.lang ? (
        <Text variant="caption" color="tertiary" style={styles.codeLang} accessible={false}>
          {block.lang}
        </Text>
      ) : null}
      <SidewaysScroll showsHorizontalScrollIndicator={false} style={styles.sideways} contentContainerStyle={styles.codeScroll}>
        <Text variant="mono.small" selectable={selectable}>
          {block.code || " "}
        </Text>
      </SidewaysScroll>
    </View>
  );
}

/** The foot of a clipped preview: the page fades into the card, so a cut is a fade, not an edge. */
export function Fade({ color, height = 44 }: { color: string; height?: number }) {
  const zero = color.startsWith("#") && color.length === 7 ? `${color}00` : "transparent";
  return <LinearGradient pointerEvents="none" colors={[zero, color]} style={[styles.fade, { height }]} />;
}

const styles = StyleSheet.create({
  column: { alignSelf: "stretch" },
  hr: { height: StyleSheet.hairlineWidth * 2, alignSelf: "stretch" },
  quote: { borderRadius: WELL_CORNER, borderCurve: "continuous", paddingHorizontal: space[14], paddingVertical: space[10] },
  quoteText: { fontStyle: "italic" },
  item: { flexDirection: "row", alignItems: "flex-start" },
  marker: { width: 20, alignItems: "flex-start" },
  markerNumber: { width: 28 },
  itemText: { flex: 1, minWidth: 0 },
  tabular: { fontVariant: ["tabular-nums"] },
  code: { borderRadius: WELL_CORNER, overflow: "hidden", alignSelf: "stretch" },
  codeLang: { paddingHorizontal: 14, paddingTop: 10 },
  codeScroll: { paddingHorizontal: 14, paddingVertical: 12 },
  // as tall as the code: a sideways scroller's default flexGrow 1 grows a transcript row on Android without end (fx/StreamingText)
  sideways: { flexGrow: 0 },
  fade: { position: "absolute", left: 0, right: 0, bottom: 0 },
});
