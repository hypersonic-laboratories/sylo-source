/**
 * DocumentReader: a document Sylo wrote, to read. One reader, two places: the phone's full screen (DocumentScreen) and the desktop's docked
 * pane beside the chat (ReaderDock). Both draw this.
 *
 *   ( ‹ )  AI dev laptops 2026 compar… ⌄      ( ⤴ ) ( … )       the header: Back, the title (a switcher at two or more), Share, More
 *          3 in this chat                                          (the dock adds Expand, and its ✕ takes Back's place)
 *   From: Travel expenses, 14 Oct  ›                              where it came from, when it was opened from a task
 *   ───────────────────────────────────────
 *   The 5 best laptops for AI developers in 2026                  the document, as DocumentMarkdown draws it, ≤ 640 wide
 *   …
 *   Written by Sylo · Today at 9:41 AM
 *
 * - The title is the document's human title. At two or more documents in the chat it is a button with the count; it opens a small list of
 *   them (a menu, not a sheet) and choosing one swaps the page in place. No tabs.
 * - Share is up front. "…" holds Copy, Markdown, PDF, Save to Drive and Delete. Delete takes the document away at once and offers Undo
 *   for a few seconds (the backend forgets it only when the window closes), as the Library does.
 * - Its words are fetched by id when it opens (./documents.ts `useDocumentBody`): bones while they come, "Couldn't open it" with Try again
 *   when they do not, and "No longer kept" when the document is not there any more. A document that is still being written (a build that
 *   shows them) follows its text as it grows, with Share and "…" waiting until it is whole.
 * - Opened from a task's timeline it is this same reader with `from` set: a quiet line says where it came from and opens it. Back goes
 *   back to the task, because the reader was pushed over it.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { readPage } from "@sylo/protocol/client/doc-page";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { Platform, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { layout, useTheme } from "@/design";
import { keepFromChat, useKeptFromChat } from "@/features/library/keep";
import { SvgPicture } from "@/features/library/SvgPicture";
import { offerPage } from "@/features/library/thumb/offer";
import { dayLabel, stamp } from "@/features/things/time";
import { useLanguageUpdates } from "@/i18n/Provider";
import type { DocumentArtifact } from "@/mock/cards/types";
import { usePageColumn } from "@/nav/frame";
import { useAgentName } from "@/presence";
import { Button, GlassIconButton, PressableScale, Text } from "@/ui";
import { BackButton } from "@/ui/BackButton";
import type { ScrollViewInstance } from "@/ui/rn-refs";
import { Skeleton, SkeletonText } from "@/ui/Skeleton";
import { savedLine } from "@/ui/saveFile";
import { Toast } from "@/ui/Toast";
import { unbroken } from "../parts";
import { pagesWord } from "./DocumentCard";
import { DocumentMarkdown } from "./DocumentMarkdown";
import { copyDocument, saveDocument, sendDocument, shareDocument, shareLabel } from "./documentExport";
import { type DocumentEntry, removeDocument, undoRemoval, useChatDocuments, useDocumentBody, useListedEntry, useRemoved, useUndoable } from "./documents";
import { HtmlPage } from "./HtmlPage";
import { PageView } from "./page/PageView";
import { type MenuItem, ReaderMenu } from "./ReaderMenu";
import { artifactSource } from "./source";

/** The page's titles stop growing at 2×: a long word in a title broke inside itself at the largest sizes. */
const TITLE_CAP = 2;
const sym = (ios: string, material: string) => ({ ios, android: material, web: material }) as SymbolViewProps["name"];

/** Dev only: a headless script presses Share (`document-share`) or opens the menu. */
export const readerDev = { live: false, share: () => {} };

export type ReaderProps = {
  /** The turn the card hangs under (Save to Drive says which chat it came from). */
  turn?: string;
  id: string;
  /** A phone's full screen, or the desktop's docked pane. */
  mode: "screen" | "dock";
  /** Where it came from, when it was opened from a task: the line under the header, and what a tap on it does. */
  from?: { label: string; open: () => void };
  /** Back (the screen) or ✕ (the dock). */
  onBack: () => void;
  /** Another of the chat's documents was chosen from the title's list. */
  onPick: (entry: DocumentEntry) => void;
  /** The dock only: whether it fills the window, and the control that toggles it. */
  expanded?: boolean;
  onExpand?: () => void;
};

export function DocumentReader(props: ReaderProps) {
  const inChat = useChatDocuments();
  const held = inChat.find((e) => e.doc.id === props.id);
  const listed = useListedEntry(props.id, held === undefined);
  const entry = held ?? listed.entry;
  // the switcher lists the chat's documents; one opened from a task that no card holds stands alone
  const entries = entry && !inChat.includes(entry) ? [entry] : inChat;
  // keyed by id: another document is a fresh ask for its words, never the last one's
  if (entry) return <Open key={entry.doc.id} {...props} entry={entry} entries={entries} />;
  // opened from Drive, a task or a reload before the Library's list is read: its bones, never "isn't here anymore" for a document on its way
  return <Missing {...props} reading={listed.reading} />;
}

function Open({ entry, entries, ...props }: ReaderProps & { entry: DocumentEntry; entries: DocumentEntry[] }) {
  useLanguageUpdates();
  const { colors, scheme } = useTheme();
  const insets = useSafeAreaInsets();
  const name = useAgentName();
  const pageColumn = usePageColumn();
  const { doc } = entry;
  const body = useDocumentBody(doc);
  const removed = useRemoved(doc.id);
  const undoable = useUndoable(doc.id);
  const kept = useKeptFromChat(doc.id) || doc.kept === true;
  const [note, setNote] = useState<string | null>(null);
  const gone = removed || doc.state === "gone" || body.phase === "gone";
  const writing = doc.state === "writing";
  // a web page is drawn as the page, in a frame of its own; every other document is Markdown, read in the column
  const isHtml = doc.format === "HTML";
  const isSvg = doc.format === "SVG";
  // what the header's actions need: its words, and a document that is not still being written
  const whole = !gone && !writing && body.text !== "" && (body.phase === "ready" || doc.state === "failed");
  const dock = props.mode === "dock";
  // the docked reader sits on the page's own colour, as the side panel does; so does the full screen one
  const surface = colors.bg.canvas;
  const scroller = useRef<ScrollView>(null);

  useEffect(() => {
    if (!__DEV__ || !whole) return;
    readerDev.live = true;
    readerDev.share = () => void shareDocument(doc.title, body.text, scheme, isHtml);
    return () => {
      readerDev.live = false;
      readerDev.share = () => {};
    };
  });

  const tell = (o: "shared" | "saved" | "dismissed" | "failed", what: string) => {
    if (o === "failed") setNote(t`Couldn’t make the file. Try again.`);
    else if (o === "saved") setNote(`Downloaded ${what}`);
  };
  const shareAs = (kind: "markdown" | "pdf" | "html" | "svg", what: string) => void sendDocument(doc.title, body.text, kind, scheme).then((o) => tell(o, what));
  // Save to Files on a phone (the folder picker), Download on the web: the file where the person keeps it
  const saveAs = (kind: "pdf" | "html" | "svg", what: string) =>
    void saveDocument(doc.title, body.text, kind, scheme).then((o) => {
      const line = savedLine(o);
      if (line !== null) setNote(line);
      else if (o.kind === "failed") setNote(t`Couldn’t save ${what}. Try again.`);
    });
  const exports: MenuItem[] = isSvg
    ? [
        {
          key: "svg",
          label: Platform.OS === "web" ? t`Download SVG` : t`Share as SVG file`,
          icon: sym("doc.text", "description"),
          run: () => shareAs("svg", t`the SVG file`),
        },
        ...(Platform.OS === "web" ? [] : [{ key: "save", label: t`Save to Files`, icon: sym("folder", "folder"), run: () => saveAs("svg", t`the SVG file`) }]),
      ]
    : isHtml
      ? [
          {
            key: "html",
            label: Platform.OS === "web" ? t`Download HTML` : t`Share as HTML file`,
            icon: sym("doc.text", "description"),
            run: () => shareAs("html", t`the HTML file`),
          },
          ...(Platform.OS === "web"
            ? []
            : [{ key: "save", label: t`Save to Files`, icon: sym("folder", "folder"), run: () => saveAs("html", t`the HTML file`) }]),
        ]
      : [
          {
            key: "markdown",
            label: Platform.OS === "web" ? t`Download Markdown` : t`Share as Markdown`,
            icon: sym("doc.text", "description"),
            run: () => shareAs("markdown", t`the Markdown file`),
          },
          {
            key: "pdf",
            label: Platform.OS === "web" ? t`Download PDF` : t`Share as PDF`,
            icon: sym("doc.richtext", "picture_as_pdf"),
            run: () => shareAs("pdf", t`the PDF`),
          },
          ...(Platform.OS === "web" ? [] : [{ key: "save", label: t`Save to Files`, icon: sym("folder", "folder"), run: () => saveAs("pdf", t`the PDF`) }]),
        ];
  const items: MenuItem[] = [
    {
      key: "copy",
      label: isHtml ? t`Copy HTML` : isSvg ? t`Copy SVG` : t`Copy`,
      icon: sym("doc.on.doc", "content_copy"),
      run: () => void copyDocument(body.text).then((ok) => setNote(ok ? t`Copied` : t`Couldn’t copy it. Try again.`)),
    },
    ...exports,
    {
      key: "keep",
      label: kept ? t`In your Drive` : t`Save to Drive`,
      icon: kept ? sym("checkmark", "check") : sym("tray.and.arrow.down", "bookmark_add"),
      run: () => {
        if (kept) return;
        if (entry.turn) keepFromChat(entry.turn, doc.id, body.text);
        void artifactSource.keep(doc.id, true);
        setNote(t`Saved to your Drive`);
      },
    },
    { key: "delete", label: t`Delete`, icon: sym("trash", "delete"), danger: true, run: () => removeDocument(doc.id) },
  ];
  const onShare = () =>
    void shareDocument(doc.title, body.text, scheme, isSvg ? "svg" : isHtml).then((o) =>
      tell(o, isSvg ? t`the SVG file` : isHtml ? t`the HTML file` : t`the PDF`),
    );
  // a finished web page fills the reader's body and scrolls inside itself; while it is written, fails or is not there it is the column's states
  const framed = isHtml && !gone && !writing && body.text !== "";
  // a finished page in hand is made into its Library thumbnail here (no read), if it has no current one
  useEffect(() => {
    if (framed) offerPage(doc, body.text);
    // the page as it is now: a changed one (its version) is made again
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [framed, doc.id, doc.version, body.text]);

  return (
    <View style={[styles.fill, { backgroundColor: surface }]}>
      <Header {...props} entry={entry} entries={entries} items={items} whole={whole} onShare={onShare} />
      {props.from ? <FromLine from={props.from} /> : null}
      {framed ? (
        <View style={styles.fill}>
          {doc.state === "failed" ? (
            <View style={[styles.notice, styles.noticeFramed, { backgroundColor: colors.bg.sunken }]} accessibilityRole="alert">
              <Text variant="footnote" color="secondary">
                {t`${name} didn’t finish writing this one. What was written is below.`}
              </Text>
            </View>
          ) : null}
          <View style={[styles.sheet, { borderColor: colors.border.subtle }, dock ? styles.sheetDock : null]}>
            <HtmlPage html={body.text} title={doc.title} onShare={onShare} />
          </View>
          <View style={[styles.foot, styles.footFramed, { paddingBottom: insets.bottom + 12 }]}>
            <Written entry={entry} name={name} writing={false} kept={kept} />
          </View>
        </View>
      ) : (
        <ScrollView
          ref={scroller}
          style={styles.fill}
          contentContainerStyle={[styles.scroll, dock ? styles.scrollDock : null, { paddingBottom: insets.bottom + 48 }]}
          keyboardShouldPersistTaps="handled"
        >
          <View style={[styles.column, pageColumn]}>
            {gone ? (
              <GoneView name={name} deleted={removed ? (undoable ? "undo" : "final") : undefined} onUndo={() => undoRemoval(doc.id)} />
            ) : (
              <Page doc={doc} body={body} entry={entry} name={name} kept={kept} writing={writing} scroller={scroller} veil={surface} />
            )}
          </View>
        </ScrollView>
      )}
      <Toast message={note} symbol={sym("checkmark", "check")} onDone={() => setNote(null)} bottom={insets.bottom + 24} />
    </View>
  );
}

// ───────────────────────────────────────── the header

function Header({
  entry,
  entries,
  items,
  whole,
  onShare,
  mode,
  from,
  onBack,
  onPick,
  expanded,
  onExpand,
}: ReaderProps & { entry: DocumentEntry; entries: DocumentEntry[]; items: MenuItem[]; whole: boolean; onShare: () => void }) {
  useLanguageUpdates();
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const dock = mode === "dock";
  const label = shareLabel(entry.doc.format === "SVG" ? "svg" : entry.doc.format === "HTML");
  return (
    <View
      style={[
        styles.header,
        dock ? styles.headerDock : { paddingTop: insets.top + 8 },
        dock ? { borderBottomColor: colors.separator, borderBottomWidth: StyleSheet.hairlineWidth } : null,
      ]}
    >
      {dock ? null : <BackButton onPress={onBack} accessibilityLabel={from ? t`Back to ${{ label: from.label }}` : t`Back`} />}
      <Title entry={entry} entries={entries} onPick={onPick} />
      <View style={styles.actions}>
        {dock && onExpand ? (
          <GlassIconButton
            symbol={expanded ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right"}
            fallback={expanded ? "close_fullscreen" : "open_in_full"}
            label={expanded ? t`Shrink the reader` : t`Expand the reader`}
            onPress={onExpand}
            raised
          />
        ) : null}
        <View style={whole ? null : styles.waiting}>
          <GlassIconButton
            symbol={label === t`Share` ? "square.and.arrow.up" : "arrow.down.circle"}
            fallback={label === t`Share` ? "ios_share" : "download"}
            label={label}
            hint={whole ? undefined : t`Available when the document is open`}
            onPress={whole ? onShare : undefined}
            disabled={!whole}
            raised={dock}
          />
        </View>
        <ReaderMenu label={t`More`} items={items}>
          {({ ref, open, expanded: menuOpen }) => (
            <View ref={ref} collapsable={false} accessibilityState={{ expanded: menuOpen }} style={whole ? null : styles.waiting}>
              <GlassIconButton symbol="ellipsis" fallback="more_horiz" label={t`More`} onPress={whole ? open : undefined} disabled={!whole} raised={dock} />
            </View>
          )}
        </ReaderMenu>
        {dock ? <GlassIconButton symbol="xmark" fallback="close" label={t`Close the reader`} onPress={onBack} raised /> : null}
      </View>
    </View>
  );
}

/** The title: plain text for one document, a button with the count and a list for two or more. */
function Title({ entry, entries, onPick }: { entry: DocumentEntry; entries: DocumentEntry[]; onPick: (e: DocumentEntry) => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const { width } = useWindowDimensions();
  const { doc } = entry;
  const many = entries.length >= 2;
  const isPage = useMemo(() => readPage(doc.excerpt) !== undefined, [doc.excerpt]);
  const pages = pagesWord(doc.pages);
  const caption = many
    ? t`${{ length: entries.length }} in this chat`
    : doc.format === "SVG"
      ? t`Drawing`
      : isPage
        ? t`Page · ${pages}`
        : t`${{ format: doc.format }} · ${pages}`;
  const words = (
    <View style={styles.titleWords}>
      <View style={styles.titleLine}>
        <Text variant="headline" numberOfLines={1} maxFontSizeMultiplier={TITLE_CAP} accessibilityRole="header" style={styles.titleText}>
          {doc.title}
        </Text>
        {many ? <SymbolView name={sym("chevron.down", "expand_more")} size={13} weight="semibold" tintColor={colors.text.tertiary} /> : null}
      </View>
      <Text variant="caption" color="tertiary" numberOfLines={1}>
        {caption}
      </Text>
    </View>
  );
  if (!many) return <View style={styles.title}>{words}</View>;
  const list: MenuItem[] = entries.map((e) => ({
    key: e.doc.id,
    label: switcherLabel(e, entries),
    icon: e.doc.id === doc.id ? sym("checkmark", "check") : sym("doc.text", "description"),
    run: () => (e.doc.id === doc.id ? undefined : onPick(e)),
  }));
  return (
    <ReaderMenu label={t`Documents in this chat`} items={list} side="start" width={Math.min(340, width - 24)}>
      {({ ref, open, expanded }) => (
        <View ref={ref} collapsable={false} style={styles.title}>
          <PressableScale
            onPress={open}
            pressScale="pressSmall"
            accessibilityRole="button"
            accessibilityLabel={t`${{ title: doc.title }}, ${{ length: entries.length }} documents in this chat`}
            accessibilityHint={t`Choose another document`}
            accessibilityState={{ expanded }}
            style={styles.titleButton}
          >
            {words}
          </PressableScale>
        </View>
      )}
    </ReaderMenu>
  );
}

function FromLine({ from }: { from: { label: string; open: () => void } }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <PressableScale
      onPress={from.open}
      pressScale="pressSmall"
      accessibilityRole="link"
      accessibilityLabel={t`From ${{ label: from.label }}`}
      accessibilityHint={t`Opens it`}
      style={styles.from}
    >
      <Text variant="footnote" color="secondary" numberOfLines={1} style={styles.fromText}>
        {`From: ${from.label}`}
      </Text>
      <SymbolView name={sym("chevron.right", "chevron_right")} size={11} weight="semibold" tintColor={colors.text.tertiary} />
    </PressableScale>
  );
}

// ───────────────────────────────────────── the page and its states

function Page({
  doc,
  body,
  entry,
  name,
  kept,
  writing,
  scroller,
  veil,
}: {
  veil: string;
  scroller: RefObject<ScrollViewInstance | null>;
  doc: DocumentArtifact;
  body: ReturnType<typeof useDocumentBody>;
  entry: DocumentEntry;
  name: string;
  kept: boolean;
  writing: boolean;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const pageRead = useMemo(() => readPage(body.text), [body.text]);
  const waiting = body.phase === "loading" && body.text === "";
  const broke = body.phase === "failed" && body.text === "";
  if (broke) return <FailedView retry={body.retry} />;
  return (
    <>
      <Skeleton loading={waiting} label={t`Opening the document`} bones={<DocBones />}>
        {doc.state === "failed" ? (
          <View style={[styles.notice, { backgroundColor: colors.bg.sunken }]} accessibilityRole="alert">
            <Text variant="footnote" color="secondary">
              {t`${name} didn’t finish writing this one. What was written is below.`}
            </Text>
          </View>
        ) : null}
        {doc.format === "HTML" ? (
          <Text variant="body" color="secondary">
            {writing ? t`${name} is still writing this page.` : t`This page has nothing in it.`}
          </Text>
        ) : doc.format === "SVG" && body.text !== "" && !writing ? (
          // a drawing is shown as the image it is, never as its source and never inline
          <SvgPicture text={body.text} title={doc.title} />
        ) : pageRead !== undefined && !pageRead.open && !writing ? (
          <PageView read={pageRead} scroller={scroller} docId={doc.id} />
        ) : (
          <DocumentMarkdown source={body.text} veil={veil} />
        )}
        {body.phase === "failed" ? (
          <View style={[styles.notice, { backgroundColor: colors.bg.sunken }]} accessibilityRole="alert">
            <Text variant="footnote" color="secondary">
              <Trans>Couldn’t get the latest words.</Trans>
            </Text>
            <Button variant="secondary" label={t`Try again`} onPress={body.retry} />
          </View>
        ) : null}
      </Skeleton>
      {waiting ? null : (
        <>
          <View style={[styles.rule, { backgroundColor: colors.separator }]} />
          <View style={styles.foot}>
            <Written entry={entry} name={name} writing={writing} kept={kept} />
          </View>
        </>
      )}
    </>
  );
}

/** "Written by Max · Today at 9:41 AM", and "In your Drive" when it is. */
function Written({ entry, name, writing, kept }: { entry: DocumentEntry; name: string; writing: boolean; kept: boolean }) {
  const [now] = useState(() => Date.now());
  return (
    <>
      {/* a no-break space before the "·": a wrapped line never starts with it */}
      <Text variant="footnote" color="tertiary">
        {writing
          ? t`${name} is still writing · ${{ day: dayLabel(entry.at, now) }} at ${{ time: stamp(entry.at) }}`
          : t`Written by ${name} · ${{ day: dayLabel(entry.at, now) }} at ${{ time: stamp(entry.at) }}`}
      </Text>
      {kept ? (
        <Text variant="footnote" color="tertiary">
          <Trans>In your Drive</Trans>
        </Text>
      ) : null}
    </>
  );
}

/** The page's own shapes while its words come: a title, a few lines, a heading, a few more. */
function DocBones() {
  return (
    <View style={styles.bones}>
      <SkeletonText variant="title.1" widths={["80%"]} />
      <SkeletonText variant="body.long" lines={3} widths={["100%", "96%", "70%"]} />
      <SkeletonText variant="title.2" widths={["46%"]} />
      <SkeletonText variant="body.long" lines={4} widths={["100%", "92%", "98%", "58%"]} />
    </View>
  );
}

function FailedView({ retry }: { retry: () => void }) {
  useLanguageUpdates();
  return (
    <View style={styles.state}>
      <Text variant="title.2" accessibilityRole="header" maxFontSizeMultiplier={TITLE_CAP} lineBreakStrategyIOS="push-out">
        <Trans>Couldn’t open this document</Trans>
      </Text>
      <Text variant="body" color="secondary" lineBreakStrategyIOS="push-out">
        <Trans>It’s still there. Check your connection and try again.</Trans>
      </Text>
      <Button variant="secondary" label={t`Try again`} onPress={retry} />
    </View>
  );
}

/** Not there any more: deleted on another device. Never a blank page. */
/** Two documents with one title say when they were written, so the person can tell them apart. */
function switcherLabel(entry: DocumentEntry, entries: readonly DocumentEntry[]): string {
  const same = entries.filter((e) => e.doc.title === entry.doc.title);
  if (same.length < 2) return entry.doc.title;
  const time = new Date(entry.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const sameTime = same.filter((e) => new Date(e.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) === time);
  return sameTime.length < 2 ? `${time} · ${entry.doc.title}` : `${time} · ${entry.doc.title} (${same.indexOf(entry) + 1})`;
}

function GoneView({ name, deleted, onUndo }: { name: string; deleted: "undo" | "final" | undefined; onUndo: () => void }) {
  useLanguageUpdates();
  return (
    <View style={styles.state}>
      <Text variant="title.2" accessibilityRole="header" maxFontSizeMultiplier={TITLE_CAP} lineBreakStrategyIOS="push-out">
        {deleted ? t`Deleted` : t`No longer kept`}
      </Text>
      <Text variant="body" color="secondary" lineBreakStrategyIOS="push-out">
        {deleted === "undo"
          ? t`It’s gone from this chat. You can still undo this for a few seconds.`
          : deleted === "final"
            ? t`This document is deleted. Ask ${name} to write it again.`
            : t`This document was deleted, or it wasn’t saved to your Drive and has been released. Ask ${name} to write it again.`}
      </Text>
      {deleted === "undo" ? <Button variant="secondary" label={t`Undo`} onPress={onUndo} /> : null}
    </View>
  );
}

/** The card's document is not in this chat any more (a cleared chat, a bad link). */
function Missing({ onBack, mode, reading }: ReaderProps & { reading: boolean }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const name = useAgentName();
  const pageColumn = usePageColumn();
  return (
    <View style={[styles.fill, { backgroundColor: colors.bg.canvas, paddingTop: mode === "dock" ? 12 : insets.top + 8 }]}>
      <View style={styles.headerPlain}>
        <GlassIconButton
          symbol={mode === "dock" ? "xmark" : "chevron.left"}
          fallback={mode === "dock" ? "close" : "arrow_back"}
          label={mode === "dock" ? t`Close the reader` : t`Back`}
          onPress={onBack}
        />
      </View>
      <View style={[styles.scroll, styles.column, pageColumn]}>
        <Skeleton
          loading={reading}
          label={t`Loading`}
          bones={
            <View style={styles.state}>
              <SkeletonText variant="title.2" widths={["64%"]} />
              <SkeletonText variant="body" lines={3} widths={["100%", "94%", "52%"]} />
            </View>
          }
        >
          <View style={styles.state}>
            <Text variant="title.2" accessibilityRole="header" maxFontSizeMultiplier={TITLE_CAP} lineBreakStrategyIOS="push-out">
              {unbroken(t`This document isn’t here anymore`, true)}
            </Text>
            <Text variant="body" color="secondary" lineBreakStrategyIOS="push-out">
              <Trans>It belonged to a chat that has been cleared. Ask {name} to write it again.</Trans>
            </Text>
          </View>
        </Skeleton>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  header: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: layout.gutter.compact, paddingBottom: 8 },
  headerDock: { paddingTop: 12, paddingBottom: 12, paddingHorizontal: 16, minHeight: 68 },
  headerPlain: { paddingHorizontal: layout.gutter.compact, flexDirection: "row" },
  actions: { flexDirection: "row", alignItems: "center", gap: 8 },
  waiting: { opacity: 0.4 },
  title: { flex: 1, minWidth: 0, justifyContent: "center" },
  titleButton: { minHeight: layout.hit, justifyContent: "center", alignSelf: "flex-start", maxWidth: "100%" },
  titleWords: { minWidth: 0, justifyContent: "center", minHeight: layout.hit },
  titleLine: { flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0 },
  titleText: { flexShrink: 1 },
  from: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: layout.hit, paddingHorizontal: layout.gutter.compact + 4 },
  fromText: { flexShrink: 1 },
  scroll: { paddingHorizontal: layout.gutter.compact, paddingTop: 20 },
  scrollDock: { paddingHorizontal: 24 },
  column: { width: "100%", alignSelf: "center" },
  rule: { height: StyleSheet.hairlineWidth, marginTop: 32 },
  foot: { gap: 6, marginTop: 16 },
  footFramed: { marginTop: 0, paddingTop: 10, paddingHorizontal: layout.gutter.compact },
  sheet: {
    flex: 1,
    marginHorizontal: layout.gutter.compact,
    borderRadius: 14,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth * 2,
    overflow: "hidden",
  },
  sheetDock: { marginHorizontal: 16 },
  notice: { borderRadius: 12, padding: 14, gap: 10, marginVertical: 12 },
  noticeFramed: { marginHorizontal: layout.gutter.compact, marginTop: 4 },
  bones: { gap: 22 },
  state: { gap: 14, paddingTop: 12 },
});
