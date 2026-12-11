/**
 * StreamingText: one renderer for a reply while it streams AND after it settles, so its measured
 * height never jumps on a renderer swap.
 *
 *   <StreamingText text={turn.text} streaming={!turn.textDone} updatedAt={turn.textAt} veil={colors.bg.canvas} />
 *
 * The reveal is defined by time per chunk, not a glyph rate: every chunk that arrives fades in over
 * 180 ms from its arrival. No Animated view per word and no per-frame React render: each block is a
 * real <Text> (selectable, Dynamic Type, VoiceOver), and a newly appended region is covered by a
 * canvas-coloured VEIL that fades out on the UI thread (a Reanimated CSS animation). The veil starts
 * where the words already on screen end (→ the rest of the block) and is placed in the same frame as
 * the new text (useLayoutEffect is synchronous on the New Architecture; the web places it before the frame paints): nothing flashes. Veils from
 * consecutive chunks overlap, which draws a soft reveal front; each carries a 12 pt gradient lip so
 * the edge is never hard. The lip lies over the new words (a chunk starts at a word gap, so the
 * veil's own edge falls between words), never over words already shown.
 *
 * Where those words end is measured in the frame that adds the words (./textEnd): on native, a zero-size marker
 * View at the end of the text, read synchronously, each commit, for the next chunk; on the web, a
 * DOM Range read once the browser has laid that frame out, before it paints (./afterLayout: read in the
 * commit, it made the browser lay the page out there and then, on every chunk). Not `onTextLayout`: it reaches JS asynchronously, and
 * on a busy screen (Chat in a dev build) it trailed the chunks by up to a second, delivered in
 * bursts, so veils were placed from stale geometry and covered words already revealed, which
 * vanished and faded in again on every chunk. If the end is unknown, a chunk shows without a veil
 * of its own (under any veil still fading): no word is ever covered twice.
 *
 * The cover: an opaque veil that always lies over everything after the words on screen (it covers
 * nothing visible). New words land under it, so they can't show before their own veil, even when
 * the layout effect's update mounts a frame after the text (seen on iOS under load: a chunk showed
 * for a frame, then vanished under its veil). A new block mounts covered whole.
 *
 * Catch-up: the chat hands the words over about every 80 ms, and each hand-over is one commit; there is no clock between the network and the screen.
 * If a render lands > 350 ms after the words it shows were released (a stalled JS thread), or a commit adds a lot at once (a lump after an edge
 * stall), those words show without a veil, so the reveal never lags the stream.
 * Reduce Motion: no fade; the words appear as they arrive. Web: the same component (CSS animation via Reanimated).
 *
 * Whole words: while streaming only whole words show; the last one waits for the next delta or the end
 * of the stream, so a word shown never re-wraps when its rest arrives. The stream's last commit
 * reveals the word it held back, veiled like any chunk.
 *
 * Limits (prototype): veils assume a flat background (`veil` colour). The native marker lays out
 * 1 px wide: a text that ends within 1 px of a full line carries it to a line of its own until the
 * next chunk (or the end of the stream, which removes it).
 *
 * Composition: View(blocks, gap) > Block(View, clip) > Row([list marker] Text(spans, [end marker])) ·
 *   Veil(Animated.View)*
 */
import { LinearGradient } from "expo-linear-gradient";
import { type ComponentRef, createContext, memo, type ReactElement, use, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent, Platform, StyleSheet, View } from "react-native";
import { VirtualGestureDetector } from "react-native-gesture-handler";
import Animated from "react-native-reanimated";
import { BUBBLE_PAD } from "@/features/chat/bubble-style";
import { SidewaysScroll } from "@/features/chat/SidewaysScroll";
import { SourceChips } from "@/features/chat/ui/SourceChips";
import { holdBackLink, type SourceRun } from "@/features/chat/ui/source-chips";
import { isDeadWebLink, notePointerDown, pressWasDrag } from "../core/links/new-tab";
import { openPage, openSystem } from "../core/links/open-url";
import { mixOklab } from "../design/color";
import { cssEase } from "../design/motion";
import type { ViewStyleProp } from "../design/styles";
import { useTheme } from "../design/theme";
import { type Colors, concentric, space, type TextColorRole } from "../design/tokens";
import { type TypeToken, typeScale } from "../design/typography";
import { useReducedMotion } from "../design/useReducedMotion";
import { Text } from "../ui/Text";
import { useFontScale } from "../ui/useFontScale";
import { afterLayout } from "./afterLayout";
import { LAG, takesVeil } from "./catch-up";
import { ListMarker } from "./ListMarker";
import {
  type Align,
  type Block,
  isTextBlock,
  linkHosts,
  type ParsedBlocks,
  parseBlocksFrom,
  type Span,
  spokenText,
  type TextBlock,
  wholeWords,
} from "./markdown";
import { deadAppLink, openMessageLink } from "./message-link";
import { shapeReply } from "./reply-shape";
import { coverStep } from "./reveal-cover";
import { sameCells, tableFits, tableShape } from "./tableShape";
import { type TextEnd, textEndAt, textEndNow } from "./textEnd";
import { useSidewaysPan } from "./useSidewaysPan";

export type StreamingTextProps = {
  text: string;
  /** True while chunks are still arriving. */
  streaming: boolean;
  /** When `text` last grew (ms epoch). Drives the catch-up rule. */
  updatedAt?: number;
  /** The colour under the text (veils are painted in it). */
  veil: string;
  variant?: TypeToken;
  color?: TextColorRole;
  /** Whether a long press selects the words once they're whole: true by default; false where holding opens a menu of its own. */
  selectable?: boolean;
  /**
   * Whether the words of a reply that is still arriving can be selected too: not by default (a selection over words that move is lost), but a session's
   * thread marks its last reply as arriving the whole time the session works, which can be for minutes, and a reply that cannot be selected then is a bug.
   */
  selectWhileStreaming?: boolean;
  /**
   * Whether its last two words keep together, so no last line holds one word: by default, only for a reply already whole when it
   * mounts (`wholeAtMount`). A copy of words shown elsewhere passes the choice their first showing made, so it wraps as they do.
   */
  keepLastWords?: boolean;
  /** False where the message draws its one sources pill itself, after its cards (features/chat/SyloParts): the sources paragraph is still taken out of the words. */
  pill?: boolean;
  style?: ViewStyleProp;
};

const FADE = 180; // ms: inside the design’s 150–200 window, long enough to read as ink arriving
const SETTLED_AFTER = 3000; // ms since the text last grew: past it, a whole reply mounts as one read afresh
const LIP = 12; // pt: soft leading edge of each veil (over the new words, never the shown ones)
const FAR = 4000; // pt: veils run to the block’s clip edge

const FADE_OUT = { from: { opacity: 1 }, to: { opacity: 0 } };

/** Whether words mounting now are whole and were read before: not streaming, and last grown more than SETTLED_AFTER ago. */
export function wholeAtMount(streaming: boolean, updatedAt = 0): boolean {
  return !streaming && Date.now() - updatedAt > SETTLED_AFTER;
}

export function StreamingText({
  text,
  streaming,
  updatedAt = 0,
  veil,
  variant = "body.long",
  color = "primary",
  selectable = true,
  selectWhileStreaming = false,
  keepLastWords,
  pill = true,
  style,
}: StreamingTextProps) {
  // the parse runs only when the words change, and resumes where the last one left off: a delta re-reads the last two blocks, and the
  // rest keep their objects (and their views stay as they are)
  const words = streaming ? holdBackLink(wholeWords(text)) : text;
  const parsed = useRef<ParsedBlocks | null>(null);
  const stamps = useRef<{ block: Block; at: number }[]>([]);
  const { blocks, at } = useMemo(() => {
    const next = parseBlocksFrom(parsed.current, words, { partial: streaming });
    parsed.current = next;
    // when each block last changed: one that did not keeps its stamp, so its view's props are the same and it does not render again
    const marks = next.blocks.map((b, i) =>
      stamps.current[i]?.block === b ? (stamps.current[i] as { block: Block; at: number }) : { block: b, at: updatedAt },
    );
    stamps.current = marks;
    return { blocks: next.blocks, at: marks.map((m) => m.at) };
    // (updatedAt only stamps the blocks that changed with the text, so it is not a dependency)
  }, [words, streaming]);
  const linkOpen = use(LinkOpen);
  const reduced = useReducedMotion();
  const animate = streaming && !reduced;
  // no one-word last lines, but only for a reply already whole when it mounts: while a reply
  // streams, keeping its last two words together would pull a shown word down each time one arrives.
  // A reply that grew moments ago and remounts whole (the turn's content remounts as its ledger folds)
  // was just read as it streamed: its last line stays as it was, or its last word would jump down a line
  const [settledAtMount] = useState(() => keepLastWords ?? wholeAtMount(streaming, updatedAt));
  // a reply's closing sources paragraph is taken out of its words, streaming or not (so none is drawn and then taken away): the sources it cites come last, as one pill
  // that mounts when the reply is whole. A wall of words that mounted whole is split into paragraphs (./paragraphs); one that streamed in never is.
  const [splitAtMount] = useState(() => wholeAtMount(streaming, updatedAt));
  const { shown, from, run } = useMemo(() => shapeReply(blocks, streaming, splitAtMount), [blocks, streaming, splitAtMount]);
  return (
    <View style={[styles.column, style]}>
      {shown.map((b, i) => {
        const prev = shown[i - 1];
        const gap = gapBefore(b, prev, i);
        return isTextBlock(b) ? (
          <BlockView
            key={i}
            block={b}
            animate={animate}
            updatedAt={at[from[i] as number] ?? 0}
            veil={veil}
            variant={b.kind === "h" ? HEADING[b.level] : variant}
            color={color}
            selectable={selectable && (selectWhileStreaming || !streaming)}
            keepLastWords={settledAtMount}
            gap={gap}
          />
        ) : (
          <RichBlock
            key={i}
            block={b}
            animate={animate}
            growing={streaming && i === shown.length - 1}
            color={color}
            veil={veil}
            selectable={selectable}
            gap={gap}
          />
        );
      })}
      {pill && !streaming && run !== null ? (
        <View style={{ marginTop: 12 }}>
          <SourceChips run={run} open={linkOpen} />
        </View>
      ) : null}
    </View>
  );
}

/** A message's one sources pill, for a message that draws it after its cards (features/chat/SyloParts). */
export function SourcesFooter({ run }: { run: SourceRun }) {
  return <SourceChips run={run} open={use(LinkOpen)} />;
}

/** A heading's size: the reply has three of its own, between the body and a screen's title. */
const HEADING: Record<1 | 2 | 3 | 4, TypeToken> = { 1: "title.2", 2: "title.3", 3: "headline", 4: "headline" };

/**
 * The space above a block. Block gap 1em; list items sit together; a bold lead-in hugs
 * what it introduces, and so does a heading (it belongs to what follows); a heading opens more air
 * above it than a paragraph does, so a section reads as a section.
 */
function gapBefore(b: Block, prev: Block | undefined, i: number) {
  if (i === 0 || !prev) return 0;
  if (prev.kind === "h") return b.kind === "h" ? 6 : 8;
  if (b.kind === "h") return 26;
  if (b.kind === "li" && prev.kind === "li") return 6;
  if (prev.kind === "p" && prev.leadIn) return 4;
  if (b.kind === "hr" || prev.kind === "hr") return 20;
  if (b.kind === "code" || b.kind === "table") return 14;
  return 17;
}

type Rect = { left: number; top: number; width: number; height: number; lip: boolean };
type Veil = { id: number; rects: Rect[]; born: number };
type ViewRef = ComponentRef<typeof View>;

/** Native: the end marker inside the text (the web measures the DOM instead). */
const MARKED = Platform.OS !== "web";

const BlockView = memo(function BlockView({
  block,
  animate,
  updatedAt,
  veil,
  variant,
  color,
  selectable,
  keepLastWords,
  gap,
}: {
  block: TextBlock;
  animate: boolean;
  updatedAt: number;
  veil: string;
  variant: TypeToken;
  color: TextColorRole;
  selectable: boolean;
  keepLastWords: boolean;
  gap: number;
}) {
  const style = useMemo(() => ({ marginTop: gap }), [gap]);
  const [veils, setVeils] = useState<Veil[]>([]);
  const [cover, setCover] = useState<Rect[] | null>(animate ? WHOLE : null);
  const fontScale = useFontScale();
  const box = useRef<ViewRef>(null);
  const row = useRef<ViewRef>(null);
  const mark = useRef<ViewRef>(null);
  const shown = useRef(0);
  /** Where the text ended at the last commit, and how long it was. */
  const end = useRef<{ len: number; at: TextEnd } | null>(null);
  /** Commits whose ends are not read yet: the length shown before the first of them that takes a veil, and when that one was committed. */
  const unread = useRef<{ veilFrom: number | null; since: number } | null>(null);
  const idSeq = useRef(0);
  const wasAnimating = useRef(animate);
  const { colors, isDark } = useTheme();
  const lineHeight = lineHeightOf(variant, fontScale);
  const marked = MARKED && animate;

  useLayoutEffect(() => {
    const ending = wasAnimating.current && !animate;
    wasAnimating.current = animate;
    const before = shown.current;
    const now = block.length;
    shown.current = now;
    // the stream's last commit reveals the word it held back, veiled like any chunk; a stalled thread or a lump snaps in (./catch-up)
    const veiled = now > before && takesVeil({ animate, ending, lag: Date.now() - updatedAt, added: now - before });
    // commits not yet read (two in one frame on the web) are read as one: the veil starts where the words ended before the first that takes one
    const pending = unread.current ?? { veilFrom: null, since: 0 };
    // a block cut back before the read (a retry, a reset) has nothing left to veil from where it ended before
    if (pending.veilFrom !== null && now < pending.veilFrom) pending.veilFrom = null;
    if (veiled && pending.veilFrom === null) Object.assign(pending, { veilFrom: before, since: Date.now() });
    unread.current = pending;
    const read = () => {
      unread.current = null;
      const refs = { box: box.current, row: row.current, mark: mark.current, lineHeight };
      const last = end.current;
      const at = animate ? textEndNow(refs) : null;
      end.current = at ? { len: now, at } : null;
      // the cover follows the measured end while the block is written, and always goes once it isn't (./reveal-cover)
      const step = coverStep(animate, at, last?.at ?? null);
      if (step.set) setCover(step.to ? rectsFrom(step.to) : null);
      const shownBefore = pending.veilFrom;
      // a read the browser held back (a page in the background lays nothing out) shows what came meanwhile at once, as a stalled thread does (./catch-up)
      if (shownBefore === null || Date.now() - pending.since > LAG) return;
      let rects: Rect[];
      if (shownBefore === 0) {
        rects = WHOLE; // a new block arrives whole
      } else {
        // where the words already on screen end: measured now where the platform can (web), else as
        // measured at the last commit, when they were the whole text
        const from = textEndAt(refs, shownBefore) ?? (last?.len === shownBefore ? last.at : null);
        if (!from) return;
        rects = rectsFrom(from);
      }
      const born = Date.now();
      const id = idSeq.current++;
      // why: state set in the commit (native) or before the frame paints (web) is drawn with the new text, so the veil is there on its first frame
      setVeils((vs) => [...vs.filter((v) => born - v.born < FADE + 120).slice(-5), { id, rects, born }]);
    };
    if (!animate && pending.veilFrom === null) {
      read(); // nothing to measure: the cover goes
      return;
    }
    // read where the words end once they are laid out (./afterLayout): on the web a read in the commit laid the page out there and then, each chunk
    return afterLayout(box.current, read);
  }, [block.length, animate, updatedAt, lineHeight]);

  // drop spent veils once the stream goes quiet
  useEffect(() => {
    if (!veils.length) return;
    const t = setTimeout(() => setVeils((vs) => vs.filter((v) => Date.now() - v.born < FADE + 60)), FADE + 120);
    return () => clearTimeout(t);
  }, [veils]);

  const last = block.spans.length - 1;
  const quote = block.kind === "p" && block.quote;
  // a quote is a recessed well, never a bar down its side; its veils are painted in the well's own colour, so they cover only words
  const well = wellOn(colors, isDark, veil);
  const under = quote ? well : veil;
  const words = block.spans.reduce((n, x) => n + x.text.split(/\s+/).filter(Boolean).length, 0);
  // the paragraph's last two words share a no-break space, so one word never sits alone on the
  // last line (iOS's push-out strategy didn't take on this text); only in a paragraph of 5+ words
  const sites = linkHosts(block.spans).size > 0;
  const open = use(LinkOpen);
  // inline code in a quote steps once more, off the quote's own well
  const inline = quote ? wellOn(colors, isDark, well) : well;
  const spans = renderSpans(
    block.spans,
    { variant, color, colors, open, hosts: true, well: inline },
    keepLastWords && block.kind !== "h" && words >= 5 ? last : -1,
  );

  return (
    <View ref={box} style={[styles.block, style, quote ? [styles.quote, { backgroundColor: well }] : null]}>
      <View ref={row} style={[block.kind === "li" ? styles.row : null, block.kind === "li" && block.depth ? { marginLeft: block.depth * 18 } : null]}>
        {block.kind === "li" ? <ListMarker marker={block.marker} ordered={block.ordered} variant={variant} /> : null}
        <Text
          variant={variant}
          color={color}
          selectable={selectable}
          // the marker is an attachment character: VoiceOver reads the words alone; a link's site is read as its name, not with the arrow drawn after it
          accessibilityLabel={marked || sites ? spokenText(block.spans) : undefined}
          style={block.kind === "li" ? styles.itemText : null}
          accessibilityRole={block.kind === "h" ? "header" : undefined}
        >
          {spans}
          {marked ? <View ref={mark} style={styles.mark} /> : null}
        </Text>
      </View>
      {cover ? (
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          <Rects rects={cover} veil={under} />
        </View>
      ) : null}
      {veils.map((v) => (
        <Animated.View
          key={v.id}
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            {
              animationName: FADE_OUT,
              animationDuration: FADE,
              animationTimingFunction: cssEase.out,
              animationFillMode: "forwards",
            },
          ]}
        >
          <Rects rects={v.rects} veil={under} />
        </Animated.View>
      ))}
    </View>
  );
});

/** A veil's shape: the rest of the line from `at` (behind a soft lip), then everything below. */
function rectsFrom(at: TextEnd): Rect[] {
  return [
    // the lip starts at the boundary, over the new words only: the words on screen keep their ink
    { left: at.x, top: at.y, width: FAR, height: at.height, lip: true },
    { left: 0, top: at.y + at.height, width: FAR, height: FAR, lip: false },
  ];
}
const WHOLE: Rect[] = [{ left: 0, top: 0, width: FAR, height: FAR, lip: false }];

function Rects({ rects, veil }: { rects: Rect[]; veil: string }) {
  return rects.map((r, i) => (
    <View key={i} style={[styles.rect, { left: r.left, top: r.top, width: r.width, height: r.height }]}>
      {r.lip ? <Lip veil={veil} /> : null}
      <View style={[styles.flex, { backgroundColor: veil }]} />
    </View>
  ));
}

/**
 * A veil's soft leading edge, clear to the veil's colour across its width. On the web the CSS gradient expo-linear-gradient draws there, without its view,
 * which measures itself through onLayout (a read of the page in a timer, for each veil) to aim an angle that is across whatever the size.
 */
function Lip({ veil }: { veil: string }) {
  if (Platform.OS === "web")
    return <View style={{ width: LIP, height: "100%", backgroundImage: `linear-gradient(90deg, ${withZero(veil)}, ${veil})` } as object} />;
  return <LinearGradient colors={[withZero(veil), veil]} start={{ x: 0, y: 0.5 }} end={{ x: 1, y: 0.5 }} style={{ width: LIP, height: "100%" }} />;
}

/** The block's line height at this text size (RN sets it on every line). */
function lineHeightOf(variant: TypeToken, fontScale: number) {
  const { lineHeight, maxFontSizeMultiplier: cap } = typeScale[variant];
  return lineHeight * (cap ? Math.min(fontScale, cap) : fontScale);
}

/** The veil colour at alpha 0 (a gradient to `transparent` would pass through grey). */
function withZero(c: string) {
  if (c.startsWith("#") && c.length === 7) return `${c}00`;
  return "transparent";
}

/**
 * `open`: what a tap on a link does where it isn't `openLink` (a model-written block asks first, ../features/chat/ui/LinkedText).
 * `linkColor`: a link's ink where the link colour would not read (your own bubble's).
 */
export type Ink = {
  variant: TypeToken;
  color: TextColorRole;
  colors: ReturnType<typeof useTheme>["colors"];
  open?: (href: string) => void;
  linkColor?: string;
  /** Shows the site after a link whose words do not say it (a block of words; a table cell's link is shortened, not hidden). */
  hosts?: boolean;
  /** Inline code's fill: `wellOn` the colour under the words (`bg.sunken` where it isn't given). */
  well?: string;
};

/**
 * A recessed well (fenced code, inline code, a table's head band) on the colour under the words: the sunken fill, one step off the canvas, a
 * card and Sylo's dark bubble; where that is the colour under it (Sylo's light bubble is `bg.sunken`'s own grey, so its code had no fill), a
 * step further in: 5% toward the ink in light (1.13:1, the canvas-to-sunken step), halfway to the canvas in dark.
 */
export function wellOn(colors: Colors, isDark: boolean, under: string): string {
  const sunken = colors.bg.sunken;
  if (under.toLowerCase() !== sunken.toLowerCase()) return sunken;
  return isDark ? mixOklab(sunken, colors.bg.canvas, 0.5) : mixOklab(sunken, colors.text.primary, 0.05);
}

/** A well's corners inside Sylo's bubble, concentric with it (the words sit BUBBLE_PAD in from its edge). */
const WELL_CORNER = concentric("bubble", BUBBLE_PAD);

const WEB_LINKS = Platform.OS === "web";

/**
 * A link opens in the in-app browser (a new tab on the web); a tel: number dials; a link to an older message of the conversation opens Chat at
 * it (./message-link.ts); anything else is not a link. A link to a file is the thread's to open (./file-link.ts `FileLinks`), never this.
 */
export function openLink(href: string) {
  if (openMessageLink(href)) return;
  // a phone number a reply names (the crisis line) dials; nothing else but http(s) opens
  if (/^tel:\+?\d+$/.test(href)) {
    void openSystem(href).catch(() => {});
    return;
  }
  if (!/^https?:\/\//i.test(href)) return;
  void openPage(href).catch(() => {});
}

/**
 * What a tap on a link in the words below does: `openLink` unless a thread says otherwise. A thread whose words were written by someone the person
 * has not vouched for (a coding session in Remote: ../features/chat/thread-scope `trusted: false`) makes it ask first.
 */
export const LinkOpen = createContext<(href: string) => void>(openLink);

/**
 * Spans as children of one Text: plain words are bare strings (one text node, so the web measures
 * the end of the words from the DOM), the rest nested Texts that inherit the block's size.
 * `keep` is the index of the span whose last two words share a no-break space (-1: none).
 */
export function renderSpans(
  spans: Span[],
  { variant, color, colors, open = openLink, linkColor = colors.text.link, hosts = false, well = colors.bg.sunken }: Ink,
  keep = -1,
) {
  const sites = hosts ? linkHosts(spans) : null;
  return spans.flatMap((span, i) => {
    const site = sites?.get(i);
    const drawn = drawSpan(span, i);
    return site === undefined ? [drawn] : [drawn, drawSite(site, i)];
  });

  // The site after a link, in small tertiary words: a space (the line may break there) before it, and a no-break one before the arrow.
  // `data-site`: the web's veils don't count it as the block's words (./textEnd.web.ts)
  function drawSite(site: string, i: number) {
    return (
      <Text key={`site${i}`} variant="footnote" color="tertiary" {...(WEB_LINKS ? ({ dataSet: { site: "1" } } as object) : null)}>
        {` ${site}\u00A0\u2197`}
      </Text>
    );
  }

  function drawSpan(span: Span, i: number) {
    // an address of the app's own scheme that names no message opens nothing: its words are plain
    const s = span.href !== undefined && (deadAppLink(span.href) || isDeadWebLink(span.href)) ? { ...span, href: undefined } : span;
    const text = i === keep ? s.text.replace(/ (\S+\s*)$/, "\u00A0$1") : s.text;
    if (!s.bold && !s.italic && !s.code && !s.href) return text;
    return (
      <Text
        key={i}
        variant={variant}
        color={color}
        {...(WEB_LINKS && s.href ? ({ onPointerDown: notePointerDown } as object) : null)}
        // the click that ends a drag over a link's words is the end of the selection, not a tap on the link (web only)
        onPress={s.href ? (e) => (WEB_LINKS && pressWasDrag(e) ? undefined : open(s.href as string)) : undefined}
        accessibilityRole={s.href ? "link" : undefined}
        style={[
          s.bold ? styles.bold : null,
          s.italic ? styles.italic : null,
          s.code ? [styles.inlineCode, { backgroundColor: well }] : null,
          s.href ? [styles.link, { color: linkColor, textDecorationColor: linkColor }] : null,
        ]}
      >
        {text}
      </Text>
    );
  }
}

const FADE_IN = { from: { opacity: 0 }, to: { opacity: 1 } };

/**
 * The blocks with a shape of their own: a rule, a fenced code block, a table. They don't reveal word
 * by word (there is no line to veil); they fade in when they arrive and then grow in place.
 */
const RichBlock = memo(function RichBlock({
  block,
  animate,
  growing,
  color,
  veil,
  selectable,
  gap,
}: {
  block: Exclude<Block, TextBlock>;
  animate: boolean;
  /** The block is the end of a reply still streaming: its rows are still arriving. */
  growing: boolean;
  color: TextColorRole;
  veil: string;
  selectable: boolean;
  gap: number;
}) {
  const { colors, isDark } = useTheme();
  const style = useMemo(() => ({ marginTop: gap }), [gap]);
  // the fade is on the block for its own length only: an animation left on a view (fill "both") held native memory for as long as the row lived
  const [enter, setEnter] = useState(animate);
  useEffect(() => {
    if (!enter) return;
    const t = setTimeout(() => setEnter(false), FADE + 60);
    return () => clearTimeout(t);
  }, [enter]);
  const fade = enter ? { animationName: FADE_IN, animationDuration: FADE, animationTimingFunction: cssEase.out, animationFillMode: "both" as const } : null;
  if (block.kind === "hr") {
    return <View accessibilityRole="none" style={[styles.hr, { backgroundColor: colors.border.default }, style]} />;
  }
  if (block.kind === "code") {
    return (
      <Animated.View style={[styles.code, { backgroundColor: wellOn(colors, isDark, veil) }, style, fade]}>
        {block.lang ? (
          <Text variant="caption" color="tertiary" style={styles.codeLang} accessible={false}>
            {block.lang}
          </Text>
        ) : null}
        <SidewaysScroll showsHorizontalScrollIndicator={false} style={styles.sideways} contentContainerStyle={styles.codeScroll}>
          <Text variant="mono.small" color="primary" selectable={selectable && !block.open}>
            {block.code || " "}
          </Text>
        </SidewaysScroll>
      </Animated.View>
    );
  }
  return (
    <Animated.View style={[style, fade]}>
      <TableView block={block} growing={growing} color={color} veil={veil} selectable={selectable} corner={WELL_CORNER} />
    </Animated.View>
  );
});

const FADE_W = 36; // pt: the edge that says "there is more this way"

const ALIGN: Record<Align, "left" | "center" | "right"> = { left: "left", center: "center", right: "right" };

export function TableView({
  block,
  color,
  veil,
  selectable,
  stickyFirst = false,
  growing = false,
  corner,
}: {
  block: Extract<Block, { kind: "table" }>;
  /** Its rows are still arriving (the end of a streaming reply): its columns keep the shape its first row gave them until it is whole. */
  growing?: boolean;
  color: TextColorRole;
  veil: string;
  selectable: boolean;
  /** A document's table that scrolls sideways keeps its first column in place, so each row stays named while its other columns pass. */
  stickyFirst?: boolean;
  /** Its corners where it sits in a frame of its own (a reply's bubble: concentric with it); 12 elsewhere. */
  corner?: number;
}) {
  const { colors, isDark } = useTheme();
  const well = wellOn(colors, isDark, veil);
  // Each row that arrives would share the widths out again (and could tip the table from shared to sideways), so a table streaming in
  // reflowed and bounced row by row. While it grows it keeps the shape of its head and first row; once whole it takes its own, one settle.
  const whole = tableShape(block.head, block.rows);
  const held = useRef<ReturnType<typeof tableShape> | null>(null);
  if (!growing) held.current = null;
  else if (held.current === null && block.rows.length > 0) held.current = whole;
  const shape = growing && held.current && held.current.weight.length === whole.weight.length ? held.current : whole;
  const [width, setWidth] = useState(0);
  // until the first layout, share the width (the common case); then scroll only when it cannot fit
  const fits = width === 0 || tableFits(shape, width - 2);
  const [content, setContent] = useState(0);
  // inside the chat the table's own pan decides whose a sideways swipe is (the reply's, the sidebar's, the chat's or the table's), ./useSidewaysPan
  const { grouped, pan, scroller, farthest } = useSidewaysPan();
  const scrollSize = useRef({ view: 0, content: 0 });
  const sized = (next: Partial<typeof scrollSize.current>) => {
    Object.assign(scrollSize.current, next);
    farthest.set(Math.max(0, scrollSize.current.content - scrollSize.current.view));
  };
  // the first column stays when the table scrolls; one wider than 45% of the table is held to that, and its words wrap, so the rest has room to move
  const pinned = stickyFirst && !fits && block.head.length >= 3 && width > 0;
  const pinW = pinned ? Math.min(shape.natural[0] ?? 0, Math.floor((width - 2) * 0.45)) : 0;
  // where the columns are is kept off React's state (a scroll event set state ~30 times a second, and the whole table drew again for each): the
  // table draws again only when the "more this way" edge comes or goes, or its sizes change
  const scrollX = useRef(0);
  const [short, setShort] = useState(true);
  useEffect(() => {
    setShort(scrollX.current + (width - pinW) < content - 2);
  }, [width, pinW, content]);
  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const x = e.nativeEvent.contentOffset.x;
    scrollX.current = x;
    const next = x + (width - pinW) < content - 2;
    if (next !== short) setShort(next);
  };
  const more = !fits && width > 0 && content > 0 && short;
  // a row's height is the taller of its two halves, so a cell that wraps in one never shears the line across the pin
  const [rowH, setRowH] = useState<number[]>([]);
  const halves = useRef<[number[], number[]]>([[], []]);
  const measured = (side: 0 | 1, i: number) => (e: LayoutChangeEvent) => {
    halves.current[side][i] = e.nativeEvent.layout.height;
    const next = block.rows.map((_, r) => Math.max(halves.current[0][r + 1] ?? 0, halves.current[1][r + 1] ?? 0));
    next.unshift(Math.max(halves.current[0][0] ?? 0, halves.current[1][0] ?? 0));
    setRowH((was) => (was.length === next.length && was.every((h, k) => Math.abs(h - (next[k] ?? 0)) < 0.5) ? was : next));
  };
  const look = { shape, fits, pinned, pinW, tight: block.head.length >= 4, align: block.align, color, selectable, colors, well };
  /** The rows of columns `from` up to (not including) `to`: all of them, or the pinned one, or the rest. */
  const rows = (from: number, to: number, side: 0 | 1) => (
    <>
      <TableRow
        {...look}
        cells={block.head}
        from={from}
        to={to}
        head
        minHeight={pinned ? rowH[0] || undefined : undefined}
        onLayout={pinned ? measured(side, 0) : undefined}
      />
      {block.rows.map((row, r) => (
        <TableRow
          key={r}
          {...look}
          cells={row}
          from={from}
          to={to}
          head={false}
          minHeight={pinned ? rowH[r + 1] || undefined : undefined}
          onLayout={pinned ? measured(side, r + 1) : undefined}
        />
      ))}
    </>
  );
  const all = rows(0, block.head.length, 0);
  return (
    <View
      style={[styles.table, { borderColor: colors.border.default }, corner === undefined ? null : { borderRadius: corner }]}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
    >
      {fits ? (
        <View style={styles.tableScroll}>{all}</View>
      ) : (
        <SwipeHold pan={grouped ? pan : null}>
          <View style={styles.tablePinned} collapsable={false}>
            {pinned ? <View style={[styles.pin, { width: pinW, borderRightColor: colors.border.default }]}>{rows(0, 1, 0)}</View> : null}
            <View style={styles.tableMove}>
              <Animated.ScrollView
                ref={scroller}
                horizontal
                scrollEnabled={!grouped}
                showsHorizontalScrollIndicator={false}
                style={styles.sideways}
                contentContainerStyle={styles.tableScroll}
                scrollEventThrottle={32}
                onScroll={onScroll}
                onLayout={(e) => sized({ view: e.nativeEvent.layout.width })}
                onContentSizeChange={(w) => {
                  sized({ content: w });
                  setContent(w);
                }}
              >
                {pinned ? rows(1, block.head.length, 1) : all}
              </Animated.ScrollView>
              {more ? (
                <LinearGradient pointerEvents="none" colors={[withZero(veil), veil]} start={{ x: 0, y: 0.5 }} end={{ x: 1, y: 0.5 }} style={styles.tableFade} />
              ) : null}
            </View>
          </View>
        </SwipeHold>
      )}
    </View>
  );
}

type TableRowProps = {
  cells: Span[][];
  from: number;
  to: number;
  head: boolean;
  shape: ReturnType<typeof tableShape>;
  fits: boolean;
  pinned: boolean;
  pinW: number;
  tight: boolean;
  align: Align[];
  color: TextColorRole;
  selectable: boolean;
  colors: Ink["colors"];
  /** The head band's fill (`wellOn` the colour under the table). */
  well: string;
  minHeight: number | undefined;
  onLayout: ((e: LayoutChangeEvent) => void) | undefined;
};

/** One row of a table, columns `from` up to `to`. */
const TableRow = memo(function TableRow({
  cells,
  from,
  to,
  head,
  shape,
  fits,
  pinned,
  pinW,
  tight,
  align,
  color,
  selectable,
  colors,
  well,
  minHeight,
  onLayout,
}: TableRowProps) {
  const open = use(LinkOpen);
  const ink: Ink = { variant: head ? "subheadline.strong" : "subheadline", color: head ? "primary" : color, colors, open, well };
  const columns: number[] = [];
  for (let c = from; c < to; c++) columns.push(c);
  return (
    <View
      style={[
        styles.tableRow,
        head ? { backgroundColor: well } : { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.separator },
        minHeight ? { minHeight } : null,
      ]}
      onLayout={onLayout}
    >
      {columns.map((c) => (
        <View
          key={c}
          style={[
            styles.cell,
            tight && styles.cellTight,
            fits ? { flexGrow: shape.weight[c], flexShrink: 1, flexBasis: 0, minWidth: shape.min[c] } : { width: pinned && c === 0 ? pinW : shape.natural[c] },
          ]}
        >
          <Text variant={ink.variant} color={ink.color} align={ALIGN[align[c] ?? "left"]} selectable={selectable} style={head ? styles.bold : null}>
            {renderSpans(cells[c] ?? [], ink)}
          </Text>
        </View>
      ))}
    </View>
  );
}, sameRow);

/**
 * Whether a table row would draw the same: a table streaming in is parsed again with each word, so its rows come as new arrays holding the
 * same cells, and only the row being written has changed. A row measured for its pinned half (`onLayout`) draws again, as before.
 */
function sameRow(a: TableRowProps, b: TableRowProps): boolean {
  if (a.onLayout !== undefined || b.onLayout !== undefined) return false;
  if (a.from !== b.from || a.to !== b.to || a.head !== b.head || a.shape !== b.shape || a.fits !== b.fits || a.pinned !== b.pinned) return false;
  if (a.pinW !== b.pinW || a.tight !== b.tight || a.color !== b.color || a.selectable !== b.selectable || a.colors !== b.colors || a.well !== b.well)
    return false;
  if (a.minHeight !== b.minHeight) return false;
  for (let c = a.from; c < a.to; c++) if (a.align[c] !== b.align[c]) return false;
  return sameCells(a.cells, b.cells, a.from, a.to);
}

/** The table's own pan around it, in the chat; anywhere else the scroller is native and this is nothing. */
function SwipeHold({ pan, children }: { pan: ReturnType<typeof useSidewaysPan>["pan"] | null; children: ReactElement }) {
  return pan ? <VirtualGestureDetector gesture={pan}>{children}</VirtualGestureDetector> : children;
}

const styles = StyleSheet.create({
  column: { alignSelf: "stretch" },
  block: { overflow: "hidden" },
  row: { flexDirection: "row", alignItems: "flex-start" },
  flex: { flex: 1 },
  // why not `flex: 1`: its zero basis counts for nothing when a bubble sizes itself to its text, and Android then lays a list-only reply out one letter wide
  itemText: { flexShrink: 1 },
  bold: { fontWeight: "600" },
  italic: { fontStyle: "italic" },
  inlineCode: { fontFamily: typeScale["mono.small"].fontFamily, fontSize: typeScale["mono.code"].fontSize },
  link: { textDecorationLine: "underline" },
  quote: { borderRadius: WELL_CORNER, borderCurve: "continuous", paddingHorizontal: space[12], paddingVertical: space[8] },
  hr: { height: StyleSheet.hairlineWidth * 2, alignSelf: "stretch" },
  code: { borderRadius: WELL_CORNER, overflow: "hidden", alignSelf: "stretch" },
  codeLang: { paddingHorizontal: 14, paddingTop: 10 },
  codeScroll: { paddingHorizontal: 14, paddingVertical: 12 },
  // a sideways scroller is as tall as what it holds: React Native gives it flexGrow 1, and in a transcript row on Android (Legend's
  // absolutely placed cells) that grew the row on every layout pass, without end, until the chat went blank
  sideways: { flexGrow: 0 },
  table: { borderWidth: StyleSheet.hairlineWidth * 2, borderRadius: 12, overflow: "hidden", alignSelf: "stretch" },
  tableScroll: { flexGrow: 1, flexDirection: "column" },
  tablePinned: { flexDirection: "row", alignItems: "stretch" },
  pin: { borderRightWidth: StyleSheet.hairlineWidth * 2 },
  tableMove: { flex: 1, minWidth: 0 },
  tableFade: { position: "absolute", top: 0, bottom: 0, right: 0, width: FADE_W },
  tableRow: { flexDirection: "row", alignItems: "stretch" },
  cell: { paddingHorizontal: 12, paddingVertical: 9, justifyContent: "center" },
  cellTight: { paddingHorizontal: 10 },
  rect: { position: "absolute", flexDirection: "row" },
  mark: { width: 0, height: 0 },
});
