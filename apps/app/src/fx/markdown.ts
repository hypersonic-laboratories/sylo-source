/**
 * A small markdown subset for streamed replies (react-native-enriched-markdown is not in this
 * binary, and one parser has to run identically on iOS, Android and the web):
 *
 *   blocks  paragraphs, `#`/`##`/`###` headings, `- ` `* ` `• ` bullets (two-space indent nests),
 *           `1. ` numbered items, `> ` quotes, `---` rules, ``` fenced code, and pipe tables
 *   inline  **bold**, *italic* / _italic_, `code`, [label](url) and bare https:// links, \ escapes
 *
 * A `*`, `**` or `_` with no partner is the character itself (./emphasis): a `'*.ts'` in a command keeps its asterisk.
 *
 * Partial input is repaired, not rendered raw: while words arrive (`partial`), an unclosed `**` or `*` that opens on a word makes
 * the rest of the block bold / italic, exactly as it will read once the closing marker arrives (so
 * nothing re-flows when it does); an unclosed backtick makes it code, and a link whose `(url` has not finished yet shows its label
 * alone. A fence that has not closed is an open code block; a table whose separator row has not
 * arrived yet is already a table.
 *
 * Block parsing is prefix-stable: appending text only ever changes the LAST block, which is what
 * lets StreamingText keep per-block geometry across chunks.
 */

import { plainTitle } from "@sylo/protocol/client/plain-title";
import { MARKDOWN_LINK } from "@sylo/protocol/visible-text";
import { hostOf } from "../core/links/host";
import { type Mark, pairMarks } from "./emphasis";

export { hostOf };

// A name written like a site in some words: dot-separated labels, as `Booking.com` or the start of an address.
const SITE_NAME = /[\p{L}\p{M}\p{N}-]+(?:\.[\p{L}\p{M}\p{N}-]+)+/gu;

/**
 * Words as the eye reads them: compatibility forms folded (fullwidth letters and dots, ligatures) and every character that draws nothing (zero-width
 * and joiner marks, soft hyphens, bidi controls, variation selectors, any other format or default-ignorable code point) left out, so a name cut by
 * an invisible mark is read as the name it looks like and compared with the address on that footing.
 */
function seen(words: string): string {
  return words.normalize("NFKC").replace(/[\p{Default_Ignorable_Code_Point}\p{Cf}]/gu, "");
}

/**
 * Whether some words already say a link's `host`: they hold at least one site name, and every one of them is the host or one of its subdomains. A host
 * that only appears inside another name (`paypal.com` in `[paypal.com](https://al.com/login)`) or beside a different one is not said.
 */
export function namesOnly(words: string, host: string): boolean {
  const names = (seen(words).match(SITE_NAME) ?? []).map((name) => name.toLowerCase().replace(/^www\./u, ""));
  // A name with any letter outside plain ASCII (a look-alike Cyrillic or Greek letter, a dotless i, an accent) is not the host written in ASCII, however it looks.
  return names.length > 0 && names.every((name) => /^[\u0020-\u007e]+$/u.test(name) && (name === host || name.endsWith(`.${host}`)));
}

/**
 * The site to show after each link in a run of spans, by the index of the link's last span: a link whose words do not already say the site
 * (`Booking.com`, or the address itself) shows it, so a tap never goes to a place the words don't show.
 */
export function linkHosts(spans: Span[]): Map<number, string> {
  const hosts = new Map<number, string>();
  let from = 0;
  for (let i = 0; i < spans.length; i++) {
    const href = spans[i]?.href;
    if (href === undefined || spans[i + 1]?.href === href) continue;
    const words = spans
      .slice(from, i + 1)
      .map((x) => x.text)
      .join("");
    const host = hostOf(href);
    if (host !== undefined && !namesOnly(words, host)) hosts.set(i, host);
    from = i + 1;
  }
  return hosts;
}

/** The words of some spans as a screen reader says them: the site follows each link that shows one, without the arrow drawn after it. */
export function spokenText(spans: Span[]): string {
  const hosts = linkHosts(spans);
  return spans.map((x, i) => (hosts.has(i) ? `${x.text}, ${hosts.get(i)},` : x.text)).join("");
}

/** `whole`: a table cell shows an address shortened (`shortLink`), and this is its words in full: what is read aloud, copied or quoted. */
export type Span = { text: string; bold: boolean; italic?: boolean; code?: boolean; href?: string; whole?: string };
export type Align = "left" | "center" | "right";
export type Block =
  | { kind: "p"; spans: Span[]; length: number; leadIn: boolean; quote: boolean }
  | { kind: "h"; level: 1 | 2 | 3 | 4; spans: Span[]; length: number }
  | { kind: "li"; marker: string; ordered: boolean; depth: number; spans: Span[]; length: number; task?: boolean }
  | { kind: "hr" }
  | { kind: "code"; lang: string; code: string; open: boolean }
  | { kind: "table"; align: Align[]; head: Span[][]; rows: Span[][][] };

/** The text-bearing kinds: what StreamingText reveals word by word. */
export type TextBlock = Extract<Block, { spans: Span[] }>;
export const isTextBlock = (b: Block): b is TextBlock => "spans" in b;

// a bare marker at the end of a stream ("-") is already a list item, so it never flashes as a paragraph
const BULLET = /^(\s*)[-•*](?:\s+|$)/;
// Two digits at most: a longer number before a full stop ("144. Anything else?") is a figure in a sentence, and would not fit the marker's column.
const NUMBERED = /^(\s*)(\d{1,2})[.)](?:\s+|$)/;
const HEADING = /^\s{0,3}(#{1,6})(?:\s+(.*?))?\s*#*\s*$/;
const RULE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
const FENCE = /^\s*(```+|~~~+)\s*([\w+#.-]*)/;
const QUOTE = /^\s{0,3}>\s?/;
// A container directive's fence (`:::`, `:::note`, `::::tip{title="x"}`): a line that only marks where a block starts or ends. A document never shows it as words.
const DIRECTIVE = /^\s{0,3}:{3,}[\w-]*(?:\s*\{[^}\n]*\})?\s*$/;
const TABLE_ROW = /^\s*\|/;
const TABLE_SEP = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;

const isWord = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);

// Bare things a reply names that you would tap: a phone number, a crisis line, a website without its https://.
// A number is only a link when it is whole and unmistakable (never "text HOME to 741741", which is text).
const PHONE = /^(?:\+?1[\s.-]?)?(?:\(\d{3}\)\s?|\d{3}[\s.-])\d{3}[\s.-]\d{4}(?![\d-])/;
const SHORT_LINE = /^(988|911)(?![\d-])/;
const SHORT_LINE_AFTER = /\b(?:call|dial|text|calling|texting|or|at)[\s*_]*$/i;
const DOMAIN = /^(?:www\.)?[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.(?:com|org|net|gov|edu)(?:\/[^\s<>]*)?(?![\p{L}\p{N}-])/iu;

const ADDRESS_TAIL = /^[^\s()<>[\]"/]*@/;

// A word that ends a sentence or wraps an address is not part of it: stops, marks, closing quotes, an ellipsis, the bold marker, and the full-width stops.
const TRAILING = ".,;:!?'\"”’…*。、，．！？；：";
// The closers that end an address only when the address holds no opener for them: `Python_(language)` keeps its bracket, `(see https://x.com/a)` does not.
const CLOSERS: Readonly<Record<string, string>> = { ")": "(", "]": "[", "}": "{", "）": "（", "」": "「", "』": "『", "】": "【", "》": "《", "»": "«" };

const count = (text: string, char: string) => text.split(char).length - 1;

/**
 * An address as written, cut where it ends: what trails it that belongs to the sentence around it (stops, marks, quotes, a closing bracket the
 * address never opened) goes, and a bracket it opened and closed itself stays. The one end every address is read to, bare or in a site's path.
 */
export function trimLinkEnd(url: string): string {
  let end = url.length;
  while (end > 0) {
    const last = url.charAt(end - 1);
    const opener = CLOSERS[last];
    const body = url.slice(0, end);
    if (TRAILING.includes(last) || (opener !== undefined && count(body, last) > count(body, opener))) end--;
    else break;
  }
  return url.slice(0, end);
}

/** The `tel:` or https address for a bare number or site at the start of `rest`, with how much text it covers. */
function bareLink(rest: string, before: string): { len: number; href: string } | null {
  const phone = rest.match(PHONE);
  if (phone) return { len: phone[0].length, href: `tel:${phone[0].replace(/[^\d+]/g, "")}` };
  const short = rest.match(SHORT_LINE);
  if (short && SHORT_LINE_AFTER.test(before)) return { len: short[0].length, href: `tel:${short[1]}` };
  const dom = rest.match(DOMAIN);
  // a site at the front of an address's local part (`alerts.com@x`, `paypal.com.secure@x`) is no website; an `@` inside the path (`medium.com/@jack`) is
  if (dom && !ADDRESS_TAIL.test(rest.slice(dom[0].length))) {
    const text = trimLinkEnd(dom[0]);
    return { len: text.length, href: `https://${text}` };
  }
  return null;
}

/**
 * The link that starts at index `i` of `text`: a bare https address, or a phone number, crisis line or website the words name (`bareLink`).
 * The one detection every surface that shows message words reads with (paragraphs, table cells, a block's text, the composer), so what one
 * makes tappable all do. `len` is how much text it covers.
 */
export function linkAt(text: string, i: number): { len: number; href: string } | null {
  const c = text[i];
  const prev = text[i - 1];
  if (c === "h" && !isWord(prev) && /^https?:\/\//.test(text.slice(i, i + 8))) {
    // a bare "https://" at the end of the text has nothing after it yet: not a link
    const url = trimLinkEnd(text.slice(i).match(/^https?:\/\/[^\s<>]+/)?.[0] ?? "");
    if (url.length > 8) return { len: url.length, href: url };
  }
  // Never from the middle of a name: after `@` (an address's domain), `-` or `_` (the rest of a hyphenated host), `/` or `.`, the words belong to a longer one.
  if (
    !isWord(prev) &&
    prev !== "@" &&
    prev !== "/" &&
    prev !== "." &&
    prev !== "-" &&
    !(prev === "_" && isWord(text[i - 2])) &&
    /[\p{L}\p{N}+(]/u.test(c ?? "")
  ) {
    const bare = bareLink(text.slice(i), text.slice(Math.max(0, i - 12), i));
    if (bare) return bare;
  }
  return null;
}

/**
 * Plain words with their links: no bold, italic or code is read (the words are data, not Markdown), only `[label](address)` and what `linkAt`
 * finds. For the text a block, a preview or the composer holds. A link written as its own address shows `compact` characters of it at most
 * (`shortLink`); the address it opens is always whole.
 */
export function linkSpans(text: string, compact = 0): Span[] {
  const spans: Span[] = [];
  let buf = "";
  const flush = () => {
    if (buf) spans.push({ text: buf, bold: false });
    buf = "";
  };
  let i = 0;
  while (i < text.length) {
    const labelled = text[i] === "[" ? text.slice(i).match(MARKDOWN_LINK) : null;
    if (labelled && labelled[1]) {
      flush();
      spans.push({ text: labelled[1], bold: false, href: labelled[2] });
      i += labelled[0].length;
      continue;
    }
    const link = linkAt(text, i);
    if (link) {
      flush();
      const words = text.slice(i, i + link.len);
      spans.push({ text: compact > 0 && isOwnAddress(words, link.href) ? shortLink(words, compact) : words, bold: false, href: link.href });
      i += link.len;
      continue;
    }
    buf += text[i];
    i++;
  }
  flush();
  return spans;
}

/**
 * Where the links are in `text` as it was written, by the detection `linkSpans` reads with: each is a `[label](address)` whole or a bare address, as the
 * character range it covers. The composer paints them in place, so the ranges are of the raw words (a `linkSpans` span shows a label, not what was typed).
 */
export function linkRanges(text: string): { start: number; end: number; href: string }[] {
  const found: { start: number; end: number; href: string }[] = [];
  let i = 0;
  while (i < text.length) {
    const labelled = text[i] === "[" ? text.slice(i).match(MARKDOWN_LINK) : null;
    if (labelled?.[1]) {
      found.push({ start: i, end: i + labelled[0].length, href: labelled[2] ?? "" });
      i += labelled[0].length;
      continue;
    }
    const link = linkAt(text, i);
    if (link) {
      found.push({ start: i, end: i + link.len, href: link.href });
      i += link.len;
      continue;
    }
    i++;
  }
  return found;
}

/** How much of an address a table cell shows: the cell is a column of a table beside others, not a line of its own. */
export const TABLE_LINK_MAX = 28;

/** Whether a link's words are its own address (`https://x.com/a` or `x.com/a`), as against a label written for it. */
const isOwnAddress = (words: string, href: string) => words === href || `https://${words}` === href;

/** A table cell's spans with each link that shows its own address shortened (`shortLink`): the same address opens, and `whole` keeps its words. */
export function shortLinks(spans: Span[], max = TABLE_LINK_MAX): Span[] {
  return spans.map((s) => {
    if (s.href === undefined || !/^https?:/i.test(s.href) || !isOwnAddress(s.text, s.href)) return s;
    const text = shortLink(s.text, max);
    return text === s.text ? s : { ...s, text, whole: s.text };
  });
}

/**
 * A web address in at most `max` characters, for a place too narrow for the whole of it: no scheme, no `www.`, the host and as much of the
 * path as fits, then an ellipsis. Its words only; what a tap opens is the address.
 */
export function shortLink(url: string, max = TABLE_LINK_MAX): string {
  const bare = url.replace(/^https?:\/\/(?:www\.)?/i, "").replace(/\/+$/, "");
  const points = [...bare];
  return points.length <= max ? bare : `${points.slice(0, Math.max(1, max - 1)).join("")}…`;
}

/** `partial`: the words are still arriving or were cut short, so what they leave open styles the rest; whole words leave nothing open. */
export type InlineOptions = { partial?: boolean };

/** A piece of the words as read: text, a span with its own look, or a mark that may open or close a style. */
type Piece = { text: string } | { span: Span } | { mark: Mark };

/** The words' pieces, in order: marks are found here and paired after (`pairMarks`), since what one does depends on the rest of the words. */
function inlinePieces(text: string, partial: boolean): Piece[] {
  const pieces: Piece[] = [];
  let buf = "";
  let line = 0;
  const flush = () => {
    if (buf) pieces.push({ text: buf });
    buf = "";
  };
  const put = (span: Span) => {
    flush();
    pieces.push({ span });
  };
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1];
    if (c === "\n") line++;
    if (c === "\\" && next && "\\`*_[]()#>|-".includes(next)) {
      buf += next;
      i += 2;
      continue;
    }
    if (c === "`") {
      const end = text.indexOf("`", i + 1);
      const code = text.slice(i + 1, end < 0 ? text.length : end);
      flush();
      if (code) put({ text: code, bold: false, italic: false, code: true });
      i = end < 0 ? text.length : end + 1;
      continue;
    }
    if (c === "*") {
      flush();
      let run = 1;
      while (text[i + run] === "*") run++;
      const at = { before: text[i - 1], after: text[i + run], run, line };
      for (let n = run; n >= 2; n -= 2) pieces.push({ mark: { kind: "**", ...at } });
      if (run % 2) pieces.push({ mark: { kind: "*", ...at } });
      i += run;
      continue;
    }
    if (c === "_") {
      flush();
      pieces.push({ mark: { kind: "_", before: text[i - 1], after: next, run: 1, line } });
      i++;
      continue;
    }
    if (c === "[") {
      // The edge reads a reply's words by the same rule (`visibleText`), so an address the chat hides is one the check of who asked never reads.
      const full = text.slice(i).match(MARKDOWN_LINK);
      if (full) {
        for (const s of parseInline(full[1])) put({ ...s, href: full[2] });
        i += full[0].length;
        continue;
      }
      // a link still arriving: `[label](htt`: the label alone until the address is whole
      // (an address may hold a bracket pair of its own, so the arriving one ends at the end of the text, not at the first `)`)
      const part = text.slice(i).match(/^\[([^\]]*)\](?:\((?:[^()]|\([^()]*\))*(?:\([^()]*)?)?$/);
      if (part && part[1]) {
        for (const s of parseInline(part[1], { partial })) put(s);
        i = text.length;
        continue;
      }
    }
    const link = linkAt(text, i);
    if (link) {
      put({ text: text.slice(i, i + link.len), bold: false, italic: false, href: link.href });
      i += link.len;
      continue;
    }
    buf += c;
    i++;
  }
  flush();
  return pieces;
}

export function parseInline(text: string, { partial = false }: InlineOptions = {}): Span[] {
  const pieces = inlinePieces(text, partial);
  const roles = pairMarks(
    pieces.flatMap((p) => ("mark" in p ? [p.mark] : [])),
    partial,
  );
  const spans: Span[] = [];
  let buf = "";
  let bold = false;
  let italic = 0; // how many of `*` and `_` are open
  const flush = () => {
    if (buf) spans.push({ text: buf, bold, italic: italic > 0 });
    buf = "";
  };
  let nth = 0;
  for (const piece of pieces) {
    if ("text" in piece) buf += piece.text;
    else if ("span" in piece) {
      flush();
      const s = piece.span;
      spans.push({ ...s, bold: s.bold || bold, italic: s.italic || italic > 0 });
    } else {
      const role = roles[nth++];
      if (role === undefined) {
        buf += piece.mark.kind;
        continue;
      }
      flush();
      if (piece.mark.kind === "**") bold = role === "open";
      else italic += role === "open" ? 1 : -1;
    }
  }
  flush();
  return spans;
}

function length(spans: Span[]) {
  return spans.reduce((n, s) => n + s.text.length, 0);
}

/** A table row's cells: split on unescaped pipes, the edges' empty cells dropped. */
function cells(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let code = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "\\" && line[i + 1] === "|") {
      cur += "|";
      i++;
    } else if (ch === "`") {
      code = !code;
      cur += ch;
    } else if (ch === "|" && !code) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  if (!out[0].trim()) out.shift();
  if (out.length && !out[out.length - 1].trim()) out.pop();
  return out.map((c) => c.trim());
}

const alignOf = (c: string): Align => (/^:-*:$/.test(c) ? "center" : /-:$/.test(c) ? "right" : "left");

/**
 * What `parseBlocks` reads a text as. A reply (the default) has three heading sizes and lists two deep. A `document` has four heading
 * sizes, lists as deep as they are written, task boxes, and nothing from the page's own markup: raw HTML tags are dropped and an
 * image is its words (`![chart](https://…)` reads "Image: chart"), so a document never fetches or draws what its text points at.
 */
/** A link a page may carry: a web address, a phone number or a mail address. Anything else (`javascript:`, `data:`, `file:`) is its words only. */
export const isSafeHref = (href: string) => /^(https?:\/\/|tel:\+?\d+$|mailto:)/i.test(href);

const onlySafeLinks = (spans: Span[]): Span[] => spans.map((s) => (s.href !== undefined && !isSafeHref(s.href) ? { ...s, href: undefined } : s));

/** `partial`: the text is still arriving, or was cut short: its last block may have more to come (`InlineOptions`). */
export type ParseOptions = { document?: boolean; partial?: boolean };

const IMAGE = /!\[([^\]]*)\]\([^)]*\)/g;
const AGAINST_IMAGE = /(?<=[\p{L}\p{N})])(?=!\[[^\]]*\]\()/gu;
const TAG = /<\/?[a-zA-Z][^>\n]*>|<!--[\s\S]*?-->/g;
const BREAK = /<br\s*\/?>/gi;
const TASK = /^\[([ xX])\]\s+/;

/** A document's text with its markup taken out: tags and images go, code (fenced or inline) stays as written. */
export function plainDocument(src: string): string {
  let fence: string | null = null;
  return src
    .replace(/\r/g, "")
    .split("\n")
    .map((line) => {
      const f = line.match(FENCE);
      if (fence === null && f) fence = f[1][0];
      else if (fence !== null && f && f[1][0] === fence && !f[2]) fence = null;
      else if (fence !== null) return line;
      // inline code keeps its angle brackets: split on backtick runs, clean the pieces outside them
      return line
        .split(/(`[^`]*`)/)
        .map((part, i) =>
          i % 2
            ? part
            : part
                .replace(BREAK, "\n")
                // two pictures side by side, or one against a word, are words of their own
                .replace(AGAINST_IMAGE, " ")
                .replace(IMAGE, (_, alt: string) => (alt.trim() ? `*Image: ${alt.trim()}*` : "*Image*"))
                .replace(TAG, ""),
        )
        .join("");
    })
    .join("\n");
}

export function parseBlocks(input: string, opts: ParseOptions = {}): Block[] {
  return scanBlocks(input, opts).blocks;
}

/** The blocks of a text, and the line each one begins on (what lets a later parse resume instead of starting over). */
function scanBlocks(input: string, opts: ParseOptions = {}): { blocks: Block[]; lines: number[] } {
  const doc = opts.document === true;
  const src = doc ? plainDocument(input) : input;
  const blocks: Block[] = [];
  const lines0: number[] = [];
  const add = (b: Block, line: number) => {
    blocks.push(b);
    lines0.push(line);
  };
  let paraAt = 0;
  let paraTo = 0;
  const lines = src.replace(/\r/g, "").split("\n");
  // words still arriving are the text's last: everything before them is whole
  const end = opts.partial === true ? lines.findLastIndex((l) => l.trim() !== "") : -1;
  const inline = (t: string, partial = false) => {
    const spans = parseInline(t, { partial });
    return doc ? onlySafeLinks(spans) : spans;
  };
  // a document's list nests by how far in an item sits, whatever the indent unit (2, 3 or 4 spaces)
  const indents: number[] = [];
  const depthIn = (indent: string) => {
    if (!doc) return depthOf(indent);
    const w = indent.replace(/\t/g, "    ").length;
    while (indents.length && indents[indents.length - 1] > w) indents.pop();
    if (!indents.length || indents[indents.length - 1] < w) indents.push(w);
    return Math.min(5, indents.length - 1);
  };
  let para: string[] = [];
  let quote = false;
  const flush = () => {
    if (!para.length) return;
    const text = para.join("\n");
    const spans = inline(text, end >= 0 && paraTo >= end);
    // a line that is only bold ("**This week**") leads into what follows: it sits closer to it
    const leadIn = spans.length === 1 && spans[0].bold && !spans[0].code && !text.includes("\n");
    add({ kind: "p", spans, length: length(spans), leadIn, quote }, paraAt);
    para = [];
  };
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n];
    const fence = line.match(FENCE);
    if (fence) {
      flush();
      const at = n;
      const close = new RegExp(`^\\s*${fence[1][0] === "`" ? "`" : "~"}{${fence[1].length},}\\s*$`);
      const body: string[] = [];
      let open = true;
      for (n++; n < lines.length; n++) {
        if (close.test(lines[n])) {
          open = false;
          break;
        }
        body.push(lines[n]);
      }
      add({ kind: "code", lang: fence[2], code: body.join("\n"), open }, at);
      continue;
    }
    if (!line.trim() || (doc && DIRECTIVE.test(line))) {
      flush();
      continue;
    }
    // a line at the margin that is not an item ends the list, so the next one starts at depth 0
    if (doc && /^\S/.test(line) && !BULLET.test(line) && !NUMBERED.test(line)) indents.length = 0;
    // a table: a row of pipes, then (once it arrives) the separator. A lone pipe row that is the
    // last line of the text is already a table, so it never flashes as a paragraph while streaming.
    const after = lines[n + 1] ?? "";
    const last = lines.slice(n + 1).every((l) => !l.trim());
    const sepNext = !last && (TABLE_SEP.test(after) || (n + 1 === lines.length - 1 && /^\s*\|[\s:|-]*$/.test(after))) && after.includes("|");
    if ((TABLE_ROW.test(line) && last) || (line.includes("|") && sepNext)) {
      flush();
      const at = n;
      const head = cells(line);
      const sep = last ? [] : cells(after);
      const align = head.map((_, k) => alignOf(sep[k] ?? ""));
      const rows: Span[][][] = [];
      let k = n + 2;
      for (; k < lines.length && lines[k].trim() && lines[k].includes("|"); k++) {
        const row = cells(lines[k]);
        rows.push(head.map((_, c) => shortLinks(inline(row[c] ?? "", k === end && c === row.length - 1))));
      }
      add({ kind: "table", align, head: head.map((h, c) => shortLinks(inline(h, at === end && c === head.length - 1))), rows }, at);
      n = Math.max(n, k - 1);
      continue;
    }
    const heading = line.match(HEADING);
    if (heading) {
      flush();
      const spans = inline(heading[2] ?? "", n === end);
      // h4-h6 read as h3 in a reply (it has three sizes of its own); a document has a fourth, and h5 and h6 read as it
      add({ kind: "h", level: Math.min(heading[1].length, doc ? 4 : 3) as 1 | 2 | 3 | 4, spans, length: length(spans) }, n);
      continue;
    }
    if (RULE.test(line)) {
      flush();
      add({ kind: "hr" }, n);
      continue;
    }
    const num = line.match(NUMBERED);
    if (num) {
      flush();
      const spans = inline(line.slice(num[0].length), n === end);
      add({ kind: "li", marker: `${num[2]}.`, ordered: true, depth: depthIn(num[1]), spans, length: length(spans) }, n);
      continue;
    }
    const bullet = line.match(BULLET);
    if (bullet) {
      flush();
      const rest = line.slice(bullet[0].length);
      const task = doc ? rest.match(TASK) : null;
      const spans = inline(task ? rest.slice(task[0].length) : rest, n === end);
      add(
        {
          kind: "li",
          marker: task ? (task[1] === " " ? "☐" : "☑") : "•",
          ordered: false,
          depth: depthIn(bullet[1]),
          spans,
          length: length(spans),
          ...(task ? { task: true } : null),
        },
        n,
      );
      continue;
    }
    const q = line.match(QUOTE);
    if (!!q !== quote) {
      flush();
      quote = !!q;
    }
    if (!para.length) paraAt = n;
    paraTo = n;
    para.push(q ? line.slice(q[0].length) : line);
  }
  flush();
  return { blocks, lines: lines0 };
}

/** A reply's blocks as of one text, with where each begins in it: what the next, longer text resumes from. */
export type ParsedBlocks = {
  /** The text these were parsed from (carriage returns removed). */
  src: string;
  blocks: Block[];
  /** The offset in `src` of each block's first line. */
  starts: number[];
  /** Whether they were read as words still arriving (`ParseOptions`). */
  partial: boolean;
  /** How many characters of text this call read: the whole text when it started over, the last two blocks when it resumed. */
  scanned: number;
};

const sameBlock = (a: Block, b: Block) => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * `parseBlocks(input)` for a reply that grows: when `input` only appends to the text `prev` was parsed from, every block before
 * the last two is kept as it was (the same objects, so a memoized view of one does not render again) and only the tail is read.
 * A block reads at most one line ahead, so the second-to-last can still change when the last gains a line; the one before it cannot.
 * Anything else (the text changed under it, or is too short to matter) is a fresh parse. The blocks equal `parseBlocks(input, opts)`.
 */
export function parseBlocksFrom(prev: ParsedBlocks | null, input: string, { partial = false }: InlineOptions = {}): ParsedBlocks {
  const src = input.replace(/\r/g, "");
  if (prev && prev.src === src && prev.partial === partial) return { ...prev, scanned: 0 };
  // a message read whole (a row drawn as the list scrolls to it, again each time it comes back) was parsed the last time it was drawn
  if (prev === null && !partial && src.length >= WHOLE_MIN) {
    const known = wholeParses.get(src);
    if (known !== undefined) {
      wholeParses.delete(src);
      wholeParses.set(src, known);
      return { ...known, scanned: 0 };
    }
    const parsed = parseFrom(prev, src, partial);
    rememberWhole(src, parsed);
    return parsed;
  }
  return parseFrom(prev, src, partial);
}

/** The shortest text worth remembering the parse of: a reply's first words are never read again. */
const WHOLE_MIN = 160;
const WHOLE_KEEP = 200;
const WHOLE_CHARS = 400_000;
const wholeParses = new Map<string, ParsedBlocks>();
let wholeChars = 0;

function rememberWhole(src: string, parsed: ParsedBlocks): void {
  wholeParses.set(src, parsed);
  wholeChars += src.length;
  // the oldest first (a Map keeps the order its keys went in), by count and by size
  for (const [old] of wholeParses) {
    if (wholeParses.size <= WHOLE_KEEP && wholeChars <= WHOLE_CHARS) break;
    wholeParses.delete(old);
    wholeChars -= old.length;
  }
}

/** Forgets the parses kept (the tests start clean). */
export function forgetWholeParses(): void {
  wholeParses.clear();
  wholeChars = 0;
}

function parseFrom(prev: ParsedBlocks | null, src: string, partial: boolean): ParsedBlocks {
  const k = prev && src.startsWith(prev.src) ? Math.max(0, prev.blocks.length - 2) : 0;
  const base = prev && k > 0 ? (prev.starts[k] ?? 0) : 0;
  const text = base ? src.slice(base) : src;
  const tail = scanBlocks(text, { partial });
  // the offset of each line of the tail, so a block's line becomes a place in the whole text
  const offsets: number[] = [0];
  for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) offsets.push(at + 1);
  const kept = prev && k > 0 ? prev.blocks.slice(0, k) : [];
  const blocks = kept.concat(
    tail.blocks.map((b, j) => {
      const was = prev && k > 0 ? prev.blocks[k + j] : undefined;
      return was && sameBlock(was, b) ? was : b;
    }),
  );
  const starts = (prev && k > 0 ? prev.starts.slice(0, k) : []).concat(tail.lines.map((l) => base + (offsets[l] ?? 0)));
  return { src, blocks, starts, partial, scanned: text.length };
}

const depthOf = (indent: string) => Math.min(2, Math.floor(indent.replace(/\t/g, "  ").length / 2));

const WORD_MAX = 24;

/**
 * Streamed text up to its last whole word: a word still arriving waits for its next piece, so a piece shown never re-wraps when the
 * rest lands. A longer run (a URL, a script written without spaces) streams as it comes.
 */
/**
 * Whether the text may hold a pipe table: a line that starts with a pipe, or a separator row with one (`---|---`). A bubble that sizes itself
 * to its words gives a table no width (its cells and its sideways scroller grow from a zero basis), so on Android one drew as an empty,
 * one-letter-wide strip; a bubble with a table takes the column's width instead. Loose on purpose: a stray pipe only makes a bubble wide.
 */
export const mayHoldTable = (text: string): boolean => /^\s*\|/m.test(text) || /^\s*\|?\s*:?-+:?\s*\|/m.test(text);

export function wholeWords(text: string): string {
  if (/[\s.,;:!?)\]]$/.test(text)) return text;
  const cut = text.search(/\S+$/);
  return cut <= 0 || text.length - cut > WORD_MAX ? text : text.slice(0, cut);
}

/** The links in a text, in order, once each: a screen reader offers each as an action on the words. */
export function linksIn(src: string): { text: string; href: string }[] {
  const found = new Map<string, string>();
  for (const b of parseBlocks(src)) {
    // a paragraph's spans, or each table cell's: a link's words can run over several spans (a bold word in its label)
    const runs = isTextBlock(b) ? [b.spans] : b.kind === "table" ? [...b.head, ...b.rows.flat()] : [];
    for (const spans of runs) {
      let open: string | undefined;
      for (const s of spans) {
        if (s.href !== undefined && s.href === open) {
          found.set(open, `${found.get(open) ?? ""}${s.text}`);
        } else if (s.href !== undefined && !found.has(s.href)) {
          open = s.href;
          found.set(open, s.text);
        } else open = undefined;
      }
    }
  }
  return [...found].map(([href, text]) => ({ text, href }));
}

/** What the spans say: their words, a link as its label, a shortened address in full (`drawn`: as it is shown, shortened). */
const spansText = (spans: readonly Span[], drawn: boolean): string => spans.map((s) => (drawn ? s.text : (s.whole ?? s.text))).join("");

/** One block as plain lines: a list item keeps its marker (and its depth), a table is a line of cells for each row, a code block is its code, a rule is nothing. */
function blockLines(b: Block, drawn: boolean): string[] {
  switch (b.kind) {
    case "p":
    case "h":
      return [spansText(b.spans, drawn)];
    case "li":
      return [`${"  ".repeat(b.depth)}${b.marker} ${spansText(b.spans, drawn)}`];
    case "code":
      return [b.code];
    case "table":
      return [b.head, ...b.rows].map((row) => row.map((spans) => spansText(spans, drawn)).join(" | "));
    case "hr":
      return [];
  }
}

/**
 * A message's words as it draws them, without its marks: read from the very blocks and spans the chat renders (`parseBlocksFrom`, the same cache), so what a
 * screen reader says, what Copy hands over and what a reply quotes can never differ from what is on the screen. A blank line between blocks stays one;
 * a list's items and a table's rows are on lines of their own. There is no second pass over the Markdown: nothing here reads a bracket or a mark.
 * A table cell shows a long address shortened for its width: Copy and a reply's quote hand over the address whole, and a screen reader (`drawn`) says what the screen
 * shows, so what it says is what a sighted reader sees.
 */
export function plainWords(markdown: string, drawn = false, partial = false): string {
  const { src, blocks, starts } = parseBlocksFrom(null, markdown, { partial });
  let out = "";
  blocks.forEach((b, i) => {
    const lines = blockLines(b, drawn);
    if (lines.length === 0) return;
    const apart = out !== "" && /\n[ \t]*\n[ \t]*$/.test(src.slice(starts[i - 1] ?? 0, starts[i] ?? 0));
    out += `${out === "" ? "" : apart ? "\n\n" : "\n"}${lines.join("\n")}`;
  });
  return out.trim();
}

/**
 * A model's words that a surface draws as one plain line (a row's line, a status, a summary, a spoken label): the same marks `plainWords` takes
 * off (a `**bold**`, a link's brackets, a code tick), on one line, and the words alone as a title is (no emoji, no stray symbol at an end: the
 * protocol's `plainTitle`). The one place a plain-text surface washes a model's label, so no screen shows a mark or a picture the model put in. A label may be one cut short,
 * so the mark it leaves open comes off too (`partial`).
 */
export function plainLine(markdown: string): string {
  return plainTitle(plainWords(markdown, false, true).replace(/\s*\n\s*/g, " "));
}
