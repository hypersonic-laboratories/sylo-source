/**
 * DocumentCard: a document Sylo wrote (a report, a letter, notes), in the chat, to open and read. It never waits on you: Sylo's work to
 * look at (`shape="card"`, 24), and tapping it opens the reader (./dock.ts: beside the chat on a wide desktop, full screen elsewhere).
 *
 *   ╭──────────────────────────────────────╮
 *   │ ┌──────────────────────────────────┐ │
 *   │ │ The 5 best laptops for AI        │ │   the page, drawn from the document's own first words, fading out
 *   │ │ developers in 2026               │ │
 *   │ │ Five laptops compared on weight… │ │
 *   │ └──────────────────────────────────┘ │
 *   │ ▭MD  AI dev laptops 2026 compa…   ⋯  │   the file: its tile, its title, "Written by Sylo · 2 pages", and its own menu
 *                                                (a web page's tile says HTML, and its page shows its words, never its tags: ./html.ts)
 *   ╰──────────────────────────────────────╯
 *
 * - The page and the file row are one press target (`pressLarge` .98), so the press moves the surface with the words. The ⋯ is its own
 *   44 pt target beside it: Share, a Markdown file, Save to Drive. A card is never a button inside a button.
 * - The page is the document's own first lines: the excerpt is its Markdown source (rule 428), drawn by the safe renderer in the app's type on
 *   the canvas, in both themes, clipped to a few lines with a fade: a real excerpt, not bars. A document that has no words yet shows its title.
 * - Three states besides whole. Still being written: the card shows from its first words and opens a reader that follows the text. Not finished: it says so and still opens, to
 *   what was written. No longer kept (deleted, or released because it was never saved): it is muted and says so; opening it says why.
 * - One element for VoiceOver: "{title}, Markdown, 2 pages", hint "Opens the document"; the ⋯ is its own "More" button.
 */

import { plural, t } from "@lingui/core/macro";
import { readPage } from "@sylo/protocol/client/doc-page";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { useMemo, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { radius, type Scheme, useTheme } from "@/design";
import { keepFromChat } from "@/features/library/keep";
import { useLanguageUpdates } from "@/i18n/Provider";
import type { DocumentArtifact } from "@/mock/cards/types";
import { GlassIconButton, PressableScale, Text } from "@/ui";
import { savedLine } from "@/ui/saveFile";
import { Toast } from "@/ui/Toast";
import { CardShell, type ReceiptSpec } from "../CardShell";
import { unbroken } from "../parts";
import type { ArtifactCardProps } from "../props";
import { DocumentMarkdown, Fade } from "./DocumentMarkdown";
import { openDocument } from "./dock";
import { saveDocument, sendDocument, shareDocument } from "./documentExport";
import { fetchBody, useRemoved } from "./documents";
import { htmlPreview } from "./html";
import { useFresh } from "./kit";
import { PagePreview, pagePaper } from "./page/PagePreview";
import { type MenuItem, ReaderMenu } from "./ReaderMenu";
import { artifactSource } from "./source";

const NONE = {} as Record<never, ReceiptSpec>;
/** The page's tallest: the first lines of the excerpt as the document draws them, then the fade; a short excerpt is a shorter page. */
const PAGE_MAX = 156;
/** How many blocks of the excerpt are drawn: the rest would only sit under the fade. */
const PAGE_BLOCKS = 6;
const sym = (ios: string, material: string) => ({ ios, android: material, web: material }) as SymbolViewProps["name"];

export const pagesWord = (n: number) => plural(n, { one: "# page", other: "# pages" });
/** The format on the file's tile: "MD", "PDF", "DOC". */
const tile = (f: DocumentArtifact["format"]) => (f === "Markdown" ? "MD" : f === "HTML" ? "HTML" : f === "SVG" ? "SVG" : f === "Doc" ? "DOC" : "PDF");
/** The format as VoiceOver says it: "HTML" would be spelled out. */
const spoken = (f: DocumentArtifact["format"]) => (f === "HTML" ? t`web page` : f === "SVG" ? t`drawing` : f);

export function DocumentCard({ turn, artifact: doc, at, name }: ArtifactCardProps<DocumentArtifact>) {
  useLanguageUpdates();
  const { colors, scheme } = useTheme();
  const fresh = useFresh(at);
  const removed = useRemoved(doc.id);
  const [note, setNote] = useState<string | null>(null);
  const state = removed ? "gone" : (doc.state ?? "ready");
  const pages = pagesWord(doc.pages);
  // a document whose first words are a page's head draws as that page's first look
  const isHtml = doc.format === "HTML";
  // a drawing's excerpt is its source: the card says its name, never the XML
  const isSvg = doc.format === "SVG";
  const head = useMemo(() => (isHtml ? undefined : readPage(doc.excerpt)), [doc.excerpt, isHtml]);
  // a web page's excerpt is its source: the card shows its words (title and visible text), never the tags
  const words = useMemo(() => (isHtml ? htmlPreview(doc.excerpt, doc.title) : undefined), [doc.excerpt, doc.title, isHtml]);

  const second =
    state === "writing"
      ? t`${name} is writing…`
      : state === "failed"
        ? t`Didn’t finish writing`
        : state === "gone"
          ? removed
            ? t`Deleted`
            : t`No longer kept`
          : t`Written by ${name} · ${pages}`;
  const ready = state === "ready";
  const items: MenuItem[] = [
    {
      key: "share",
      label: t`Share`,
      icon: sym("square.and.arrow.up", "ios_share"),
      run: () => act((body) => shareDocument(doc.title, body, scheme, isSvg ? "svg" : isHtml)),
    },
    {
      key: "file",
      label: isSvg ? t`SVG file` : isHtml ? t`HTML file` : t`Markdown file`,
      icon: sym("doc.text", "description"),
      run: () => act((body) => sendDocument(doc.title, body, isSvg ? "svg" : isHtml ? "html" : "markdown", scheme)),
    },
    {
      key: "save",
      label: Platform.OS === "web" ? t`Download` : t`Save to Files`,
      icon: sym("folder", "folder"),
      run: () =>
        act(async (body) => {
          const out = await saveDocument(doc.title, body, isSvg ? "svg" : isHtml ? "html" : "pdf", scheme);
          setNote(savedLine(out));
        }),
    },
    {
      key: "keep",
      label: t`Save to Drive`,
      icon: sym("tray.and.arrow.down", "bookmark_add"),
      run: () =>
        act(async (body) => {
          keepFromChat(turn.id, doc.id, body);
          void artifactSource.keep(doc.id, true);
          setNote(t`Saved to your Drive`);
          return "shared";
        }),
    },
  ];
  /** The words aren't on the card (a body is fetched by id), so an action on the card asks for them first. */
  function act(run: (body: string) => Promise<unknown>) {
    void fetchBody(doc).then((body) => (body === null ? setNote(t`Couldn’t open the document. Try again.`) : run(body)));
  }

  return (
    <>
      <CardShell<never> outcome={null} receipts={NONE} fresh={fresh} shape="card" pad={12}>
        <View style={state === "gone" ? styles.muted : null}>
          <PressableScale
            pressScale="pressLarge"
            onPress={() => openDocument(turn.id, doc.id)}
            accessibilityRole="button"
            accessibilityLabel={
              state === "ready"
                ? t`${{ title: doc.title }}, ${{ kind: spoken(doc.format) }}, ${pages}`
                : t`${{ title: doc.title }}, ${{ kind: spoken(doc.format) }}, ${pages}, ${second}`
            }
            accessibilityHint={t`Opens the document`}
          >
            <View
              style={[
                styles.page,
                head !== undefined ? styles.poster : null,
                { backgroundColor: head !== undefined ? pagePaper(head, scheme as Scheme) : colors.bg.canvas, borderColor: colors.border.subtle },
              ]}
              accessible={false}
            >
              {words !== undefined ? (
                <>
                  <Text variant="title.3" numberOfLines={3} lineBreakStrategyIOS="push-out">
                    {unbroken(words.heading, true)}
                  </Text>
                  {words.text !== "" ? (
                    <Text variant="subheadline" color="secondary" numberOfLines={5}>
                      {words.text}
                    </Text>
                  ) : null}
                </>
              ) : doc.excerpt.trim() === "" || isSvg ? (
                <Text variant="title.3" numberOfLines={3} lineBreakStrategyIOS="push-out">
                  {unbroken(doc.title, true)}
                </Text>
              ) : head !== undefined ? (
                <PagePreview read={head} docId={doc.id} />
              ) : (
                <DocumentMarkdown source={doc.excerpt} veil={colors.bg.canvas} blocks={PAGE_BLOCKS} selectable={false} compact />
              )}
              <Fade color={head !== undefined ? pagePaper(head, scheme as Scheme) : colors.bg.canvas} />
            </View>
            <View style={styles.file}>
              <View style={[styles.tile, { backgroundColor: colors.bg.sunken, borderColor: colors.border.default }]}>
                <Text variant="caption2" maxFontSizeMultiplier={1} color="secondary" style={styles.tileText}>
                  {head !== undefined ? "PAGE" : tile(doc.format)}
                </Text>
              </View>
              <View style={styles.words}>
                <Text variant="subheadline.strong" numberOfLines={2} lineBreakStrategyIOS="push-out">
                  {unbroken(doc.title, true)}
                </Text>
                <Text variant="footnote" color="secondary">
                  {second}
                </Text>
              </View>
              {/* room for the ⋯, which is a target of its own beside the press target */}
              <View style={styles.more} />
            </View>
          </PressableScale>
          {ready ? (
            <View style={styles.menu}>
              <ReaderMenu label={t`Document options`} items={items}>
                {({ ref, open, expanded }) => (
                  <View ref={ref} collapsable={false} accessibilityState={{ expanded }}>
                    <GlassIconButton symbol="ellipsis" fallback="more_horiz" label={t`More`} hint={t`Options for ${{ title: doc.title }}`} onPress={open} />
                  </View>
                )}
              </ReaderMenu>
            </View>
          ) : (
            <SymbolView
              name={sym(
                state === "writing" ? "pencil" : state === "failed" ? "exclamationmark.circle" : "clock.arrow.circlepath",
                state === "writing" ? "edit" : state === "failed" ? "error" : "history",
              )}
              size={18}
              tintColor={colors.text.tertiary}
              style={styles.stateIcon}
            />
          )}
        </View>
      </CardShell>
      <Toast message={note} onDone={() => setNote(null)} bottom={96} />
    </>
  );
}

const styles = StyleSheet.create({
  muted: { opacity: 0.62 },
  page: {
    maxHeight: PAGE_MAX,
    minHeight: 92,
    borderRadius: radius.row,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth * 2,
    padding: 14,
    gap: 6,
    overflow: "hidden",
  },
  poster: { maxHeight: 300, padding: 0, gap: 0 },
  file: { flexDirection: "row", alignItems: "center", gap: 12, paddingTop: 12, paddingHorizontal: 4 },
  tile: {
    width: 36,
    height: 44,
    borderRadius: 7,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth * 2,
    alignItems: "center",
    justifyContent: "flex-end",
    paddingBottom: 6,
  },
  tileText: { fontWeight: "700" },
  words: { flex: 1, minWidth: 0, gap: 2 },
  more: { width: 44, height: 44 },
  menu: { position: "absolute", right: 0, bottom: -4 },
  stateIcon: { position: "absolute", right: 14, bottom: 14, width: 18, height: 18 },
});
