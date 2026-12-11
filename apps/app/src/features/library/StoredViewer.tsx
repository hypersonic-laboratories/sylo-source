/**
 * A file your Sylo keeps, at reading size (the item's page, the wide web's pane): a picture drawn whole (an SVG too, as a picture: an image never runs
 * its script or loads from the network; always as a data: address, never a blob: of the app's own origin), a PDF in the browser's own viewer (the web),
 * a web page in its own frame (ui/WebPageFrame.tsx: it is outside content: its scripts run only on a screen of their own, never in the folded pane, and only
 * inside an opaque-origin sandbox under a policy that allows no network, no storage and no navigation), a Markdown, text, CSV or
 * JSON file as its words; else a sheet that names it and says what to do (Download). What it is comes from its name first (core/files/kind.ts), never only from the media type it was filed under. The bytes are asked for
 * by the file's id (file_get) when it is shown, up to what a file may be, and let go when it is not.
 *
 * The paper's ink is the light scheme's, as Viewer's pages are.
 */

import { t } from "@lingui/core/macro";
import { Image } from "expo-image";
import { useVideoPlayer, VideoView } from "expo-video";
import { createElement, useEffect, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { GestureDetector, type NativeGesture } from "react-native-gesture-handler";
import { useAskAgainWhenOpen } from "@/core/chat/ask-again";
import { drawableSvg, endsAsSvg, type FileType, fileType, isSvgDocument, SVG_MAX_BYTES } from "@/core/files/kind";
import { colors as palette, radius, useTheme } from "@/design";
import { AudioBody } from "@/features/chat/attachments/preview/AudioBody";
import { DocumentMarkdown } from "@/features/chat/cards/artifacts/DocumentMarkdown";
import { HtmlPage } from "@/features/chat/cards/artifacts/HtmlPage";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Text } from "@/ui";
import { drawsAudio } from "./preview";
import { librarySource } from "./source";
import { isPdf } from "./stored";
import { offerThumb } from "./thumb/thumbs";
import type { DocumentItem } from "./types";
import { formatWord, size } from "./words";

const PAPER = palette.light;
const WEB = Platform.OS === "web";

/** A video is played from its bytes held whole (a blob on the web, a base64 data: address on a phone), so only a short one is: a longer one keeps the file card and Download. */
const VIDEO = /^video\/(mp4|quicktime|webm|x-m4v)$/;
const VIDEO_MAX_BYTES = WEB ? 40_000_000 : 12_000_000;

/** The pictures a viewer can draw. An SVG is one when it is drawn as an image (the web's <img>, the phone's image view), where a script in it never runs. */
const PICTURE = /^image\/(png|jpeg|gif|webp|avif|bmp|svg\+xml)$/;

/**
 * The types a viewer reads as words, and the most of each it holds: a page is held to what a frame takes (ui/pageDocument.ts), Markdown is parsed whole
 * so it is held lower, text, CSV and JSON are only cut. A file someone stored is outside content, so a page runs its script only when opened at reading size and only when it is a file a task wrote; a download, an attachment or a file from a device never runs (see `Words`). A task may have copied a page from outside, so this narrows who can run a script and the sandbox is what holds it: no network, no storage, no navigation, an origin of its own.
 */
const WORDS: ReadonlySet<FileType> = new Set(["html", "markdown", "json", "csv", "text"]);
const WORDS_MAX_BYTES: Readonly<Partial<Record<FileType, number>>> = { html: 1_400_000, markdown: 500_000, json: 2_000_000, csv: 2_000_000, text: 2_000_000 };
const SHOWN_CHARS = 40_000;
/** The most of a Markdown file a folded pane parses, and how long a selection rests before its bytes are asked for (an arrow key held down asks for none). */
const FOLDED_MARKDOWN_CHARS = 64_000;
const SELECTION_REST_MS = 250;

type Preview = { phase: "none" | "loading" | "failed" } | { phase: "ready"; url: string } | { phase: "words"; text: string };

/** What a stored file is, as a viewer takes it: its name's type first (a page filed as text/plain is a page), the media type's picture kinds as they come. */
function typeOf(item: DocumentItem): FileType {
  return fileType({ name: item.file.name, media: item.file.mime });
}

/** A refusal that asking again will not change: the file is not kept, or its bytes are not the ones listed. Anything else is passing (rule 444). */
const FINAL = new Set(["not_found", "mismatch"]);

/** base64 of `bytes`, for a picture on a phone (the web uses a blob address). */
function base64(bytes: Uint8Array): string {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

/** What a stored file shows of itself: the bytes of a picture, or on the web of a PDF, fetched once per file and let go with the screen. */
function usePreview(item: DocumentItem, compact: boolean): Preview {
  // an SVG your Sylo wrote as a document is the same picture, its words asked for by the document's id
  const drawing = isSvgDocument(item);
  const id = item.remote?.kind === "file" || drawing ? item.remote?.id : undefined;
  // a drawing kept with its words (saved from a card) has nothing to ask for
  const inline = drawing && item.remote === undefined && item.document.body !== "" ? item.document.body : undefined;
  const mime = item.file.mime;
  const { bytes: size, sha256 } = item.file;
  const type = typeOf(item);
  const svg = type === "svg" || mime === "image/svg+xml";
  const video = VIDEO.test(mime) && size <= VIDEO_MAX_BYTES && !compact;
  const picture = PICTURE.test(mime) || svg;
  const audio = drawsAudio(mime, size, compact);
  const words = !picture && WORDS.has(type) && size <= (WORDS_MAX_BYTES[type] ?? 0);
  const drawable =
    (id !== undefined || inline !== undefined) &&
    ((picture && (!svg || size <= SVG_MAX_BYTES)) || video || audio || words || (WEB && mime === "application/pdf"));
  // a selection in the folded pane rests before it asks (the arrow keys); a screen of its own asks at once
  const rest = compact ? SELECTION_REST_MS : 0;
  const [preview, setPreview] = useState<Preview>({ phase: drawable ? "loading" : "none" });
  const [attempt, setAttempt] = useState(0);
  // a preview that couldn't be had for a passing reason is asked for again (rule 444, core/chat/ask-again.ts); a final refusal is not
  const [final, setFinal] = useState(false);
  useAskAgainWhenOpen(
    final ? "idle" : preview.phase,
    () => setAttempt((n) => n + 1),
    (opened) => librarySource.onOpen("files", opened),
  );
  useEffect(() => {
    if ((!id && inline === undefined) || !drawable) {
      setPreview({ phase: "none" });
      return;
    }
    let live = true;
    let url: string | undefined;
    // the ask is given up when the screen goes, so a big file's parts are not kept for nobody
    const asking = new AbortController();
    setPreview({ phase: "loading" });
    setFinal(false);
    const ask = (): ReturnType<typeof librarySource.bytes> => {
      if (inline !== undefined) return Promise.resolve({ kind: "bytes", bytes: new TextEncoder().encode(inline) } as const);
      if (id === undefined) return Promise.resolve({ kind: "refused", code: "unavailable" } as const);
      if (!drawing) return librarySource.bytes(id, { expect: { size, ...(sha256 === undefined ? {} : { sha256 }) }, signal: asking.signal });
      return librarySource
        .documentBody(id)
        .then((body) =>
          body.kind === "text"
            ? ({ kind: "bytes", bytes: new TextEncoder().encode(body.text) } as const)
            : ({ kind: "refused", code: body.kind === "refused" ? body.code : "unavailable" } as const),
        );
    };
    const timer = setTimeout(() => {
      void ask().then((answer) => {
        if (!live) return;
        if (answer.kind !== "bytes") {
          setFinal(FINAL.has(answer.code));
          return setPreview({ phase: "failed" });
        }
        if (mime === "application/pdf" && !isPdf(answer.bytes)) {
          setFinal(true);
          return setPreview({ phase: "failed" });
        }
        if (words) return setPreview({ phase: "words", text: new TextDecoder("utf-8").decode(answer.bytes) });
        // a note that opens with an inline drawing and goes on in words (the list only held its first lines) is read as the words it is
        if (drawing) {
          const text = new TextDecoder("utf-8").decode(answer.bytes);
          if (!endsAsSvg(text)) return setPreview({ phase: "words", text });
        }
        if (svg) {
          // an image and only an image: as a data: address it is a document of no origin (a blob: address would be the app's own, and open as a page of the app's
          // from "Open image in new tab"); one the decoder should not be given (too big, gzipped, UTF-16, a DOCTYPE or entity) is not drawn
          if (!drawableSvg(answer.bytes)) {
            setFinal(true);
            return setPreview({ phase: "none" });
          }
          return setPreview({ phase: "ready", url: `data:image/svg+xml;base64,${base64(answer.bytes)}` });
        }
        url = WEB ? URL.createObjectURL(new Blob([answer.bytes as BlobPart], { type: mime })) : `data:${mime};base64,${base64(answer.bytes)}`;
        setPreview({ phase: "ready", url });
      });
    }, rest);
    return () => {
      live = false;
      clearTimeout(timer);
      asking.abort();
      if (WEB && url) URL.revokeObjectURL(url);
    };
  }, [id, inline, mime, drawable, drawing, words, svg, video, audio, size, sha256, attempt, rest]);
  return preview;
}

/** A file read as words: a page in its frame, Markdown as the reader draws it, text, CSV and JSON as they are (mono, selectable, the first of a long one). */
function Words({ item, type, text, width, compact }: { item: DocumentItem; type: FileType; text: string; width: number; compact: boolean }) {
  const { colors } = useTheme();
  // a page file opened is in hand: its thumbnail is made of it, with no read, if the item has no current one
  useEffect(() => {
    if (type === "html" || type === "text" || type === "csv" || type === "json" || type === "markdown") offerThumb(item, text);
    // the file as it is now
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type, text, item.id, item.contentOf]);
  if (type === "html") {
    return (
      <View style={[styles.page, { width, height: compact ? 380 : 560, borderColor: colors.border.subtle }]}>
        {/* a file your Sylo made (a task's output) opened on its own screen may run its script, inside the frame's opaque-origin sandbox (no network,
            no storage, no navigation: ui/pageDocument.ts); the folded pane is a preview and runs nothing */}
        <HtmlPage html={text} title={item.title} scripts={!compact && item.file.origin === "output"} />
      </View>
    );
  }
  if (type === "markdown") {
    return (
      <View style={{ width }}>
        <DocumentMarkdown source={compact ? text.slice(0, FOLDED_MARKDOWN_CHARS) : text} veil={colors.bg.canvas} blocks={compact ? 8 : undefined} />
      </View>
    );
  }
  const shown = text.length > SHOWN_CHARS ? `${text.slice(0, SHOWN_CHARS)}\n…` : text;
  return (
    <View style={[styles.words, { width, backgroundColor: PAPER.bg.surface, boxShadow: `inset 0 0 0 1px ${PAPER.border.subtle}` }]}>
      <Text variant="mono.small" selectable numberOfLines={compact ? 18 : undefined} style={{ color: PAPER.text.primary }}>
        {shown}
      </Text>
    </View>
  );
}

/** The stage is dark in both themes; a video never sits in a themed frame. */
const STAGE_BLACK = palette.dark.bg.canvas;

function VideoPlayback({ url, width, title, player: touches }: { url: string; width: number; title: string; player?: NativeGesture }) {
  const player = useVideoPlayer({ uri: url }, (created) => {
    created.loop = false;
  });
  const view = (
    <View style={{ width, height: Math.round((width * 9) / 16), borderRadius: radius.row, backgroundColor: STAGE_BLACK, overflow: "hidden" }}>
      <VideoView
        player={player}
        nativeControls
        contentFit="contain"
        accessibilityLabel={title}
        style={{ width: "100%", height: "100%", backgroundColor: STAGE_BLACK }}
      />
    </View>
  );
  return touches ? <GestureDetector gesture={touches}>{view}</GestureDetector> : view;
}

export function StoredViewer({ item, width, compact = false, player }: { item: DocumentItem; width: number; compact?: boolean; player?: NativeGesture }) {
  useLanguageUpdates();
  const { colors, elevation } = useTheme();
  const preview = usePreview(item, compact);
  const [ratio, setRatio] = useState(4 / 3);
  // a picture the image view could not decode is not left as an empty box: the sheet says there is no preview
  const [broken, setBroken] = useState<string | undefined>(undefined);
  // the picture shows once it has drawn at its own shape: until then its frame is a plain box, never the picture at 4:3 and then resized under the eye
  const [drawn, setDrawn] = useState<string | undefined>(undefined);
  // the player's own line when it cannot play the file: said in place of "No preview here"
  const [audioFailed, setAudioFailed] = useState<string | undefined>(undefined);
  const mime = item.file.mime;
  const picture = PICTURE.test(mime) || typeOf(item) === "svg";

  if (preview.phase === "words")
    return <Words item={item} type={isSvgDocument(item) ? "markdown" : typeOf(item)} text={preview.text} width={width} compact={compact} />;
  if (preview.phase === "ready" && broken !== preview.url && picture) {
    const h = Math.min(Math.round(width / ratio), compact ? 360 : 640);
    const url = preview.url;
    return (
      <View style={{ width, height: h, borderRadius: radius.row, borderCurve: "continuous", overflow: "hidden", backgroundColor: colors.bg.sunken }}>
        <Image
          source={{ uri: url }}
          contentFit="contain"
          accessibilityLabel={item.title}
          style={[StyleSheet.absoluteFill, { opacity: drawn === url ? 1 : 0 }]}
          transition={0}
          onError={() => setBroken(url)}
          onLoad={(e) => {
            if (e.source.width && e.source.height) setRatio(e.source.width / e.source.height);
            setDrawn(url);
          }}
          onLoadEnd={() => setDrawn(url)}
        />
        <View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, { borderRadius: radius.row, borderCurve: "continuous", boxShadow: `inset 0 0 0 1px ${colors.border.subtle}` }]}
        />
      </View>
    );
  }
  // a picture on its way: its frame, plain (the 150 ms rule: no "Opening…" words that are gone a beat later, and no sheet the picture then replaces)
  if (preview.phase === "loading" && picture && !item.file.waiting)
    return (
      <View style={{ width, height: Math.min(Math.round(width / ratio), compact ? 360 : 640), borderRadius: radius.row, backgroundColor: colors.bg.sunken }} />
    );
  if (preview.phase === "ready" && !audioFailed && drawsAudio(mime, item.file.bytes, compact))
    return (
      <View style={{ width, minHeight: 220 }}>
        <AudioBody name={item.title} size={item.file.bytes} fileId={item.id} onFail={setAudioFailed} />
      </View>
    );
  if (preview.phase === "ready" && VIDEO.test(mime)) return <VideoPlayback url={preview.url} width={width} title={item.title} player={player} />;
  // only a PDF is given to the browser's own viewer: a picture that failed to draw (an SVG above all) is never loaded into a frame, where it would be a document
  if (preview.phase === "ready" && WEB && mime === "application/pdf") {
    // no sandbox attribute: Chrome's PDF viewer does not load in a sandboxed frame. The bytes were checked to be a PDF, so the blob never serves HTML.
    return createElement("iframe", {
      src: preview.url,
      title: item.title,
      style: { width, height: compact ? 360 : 640, border: 0, borderRadius: radius.row, background: PAPER.bg.surface },
    });
  }
  const word = item.file.waiting
    ? t`Waiting to be stored. It can be lost until then.`
    : audioFailed !== undefined
      ? audioFailed
      : preview.phase === "loading"
        ? t`Opening…`
        : preview.phase === "failed"
          ? t`Couldn’t open a preview. Download it to open it.`
          : t`No preview here. Download it to open it.`;
  return (
    <View style={[styles.sheet, { backgroundColor: PAPER.bg.surface, boxShadow: `${elevation.thumb}, inset 0 0 0 1px ${PAPER.border.subtle}` }]}>
      <View style={[styles.tab, { backgroundColor: PAPER.bg.inverse }]}>
        <Text variant="caption" style={{ color: PAPER.text.inverse }}>
          {(item.document.label ?? formatWord(item.document.format)).toUpperCase()}
        </Text>
      </View>
      <Text variant="headline" selectable lineBreakStrategyIOS="push-out" style={{ color: PAPER.text.primary }}>
        {item.file.name}
      </Text>
      <Text variant="footnote" style={[styles.tabular, { color: PAPER.text.secondary }]}>
        {[item.document.folder, size(item.file.bytes)].filter(Boolean).join(" · ")}
      </Text>
      <Text variant="callout" style={{ color: PAPER.text.secondary }} accessibilityLiveRegion="polite">
        {word}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { borderRadius: radius.row, borderCurve: "continuous", borderWidth: StyleSheet.hairlineWidth * 2, overflow: "hidden" },
  words: { padding: 16, borderRadius: radius.row, borderCurve: "continuous" },
  sheet: { gap: 10, padding: 24, minHeight: 180, borderRadius: 6, borderCurve: "continuous" },
  tab: { alignSelf: "flex-start", paddingHorizontal: 8, paddingVertical: 3, borderRadius: 4, borderCurve: "continuous" },
  tabular: { fontVariant: ["tabular-nums"] },
});
