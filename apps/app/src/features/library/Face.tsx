/**
 * Face: an item drawn as itself, in a square (the grid's tile, the list's thumbnail). Never a generic
 * file icon: each kind shows what it holds (the brief: "a document's first lines, a receipt's merchant
 * and amount"), so the grid reads like the things, not like a folder.
 *
 *   ┌──────────┐ ┌──────────┐ ┌──────────┐ ┌──────────┐ ┌──────────┐ ┌──────────┐
 *   │  ┌────┐  │ │ ┌──────┐ │ │  ✈       │ │ To Priya │ │ (C)      │ │  photo,  │
 *   │  │▬▬▬ │  │ │ │def x │ │ │ Porter   │ │ Re: Q3 … │ │ Casa     │ │  cropped │
 *   │  │ ▬▬ │  │ │ │  ret │ │ │ Sep 14   │ │ ▬▬▬▬▬▬▬  │ │ Lume     │ │  square  │
 *   │  │[PDF]  │ │ └──────┘ │ │ $206.15  │ │ 📎 2     │ │ casal…   │ │          │
 *   └──────────┘ └──────────┘ └──────────┘ └──────────┘ └──────────┘ └──────────┘
 *    document     code         receipt      email        link         photo
 *
 * - Paper is paper in both themes (as Files draws a PDF's page, and Chat's DocumentCard): a document,
 *   a receipt and an email are drawn with the light scheme's surface, rules and ink, on the well.
 *   Code is the theme's own sheet, coloured as Chat's code card colours it.
 * - The words on a face are a picture of the thing: real text, its first lines, at a fixed size that
 *   follows the face (never Dynamic Type: the tile's own title and meta under it carry the words, and
 *   they grow). Hidden from assistive tech; the tile says what it is.
 * - A photo is drawn whole in the square (contain, on the well), so a wide one shows its whole width and a tall one its whole height, never cropped to
 *   a middle (a name written across a landscape photo stays legible); the 1 pt inside outline images get where they meet a surface.
 * - Designed at 180 (a phone's two columns); every size scales from it (`k`), so the list's 40 pt
 *   thumbnail and the web's dense grid show the same face, smaller.
 */

import { t } from "@lingui/core/macro";
import { readPage } from "@sylo/protocol/client/doc-page";
import { Image } from "expo-image";
import { SymbolView } from "expo-symbols";
import { Text as RNText, StyleSheet, View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { fileType } from "@/core/files/kind";
import { mixOklab, p, colors as palette, radius, typeScale, useTheme, type ViewStyleProp, withAlpha } from "@/design";
import { htmlPreview } from "@/features/chat/cards/artifacts/html";
import { PageArt } from "@/features/chat/cards/artifacts/page/PageArt";
import { paletteOf, seedOf, toneOf } from "@/features/chat/cards/artifacts/page/tones";
import { type Token, tokenColor, tokenizeLines } from "@/features/chat/cards/artifacts/syntax";
import { previewWords } from "@/features/chat/cards/artifacts/wire";
import { useLanguageUpdates } from "@/i18n/Provider";
import { KindDisc, LetterDisc, PictureRim, siteFill, Text } from "@/ui";
import { usePhotoImage } from "./photo";
import { textOnPaper } from "./thumb/sheet-ground";
import { type Thumb, useThumbFace } from "./thumb/thumbs";
import type { DocumentItem, EmailItem, LibraryItem, LinkItem, PhotoItem, ReceiptItem } from "./types";
import { RECEIPT_GLYPH, receiptState, videoLength } from "./words";

const PAPER = palette.light;
/** The size the faces are drawn at; every other size scales from it. */
const DESIGN = 180;
/** A Letter page's height over its width. */
const PAGE_RATIO = 11 / 8.5;
const MONO = typeScale["mono.small"].fontFamily;

/** The face's corner at this size: the tile's 14 at 180, never less than 8 (a 40 pt thumbnail). */
export function faceCorner(size: number): number {
  return Math.max(8, Math.round((radius.row * size) / DESIGN));
}

/** A picture's text: a fixed size (no Dynamic Type), never read aloud. */
function Tiny({
  size,
  weight = "400",
  color,
  lines,
  mono,
  children,
  style,
}: {
  size: number;
  weight?: "400" | "600" | "700";
  color: string;
  lines?: number;
  mono?: boolean;
  children: string;
  style?: object;
}) {
  return (
    <Text
      variant="caption2"
      maxFontSizeMultiplier={1}
      allowFontScaling={false}
      numberOfLines={lines}
      style={[
        { fontSize: size, lineHeight: Math.round(size * 1.28 * 10) / 10, fontWeight: weight, color, letterSpacing: 0 },
        mono && { fontFamily: MONO },
        style,
      ]}
    >
      {children}
    </Text>
  );
}

export function Face({ item, size, now, style }: { item: LibraryItem; size: number; now: number; style?: ViewStyleProp }) {
  const { colors } = useTheme();
  const corner = faceCorner(size);
  // what a file or a page holds, drawn small (./thumb): until it is made (or for an item that has none) the designed face below stands
  const { thumb, face } = useThumbFace(item);
  return (
    <View
      style={[styles.face, { width: size, height: size, borderRadius: corner, backgroundColor: colors.bg.sunken }, style]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      aria-hidden
      pointerEvents="none"
    >
      {item.kind === "photo" ? <PhotoFace item={item} size={size} corner={corner} /> : null}
      {item.kind === "document" && thumb !== undefined ? <ThumbFace item={item} size={size} corner={corner} thumb={thumb} /> : null}
      {item.kind === "document" && thumb === undefined && face === "designed" ? (
        item.document.format === "Code" ? (
          <CodeFace item={item} size={size} />
        ) : (
          <DocFace item={item} size={size} />
        )
      ) : null}
      {item.kind === "receipt" ? <ReceiptFace item={item} size={size} now={now} /> : null}
      {item.kind === "email" ? <EmailFace item={item} size={size} /> : null}
      {item.kind === "link" ? <LinkFace item={item} size={size} /> : null}
    </View>
  );
}

// ───────────────────────────────────────── photo

function PhotoFace({ item, size, corner }: { item: PhotoItem; size: number; corner: number }) {
  const { colors } = useTheme();
  const { image } = usePhotoImage(item);
  return (
    <>
      {image === undefined ? (
        <View style={{ width: size, height: size, backgroundColor: colors.bg.sunken }} />
      ) : (
        <View style={{ width: size, height: size, backgroundColor: colors.bg.sunken }}>
          <Image source={image} contentFit="contain" style={{ width: size, height: size }} transition={0} recyclingKey={item.id} />
        </View>
      )}
      {/* the 1 pt inside outline where an image meets a surface */}
      <PictureRim radius={corner} />
    </>
  );
}

// ───────────────────────────────────────── a document: its first page, and the pages under it

/** A paper sheet, centred in the face; with more than one page, the next one shows under it. */
function Sheet({
  size,
  w,
  h,
  pages = 1,
  children,
  pad,
  paper = PAPER.bg.surface,
}: {
  size: number;
  w: number;
  h: number;
  pages?: number;
  children: React.ReactNode;
  pad: number;
  paper?: string;
}) {
  const { elevation } = useTheme();
  const k = size / DESIGN;
  const r = Math.max(2, Math.round(4 * k));
  const edge = {
    backgroundColor: paper,
    borderRadius: r,
    borderCurve: "continuous" as const,
    boxShadow: `${elevation.thumb}, inset 0 0 0 1px ${PAPER.border.subtle}`,
  };
  const off = Math.max(2, Math.round(4 * k));
  return (
    <View style={{ width: w + (pages > 1 ? off : 0), height: h + (pages > 1 ? off : 0) }}>
      {pages > 1 ? <View style={[styles.under, edge, { width: w, height: h, top: off, start: off }]} /> : null}
      <View style={[edge, styles.sheet, { width: w, height: h, padding: pad }]}>{children}</View>
    </View>
  );
}

/** The PDF's tab: the format on a small ink label, as Chat's DocumentCard draws it. */
function FormatTab({ label, k }: { label: string; k: number }) {
  return (
    <View
      style={[
        styles.tab,
        {
          backgroundColor: PAPER.bg.inverse,
          start: Math.round(6 * k),
          bottom: Math.round(6 * k),
          paddingHorizontal: Math.max(2, Math.round(4 * k)),
          borderRadius: Math.max(2, Math.round(3 * k)),
        },
      ]}
    >
      <Tiny size={Math.max(5, 8 * k)} weight="700" color={PAPER.text.inverse}>
        {label}
      </Tiny>
    </View>
  );
}

function firstHeading(body: string): string | null {
  const m = /^# (.+)$/m.exec(body);
  return m ? m[1].trim() : null;
}

function DocFace({ item, size }: { item: DocumentItem; size: number }) {
  useLanguageUpdates();
  const k = size / DESIGN;
  const h = Math.round(size * 0.86);
  const w = Math.round(h / PAGE_RATIO);
  const pad = Math.round(10 * k);
  // a page's head is its heading and its lede, never the block's own lines
  const page =
    item.document.format === "Markdown" && item.remote?.kind !== "file" ? (readPage(item.document.excerpt) ?? readPage(item.document.body)) : undefined;
  if (page !== undefined) {
    // a page is its own poster: its drawing, its kicker and its title with the accent, on its tone's paper
    const tone = paletteOf("light", toneOf(page.page.tone, page.page.title));
    const pg = page.page;
    const lead = pg.accent !== undefined ? pg.title.slice(0, pg.title.length - pg.accent.length) : pg.title;
    const last = pg.accent !== undefined ? pg.title.slice(pg.title.length - pg.accent.length) : "";
    return (
      <Sheet size={size} w={w} h={h} pages={item.document.pages} pad={0} paper={tone.paper}>
        <PageArt template={pg.template} seed={seedOf(pg.title)} tone={tone} height={Math.round(h * 0.34)} />
        <View style={{ padding: pad, gap: 3 * k }}>
          {pg.kicker ? (
            <Tiny size={5.5 * k} weight="600" color={tone.text} lines={1} mono>
              {pg.kicker.toUpperCase()}
            </Tiny>
          ) : null}
          <RNText numberOfLines={4} style={{ fontSize: 10 * k, lineHeight: 11 * k, fontWeight: "800", color: PAPER.text.primary, textTransform: "uppercase" }}>
            {lead}
            {last ? <RNText style={{ color: tone.text }}>{last}</RNText> : null}
          </RNText>
        </View>
        <FormatTab label={t`PAGE`} k={k} />
      </Sheet>
    );
  }
  // a web page's face is its words (its title and visible text), from its excerpt's source: never its tags
  const words = item.document.format === "HTML" ? htmlPreview(item.document.excerpt, item.title) : undefined;
  // a document your Sylo wrote has plain words for a body (no `# ` left in them): its heading is the one its excerpt opens with, as a file's thumbnail has it
  const heading = words ? words.heading : firstHeading(item.document.format === "Markdown" ? item.document.excerpt : item.document.body);
  // the first page's words, as the page sets them: its heading, then the text under it
  // a Markdown document's page is its plain excerpt: its own marks would show as asterisks on a page this small
  const text =
    item.remote?.kind === "file" || item.document.format === "File"
      ? item.file.name
      : words
        ? words.text
        : item.document.format === "Markdown"
          ? previewWords(heading ?? "", item.document.excerpt)
          : item.document.body
              .split(/\n---\n/)[0]
              .split("\n")
              .filter((l) => l.trim() && !l.startsWith("# "))
              .join(" ");
  return (
    <Sheet size={size} w={w} h={h} pages={item.document.pages} pad={pad}>
      {heading ? (
        <Tiny size={9.5 * k} weight="700" color={PAPER.text.primary} lines={2} style={{ marginBottom: 4 * k }}>
          {heading}
        </Tiny>
      ) : null}
      <Tiny size={7.5 * k} color={PAPER.text.secondary} lines={heading ? 8 : 10}>
        {text}
      </Tiny>
      <FormatTab label={(item.document.format === "File" ? (item.document.label ?? "File") : item.document.format).toUpperCase()} k={k} />
    </Sheet>
  );
}

// ───────────────────────────────────────── code: the theme's own sheet, coloured as Chat's code card

function CodeFace({ item, size }: { item: DocumentItem; size: number }) {
  const lines = tokenizeLines(item.document.body, item.document.language ?? "python").slice(0, 11);
  return <CodeSheet lines={lines} size={size} label={(item.file.name.split(".").pop() ?? "TXT").toUpperCase()} />;
}

function CodeSheet({ lines, size, label, paper = false }: { lines: Token[][]; size: number; label: string; paper?: boolean }) {
  const theme = useTheme().colors;
  const colors = paper ? PAPER : theme;
  const k = size / DESIGN;
  const h = Math.round(size * 0.86);
  const w = Math.round(size * 0.8);
  return (
    <View
      style={[
        styles.sheet,
        {
          width: w,
          height: h,
          padding: Math.round(10 * k),
          borderRadius: Math.max(3, Math.round(6 * k)),
          backgroundColor: colors.bg.surface,
          boxShadow: `inset 0 0 0 1px ${colors.border.subtle}`,
        },
      ]}
    >
      {lines.map((tokens, i) => (
        <Text
          key={i}
          variant="caption2"
          maxFontSizeMultiplier={1}
          allowFontScaling={false}
          numberOfLines={1}
          style={{ fontFamily: MONO, fontSize: 6.5 * k, lineHeight: 9.5 * k, letterSpacing: 0, fontWeight: "400" }}
        >
          {/* plain spans: they inherit the line's size (the kit's Text would set its own) */}
          {tokens.length
            ? tokens.map((t, j) => (
                <RNText key={j} style={{ color: tokenColor(colors, t.t) }}>
                  {t.s}
                </RNText>
              ))
            : " "}
        </Text>
      ))}
      <View
        style={[
          styles.tab,
          {
            backgroundColor: colors.bg.inverse,
            end: Math.round(6 * k),
            bottom: Math.round(6 * k),
            paddingHorizontal: Math.max(2, Math.round(4 * k)),
            borderRadius: Math.max(2, Math.round(3 * k)),
          },
        ]}
      >
        <Tiny size={Math.max(5, 8 * k)} weight="700" color={colors.text.inverse}>
          {label}
        </Tiny>
      </View>
    </View>
  );
}

// ───────────────────────────────────────── a thumbnail: the file or page itself, drawn small (./thumb)

/**
 * What an item's own contents make of its face: a page, an SVG or a picture (all drawn once by the thumbnailer into one bitmap, fitted and centred: no script ran)
 * fills the square like a photo, and the first lines of a text file are the code face's, a Markdown file's the page's.
 */
function ThumbFace({ item, size, corner, thumb }: { item: DocumentItem; size: number; corner: number; thumb: Thumb }) {
  const { colors } = useTheme();
  const k = size / DESIGN;
  if (thumb.t === "text") {
    const type = fileType({ name: item.file.name, media: item.file.mime });
    if (type === "markdown") {
      const as: DocumentItem = {
        ...item,
        remote: { kind: "document", id: item.remote?.id ?? "" },
        document: { ...item.document, format: "Markdown", excerpt: thumb.text, body: thumb.text },
      };
      return <DocFace item={as} size={size} />;
    }
    const lines: Token[][] =
      type === "json"
        ? tokenizeLines(thumb.text, "json").slice(0, 11)
        : thumb.text
            .split("\n")
            .slice(0, 11)
            .map((line) => (line ? [{ t: "plain" as const, s: line }] : []));
    return (
      <CodeSheet lines={lines} size={size} paper={textOnPaper(type)} label={(item.document.label ?? item.file.name.split(".").pop() ?? "TXT").toUpperCase()} />
    );
  }
  const type = fileType({ name: item.file.name, media: item.file.mime });
  const length = videoLength(item);
  return (
    <>
      <View
        style={{
          width: size,
          height: size,
          backgroundColor: type === "html" ? PAPER.bg.surface : colors.bg.sunken,
        }}
      >
        <Image
          source={{ uri: thumb.uri }}
          cachePolicy="none"
          // a picture is shown whole; a page or a sheet is cut off at the foot, its top being what says what it is
          contentFit={type === "image" ? "contain" : "cover"}
          contentPosition={type === "image" ? "center" : "top"}
          style={styles.fill}
          transition={0}
          recyclingKey={item.id}
        />
      </View>
      {type === "html" ? <FormatTab label="HTML" k={k} /> : null}
      {length !== null && size >= LENGTH_PILL_MIN ? <LengthPill label={length} k={k} /> : null}
      {/* the 1 pt inside outline where an image meets a surface */}
      <PictureRim radius={corner} />
    </>
  );
}

/** The smallest face that wears a video's length: a list's 40 or 56 pt thumbnail says it in its facts line instead. */
const LENGTH_PILL_MIN = 96;

/** A video's length, bottom right of its tile ("1:23"). */
function LengthPill({ label, k }: { label: string; k: number }) {
  return (
    <View style={[styles.length, { right: 8 * k, bottom: 8 * k, paddingHorizontal: 6 * k, paddingVertical: 2 * k, borderRadius: 8 * k }]}>
      <Tiny size={Math.max(10, 12 * k)} weight="600" color="#FFFFFF" style={styles.lengthText}>
        {label}
      </Tiny>
    </View>
  );
}

// ───────────────────────────────────────── a receipt: the slip, its merchant and its total

/** The slip's torn foot: a zigzag, in the paper's colour, under the slip. */
/**
 * The slip's torn foot: a zigzag in the paper's colour, its teeth edged with the paper's hairline (so
 * the slip's outline reads on the light well, as its sides do).
 */
export function Tear({ w, depth, tooth }: { w: number; depth: number; tooth: number }) {
  const n = Math.max(4, Math.round(w / tooth));
  const step = w / n;
  let teeth = `M${w} 0`;
  for (let i = n; i > 0; i--) teeth += ` L${(i - 0.5) * step} ${depth - 0.5} L${(i - 1) * step} 0`;
  return (
    <Svg width={w} height={depth} style={styles.tear}>
      <Path d={`M0 0 L${w} 0 ${teeth.slice(teeth.indexOf("L"))} Z`} fill={PAPER.bg.surface} />
      <Path d={teeth} fill="none" stroke={PAPER.border.default} strokeWidth={0.75} />
    </Svg>
  );
}

function ReceiptFace({ item, size, now }: { item: ReceiptItem; size: number; now: number }) {
  useLanguageUpdates();
  const { elevation } = useTheme();
  const k = size / DESIGN;
  const r = item.receipt;
  const w = Math.round(size * 0.62);
  const h = Math.round(size * 0.8);
  const total = r.total.display;
  // the total fills the slip's width at most: a longer amount sets a size smaller
  const totalSize = Math.min(19 * k, (w - 20 * k) / (Math.max(5, total.length) * 0.6));
  const state = receiptState(item, now);
  return (
    <View style={{ width: w, height: h + 4 * k }}>
      <View
        style={[
          styles.slip,
          // the paper's own hairline on its sides and top (no bottom: the torn foot carries it), and the thumb's lift
          {
            width: w,
            height: h,
            paddingHorizontal: Math.round(10 * k),
            paddingTop: Math.round(10 * k),
            paddingBottom: Math.round(8 * k),
            backgroundColor: PAPER.bg.surface,
            boxShadow: `${elevation.thumb}, inset 1px 1px 0 0 ${PAPER.border.subtle}, inset -1px 0 0 0 ${PAPER.border.subtle}`,
          },
        ]}
      >
        <KindDisc kind={RECEIPT_GLYPH[r.category]} size={Math.round(24 * k)} />
        <Tiny size={10 * k} weight="700" color={PAPER.text.primary} lines={2} style={{ marginTop: 6 * k }}>
          {r.merchant}
        </Tiny>
        <View style={[styles.dash, { borderColor: PAPER.border.strong, marginVertical: 6 * k }]} />
        {/* what it was for, in its own first line ("Toronto (YYZ) to Montreal (YUL)") */}
        {r.lines[0] ? (
          <Tiny size={7.5 * k} color={PAPER.text.secondary} lines={2}>
            {r.lines[0].value}
          </Tiny>
        ) : null}
        <View style={styles.spacer} />
        {state ? (
          <Tiny size={7.5 * k} weight={r.status === "due" ? "600" : "400"} color={r.status === "due" ? p.amberInk : PAPER.text.secondary} lines={1}>
            {state}
          </Tiny>
        ) : null}
        <Tiny size={totalSize} weight="700" color={PAPER.text.primary} lines={1} style={styles.tabular}>
          {total}
        </Tiny>
      </View>
      <Tear w={w} depth={Math.max(2, 3.5 * k)} tooth={Math.max(3, 6 * k)} />
    </View>
  );
}

// ───────────────────────────────────────── an email: who it went to, the subject, its first lines

function EmailFace({ item, size }: { item: EmailItem; size: number }) {
  useLanguageUpdates();
  const k = size / DESIGN;
  const e = item.email;
  const recipients = e.to.map((p) => p.name).join(", ");
  const w = Math.round(size * 0.84);
  const h = Math.round(size * 0.74);
  const first = e.body
    .split("\n")
    .filter((l) => l.trim())
    .slice(1)
    .join(" ");
  const files = e.attachments?.length ?? 0;
  return (
    <View
      style={[
        styles.sheet,
        styles.mail,
        {
          width: w,
          height: h,
          padding: Math.round(10 * k),
          borderRadius: Math.max(3, Math.round(6 * k)),
          backgroundColor: PAPER.bg.surface,
          boxShadow: `0 1px 3px rgba(24,28,50,.10), inset 0 0 0 1px ${PAPER.border.subtle}`,
        },
      ]}
    >
      <Tiny size={7 * k} color={PAPER.text.tertiary} lines={1}>
        {t`To ${recipients}`}
      </Tiny>
      <Tiny size={9.5 * k} weight="700" color={PAPER.text.primary} lines={2} style={{ marginTop: 2 * k }}>
        {e.subject}
      </Tiny>
      <View style={[styles.rule, { backgroundColor: PAPER.border.default, marginVertical: 5 * k }]} />
      <Tiny size={7 * k} color={PAPER.text.secondary} lines={files ? 3 : 4}>
        {first}
      </Tiny>
      {files ? (
        <View style={[styles.clip, { marginTop: "auto", gap: 2 * k }]}>
          <SymbolView
            name={{ ios: "paperclip", android: "attach_file", web: "attach_file" }}
            size={Math.round(9 * k)}
            tintColor={PAPER.text.secondary}
            weight="semibold"
          />
          <Tiny size={7 * k} weight="600" color={PAPER.text.secondary}>
            {String(files)}
          </Tiny>
        </View>
      ) : null}
    </View>
  );
}

// ───────────────────────────────────────── a link: the site's letter, its title, its address

function LinkFace({ item, size }: { item: LinkItem; size: number }) {
  const { colors, isDark } = useTheme();
  const k = size / DESIGN;
  const fill = siteFill(item.link.domain);
  // the site's clay, washed over the well: strong enough to tell sites apart, soft enough for ink
  const ground = isDark ? mixOklab(colors.bg.sunken, fill, 0.2) : mixOklab("#FFFFFF", fill, 0.5);
  return (
    <View style={[StyleSheet.absoluteFill, styles.link, { backgroundColor: ground, padding: Math.round(14 * k) }]}>
      <LetterDisc domain={item.link.domain} size={Math.round(32 * k)} />
      <Tiny size={13 * k} weight="700" color={colors.text.primary} lines={2} style={{ marginTop: 10 * k }}>
        {item.title}
      </Tiny>
      {item.link.description ? (
        <Tiny size={8.5 * k} color={withAlpha(colors.text.primary, 0.72)} lines={3} style={{ marginTop: 4 * k }}>
          {item.link.description}
        </Tiny>
      ) : null}
      <View style={styles.spacer} />
      <View style={[styles.clip, { gap: 3 * k }]}>
        <SymbolView
          name={{ ios: "link", android: "link", web: "link" }}
          size={Math.round(9 * k)}
          tintColor={withAlpha(colors.text.primary, 0.7)}
          weight="semibold"
        />
        <Tiny size={8 * k} weight="600" color={withAlpha(colors.text.primary, 0.7)} lines={1}>
          {item.link.domain}
        </Tiny>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { width: "100%", height: "100%" },
  face: { alignItems: "center", justifyContent: "center", overflow: "hidden", borderCurve: "continuous" },
  sheet: { overflow: "hidden" },
  under: { position: "absolute" },
  tab: { position: "absolute" },
  length: { position: "absolute", backgroundColor: "rgba(0,0,0,0.62)" },
  lengthText: { fontVariant: ["tabular-nums"] },
  slip: { borderTopLeftRadius: 3, borderTopRightRadius: 3 },
  tear: { marginTop: -0.5 },
  dash: { borderTopWidth: 1, borderStyle: "dashed", alignSelf: "stretch" },
  rule: { height: StyleSheet.hairlineWidth, alignSelf: "stretch" },
  spacer: { flex: 1 },
  mail: {},
  clip: { flexDirection: "row", alignItems: "center" },
  link: { borderCurve: "continuous" },
  tabular: { fontVariant: ["tabular-nums"] },
});
