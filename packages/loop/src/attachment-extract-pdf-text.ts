// Reads a page's content stream the way a viewer would lay out text: it tracks the font and the text matrix, turns strings into Unicode through
// the font, and starts a new line or inserts a space when the next piece of text sits far enough away from the end of the last one.

import { type Doc, decodeStream, dictOf, nameOf, objectAt } from "./attachment-extract-pdf-doc.ts";
import { buildFont, FALLBACK_FONT, type PdfFont } from "./attachment-extract-pdf-font.ts";
import {
  byteAt,
  indexOfAscii,
  isArray,
  isName,
  isOp,
  isRef,
  isRegular,
  isSpace,
  type Lexer,
  newLexer,
  type PdfDict,
  type PdfValue,
  readValue,
  strBytes,
} from "./attachment-extract-pdf-lex.ts";

const FORM_DEPTH_MAX = 4;
const OPERANDS_MAX = 512;
const PAGE_TEXT_MAX = 1_000_000;
const KERNING_SPACE = 150;
const SAVED_MAX = 256;

export interface State {
  font: PdfFont | undefined;
  size: number;
  leading: number;
  charSpace: number;
  wordSpace: number;
  scale: number;
  tm: number[];
  tlm: number[];
  /** The current transformation matrix, and the ones saved by `q`. */
  ctm: number[];
  readonly saved: number[][];
  lastX: number;
  lastY: number;
  /** Where the previous piece of text started, for fonts whose widths are only guessed. */
  lastStartX: number;
  placed: boolean;
  /** A text-positioning operator ran since the last text was shown. */
  moved: boolean;
  /** A kerning adjustment inside an array was wide enough to be a space. */
  gapped: boolean;
}

export interface Output {
  readonly parts: string[];
  length: number;
  last: string;
}

export interface Context {
  readonly doc: Doc;
  readonly fonts: WeakMap<object, PdfFont>;
  readonly out: Output;
  readonly st: State;
  /** Form XObjects being read right now, so a form that draws itself is read once. */
  readonly forms: Set<number>;
}

export function newContext(doc: Doc, fonts: WeakMap<object, PdfFont>): Context {
  const st: State = {
    font: undefined,
    size: 0,
    leading: 0,
    charSpace: 0,
    wordSpace: 0,
    scale: 1,
    tm: [1, 0, 0, 1, 0, 0],
    tlm: [1, 0, 0, 1, 0, 0],
    ctm: [1, 0, 0, 1, 0, 0],
    saved: [],
    lastX: 0,
    lastY: 0,
    lastStartX: 0,
    placed: false,
    moved: false,
    gapped: false,
  };
  return { doc, fonts, out: { parts: [], length: 0, last: "\n" }, st, forms: new Set() };
}

function write(out: Output, text: string): void {
  if (text.length === 0 || out.length >= PAGE_TEXT_MAX) {
    return;
  }
  out.parts.push(text);
  out.length += text.length;
  out.last = text.charAt(text.length - 1);
}

function multiply(a: readonly number[], b: readonly number[]): number[] {
  const [a0 = 1, a1 = 0, a2 = 0, a3 = 1, a4 = 0, a5 = 0] = a;
  const [b0 = 1, b1 = 0, b2 = 0, b3 = 1, b4 = 0, b5 = 0] = b;
  return [a0 * b0 + a1 * b2, a0 * b1 + a1 * b3, a2 * b0 + a3 * b2, a2 * b1 + a3 * b3, a4 * b0 + a5 * b2 + b4, a4 * b1 + a5 * b3 + b5];
}

/** Where the text position is on the page, after the current transformation matrix. */
function devicePoint(st: State): { readonly x: number; readonly y: number } {
  const [c0 = 1, c1 = 0, c2 = 0, c3 = 1, c4 = 0, c5 = 0] = st.ctm;
  const x = st.tm[4] ?? 0;
  const y = st.tm[5] ?? 0;
  return { x: x * c0 + y * c2 + c4, y: x * c1 + y * c3 + c5 };
}

/** The font size in page units. */
function deviceEm(st: State): number {
  const m = multiply(st.tm, st.ctm);
  return Math.abs(st.size) * Math.hypot(m[0] ?? 1, m[1] ?? 0);
}

/** The break between two runs of text that were positioned separately on one line. */
function runGap(st: State, em: number, exact: boolean): string {
  const start = devicePoint(st).x;
  if (!exact) {
    return Math.abs(start - st.lastStartX) > 0.05 * em ? " " : "";
  }
  const gap = start - st.lastX;
  if (gap > 3 * em) {
    return "\t";
  }
  return Math.abs(gap) > 0.15 * em ? " " : "";
}

/**
 * What goes between the text before and the text about to be shown: a line break for a vertical move of more than half an em, otherwise,
 * for a separately positioned run, a tab for a wide gap (table columns) or a space; inside a run only a wide kerning gap counts.
 */
function separator(st: State, last: string, text: string, exact: boolean): string {
  const em = deviceEm(st);
  if (!st.placed || em <= 0) {
    return "";
  }
  if (Math.abs(devicePoint(st).y - st.lastY) > 0.5 * em) {
    return last === "\n" ? "" : "\n";
  }
  const kerned = st.gapped ? " " : "";
  const gap = st.moved ? runGap(st, em, exact) : kerned;
  const blocked = gap === "\t" ? "\t\n".includes(last) : " \n\t".includes(last) || text.startsWith(" ");
  return blocked ? "" : gap;
}

/** The most codes of one string that are read: more than all the text that is ever kept, so one string can't be built into more memory than the file may hold. */
const SHOWN_CODES_MAX = 120_000;

function showBytes(ctx: Context, all: Uint8Array): void {
  const { st, out } = ctx;
  const bytes = all.length > SHOWN_CODES_MAX ? all.subarray(0, SHOWN_CODES_MAX) : all;
  const shown = (st.font ?? FALLBACK_FONT).show(bytes);
  if (shown.text.length > 0) {
    write(out, separator(st, out.last, shown.text, shown.exact));
    write(out, shown.text);
    st.placed = true;
    st.lastStartX = devicePoint(st).x;
  }
  st.moved = false;
  st.gapped = false;
  const advance = ((shown.width / 1000) * st.size + shown.glyphs * st.charSpace + shown.spaces * st.wordSpace) * st.scale;
  st.tm[4] = (st.tm[4] ?? 0) + advance * (st.tm[0] ?? 1);
  st.tm[5] = (st.tm[5] ?? 0) + advance * (st.tm[1] ?? 0);
  const end = devicePoint(st);
  st.lastX = end.x;
  st.lastY = end.y;
}

function moveLine(st: State, tx: number, ty: number): void {
  const [a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] = st.tlm;
  st.tlm = [a, b, c, d, tx * a + ty * c + e, tx * b + ty * d + f];
  st.tm = [...st.tlm];
  st.moved = true;
}

interface Call {
  readonly ctx: Context;
  readonly operands: readonly PdfValue[];
  readonly n: readonly number[];
  readonly resources: PdfDict | undefined;
  readonly depth: number;
}

type Operator = (call: Call) => void;

const identity = (): number[] => [1, 0, 0, 1, 0, 0];

function spacing(key: "charSpace" | "wordSpace" | "leading"): Operator {
  return ({ ctx, n }) => {
    ctx.st[key] = n[0] ?? 0;
  };
}

function showOperand({ ctx, operands }: Call): void {
  const bytes = strBytes(operands[operands.length - 1]);
  if (bytes !== undefined) {
    showBytes(ctx, bytes);
  }
}

function nextLine({ ctx }: Call): void {
  moveLine(ctx.st, 0, -ctx.st.leading);
}

function showArray({ ctx, operands }: Call): void {
  const list = operands[operands.length - 1];
  for (const item of isArray(list) ? list.v : []) {
    const bytes = strBytes(item);
    if (bytes !== undefined) {
      showBytes(ctx, bytes);
    } else if (typeof item === "number") {
      ctx.st.tm[4] = (ctx.st.tm[4] ?? 0) - (item / 1000) * ctx.st.size * ctx.st.scale * (ctx.st.tm[0] ?? 1);
      ctx.st.gapped = ctx.st.gapped || item < -KERNING_SPACE;
    }
  }
}

const OPERATORS = new Map<string, Operator>([
  [
    "BT",
    ({ ctx }) => {
      ctx.st.tm = identity();
      ctx.st.tlm = identity();
      ctx.st.moved = true;
    },
  ],
  ["Tc", spacing("charSpace")],
  ["Tw", spacing("wordSpace")],
  ["TL", spacing("leading")],
  [
    "Tz",
    ({ ctx, n }) => {
      ctx.st.scale = (n[0] ?? 100) / 100;
    },
  ],
  ["Td", ({ ctx, n }) => moveLine(ctx.st, n[0] ?? 0, n[1] ?? 0)],
  [
    "TD",
    ({ ctx, n }) => {
      ctx.st.leading = -(n[1] ?? 0);
      moveLine(ctx.st, n[0] ?? 0, n[1] ?? 0);
    },
  ],
  [
    "Tm",
    ({ ctx, n }) => {
      ctx.st.tlm = n.length >= 6 ? n.slice(-6) : identity();
      ctx.st.tm = [...ctx.st.tlm];
      ctx.st.moved = true;
    },
  ],
  [
    "q",
    ({ ctx }) => {
      if (ctx.st.saved.length < SAVED_MAX) {
        ctx.st.saved.push(ctx.st.ctm);
      }
    },
  ],
  [
    "Q",
    ({ ctx }) => {
      ctx.st.ctm = ctx.st.saved.pop() ?? ctx.st.ctm;
    },
  ],
  [
    "cm",
    ({ ctx, n }) => {
      ctx.st.ctm = n.length >= 6 ? multiply(n.slice(-6), ctx.st.ctm) : ctx.st.ctm;
    },
  ],
  ["T*", nextLine],
  ["Tj", showOperand],
  [
    "'",
    (call) => {
      nextLine(call);
      showOperand(call);
    },
  ],
  [
    '"',
    (call) => {
      call.ctx.st.wordSpace = call.n[0] ?? 0;
      call.ctx.st.charSpace = call.n[1] ?? 0;
      nextLine(call);
      showOperand(call);
    },
  ],
  ["TJ", showArray],
]);

async function fontNamed(ctx: Context, resources: PdfDict | undefined, name: string): Promise<PdfFont | undefined> {
  const fonts = dictOf(ctx.doc, resources?.get("Font"));
  const dict = dictOf(ctx.doc, fonts?.get(name));
  if (dict === undefined) {
    return undefined;
  }
  const known = ctx.fonts.get(dict);
  if (known !== undefined) {
    return known;
  }
  const font = await buildFont(ctx.doc, dict);
  ctx.fonts.set(dict, font);
  return font;
}

async function setFont({ ctx, operands, n, resources }: Call): Promise<void> {
  const name = operands[0];
  ctx.st.size = n[1] ?? 0;
  ctx.st.font = isName(name) ? await fontNamed(ctx, resources, name.v) : undefined;
}

/** Runs a form XObject's content in place; forms are how some producers wrap a whole page. */
async function paintForm({ ctx, operands, resources, depth }: Call): Promise<void> {
  const name = operands[0];
  const entry = isName(name) ? dictOf(ctx.doc, resources?.get("XObject"))?.get(name.v) : undefined;
  if (!isRef(entry) || depth >= FORM_DEPTH_MAX || ctx.forms.has(entry.n)) {
    return;
  }
  const object = objectAt(ctx.doc, entry.n);
  const dict = dictOf(ctx.doc, object?.value);
  if (dict === undefined || nameOf(ctx.doc, dict.get("Subtype")) !== "Form") {
    return;
  }
  const data = await decodeStream(ctx.doc, object);
  if (data !== undefined) {
    const before = ctx.st.ctm;
    ctx.forms.add(entry.n);
    await interpret(ctx, data, dictOf(ctx.doc, dict.get("Resources")) ?? resources, depth + 1);
    ctx.forms.delete(entry.n);
    ctx.st.ctm = before;
  }
}

const ASYNC_OPERATORS = new Map<string, (call: Call) => Promise<void>>([
  ["Tf", setFont],
  ["Do", paintForm],
]);

/** Moves past an inline image's binary data to just after its `EI`. */
function skipInlineImage(lx: Lexer): void {
  for (let at = indexOfAscii(lx.b, "ID", lx.pos, lx.end); at >= 0; at = indexOfAscii(lx.b, "EI", at + 2, lx.end)) {
    const stop = indexOfAscii(lx.b, "EI", at + 2, lx.end);
    if (stop < 0) {
      break;
    }
    if (isSpace(lx.b[stop - 1] ?? 0) && !isRegular(byteAt(lx, stop + 2))) {
      lx.pos = stop + 2;
      return;
    }
    at = stop - 1;
  }
  lx.pos = lx.end;
}

async function runOperator(ctx: Context, op: string, operands: readonly PdfValue[], resources: PdfDict | undefined, depth: number): Promise<void> {
  const call: Call = { ctx, operands, n: operands.map((operand) => (typeof operand === "number" ? operand : 0)), resources, depth };
  const sync = OPERATORS.get(op);
  if (sync === undefined) {
    await ASYNC_OPERATORS.get(op)?.(call);
  } else {
    sync(call);
  }
}

export async function interpret(ctx: Context, content: Uint8Array, resources: PdfDict | undefined, depth: number): Promise<void> {
  const lx = newLexer(content, 0, content.length, ctx.doc.work);
  let operands: PdfValue[] = [];
  for (let value = readValue(lx, 0, false); value !== undefined; value = readValue(lx, 0, false)) {
    if (!isOp(value)) {
      operands.push(value);
      operands = operands.length > OPERANDS_MAX ? [] : operands;
      continue;
    }
    if (value.v === "BI") {
      skipInlineImage(lx);
    } else {
      await runOperator(ctx, value.v, operands, resources, depth);
    }
    operands = [];
  }
}
