/**
 * A settled paragraph that is a wall (over WALL characters with no line break of its own) split at sentence ends, three sentences at most together, and a
 * run-in bold head ("**Whose law is it?** The answer ...") moved onto a line of its own. For words that mounted whole (an old message, a task's
 * finish, a reply that ignored the shape asked of it); never for words that streamed in, so nothing reflows under the reader. A short reply is untouched.
 */
import { type Block, isTextBlock, type Span, type TextBlock } from "./markdown";
import { sentencesOf } from "./sentences";

export const WALL = 280;
const TOGETHER = 3;
const BLOCK = 240;

const plain = (spans: Span[]) => spans.map((s) => s.text).join("");

/** The spans cut at character offsets of their joined text: one array of spans for each piece. */
function cut(spans: Span[], at: number[]): Span[][] {
  const pieces: Span[][] = [];
  let piece: Span[] = [];
  let offset = 0;
  let k = 0;
  for (const span of spans) {
    let rest = span.text;
    while (k < at.length && offset + rest.length > (at[k] as number)) {
      const n = (at[k] as number) - offset;
      if (n > 0) piece.push({ ...span, text: rest.slice(0, n) });
      pieces.push(piece);
      piece = [];
      rest = rest.slice(n);
      offset += n;
      k++;
    }
    if (rest !== "") piece.push({ ...span, text: rest });
    offset += rest.length;
  }
  pieces.push(piece);
  return pieces;
}

const trimmed = (spans: Span[]): Span[] => {
  const out = spans.filter((s) => s.text !== "");
  const first = out[0];
  const last = out[out.length - 1];
  if (first !== undefined) out[0] = { ...first, text: first.text.trimStart() };
  if (last !== undefined) out[out.length - 1] = { ...(out[out.length - 1] as Span), text: (out[out.length - 1] as Span).text.trimEnd() };
  return out.filter((s) => s.text !== "");
};

const paragraph = (spans: Span[], from: Block & { kind: "p" }, leadIn = false): Block => ({ ...from, spans, length: plain(spans).length, leadIn });

const split = new WeakMap<TextBlock, Block[]>();

/** One block as the paragraphs it reads as: itself, unless it is a plain wall or has a run-in head. */
export function paragraphsOf(b: TextBlock): Block[] {
  if (b.kind !== "p" || b.quote) return [b];
  const known = split.get(b);
  if (known !== undefined) return known;
  let out: Block[] = [b];
  const text = plain(b.spans);
  const head = b.spans[0];
  const broken = b.spans[1]?.text.startsWith("\n") === true;
  if (
    head?.bold === true &&
    head.code !== true &&
    b.spans.length > 1 &&
    /[?:]\s*$/u.test(head.text) &&
    sentencesOf(head.text).length === 1 &&
    (broken || !text.includes("\n")) &&
    b.spans[1]?.bold !== true
  ) {
    out = [paragraph([{ ...head, text: head.text.trimEnd() }], b, true), paragraph(trimmed(b.spans.slice(1)), b)];
  } else if (text.length > WALL && !text.includes("\n") && text === text.replace(/\s+/gu, " ")) {
    const sentences = sentencesOf(text);
    const at: number[] = [];
    let cursor = 0;
    let ok = sentences.length > 1;
    let count = 0;
    let size = 0;
    sentences.forEach((s, i) => {
      const found = text.indexOf(s, cursor);
      if (found < 0) ok = false;
      // a paragraph ends after three sentences, or sooner when it is already a block of text (long sentences make a wall of three)
      else if (i > 0 && (count === TOGETHER || size >= BLOCK)) {
        at.push(found);
        count = 0;
        size = 0;
      }
      count++;
      size += s.length;
      cursor = found + s.length;
    });
    if (ok && at.length > 0)
      out = cut(b.spans, at)
        .map((p) => paragraph(trimmed(p), b))
        .filter((p) => isTextBlock(p) && p.spans.length > 0);
  }
  split.set(b, out);
  return out;
}

/** The blocks of a settled reply with its walls split: `from` is each one's index in `blocks`. */
export function splitWalls(blocks: Block[]): { blocks: Block[]; from: number[] } {
  const out: Block[] = [];
  const from: number[] = [];
  blocks.forEach((b, i) => {
    for (const p of isTextBlock(b) ? paragraphsOf(b) : [b]) {
      out.push(p);
      from.push(i);
    }
  });
  return { blocks: out, from };
}
