/**
 * A document as the PDF it looks like: the reader's own page, set on Letter paper. Not a second rendering of the words: the same parse and the same
 * tokens the screen uses, laid out in points.
 *
 *   const bytes = documentPdf({ title: "Podcast summary", body, scheme: "light" });
 *
 * - The blocks are `parseBlocks(body, { document: true })` (fx/markdown), the parser DocumentMarkdown draws with: headings in four sizes, paragraphs with
 *   bold, italic, code and links, lists as deep as they are written (bullets, numbers, task boxes), tables as a grid with a shaded head, fenced code on a
 *   shaded box, quotes with their bar, rules. A table keeps every cell, wraps inside its cell and repeats its head on the next page.
 * - A `sylo-page` document (packages/protocol client/doc-page) is drawn as PageView draws it: the kicker, the big title whose last words take the accent,
 *   the lede, the credits, the drawing in the page's tone (features/chat/cards/artifacts/page/art), the strip of numbers, the index, the numbered sections
 *   and the sources.
 * - Colours are the app's: `colors[scheme]` and the page's tone. The type scale is the app's, set at 0.75 of its size (a phone's column is 350 points
 *   wide, a Letter page's measure is 504).
 * - Nothing is fetched. An image is its words, as on the screen (the parser says so). Text the standard fonts cannot show becomes its nearest plain form.
 *
 * `layoutDocument` returns the canvas, so a test reads the pages' ops; `documentPdf` is its bytes.
 */

import { t } from "@lingui/core/macro";
import { ledeParts, type PageRead, pageParts, readPage } from "@sylo/protocol/client/doc-page";
import { colors, type Scheme } from "@/design/tokens";
import { ART_H, ART_W, artOf } from "@/features/chat/cards/artifacts/page/art";
import { paletteOf, seedOf, toneOf } from "@/features/chat/cards/artifacts/page/tones";
import { type Align, type Block, parseBlocks, type Span } from "@/fx/markdown";
import { LANDSCAPE, PAGE_H, type PageSize, PdfCanvas, PORTRAIT } from "./pdf-canvas";
import { type FontKey, textWidth } from "./pdf-fonts";

/** The app's points to this page's: every size and gap below is the screen's, scaled. */
const K = 0.75;
const MARGIN_X = 54;
const MARGIN_TOP = 54;
const MARGIN_BOTTOM = 66;

// the screen's type scale (design/typography), in this page's points
const BODY = { size: 15 * K, lead: 23 * K };
const HEADINGS = {
  1: { size: 22 * K, lead: 28 * K },
  2: { size: 20 * K, lead: 26 * K },
  3: { size: 18 * K, lead: 24 * K },
  4: { size: 17 * K, lead: 22 * K },
} as const;
const CELL = { size: 14 * K, lead: 20 * K };
const MONO = { size: 13 * K, lead: 18 * K };
const INDENT = 22 * K;

/**
 * The vertical rhythm at a squeeze `v` (1 is the screen's): every leading shortened by it. A document whose last page would hold only a stub is
 * laid out again a little tighter until the stub is gone (layoutDocument); the type and the line breaks stay as they were.
 */
function rhythm(v: number) {
  const lead = (size: number, l: number) => ({ size, lead: l * v });
  return {
    BODY: lead(BODY.size, BODY.lead),
    HEADINGS: {
      1: lead(HEADINGS[1].size, HEADINGS[1].lead),
      2: lead(HEADINGS[2].size, HEADINGS[2].lead),
      3: lead(HEADINGS[3].size, HEADINGS[3].lead),
      4: lead(HEADINGS[4].size, HEADINGS[4].lead),
    },
    CELL: lead(CELL.size, CELL.lead),
    MONO: lead(MONO.size, MONO.lead),
  };
}

type Palette = {
  canvas: string;
  ink: string;
  secondary: string;
  tertiary: string;
  link: string;
  sunken: string;
  rule: string;
  line: string;
  quoteBar: string;
};

/** A colour token over the canvas as one opaque colour ("rgba(17,18,23,.14)" on white): a PDF has no alpha on text and a hairline is a grey. */
function solid(token: string, over: string): string {
  const m = /^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/.exec(token);
  if (!m) return token;
  const a = Number(m[4]);
  const under = Number.parseInt(over.slice(1), 16);
  const mix = (v: number, shift: number) =>
    Math.round(v * a + ((under >> shift) & 255) * (1 - a))
      .toString(16)
      .padStart(2, "0");
  return `#${mix(Number(m[1]), 16)}${mix(Number(m[2]), 8)}${mix(Number(m[3]), 0)}`.toUpperCase();
}

function paletteFor(scheme: Scheme): Palette {
  const c = colors[scheme];
  return {
    canvas: c.bg.canvas,
    ink: c.text.primary,
    secondary: c.text.secondary,
    tertiary: c.text.tertiary,
    link: c.text.link,
    sunken: c.bg.sunken,
    rule: solid(c.border.default, c.bg.canvas),
    line: solid(c.separator, c.bg.canvas),
    quoteBar: solid(c.border.strong, c.bg.canvas),
  };
}

// ───────────────────────────────────────── inline text

/** A run of words in one face. */
type Run = { text: string; font: FontKey; color: string; size: number; href?: string; underline?: boolean };
type Piece = { run: Run; text: string; w: number; space: boolean };
type Line = { pieces: Piece[]; width: number };

const SAFE_LINK = /^(https?:|mailto:|tel:)/i;

function runsOf(spans: readonly Span[], base: { font: FontKey; size: number; color: string }, p: Palette): Run[] {
  return spans.map((s) => {
    const bold = s.bold;
    const italic = s.italic === true;
    const font: FontKey = s.code
      ? bold
        ? "mono-bold"
        : "mono"
      : base.font.startsWith("serif")
        ? italic
          ? "serif-italic"
          : "serif"
        : bold && italic
          ? "sans-bold-italic"
          : bold
            ? "sans-bold"
            : italic
              ? "sans-italic"
              : base.font === "sans-bold"
                ? "sans-bold"
                : base.font === "sans-italic"
                  ? "sans-italic"
                  : "sans";
    // inline code is set a step smaller, as the screen's `mono.code` is
    const size = s.code ? base.size * 0.92 : base.size;
    const linked = s.href !== undefined && SAFE_LINK.test(s.href);
    // a table cell shows an address shortened, and `whole` is its words in full: the link carries the full address either way
    return {
      text: s.text,
      font,
      size,
      color: linked ? p.link : base.color,
      ...(linked ? { href: s.href, underline: true } : {}),
    };
  });
}

// Chinese and Japanese have no spaces: a line may break between any two characters of them, except where the mark that follows must not start a line
// or the one before it must not end one (the usual rules for kana and ideographs). Hangul is written with spaces, so it breaks at them, as Latin does.
const CJK = /[\u2E80-\u312F\u3190-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF\u{20000}-\u{3FFFF}]/u;
const NO_START = new Set([..."、。，．：；！？）］｝〉》」』】〕〗〙〛ー々ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮ・…‥”’"]);
const NO_END = new Set([..."（［｛〈《「『【〔〖〘〚“‘"]);

/** A word as the units a line may break between: a word of letters stays whole, each ideograph or kana stands alone with the marks that cling to it. */
export function breakUnits(word: string): string[] {
  const units: string[] = [];
  let prev = "";
  for (const ch of word) {
    const join = prev === "" || !(CJK.test(prev) || CJK.test(ch)) || NO_START.has(ch) || NO_END.has(prev);
    if (join && units.length) units[units.length - 1] += ch;
    else units.push(ch);
    prev = ch;
  }
  return units;
}

/** Words into lines of runs that fit `width`: greedy, a hard line break where the text has one, a word wider than the line broken inside itself. */
function wrapRuns(runs: readonly Run[], width: number): Line[] {
  const lines: Line[] = [];
  let line: Line = { pieces: [], width: 0 };
  const flush = () => {
    // a line does not end in the space it broke at
    while (line.pieces.length && line.pieces[line.pieces.length - 1]?.space) {
      line.width -= line.pieces.pop()?.w ?? 0;
    }
    lines.push(line);
    line = { pieces: [], width: 0 };
  };
  for (const run of runs) {
    for (const token of run.text.split(/(\n|[ \t]+)/)) {
      if (token === "") continue;
      if (token === "\n") {
        flush();
        continue;
      }
      const space = /^[ \t]+$/.test(token);
      for (const text of space ? [" "] : breakUnits(token)) {
        const w = textWidth(run.font, run.size, text);
        if (space) {
          // no space opens a line
          if (line.pieces.length) {
            line.pieces.push({ run, text, w, space });
            line.width += w;
          }
          continue;
        }
        if (line.width + w <= width + 0.01) {
          line.pieces.push({ run, text, w, space });
          line.width += w;
          continue;
        }
        if (line.pieces.length) flush();
        if (w <= width) {
          line.pieces.push({ run, text, w, space });
          line.width += w;
          continue;
        }
        // a word wider than the line (an address): broken where it runs out
        let rest = "";
        for (const ch of text) {
          if (rest && textWidth(run.font, run.size, rest + ch) > width) {
            line.pieces.push({ run, text: rest, w: textWidth(run.font, run.size, rest), space });
            line.width += textWidth(run.font, run.size, rest);
            flush();
            rest = "";
          }
          rest += ch;
        }
        if (rest) {
          const rw = textWidth(run.font, run.size, rest);
          line.pieces.push({ run, text: rest, w: rw, space });
          line.width += rw;
        }
      }
    }
  }
  flush();
  return lines;
}

/** The widest unbreakable word of some runs: what a table column cannot be narrower than. */
function widestWord(runs: readonly Run[]): number {
  let widest = 0;
  for (const run of runs)
    for (const word of run.text.split(/\s+/)) for (const unit of breakUnits(word)) widest = Math.max(widest, textWidth(run.font, run.size, unit));
  return widest;
}

// ───────────────────────────────────────── the page

/** How a table is set: the page's orientation, the type scale (1 is the screen's), the cell padding and each column's width. */
type TablePlan = { landscape: boolean; scale: number; pad: number; widths: number[]; broken: boolean };

class Layout {
  readonly canvas: PdfCanvas;
  readonly p: Palette;
  readonly scheme: Scheme;
  readonly v: number;
  readonly m: ReturnType<typeof rhythm>;
  private readonly plans = new WeakMap<Block, TablePlan>();
  /** The size of the page being written: upright, or on its side for a table too wide for the measure. */
  size: PageSize = PORTRAIT;
  y = MARGIN_TOP;

  constructor(title: string, scheme: Scheme, v = 1) {
    this.scheme = scheme;
    this.v = v;
    this.m = rhythm(v);
    this.p = paletteFor(scheme);
    // the paper is the theme's canvas, so a dark page is a dark sheet
    this.canvas = new PdfCanvas({ title, background: this.p.canvas });
  }

  /** Width of the text column on the page being written. */
  get measure(): number {
    return this.size.w - MARGIN_X * 2;
  }

  /** The lowest a line may sit on the page being written. */
  get bottom(): number {
    return this.size.h - MARGIN_BOTTOM;
  }

  /** A gap of `n` of the screen's points, at this page's scale and rhythm. */
  gap(n: number): number {
    return n * K * this.v;
  }

  /** The next page, in the orientation being written. */
  turn(): void {
    this.canvas.newPage(this.size);
    this.y = MARGIN_TOP;
  }

  /** Room for `h` more points on this page; else the next page. Returns whether it turned the page. */
  room(h: number): boolean {
    if (this.y + h <= this.bottom) return false;
    if (this.y === MARGIN_TOP) return false;
    this.turn();
    return true;
  }

  /**
   * Lines of a text block from `x`, page by page. `chunk` is told each stretch that lands on one page (its top and bottom), for what is drawn behind
   * or beside the words (a quote's bar, a code block's box).
   */
  lines(lines: readonly Line[], o: { x: number; lead: number; width: number; onChunk?: (top: number, bottom: number) => void; align?: Align }): void {
    let top = this.y;
    let n = 0;
    while (n < lines.length) {
      const left = lines.length - n;
      let take = Math.max(0, Math.floor((this.bottom - this.y) / o.lead));
      if (take >= left) take = left;
      // a paragraph that must split leaves at least two lines on each page, and one of two or three goes whole to the next
      else if (left < 4 || take < 2) take = this.y > MARGIN_TOP ? 0 : Math.max(take, 1);
      else if (left - take < 2) take = left - 2;
      for (let k = 0; k < take; k++) {
        this.drawLine(lines[n + k] as Line, o.x, this.y, o.lead, o.width, o.align ?? "left");
        this.y += o.lead;
      }
      n += take;
      if (n < lines.length) {
        if (this.y > top) o.onChunk?.(top, this.y);
        this.turn();
        top = this.y;
      }
    }
    o.onChunk?.(top, this.y);
  }

  /** One line of runs, its words centred in the line box on the cap height. */
  drawLine(line: Line, x0: number, top: number, lead: number, width: number, align: Align): void {
    // every run of a line shares one baseline, set by its largest face (inline code is a step smaller)
    const tallest = Math.max(...line.pieces.map((piece) => piece.run.size), 0);
    let x = x0 + (align === "right" ? width - line.width : align === "center" ? (width - line.width) / 2 : 0);
    // pieces of one run are drawn as one string
    let i = 0;
    while (i < line.pieces.length) {
      const first = line.pieces[i] as Piece;
      let text = first.text;
      let w = first.w;
      let j = i + 1;
      while (j < line.pieces.length && (line.pieces[j] as Piece).run === first.run) {
        text += (line.pieces[j] as Piece).text;
        w += (line.pieces[j] as Piece).w;
        j++;
      }
      const { run } = first;
      const baseline = top + (lead + tallest * 0.72) / 2;
      this.canvas.text(run.font, run.size, x, baseline, text, run.color);
      if (run.underline) this.canvas.line(x, baseline + run.size * 0.12, x + w, baseline + run.size * 0.12, run.color, 0.5);
      if (run.href !== undefined) this.canvas.link(x, top, w, lead, run.href);
      x += w;
      i = j;
    }
  }

  /** A paragraph's worth of spans at `x`. */
  paragraph(
    spans: readonly Span[],
    o: { x: number; width: number; font?: FontKey; size?: number; lead?: number; color?: string; onChunk?: (t: number, b: number) => void },
  ): void {
    const size = o.size ?? this.m.BODY.size;
    const lead = o.lead ?? this.m.BODY.lead;
    const runs = runsOf(spans, { font: o.font ?? "sans", size, color: o.color ?? this.p.ink }, this.p);
    this.lines(wrapRuns(runs, o.width), { x: o.x, lead, width: o.width, ...(o.onChunk ? { onChunk: o.onChunk } : {}) });
  }

  /** A line of capitals in a mono face, spaced out: a label. */
  label(text: string, o: { x?: number; size?: number; color?: string; tracking?: number; font?: FontKey } = {}): void {
    const size = o.size ?? 13 * K;
    const lead = size * 1.45;
    this.room(lead);
    this.canvas.text(
      o.font ?? "mono",
      size,
      o.x ?? MARGIN_X,
      this.y + (lead + size * 0.72) / 2,
      text.toUpperCase(),
      o.color ?? this.p.tertiary,
      o.tracking ?? 1.4 * K,
    );
    this.y += lead;
  }

  // ─────────────────────────────── markdown blocks

  blocks(blocks: readonly Block[], x = MARGIN_X, width = this.measure): void {
    // a table too wide for an upright page is set on a page on its side, and so is the heading that leads into it
    const wide = blocks.map((b) => b.kind === "table" && this.planTable(b).landscape);
    blocks.forEach((b, i) => {
      const leads = b.kind === "h" || (b.kind === "p" && b.leadIn);
      const turned = wide[i] === true || (leads && wide[i + 1] === true);
      if (turned) this.sideways();
      else this.upright();
      const gap = gapBefore(b, blocks[i - 1]) * K * this.v;
      const keep = b.kind === "h" ? this.m.HEADINGS[b.level].lead + this.m.BODY.lead * 2 : b.kind === "table" ? this.m.CELL.lead * 3 : this.m.BODY.lead;
      if (i === 0 && this.y > this.bottom) this.turn();
      if (i > 0) {
        if (this.y + gap + keep > this.bottom) this.turn();
        else if (this.y > MARGIN_TOP) this.y += gap;
      }
      this.block(b, x, turned ? this.measure : width);
    });
    this.upright();
  }

  block(b: Block, x: number, width: number): void {
    const { p } = this;
    switch (b.kind) {
      case "h": {
        const h = this.m.HEADINGS[b.level];
        this.paragraph(b.spans, { x, width, font: "sans-bold", size: h.size, lead: h.lead });
        break;
      }
      case "p": {
        if (!b.quote) {
          this.paragraph(b.spans, { x, width });
          break;
        }
        const inset = 14 * K;
        this.paragraph(b.spans, {
          x: x + inset,
          width: width - inset,
          font: "sans-italic",
          color: p.secondary,
          onChunk: (top, bottom) => this.canvas.rect({ x, y: top, w: 3 * K, h: bottom - top, fill: p.quoteBar }),
        });
        break;
      }
      case "li": {
        // the marker sits on the first line, which `blocks` has made room for
        const markerW = (b.ordered ? 28 : 20) * K;
        const left = x + b.depth * INDENT;
        const startY = this.y;
        if (b.task) this.checkbox(left, startY, b.marker === "☑");
        else if (b.ordered) this.canvas.text("sans", this.m.BODY.size, left, startY + (this.m.BODY.lead + this.m.BODY.size * 0.72) / 2, b.marker, p.secondary);
        else this.bullet(left, startY, b.depth);
        this.paragraph(b.spans, { x: left + markerW, width: width - b.depth * INDENT - markerW });
        break;
      }
      case "hr":
        this.room(2);
        this.canvas.line(x, this.y + 0.5, x + width, this.y + 0.5, p.rule, 0.7);
        this.y += 1;
        break;
      case "code":
        this.codeBlock(b, x, width);
        break;
      case "table":
        this.table(b, x, width);
        break;
    }
  }

  /** The screen's bullets: a disc, a ring, a square (the standard fonts have no ring or square to set). */
  private bullet(x: number, top: number, depth: number): void {
    const cy = top + this.m.BODY.lead / 2;
    const r = this.m.BODY.size * 0.17;
    const cx = x + 4 * K;
    const color = this.p.tertiary;
    if (depth === 0) this.canvas.circle({ x: cx, y: cy, r, fill: color });
    else if (depth === 1) this.canvas.circle({ x: cx, y: cy, r, stroke: color, lineWidth: 0.7 });
    else this.canvas.rect({ x: cx - r, y: cy - r, w: r * 2, h: r * 2, fill: color });
  }

  private checkbox(x: number, top: number, done: boolean): void {
    const s = this.m.BODY.size * 0.8;
    const y = top + (this.m.BODY.lead - s) / 2;
    if (done) {
      this.canvas.rect({ x, y, w: s, h: s, radius: 2, fill: this.p.link });
      this.canvas.line(x + s * 0.22, y + s * 0.52, x + s * 0.42, y + s * 0.74, this.p.canvas, 1.1);
      this.canvas.line(x + s * 0.42, y + s * 0.74, x + s * 0.78, y + s * 0.28, this.p.canvas, 1.1);
    } else this.canvas.rect({ x, y, w: s, h: s, radius: 2, stroke: this.p.tertiary, lineWidth: 0.8 });
  }

  private codeBlock(b: Extract<Block, { kind: "code" }>, x: number, width: number): void {
    const padX = 14 * K;
    const padY = 12 * K;
    const inner = width - padX * 2;
    const runs: Run[] = [{ text: b.code === "" ? " " : b.code, font: "mono", size: this.m.MONO.size, color: this.p.ink }];
    const all = wrapRuns(runs, inner);
    // the language, when it names one, sits above the first line
    const lang = b.lang ? 10 * K + 14 * K : 0;
    this.room(padY * 2 + lang + this.m.MONO.lead * Math.min(all.length, 3));
    let rest = [...all];
    let first = true;
    while (rest.length) {
      const head = first ? lang : 0;
      const fit = Math.max(1, Math.floor((this.bottom - this.y - padY * 2 - head) / this.m.MONO.lead));
      const take = rest.slice(0, fit);
      rest = rest.slice(fit);
      const h = head + padY * 2 + take.length * this.m.MONO.lead;
      this.canvas.rect({ x, y: this.y, w: width, h, fill: this.p.sunken, radius: 12 * K });
      if (first && b.lang) this.canvas.text("sans", 12 * K, x + padX, this.y + 10 * K + 9 * K, b.lang, this.p.tertiary);
      const saved = this.y;
      this.y += head + padY;
      for (const line of take) {
        this.drawLine(line, x + padX, this.y, this.m.MONO.lead, inner, "left");
        this.y += this.m.MONO.lead;
      }
      this.y = saved + h;
      first = false;
      if (rest.length) {
        this.turn();
      }
    }
  }

  /**
   * How a table sits on paper: the largest type, upright if it can, at which every column is at least as wide as its longest word, so a word is never
   * broken (unless a single word is wider than almost a whole column: an address). Columns take their content's width (a short column stays short,
   * the spare goes to the ones with most to say); a table too wide for the measure steps its type down a notch, then turns the page on its side, then
   * steps down again; only a table that fits none of those shrinks its columns below their words.
   */
  planTable(b: Extract<Block, { kind: "table" }>): TablePlan {
    const known = this.plans.get(b);
    if (known) return known;
    const cols = b.head.length;
    const landscapeW = LANDSCAPE.w - MARGIN_X * 2;
    const uprightW = PORTRAIT.w - MARGIN_X * 2;
    const tries: { landscape: boolean; scale: number }[] = [
      { landscape: false, scale: 1 },
      { landscape: false, scale: 0.9 },
      { landscape: true, scale: 1 },
      { landscape: true, scale: 0.9 },
      { landscape: true, scale: 0.8 },
    ];
    let plan: TablePlan | undefined;
    for (const { landscape, scale } of tries) {
      const room = landscape ? landscapeW : uprightW;
      const pad = Math.max(4, (cols >= 4 ? 10 : 12) * K * scale);
      const { min, natural } = this.columnNeeds(b, scale, pad, room);
      const fits = this.share(min, natural, room);
      if (fits) {
        plan = { landscape, scale, pad, widths: fits, broken: false };
        break;
      }
    }
    if (!plan) {
      const scale = 0.8;
      const pad = Math.max(4, (cols >= 4 ? 10 : 12) * K * scale);
      const { min } = this.columnNeeds(b, scale, pad, landscapeW);
      const total = min.reduce((a, c) => a + c, 0) || 1;
      plan = { landscape: true, scale, pad, widths: min.map((w) => (w * landscapeW) / total), broken: true };
    }
    this.plans.set(b, plan);
    return plan;
  }

  /** What each column asks for at a type scale: the width of its longest word, and of its longest cell on one line, each with the cell's padding. */
  private columnNeeds(b: Extract<Block, { kind: "table" }>, scale: number, pad: number, room: number): { min: number[]; natural: number[] } {
    const size = this.m.CELL.size * scale;
    const min: number[] = [];
    const natural: number[] = [];
    for (let c = 0; c < b.head.length; c++) {
      let word = 0;
      let line = 0;
      [b.head[c], ...b.rows.map((r) => r[c])].forEach((cell, i) => {
        const runs = runsOf(cell ?? [], { font: i === 0 ? "sans-bold" : "sans", size, color: this.p.ink }, this.p);
        word = Math.max(word, widestWord(runs));
        // a cell on one line: the runs one after another, the longest of its hard lines
        let current = 0;
        for (const run of runs) {
          const parts = run.text.split("\n");
          parts.forEach((part, n) => {
            if (n > 0) {
              line = Math.max(line, current);
              current = 0;
            }
            current += textWidth(run.font, run.size, part);
          });
        }
        line = Math.max(line, current);
      });
      // an address wider than almost half the line is the one word a column may break
      min.push(Math.min(word, room * 0.45 - pad * 2) + pad * 2);
      natural.push(Math.max(line + pad * 2, min[c] as number));
    }
    return { min, natural };
  }

  /**
   * The columns' widths in `room`, or undefined when the words alone do not fit. A table that fits on one line per row takes the spare in proportion
   * to its content; one that does not gives every column the same width, except that a column never goes under its longest word or over what it
   * needs, so the short columns (a date, a number) keep their one line and the ones with most to say share what is left.
   */
  private share(min: readonly number[], natural: readonly number[], room: number): number[] | undefined {
    const need = min.reduce((a, c) => a + c, 0);
    if (need > room + 0.01) return undefined;
    const want = natural.reduce((a, c) => a + c, 0);
    if (want <= room) return natural.map((w) => (w * room) / want);
    const at = (level: number) => min.map((m, i) => Math.min(Math.max(level, m), natural[i] ?? m));
    let lo = 0;
    let hi = Math.max(...natural);
    for (let round = 0; round < 40; round++) {
      const mid = (lo + hi) / 2;
      if (at(mid).reduce((a, c) => a + c, 0) > room) hi = mid;
      else lo = mid;
    }
    const widths = at(lo);
    // what the search left over (a hair) goes to the widest, so the table is exactly `room` wide
    const rest = room - widths.reduce((a, c) => a + c, 0);
    const widest = widths.indexOf(Math.max(...widths));
    widths[widest] = (widths[widest] as number) + rest;
    return widths;
  }

  /** The page on its side, for a table too wide for the portrait measure: a page of its own, so the words around it stay upright. */
  private sideways(): void {
    if (this.size === LANDSCAPE) return;
    this.size = LANDSCAPE;
    if (this.y > MARGIN_TOP) this.turn();
    else {
      // the page is still empty: it is turned instead of a new one being made
      this.canvas.page.w = LANDSCAPE.w;
      this.canvas.page.h = LANDSCAPE.h;
    }
  }

  /** Back upright: the next thing drawn opens an upright page (nothing does when the table was the last thing). */
  private upright(): void {
    if (this.size === PORTRAIT) return;
    this.size = PORTRAIT;
    this.y = PORTRAIT.h;
  }

  private table(b: Extract<Block, { kind: "table" }>, x: number, width: number): void {
    const { p } = this;
    const plan = this.planTable(b);
    const { widths, scale, pad: padX } = plan;
    const lead = this.m.CELL.lead * scale;
    const padY = 9 * K * scale;
    const size = this.m.CELL.size * scale;
    const tableW = widths.reduce((a, c) => a + c, 0);
    const edges = [x];
    for (const w of widths) edges.push((edges[edges.length - 1] ?? x) + w);
    // each row: the lines of every cell, and the height of the tallest
    const set = (cells: Span[][], head: boolean) => {
      const lines = widths.map((w, c) => wrapRuns(runsOf(cells[c] ?? [], { font: head ? "sans-bold" : "sans", size, color: p.ink }, p), w - padX * 2));
      return { lines, h: Math.max(...lines.map((l) => l.length), 1) * lead + padY * 2 };
    };
    const head = set(b.head, true);
    const body = b.rows.map((r) => set(r, false));
    const radius = 12 * K;
    let i = 0;
    let first = true;
    while (i < body.length || first) {
      // a stretch of rows that fit under the head on this page, at least one
      if (this.y + head.h + (body[i]?.h ?? 0) > this.bottom && this.y > MARGIN_TOP) this.turn();
      const top = this.y;
      let used = head.h;
      const stretch: typeof body = [];
      while (i < body.length && (stretch.length === 0 || top + used + (body[i]?.h ?? 0) <= this.bottom)) {
        stretch.push(body[i] as (typeof body)[number]);
        used += body[i]?.h ?? 0;
        i++;
      }
      first = false;
      this.canvas.clipped({ x, y: top, w: tableW, h: used, radius }, () => {
        this.canvas.rect({ x, y: top, w: tableW, h: head.h, fill: p.sunken });
        let yy = top + head.h;
        for (const r of stretch) {
          this.canvas.line(x, yy, x + tableW, yy, p.line, 0.6);
          yy += r.h;
        }
      });
      const drawRow = (row: { lines: Line[][] }, rowTop: number) => {
        row.lines.forEach((lines, c) => {
          const align = b.align[c] ?? "left";
          lines.forEach((line, n) => this.drawLine(line, (edges[c] ?? x) + padX, rowTop + padY + n * lead, lead, (widths[c] ?? 0) - padX * 2, align));
        });
      };
      drawRow(head, top);
      let yy = top + head.h;
      for (const r of stretch) {
        drawRow(r, yy);
        yy += r.h;
      }
      this.canvas.rect({ x, y: top, w: tableW, h: used, radius, stroke: p.rule, lineWidth: 0.7 });
      this.y = top + used;
    }
  }

  // ─────────────────────────────── a sylo-page

  page(read: PageRead): void {
    const { page, body } = read;
    const { p } = this;
    const tone = paletteOf(this.scheme, toneOf(page.tone, page.title));
    const parts = pageParts(body);

    if (page.kicker) this.label(page.kicker, { color: tone.text });
    this.y += this.gap(14);

    // the title: capitals, its last words in the accent
    const lead = page.accent !== undefined ? page.title.slice(0, page.title.length - page.accent.length) : page.title;
    const accent = page.accent !== undefined ? page.title.slice(page.title.length - page.accent.length) : "";
    const titleRuns: Run[] = [
      { text: lead.toUpperCase(), font: "sans-bold", size: 42 * K, color: p.ink },
      ...(accent ? [{ text: accent.toUpperCase(), font: "sans-bold" as const, size: 42 * K, color: tone.text }] : []),
    ];
    this.lines(wrapRuns(titleRuns, this.measure), { x: MARGIN_X, lead: 44 * K, width: this.measure });
    this.y += this.gap(14);

    if (page.lede) {
      const runs: Run[] = ledeParts(page.lede).map((part) => ({
        text: part.text,
        font: part.em ? "serif-italic" : "serif",
        size: 19 * K,
        color: part.em ? tone.text : p.ink,
      }));
      this.lines(wrapRuns(runs, this.measure), { x: MARGIN_X, lead: 29 * K, width: this.measure });
      this.y += this.gap(14);
    }
    if (page.credits) {
      this.lines(wrapRuns([{ text: page.credits, font: "mono", size: this.m.MONO.size, color: p.tertiary }], this.measure), {
        x: MARGIN_X,
        lead: 19 * K,
        width: this.measure,
      });
    }
    this.y += this.gap(20);

    this.art(page.template, seedOf(page.title), tone);
    this.y += this.gap(6);
    this.label(t`Illustration drawn for this page`, { size: 9.5 * K, tracking: 1 * K });
    this.y += this.gap(20);

    if (page.stats.length > 0) this.stats(page.stats);
    if (parts.sections.length > 1) {
      this.y += this.gap(20);
      this.index(
        parts.sections.map((s) => s.title),
        page.template,
        tone,
      );
    }
    if (parts.intro) {
      this.y += this.gap(20);
      this.blocks(parseBlocks(parts.intro, { document: true }));
    }
    parts.sections.forEach((section, i) => {
      this.y += this.gap(20);
      this.section(section, i, tone);
    });
    if (page.asks.length > 0) {
      this.y += this.gap(20);
      this.asks(page.asks);
    }
    if (page.sources.length > 0) {
      this.y += this.gap(20);
      this.sources(page.sources);
    }
  }

  private art(template: PageRead["page"]["template"], seed: number, tone: ReturnType<typeof paletteOf>): void {
    const { canvas } = this;
    // the drawing fills the width at 3:1 here and is cut to fit, never stretched (the screen's `slice`)
    const h = Math.round(this.measure / 3);
    this.room(h);
    const x = MARGIN_X;
    const y = this.y;
    const scale = Math.max(this.measure / ART_W, h / ART_H);
    const ox = x + (this.measure - ART_W * scale) / 2;
    const oy = y + (h - ART_H * scale) / 2;
    const at = (px: number, py: number): [number, number] => [ox + px * scale, oy + py * scale];
    canvas.clipped({ x, y, w: this.measure, h }, () => {
      for (const s of artOf(template, seed)) {
        const fill = s.fill === "ink" ? tone.ink : tone[s.fill];
        if (s.kind === "rect") {
          const [rx, ry] = at(s.x, s.y);
          canvas.rect({ x: rx, y: ry, w: s.w * scale, h: s.h * scale, fill, opacity: s.opacity });
        } else if (s.kind === "circle") {
          const [cx, cy] = at(s.x, s.y);
          canvas.circle({ x: cx, y: cy, r: s.r * scale, fill, opacity: s.opacity });
        } else {
          const points = s.points.split(" ").map((pair) => {
            const [px, py] = pair.split(",").map(Number);
            return at(px ?? 0, py ?? 0);
          });
          canvas.poly(points, { fill, opacity: s.opacity });
        }
      }
    });
    canvas.rect({ x, y, w: this.measure, h, stroke: this.p.line, lineWidth: 0.7, radius: 4 * K });
    this.y = y + h;
  }

  private stats(stats: PageRead["page"]["stats"]): void {
    const { p, canvas } = this;
    // up to three in a row; four make two by two (the screen's flex-basis)
    const perRow = stats.length === 4 ? 2 : 3;
    const rows: (typeof stats)[number][][] = [];
    for (let i = 0; i < stats.length; i += perRow) rows.push(stats.slice(i, i + perRow) as (typeof stats)[number][]);
    const rowH = 56 * K;
    const padY = 14 * K;
    const total = rows.length * rowH + (rows.length - 1) * 14 * K + padY * 2;
    this.room(total);
    const top = this.y;
    canvas.line(MARGIN_X, top + 1, MARGIN_X + this.measure, top + 1, p.ink, 1.5);
    const cell = this.measure / perRow;
    rows.forEach((row, r) => {
      const rowTop = top + padY + r * (rowH + 14 * K);
      row.forEach((stat, c) => {
        const x = MARGIN_X + c * cell;
        const divided = stats.length <= 3 ? c > 0 : stats.length === 4 && c % 2 === 1;
        if (divided) canvas.line(x, rowTop, x, rowTop + rowH, p.rule, 0.7);
        const n = [...stat.value].length;
        const size = (n <= 5 ? 26 : n <= 7 ? 21 : n <= 9 ? 17 : 15) * K;
        canvas.text("sans-bold", size, x + 12 * K, rowTop + size, stat.value, p.ink);
        canvas.text("mono", 10.5 * K, x + 12 * K, rowTop + 30 * K + 10 * K, stat.label.toUpperCase(), p.tertiary, 0.8 * K);
      });
    });
    canvas.line(MARGIN_X, top + total, MARGIN_X + this.measure, top + total, p.rule, 0.7);
    this.y = top + total;
  }

  private index(titles: readonly string[], template: PageRead["page"]["template"], tone: ReturnType<typeof paletteOf>): void {
    const { p, canvas } = this;
    const heading = template === "compare" ? t`In this comparison` : template === "guide" ? t`The steps` : t`In this page`;
    this.label(heading);
    this.y += this.gap(10);
    const gutter = 16 * K;
    const col = (this.measure - gutter) / 2;
    for (let i = 0; i < titles.length; i += 2) {
      const cells = [titles[i], titles[i + 1]];
      const sets = cells.map((t) => (t === undefined ? [] : wrapRuns([{ text: t, font: "sans", size: 14 * K * 0.93, color: p.ink }], col - 26 * K)));
      const rowH = Math.max(...sets.map((s) => s.length), 1) * 18 * K + 16 * K;
      this.room(rowH);
      const top = this.y;
      sets.forEach((lines, c) => {
        if (cells[c] === undefined) return;
        const x = MARGIN_X + c * (col + gutter);
        canvas.text("mono", this.m.MONO.size, x, top + 8 * K + 13 * K * 0.9, String(i + c + 1).padStart(2, "0"), tone.text);
        lines.forEach((line, n) => this.drawLine(line, x + 26 * K, top + 8 * K + n * 18 * K, 18 * K, col - 26 * K, "left"));
        canvas.line(x, top + rowH, x + col, top + rowH, p.rule, 0.7);
      });
      this.y = top + rowH;
    }
  }

  private section(section: { title: string; text: string }, index: number, tone: ReturnType<typeof paletteOf>): void {
    const { p, canvas } = this;
    const blocks = section.text ? parseBlocks(section.text, { document: true }) : [];
    // a section that opens with a table too wide for an upright page goes on a page on its side, title and all
    const first = blocks[0];
    if (first?.kind === "table" && this.planTable(first).landscape) this.sideways();
    // the section's title and the first lines of its words stay together
    const head = this.m.HEADINGS[2].lead + 18 * K;
    if (this.y + head + this.m.BODY.lead * 3 > this.bottom) {
      this.turn();
    }
    canvas.line(MARGIN_X, this.y, MARGIN_X + this.measure, this.y, p.rule, 0.7);
    canvas.rect({ x: MARGIN_X, y: this.y - 1.5, w: 28 * K, h: 3 * K, fill: tone.text });
    this.y += this.gap(18);
    const top = this.y;
    canvas.text("mono-bold", 17 * K, MARGIN_X, top + (this.m.HEADINGS[2].lead + 17 * K * 0.72) / 2, String(index + 1).padStart(2, "0"), tone.text);
    const x = MARGIN_X + 28 * K + 12 * K;
    this.lines(wrapRuns([{ text: section.title, font: "sans-bold", size: this.m.HEADINGS[2].size, color: p.ink }], this.measure - (x - MARGIN_X)), {
      x,
      lead: this.m.HEADINGS[2].lead,
      width: this.measure - (x - MARGIN_X),
    });
    if (blocks.length > 0) {
      this.y += this.gap(12);
      this.blocks(blocks);
    }
  }

  private asks(asks: readonly string[]): void {
    const { p, canvas } = this;
    this.label(t`Go further`);
    this.y += this.gap(10);
    let x = MARGIN_X;
    const h = 36 * K;
    this.room(h);
    for (const words of asks) {
      const w = textWidth("sans-bold", 14 * K, words) + 28 * K;
      if (x + w > MARGIN_X + this.measure && x > MARGIN_X) {
        x = MARGIN_X;
        this.y += h + 10 * K;
        this.room(h);
      }
      canvas.rect({ x, y: this.y, w, h, radius: h / 2, fill: p.sunken, stroke: p.rule, lineWidth: 0.7 });
      canvas.text("sans-bold", 14 * K, x + 14 * K, this.y + (h + 14 * K * 0.72) / 2, words, p.ink);
      x += w + 10 * K;
    }
    this.y += h;
  }

  private sources(sources: PageRead["page"]["sources"]): void {
    const { p, canvas } = this;
    this.room(this.m.HEADINGS[2].lead + 3 * (this.m.CELL.lead + 24 * K));
    canvas.line(MARGIN_X, this.y, MARGIN_X + this.measure, this.y, p.rule, 0.7);
    this.y += this.gap(18);
    this.label(t`Sources`);
    this.y += this.gap(4);
    for (const source of sources) {
      const lines = wrapRuns([{ text: source.title, font: "sans-bold", size: this.m.CELL.size, color: p.ink }], this.measure);
      const h = 8 * K + lines.length * this.m.CELL.lead + 2 * K + this.m.MONO.lead + 8 * K;
      this.room(h);
      const top = this.y;
      lines.forEach((line, n) => this.drawLine(line, MARGIN_X, top + 8 * K + n * this.m.CELL.lead, this.m.CELL.lead, this.measure, "left"));
      const hostY = top + 8 * K + lines.length * this.m.CELL.lead + 2 * K;
      canvas.text("mono", this.m.MONO.size, MARGIN_X, hostY + (this.m.MONO.lead + this.m.MONO.size * 0.72) / 2, source.host, p.tertiary);
      canvas.link(MARGIN_X, top, this.measure, h, source.url);
      this.y = top + h;
    }
  }

  /** The foot of every page: the title on the left, "2 of 5" on the right. */
  footers(title: string): void {
    const { pages } = this.canvas;
    const size = 9;
    pages.forEach((page, n) => {
      const y = page.h - 36;
      const measure = page.w - MARGIN_X * 2;
      const count = `${n + 1} of ${pages.length}`;
      const room = measure - textWidth("sans", size, count) - 16;
      let text = title;
      while (text.length > 1 && textWidth("sans", size, text) > room) text = `${text.slice(0, -2).trimEnd()}…`;
      page.ops.push(
        { k: "text", font: "sans", size, x: MARGIN_X, y, text, color: this.p.tertiary },
        { k: "text", font: "sans", size, x: MARGIN_X + measure - textWidth("sans", size, count), y, text: count, color: this.p.tertiary },
      );
    });
  }

  /** How much of the last page the words fill, in points from the top margin (a table's own page, turned, is never a stub). */
  get lastPageFill(): number {
    return this.y >= PAGE_H ? Number.POSITIVE_INFINITY : this.y - MARGIN_TOP;
  }
}

/** The space above a block, as the screen sets it (DocumentMarkdown): a section opens more air than a paragraph, a list's items sit together. */
function gapBefore(b: Block, prev: Block | undefined): number {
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

export type DocumentPdfOptions = {
  title: string;
  /** The document's text: Markdown, or a `sylo-page` document. */
  body: string;
  /** The page's colours: the reader's theme. Defaults to light (a sheet to print). */
  scheme?: Scheme;
};

/** A last page with less than this much on it (a fifth of the page) is a stub: trailing words that would be better on the page before. */
export const STUB = 0.2 * (PAGE_H - MARGIN_TOP - MARGIN_BOTTOM);
/** How much tighter the vertical rhythm may get to pull a stub back onto the page before it (never below 0.85 of the screen's). */
const SQUEEZES = [1, 0.97, 0.94, 0.91, 0.88, 0.85] as const;

/** The document laid out at one squeeze of the leading, and how much of its last page is filled (a test reads both). */
export function layoutAt(options: DocumentPdfOptions, squeeze: number): { canvas: PdfCanvas; lastPageFill: number } {
  const sheet = lay(options.title, options.body, options.scheme ?? "light", squeeze);
  return { canvas: sheet.canvas, lastPageFill: sheet.lastPageFill };
}

function lay(title: string, body: string, scheme: Scheme, v: number): Layout {
  const sheet = new Layout(title, scheme, v);
  const read = readPage(body);
  if (read !== undefined && !read.open) sheet.page(read);
  else {
    const blocks = parseBlocks(body, { document: true });
    // a document the screen opens with its own first heading is not given another
    const titled = blocks[0]?.kind === "h" && blocks[0].level === 1;
    sheet.blocks(titled ? blocks : [{ kind: "h", level: 1, spans: [{ text: title, bold: false }], length: title.length }, ...blocks]);
  }
  sheet.footers(read !== undefined && !read.open ? read.page.title : title);
  return sheet;
}

/**
 * The pages of a document, laid out (a test reads their ops). A document whose last page would hold only a stub (a "Sources" line, a pair of chips,
 * a tail of words) is laid out again with the leading a little tighter, as far as it takes to bring the stub back onto the page before it.
 */
export function layoutDocument({ title, body, scheme = "light" }: DocumentPdfOptions): PdfCanvas {
  const first = lay(title, body, scheme, 1);
  if (first.canvas.pages.length < 2 || first.lastPageFill >= STUB) return first.canvas;
  for (const v of SQUEEZES.slice(1)) {
    const tighter = lay(title, body, scheme, v);
    if (tighter.canvas.pages.length < first.canvas.pages.length) return tighter.canvas;
  }
  return first.canvas;
}

/** The words the page's PDF sets itself (its section labels), so a caller can load the fonts they need before it makes one (./pdf-fallback.ts). */
export const pdfWords = (): string =>
  [t`Illustration drawn for this page`, t`In this comparison`, t`The steps`, t`In this page`, t`Go further`, t`Sources`].join("\n");

/** A document as the PDF Share, Save to Files and Download hand over. */
export function documentPdf(options: DocumentPdfOptions): Uint8Array {
  return layoutDocument(options).toBytes();
}
