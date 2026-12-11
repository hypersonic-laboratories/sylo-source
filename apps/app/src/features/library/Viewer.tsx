/**
 * Viewer: the item itself, at reading size (its page, the web's preview pane, and Space's preview).
 *
 *   document   its pages, paper in both themes, each a sheet with "Page 2 of 6" between them; the
 *              words set at reading size (they grow with Dynamic Type: this is the thing, not a picture)
 *   code       Chat's code view (line numbers, the colours, Copy), unfolded
 *   email      who, when, the subject and the words; each attachment opens its own item
 *   receipt    the slip, larger: merchant, its lines, the total, how it was paid
 *   photo      the photo, to pinch and double tap into (Zoomable)
 *   link       the site's letter, the title, what's there, the address (Open is the page's button)
 *
 * The paper's ink is the light scheme's (a page is white in dark mode too, as Files and Preview show
 * a PDF); everything around it follows the theme.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { readPage } from "@sylo/protocol/client/doc-page";
import { Image } from "expo-image";
import { type Href, router } from "expo-router";
import { SymbolView } from "expo-symbols";
import { Fragment, type RefObject, useEffect, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import type { NativeGesture } from "react-native-gesture-handler";
import { useAskAgainWhenOpen } from "@/core/chat/ask-again";
import { isSvgDocument } from "@/core/files/kind";
import { colors as palette, p as prim, radius, useTheme } from "@/design";
import { CodeView } from "@/features/chat/cards/artifacts/CodeView";
import { DocumentMarkdown } from "@/features/chat/cards/artifacts/DocumentMarkdown";
import { HtmlPage } from "@/features/chat/cards/artifacts/HtmlPage";
import { htmlPreview } from "@/features/chat/cards/artifacts/html";
import { PagePreview } from "@/features/chat/cards/artifacts/page/PagePreview";
import { PageView } from "@/features/chat/cards/artifacts/page/PageView";
import { LANGUAGE_NAME } from "@/features/chat/cards/artifacts/syntax";
import { unbroken } from "@/features/chat/cards/parts";
import { useLanguageUpdates } from "@/i18n/Provider";
import { KindDisc, LetterDisc, PressableScale, Text } from "@/ui";
import type { ScrollViewInstance } from "@/ui/rn-refs";
import { Tear } from "./Face";
import { asksForBody, markdownSource } from "./markdown-reading";
import { usePhotoImage } from "./photo";
import { StoredViewer } from "./StoredViewer";
import { librarySource } from "./source";
import { useLibrary } from "./store";
import { offerThumb } from "./thumb/thumbs";
import type { DocumentItem, EmailItem, LibraryItem, LinkItem, PhotoItem, ReceiptItem } from "./types";
import { dayAtTime, labelled, nameAndSize, pageOf, paidWith, RECEIPT_GLYPH, receiptState } from "./words";
import { Zoomable } from "./Zoomable";

const PAPER = palette.light;

/**
 * `compact`: the wide web's preview pane, where the thing shares the column with its name and its
 * actions: a document shows its first page (Space shows them all), code its first lines (folded).
 */
export function Viewer({
  item,
  width,
  now,
  zoom,
  compact = false,
  scroller,
  onZoomed,
  player,
}: {
  item: LibraryItem;
  width: number;
  now: number;
  zoom?: number;
  compact?: boolean;
  /** The screen's scroll view, for a page's index to scroll. */
  scroller?: RefObject<ScrollViewInstance | null>;
  /** A picture says when it is zoomed in, so a pager around it can hold still while a finger moves the picture. */
  onZoomed?: (zoomed: boolean) => void;
  /** The native gesture of a video's player, which the stage's own gestures wait on. */
  player?: NativeGesture;
}) {
  switch (item.kind) {
    case "document":
      // a stored file, and an SVG written as a document, are drawn as the picture they are (never as their source)
      if (item.remote?.kind === "file" || isSvgDocument(item)) return <StoredViewer item={item} width={width} compact={compact} player={player} />;
      if (item.document.format === "Code") return <CodeViewer item={item} width={width} folded={compact} />;
      if (item.document.format === "HTML") return <HtmlViewer item={item} width={width} folded={compact} />;
      if (item.document.format === "Markdown") return <MarkdownViewer item={item} width={width} folded={compact} scroller={scroller} />;
      return <Pages item={item} width={width} first={compact} />;
    case "email":
      return <EmailViewer item={item} now={now} />;
    case "receipt":
      return <ReceiptViewer item={item} width={width} now={now} />;
    case "photo":
      return <PhotoViewer item={item} width={width} zoom={zoom} onZoomed={onZoomed} />;
    case "link":
      return <LinkViewer item={item} />;
  }
}

// ───────────────────────────────────────── a document's pages

type Block = { heading: boolean; text: string };

/** Pages split by a line of three dashes; paragraphs by blank lines; "# " a heading. */
export function pagesOf(body: string): Block[][] {
  return body.split(/\n---\n/).map((page) =>
    page
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => (p.startsWith("# ") ? { heading: true, text: p.slice(2).trim() } : { heading: false, text: p })),
  );
}

function Pages({ item, width, first = false }: { item: DocumentItem; width: number; first?: boolean }) {
  useLanguageUpdates();
  const { elevation } = useTheme();
  const all = pagesOf(item.document.body);
  const pages = first ? all.slice(0, 1) : all;
  const total = all.length;
  // a sheet's margin follows its width: a phone's column reads 20 in, a wide pane 32
  const pad = width >= 520 ? 32 : 20;
  return (
    <View style={styles.pages}>
      {pages.map((blocks, i) => (
        <Fragment key={i}>
          {pages.length > 1 && i > 0 ? (
            <Text variant="caption" color="tertiary" align="center" style={styles.tabular}>
              {pageOf(i + 1, pages.length)}
            </Text>
          ) : null}
          <View
            style={[styles.sheet, { padding: pad, backgroundColor: PAPER.bg.surface, boxShadow: `${elevation.thumb}, inset 0 0 0 1px ${PAPER.border.subtle}` }]}
            accessibilityLabel={pages.length > 1 ? pageOf(i + 1, pages.length) : undefined}
          >
            {blocks.map((b, j) =>
              b.heading ? (
                <Text key={j} variant="title.3" accessibilityRole="header" selectable lineBreakStrategyIOS="push-out" style={{ color: PAPER.text.primary }}>
                  {b.text}
                </Text>
              ) : (
                <Text key={j} variant="callout" selectable lineBreakStrategyIOS="push-out" style={{ color: PAPER.text.primary }}>
                  {/* a line never starts with its "·", and a number keeps its unit */}
                  {unbroken(b.text, true)}
                </Text>
              ),
            )}
          </View>
        </Fragment>
      ))}
      {first && all.length > 1 ? (
        <Text variant="caption" color="tertiary" align="center" style={styles.tabular}>
          {t`Page 1 of ${total}\u00A0· Space shows them all`}
        </Text>
      ) : null}
    </View>
  );
}

// ───────────────────────────────────────── a web page

/**
 * A web page kept in the Library: the page itself in its frame, in the pane (no script runs there) as on its own screen (the whole source is fetched by id for one your Sylo
 * wrote; a page kept from Chat holds it). Until the source is here, the page's words, as its face shows them. What makes a document a page is
 * decided at the door (stored.ts), so a page written before pages had a format of their own is drawn the same way.
 */
function HtmlViewer({ item, width, folded = false }: { item: DocumentItem; width: number; folded?: boolean }) {
  const { colors } = useTheme();
  const remoteId = item.remote?.kind === "document" ? item.remote.id : undefined;
  const [fetched, setFetched] = useState<{ id: string; text: string } | undefined>(undefined);
  const loaded = remoteId === undefined ? item.document.body : fetched !== undefined && fetched.id === remoteId ? fetched.text : undefined;
  // a page opened is in hand: its thumbnail is made of it, with no read, if the item has no current one
  useEffect(() => {
    if (loaded !== undefined && loaded !== "") offerThumb(item, loaded);
    // the page as it is now
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, item.id, item.contentOf]);
  useEffect(() => {
    if (remoteId === undefined) return;
    let live = true;
    // the pane rests a moment on a selection before it asks (an arrow key held down asks for none); a screen of its own asks at once
    const timer = setTimeout(
      () => {
        void librarySource.documentBody(remoteId).then((answer) => {
          if (live && answer.kind === "text") setFetched({ id: remoteId, text: answer.text });
        });
      },
      folded ? 250 : 0,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [remoteId, folded]);
  if (loaded === undefined) {
    const w = htmlPreview(item.document.excerpt, item.title);
    // the excerpt stands in the page's own frame, so the page takes its place without the box jumping to another height
    return (
      <View style={[styles.htmlPage, { width, height: folded ? 380 : 560, borderColor: colors.border.subtle }]}>
        <View style={[styles.words, styles.excerpt]}>
          <Text variant="title.3">{unbroken(w.heading, true)}</Text>
          {w.text !== "" ? (
            <Text variant="body" color="secondary" numberOfLines={folded ? 8 : undefined}>
              {w.text}
            </Text>
          ) : null}
        </View>
      </View>
    );
  }
  return (
    <View style={[styles.htmlPage, { width, height: folded ? 380 : 560, borderColor: colors.border.subtle }]}>
      {/* the pane (folded) draws the page and runs none of it: a selection is not an opening. Its own screen runs it, as a page Sylo wrote is run */}
      <HtmlPage html={loaded} title={item.title} scripts={!folded} />
    </View>
  );
}

/** A written document: its Markdown as the chat's reader draws it, on the pane's own ground (it follows light and dark), its first blocks when folded. */
function MarkdownViewer({
  item,
  width,
  folded = false,
  scroller,
}: {
  item: DocumentItem;
  width: number;
  folded?: boolean;
  scroller?: RefObject<ScrollViewInstance | null>;
}) {
  const { colors } = useTheme();
  // a document your Sylo wrote has only its excerpt here (the Library's body is a few plain words, never drawn): the page's head is read from that, and
  // the whole text is fetched when the document opens and the excerpt is not all of it (./markdown-reading); a sample has all of it
  const remoteId = item.remote?.kind === "document" ? item.remote.id : undefined;
  const held = remoteId === undefined ? item.document.body : item.document.excerpt;
  const isPage = useMemo(() => readPage(held) !== undefined, [held]);
  const [fetched, setFetched] = useState<{ id: string; text: string } | undefined>(undefined);
  // the text belongs to the document it was fetched for: stepping to another one never draws the last one's
  const loaded = fetched !== undefined && fetched.id === remoteId ? fetched.text : undefined;
  const [attempt, setAttempt] = useState(0);
  // the ask's outcome for this document: a passing failure is asked for again (rule 444, core/chat/ask-again.ts), `not_found` is final
  const [asked, setAsked] = useState<{ id: string; phase: "loading" | "failed" | "ready" | "gone" } | undefined>(undefined);
  const fetching = remoteId !== undefined && asksForBody(item, folded, isPage);
  useEffect(() => {
    if (!fetching || remoteId === undefined) return;
    let live = true;
    setAsked({ id: remoteId, phase: "loading" });
    void librarySource.documentBody(remoteId).then((answer) => {
      if (!live) return;
      if (answer.kind === "text") {
        setFetched({ id: remoteId, text: answer.text });
        setAsked({ id: remoteId, phase: "ready" });
      } else setAsked({ id: remoteId, phase: answer.kind === "refused" && answer.code === "not_found" ? "gone" : "failed" });
    });
    return () => {
      live = false;
    };
  }, [fetching, remoteId, item.document.excerpt, attempt]);
  useAskAgainWhenOpen(
    fetching && asked?.id === remoteId ? asked.phase : "idle",
    () => setAttempt((n) => n + 1),
    (opened) => librarySource.onOpen("documents", opened),
  );
  const waiting = fetching && isPage && loaded === undefined;
  const source = markdownSource(item, loaded);
  const page = useMemo(() => readPage(source), [source]);
  // a document that opens with a page's head is a page: its first look when folded, the whole page otherwise (a head with no end is not drawn as one)
  if (page !== undefined && (folded || waiting || !page.open)) {
    return (
      <View style={{ width }}>{folded ? <PagePreview read={page} docId={remoteId} /> : <PageView read={page} scroller={scroller} docId={remoteId} />}</View>
    );
  }
  return (
    <View style={{ width }}>
      <DocumentMarkdown source={source} veil={colors.bg.canvas} blocks={folded ? 8 : undefined} />
    </View>
  );
}

// ───────────────────────────────────────── code

/** The most of a data document the viewer asks for to draw as code (a larger one is shown by its first lines, as a stored file is cut). */
const CODE_MAX_BYTES = 2_000_000;

function CodeViewer({ item, width, folded = false }: { item: DocumentItem; width: number; folded?: boolean }) {
  const [open, setOpen] = useState(!folded);
  const language = item.document.language ?? "python";
  // data filed as a note holds only its excerpt in the list: when that is not all of it, the rest is asked for (as a page's is) and shown in its place
  const remoteId =
    item.remote?.kind === "document" && item.file.bytes > new TextEncoder().encode(item.document.body).length && item.file.bytes <= CODE_MAX_BYTES
      ? item.remote.id
      : undefined;
  const [fetched, setFetched] = useState<{ id: string; text: string } | undefined>(undefined);
  useEffect(() => {
    if (remoteId === undefined) return;
    let live = true;
    const timer = setTimeout(
      () => {
        void librarySource.documentBody(remoteId).then((answer) => {
          if (live && answer.kind === "text") setFetched({ id: remoteId, text: answer.text });
        });
      },
      folded ? 250 : 0,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [remoteId, folded]);
  const code = remoteId !== undefined && fetched?.id === remoteId ? fetched.text : item.document.body;
  return (
    <View style={{ width }}>
      <CodeView
        code={code}
        language={language}
        filename={item.file.name}
        label={LANGUAGE_NAME[language]}
        corner={radius.row}
        foldAt={folded ? 12 : 60}
        open={open}
        onToggle={() => setOpen((o) => !o)}
      />
    </View>
  );
}

// ───────────────────────────────────────── an email

function EmailViewer({ item, now }: { item: EmailItem; now: number }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const e = item.email;
  const items = useLibrary((s) => s.items);
  const rows: [string, string][] = [
    [t`From`, e.from],
    [t`To`, e.to.map((p) => p.name).join(", ")],
    ...(e.cc?.length ? ([[t`Cc`, e.cc.map((p) => p.name).join(", ")]] as [string, string][]) : []),
    [t`Sent`, dayAtTime(e.sentAt, now)],
  ];
  return (
    <View style={[styles.mail, { backgroundColor: colors.bg.surface, borderColor: colors.border.subtle }]}>
      {rows.map(([label, value]) => (
        <View key={label} style={styles.mailRow} accessible accessibilityLabel={labelled(label, value)}>
          <Text variant="footnote" color="tertiary" style={styles.mailLabel}>
            {label}
          </Text>
          <Text variant="footnote" style={styles.flexShrink}>
            {value}
          </Text>
        </View>
      ))}
      <View style={[styles.hair, { backgroundColor: colors.separator }]} />
      <Text variant="headline" accessibilityRole="header" selectable>
        {e.subject}
      </Text>
      <Text variant="body" selectable lineBreakStrategyIOS="push-out">
        {e.body}
      </Text>
      {e.attachments?.length ? (
        <>
          <View style={[styles.hair, { backgroundColor: colors.separator }]} />
          <View style={styles.attachments}>
            {e.attachments.map((a) => {
              const kept = a.item && items.some((i) => i.id === a.item);
              const row = (
                <View style={styles.attachment}>
                  <SymbolView
                    name={{ ios: "paperclip", android: "attach_file", web: "attach_file" }}
                    size={15}
                    tintColor={colors.text.secondary}
                    weight="medium"
                  />
                  <Text variant="subheadline" numberOfLines={1} style={[styles.flexShrink, kept ? { color: colors.text.link } : null]}>
                    {a.name}
                  </Text>
                  <Text variant="footnote" color="tertiary" style={styles.tabular}>
                    {a.size}
                  </Text>
                  {kept ? (
                    <SymbolView
                      name={{ ios: "chevron.right", android: "chevron_right", web: "chevron_right" }}
                      size={12}
                      weight="semibold"
                      tintColor={colors.text.tertiary}
                    />
                  ) : null}
                </View>
              );
              return kept ? (
                <PressableScale
                  key={a.name}
                  onPress={() => router.push(`/file/${encodeURIComponent(a.item ?? "")}` as Href)}
                  accessibilityRole="link"
                  accessibilityLabel={nameAndSize(a.name, a.size)}
                  accessibilityHint={t`Opens it in your Drive`}
                  style={styles.attachmentHit}
                >
                  {row}
                </PressableScale>
              ) : (
                <View key={a.name} style={styles.attachmentHit} accessible accessibilityLabel={nameAndSize(a.name, a.size)}>
                  {row}
                </View>
              );
            })}
          </View>
        </>
      ) : null}
    </View>
  );
}

// ───────────────────────────────────────── a receipt: the slip, at reading size

function ReceiptViewer({ item, width, now }: { item: ReceiptItem; width: number; now: number }) {
  useLanguageUpdates();
  const r = item.receipt;
  const totalLabel = r.status === "due" ? t`Amount due` : t`Total`;
  const totalValue = `${r.total.display} ${r.total.currency}`;
  const w = Math.min(width, 400);
  const state = receiptState(item, now);
  const ink = { color: PAPER.text.primary };
  const muted = { color: PAPER.text.secondary };
  return (
    <View style={[styles.slipWrap, { width: w }]}>
      <View
        style={[
          styles.slip,
          {
            backgroundColor: PAPER.bg.surface,
            boxShadow: `0 1px 3px rgba(24,28,50,.12), inset 1px 1px 0 0 ${PAPER.border.subtle}, inset -1px 0 0 0 ${PAPER.border.subtle}`,
          },
        ]}
      >
        <View style={styles.slipHead}>
          <KindDisc kind={RECEIPT_GLYPH[r.category]} size={40} />
          <View style={styles.flexShrink}>
            <Text variant="title.3" style={ink} accessibilityRole="header">
              {r.merchant}
            </Text>
            {r.site ? (
              <Text variant="footnote" style={muted}>
                {r.site}
              </Text>
            ) : null}
          </View>
        </View>
        {state || r.reference ? (
          <Text variant="footnote" style={[r.status === "due" ? { color: prim.amberInk, fontWeight: "600" } : muted, styles.tabular]}>
            {[state, r.reference].filter(Boolean).join(" · ")}
          </Text>
        ) : null}
        <View style={[styles.dash, { borderColor: PAPER.border.strong }]} />
        {r.lines.map((l) => (
          <View key={l.label} style={styles.slipRow} accessible accessibilityLabel={labelled(l.label, l.value)}>
            <Text variant="subheadline" style={[muted, styles.slipLabel]}>
              {l.label}
            </Text>
            <Text variant="subheadline" style={[ink, styles.slipValue, styles.tabular]}>
              {l.value}
            </Text>
          </View>
        ))}
        <View style={[styles.dash, { borderColor: PAPER.border.strong }]} />
        <View style={styles.slipRow} accessible accessibilityLabel={labelled(totalLabel, totalValue)}>
          <Text variant="headline" style={[ink, styles.slipLabel]}>
            {totalLabel}
          </Text>
          <Text variant="title.3" style={[ink, styles.slipValue, styles.tabular]}>
            {r.total.display}
          </Text>
        </View>
        {r.paidWith ? (
          <View style={styles.slipRow} accessible accessibilityLabel={paidWith(r.paidWith)}>
            <Text variant="footnote" style={[muted, styles.slipLabel]}>
              <Trans>Paid with</Trans>
            </Text>
            <Text variant="footnote" style={[muted, styles.slipValue, styles.tabular]}>
              {r.paidWith}
            </Text>
          </View>
        ) : null}
      </View>
      <Tear w={w} depth={7} tooth={12} />
    </View>
  );
}

// ───────────────────────────────────────── a photo

function PhotoViewer({ item, width, zoom, onZoomed }: { item: PhotoItem; width: number; zoom?: number; onZoomed?: (zoomed: boolean) => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const { image, phase, retry } = usePhotoImage(item);
  const h = Math.round((width * item.photo.height) / item.photo.width);
  return (
    <View>
      {image === undefined ? (
        // the picture is still on its way (or didn't come): its frame is there already, in its proportions
        <View style={[styles.photoWait, { width, height: h, backgroundColor: colors.bg.sunken }]}>
          {phase === "failed" || phase === "gone" ? (
            <>
              <Text variant="footnote" color="secondary">
                {phase === "gone" ? t`No longer kept` : t`Couldn’t load the picture`}
              </Text>
              {phase === "failed" ? (
                <PressableScale onPress={retry} accessibilityRole="button" accessibilityLabel={t`Try again`}>
                  <Text variant="subheadline.strong" color="accent">
                    <Trans>Try again</Trans>
                  </Text>
                </PressableScale>
              ) : null}
            </>
          ) : null}
        </View>
      ) : (
        <Zoomable width={width} height={h} corner={radius.row} zoom={zoom} label={item.title} onZoomed={onZoomed}>
          <Image source={image} contentFit="cover" style={{ width, height: h }} transition={0} />
        </Zoomable>
      )}
      {/* the 1 pt inside outline where a picture meets the ground */}
      <View
        pointerEvents="none"
        style={[StyleSheet.absoluteFill, { borderRadius: radius.row, borderCurve: "continuous", boxShadow: `inset 0 0 0 1px ${colors.border.subtle}` }]}
      />
    </View>
  );
}

// ───────────────────────────────────────── a link

function LinkViewer({ item }: { item: LinkItem }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.link, { backgroundColor: colors.bg.surface, borderColor: colors.border.subtle }]}>
      <LetterDisc domain={item.link.domain} size={40} />
      <View style={styles.linkWords}>
        <Text variant="headline">{item.title}</Text>
        {item.link.description ? (
          <Text variant="subheadline" color="secondary" lineBreakStrategyIOS="push-out">
            {item.link.description}
          </Text>
        ) : null}
        <Text variant="footnote" color="tertiary" selectable numberOfLines={2} style={styles.url}>
          {item.link.url}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  photoWait: { alignItems: "center", justifyContent: "center", gap: 8, borderRadius: radius.row, borderCurve: "continuous" },
  flexShrink: { flexShrink: 1 },
  tabular: { fontVariant: ["tabular-nums"] },
  pages: { gap: 12 },
  words: { gap: 10 },
  htmlPage: { borderRadius: radius.row, borderCurve: "continuous", borderWidth: StyleSheet.hairlineWidth * 2, overflow: "hidden" },
  excerpt: { padding: 16 },
  sheet: { gap: 14, borderRadius: 6, borderCurve: "continuous" },
  mail: { gap: 10, padding: 16, borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.row, borderCurve: "continuous" },
  mailRow: { flexDirection: "row", gap: 12, alignItems: "baseline" },
  mailLabel: { width: 40 },
  hair: { height: StyleSheet.hairlineWidth, marginVertical: 2 },
  attachments: { marginVertical: -6 },
  attachmentHit: { minHeight: 44, justifyContent: "center" },
  attachment: { flexDirection: "row", alignItems: "center", gap: 8 },
  slipWrap: { alignSelf: "center" },
  slip: { paddingHorizontal: 20, paddingTop: 20, paddingBottom: 14, gap: 8, borderTopLeftRadius: 6, borderTopRightRadius: 6, borderCurve: "continuous" },
  slipHead: { flexDirection: "row", alignItems: "center", gap: 12, marginBottom: 4 },
  slipRow: { flexDirection: "row", alignItems: "baseline", gap: 12 },
  slipLabel: { flexShrink: 1 },
  slipValue: { flexGrow: 1, flexShrink: 1, textAlign: "right" },
  dash: { borderTopWidth: 1, borderStyle: "dashed", marginVertical: 4 },
  tear: { marginTop: -0.5 },
  link: { flexDirection: "row", gap: 14, padding: 16, borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.row, borderCurve: "continuous" },
  linkWords: { flex: 1, minWidth: 0, gap: 4 },
  url: { marginTop: 4 },
});
