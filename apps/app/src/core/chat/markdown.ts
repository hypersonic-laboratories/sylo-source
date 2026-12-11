// The little Markdown your Sylo's replies use, read into blocks and spans the thread can style: paragraphs, bullet and numbered lists,
// headings (shown as bold lines), bold, italic, inline code and links. Anything else, and any marker left open (as mid-stream), stays as text.

export type Span =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "bold"; readonly spans: readonly Span[] }
  | { readonly kind: "italic"; readonly spans: readonly Span[] }
  | { readonly kind: "code"; readonly text: string }
  | { readonly kind: "link"; readonly text: string; readonly url: string };

export type Block =
  | { readonly kind: "paragraph"; readonly spans: readonly Span[] }
  | { readonly kind: "heading"; readonly spans: readonly Span[] }
  | { readonly kind: "list"; readonly ordered: boolean; readonly items: readonly (readonly Span[])[] };

const BULLET = /^\s{0,3}[-*•]\s+(.*)$/;
// Two digits at most: "144. Anything else?" is a sentence with a figure in it.
const NUMBERED = /^\s{0,3}\d{1,2}[.)]\s+(.*)$/;
const HEADING = /^\s{0,3}#{1,6}\s+(.*)$/;
const LINE_BREAK = "\n";
/** Only web addresses become links: nothing a reply writes can open another kind of address. */
const SAFE_URL = /^https?:\/\/[^\s<>"]+$/i;

type Line =
  | { readonly kind: "item"; readonly ordered: boolean; readonly text: string }
  | { readonly kind: "heading"; readonly text: string }
  | { readonly kind: "blank" }
  | { readonly kind: "text"; readonly text: string };

type Draft =
  | { readonly kind: "paragraph"; readonly lines: string[] }
  | { readonly kind: "list"; readonly ordered: boolean; readonly items: string[] }
  | { readonly kind: "heading"; readonly text: string }
  | { readonly kind: "break" };

function readLine(line: string): Line {
  const [, bullet] = line.match(BULLET) ?? [];
  if (bullet !== undefined) {
    return { kind: "item", ordered: false, text: bullet };
  }
  const [, numbered] = line.match(NUMBERED) ?? [];
  if (numbered !== undefined) {
    return { kind: "item", ordered: true, text: numbered };
  }
  const [, heading] = line.match(HEADING) ?? [];
  if (heading !== undefined) {
    return { kind: "heading", text: heading };
  }
  return line.trim() === "" ? { kind: "blank" } : { kind: "text", text: line };
}

/** Adds a line to the drafts: it continues the last block when it can, and starts one otherwise. */
function addLine(drafts: Draft[], line: Line): void {
  const last = drafts.at(-1);
  if (line.kind === "item") {
    if (last?.kind === "list" && last.ordered === line.ordered) {
      last.items.push(line.text);
    } else {
      drafts.push({ kind: "list", ordered: line.ordered, items: [line.text] });
    }
  } else if (line.kind === "text") {
    if (last?.kind === "paragraph") {
      last.lines.push(line.text);
    } else {
      drafts.push({ kind: "paragraph", lines: [line.text] });
    }
  } else if (line.kind === "heading") {
    drafts.push({ kind: "heading", text: line.text });
  } else {
    drafts.push({ kind: "break" });
  }
}

export function parseMarkdown(text: string): Block[] {
  const drafts: Draft[] = [];
  for (const line of text.split(LINE_BREAK)) {
    addLine(drafts, readLine(line));
  }
  return drafts.flatMap(blocksOf);
}

function blocksOf(draft: Draft): Block[] {
  switch (draft.kind) {
    case "paragraph":
      return [{ kind: "paragraph", spans: parseInline(draft.lines.join(LINE_BREAK)) }];
    case "list":
      return [{ kind: "list", ordered: draft.ordered, items: draft.items.map(parseInline) }];
    case "heading":
      return [{ kind: "heading", spans: parseInline(draft.text) }];
    case "break":
      return [];
  }
}

/** Inline spans, earliest marker first; a marker without its closing partner is plain text. */
export function parseInline(text: string): Span[] {
  const spans: Span[] = [];
  let rest = text;
  let plain = "";
  while (rest !== "") {
    const found = nextSpan(rest);
    if (found === undefined) {
      plain += rest;
      break;
    }
    plain += rest.slice(0, found.at);
    if (plain !== "") {
      spans.push({ kind: "text", text: plain });
      plain = "";
    }
    spans.push(found.span);
    rest = rest.slice(found.at + found.length);
  }
  if (plain !== "") {
    spans.push({ kind: "text", text: plain });
  }
  return spans;
}

interface Found {
  readonly at: number;
  readonly length: number;
  readonly span: Span;
}

const PATTERNS: readonly { readonly pattern: RegExp; readonly make: (match: RegExpExecArray) => Span | undefined }[] = [
  { pattern: /`([^`\n]+)`/, make: (match) => ({ kind: "code", text: match[1] ?? "" }) },
  { pattern: /\*\*(?=\S)([^\n]*?\S)\*\*/, make: (match) => ({ kind: "bold", spans: parseInline(match[1] ?? "") }) },
  { pattern: /__(?=\S)([^\n]*?\S)__/, make: (match) => ({ kind: "bold", spans: parseInline(match[1] ?? "") }) },
  { pattern: /(?<![*\w])\*(?=\S)([^*\n]*?\S)\*(?!\*)/, make: (match) => ({ kind: "italic", spans: parseInline(match[1] ?? "") }) },
  { pattern: /(?<![_\w])_(?=\S)([^_\n]*?\S)_(?![_\w])/, make: (match) => ({ kind: "italic", spans: parseInline(match[1] ?? "") }) },
  {
    pattern: /\[([^\]\n]+)\]\(([^)\s]+)\)/,
    make: (match) => (SAFE_URL.test(match[2] ?? "") ? { kind: "link", text: match[1] ?? "", url: match[2] ?? "" } : undefined),
  },
  { pattern: /https?:\/\/[^\s<>"]*[^\s<>".,;:!?)\]]/i, make: (match) => ({ kind: "link", text: match[0], url: match[0] }) },
];

function nextSpan(text: string): Found | undefined {
  let best: Found | undefined;
  for (const { pattern, make } of PATTERNS) {
    const match = pattern.exec(text);
    if (match === null || (best !== undefined && match.index >= best.at)) {
      continue;
    }
    const span = make(match);
    if (span !== undefined) {
      best = { at: match.index, length: match[0].length, span };
    }
  }
  return best;
}
