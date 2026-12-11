/**
 * The Changes pane's diff arithmetic, apart from the page so it is tested as it is (as the shell beside a design in the person's other app has it): which
 * unchanged lines fold away, which words in a changed line changed, and a light colouring of code by kind (comments, strings, numbers, keywords). A small
 * reading of code line by line, not a parser.
 */
import type { DiffLine } from "./changes-parse";

/** A line to draw, with the part of it that changed (start, end); or a run of unchanged lines folded away. */
export type Row = { kind: "line"; line: DiffLine; changed?: [number, number]; at: number } | { kind: "fold"; from: number; to: number };

/** How many unchanged lines stay in sight around each change. */
export const CONTEXT = 3;
/** A run shorter than this is shown rather than folded (a fold that hides two lines saves nothing). */
const MIN_FOLD = 4;

/** `[from, to)` widened to the word around it: words change, not letters. */
function widen(s: string, from: number, to: number): [number, number] {
  let a = from;
  let b = to;
  while (a > 0 && /\w/.test(s[a - 1] ?? "")) a--;
  while (b < s.length && /\w/.test(s[b] ?? "")) b++;
  return [a, b];
}

/** Each changed block (lines removed, then the lines added in their place) paired line by line: the part between their common start and end is what changed. */
export function wordRanges(lines: readonly DiffLine[]): Map<number, [number, number]> {
  const out = new Map<number, [number, number]>();
  let i = 0;
  while (i < lines.length) {
    if (lines[i]?.kind !== "del") {
      i++;
      continue;
    }
    const dels: number[] = [];
    while (i < lines.length && lines[i]?.kind === "del") dels.push(i++);
    const adds: number[] = [];
    while (i < lines.length && lines[i]?.kind === "add") adds.push(i++);
    for (let k = 0; k < Math.min(dels.length, adds.length); k++) {
      const di = dels[k] ?? 0;
      const ai = adds[k] ?? 0;
      const a = lines[di]?.text ?? "";
      const b = lines[ai]?.text ?? "";
      let start = 0;
      while (start < a.length && start < b.length && a[start] === b[start]) start++;
      let end = 0;
      while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
      const ra = widen(a, start, a.length - end);
      const rb = widen(b, start, b.length - end);
      // nothing in common: the whole line changed, which its colour already says
      if (ra[1] - ra[0] < a.length) out.set(di, ra);
      if (rb[1] - rb[0] < b.length) out.set(ai, rb);
    }
  }
  return out;
}

/** The rows to draw: the changed lines with CONTEXT lines around them; longer unchanged runs fold, unless opened. */
export function foldRows(lines: readonly DiffLine[], opened: ReadonlySet<number>): Row[] {
  const near = new Array<boolean>(lines.length).fill(false);
  lines.forEach((l, i) => {
    if (l.kind === "ctx") return;
    for (let k = Math.max(0, i - CONTEXT); k <= Math.min(lines.length - 1, i + CONTEXT); k++) near[k] = true;
  });
  const ranges = wordRanges(lines);
  const rows: Row[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line && near[i]) {
      const changed = ranges.get(i);
      rows.push(changed ? { kind: "line", line, at: i, changed } : { kind: "line", line, at: i });
      i++;
      continue;
    }
    let j = i;
    while (j < lines.length && !near[j]) j++;
    if (j - i < MIN_FOLD || opened.has(i)) {
      for (let k = i; k < j; k++) {
        const l = lines[k];
        if (l) rows.push({ kind: "line", line: l, at: k });
      }
    } else rows.push({ kind: "fold", from: i, to: j });
    i = j;
  }
  return rows;
}

export type Lang = "js" | "css" | "html" | "json" | "rust" | "plain";

export function langOf(path: string): Lang {
  const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  if (["ts", "tsx", "js", "jsx", "mjs", "cjs", "mts", "cts"].includes(ext)) return "js";
  if (["css", "scss", "less"].includes(ext)) return "css";
  if (["html", "htm", "svg", "xml", "vue", "svelte"].includes(ext)) return "html";
  if (ext === "json" || ext === "jsonc") return "json";
  if (ext === "rs") return "rust";
  return "plain";
}

export type Token = "comment" | "string" | "number" | "keyword" | "tag" | "fn";

const KEYWORDS = new Set(
  (
    "import export from as default const let var function return if else for while do switch case break continue new class extends type interface enum " +
    "await async try catch finally throw typeof instanceof in of null undefined true false this void yield static public private protected readonly " +
    "implements declare keyof satisfies"
  ).split(" "),
);
const RUST_KEYWORDS = new Set(
  "fn let mut pub use mod struct enum impl trait for while loop if else match return self Self crate super as in move ref where async await const static unsafe dyn true false Some None Ok Err".split(
    " ",
  ),
);

export interface Run {
  readonly text: string;
  readonly token?: Token;
  readonly changed?: boolean;
}

/** One rule of the colouring: what it matches at the start of the rest of the line, and its kind. */
function matchAt(rest: string, lang: Lang, before: string): { length: number; token?: Token } | null {
  const slashes = lang === "js" || lang === "json" || lang === "rust";
  if (slashes && rest.startsWith("//")) return { length: rest.length, token: "comment" };
  if (lang === "plain") return null;
  if (rest.startsWith("/*") || (lang === "html" && rest.startsWith("<!--"))) {
    const html = rest.startsWith("<!--");
    const close = rest.indexOf(html ? "-->" : "*/", 2);
    return { length: close < 0 ? rest.length : close + (html ? 3 : 2), token: "comment" };
  }
  const ch = rest[0];
  if (ch === '"' || ch === "'" || ch === "`") {
    if (lang === "rust" && ch === "'") return null; // a lifetime, as often as a character
    let j = 1;
    while (j < rest.length && rest[j] !== ch) j += rest[j] === "\\" ? 2 : 1;
    return { length: Math.min(rest.length, j + 1), token: "string" };
  }
  const tag = lang === "html" ? /^<\/?[\w-]+/.exec(rest) : lang === "js" && /[\s(=>{]$|^$/.test(before) ? /^<\/?[A-Za-z][\w.]*/.exec(rest) : null;
  if (tag) return { length: tag[0].length, token: "tag" };
  if (lang === "css") {
    const hex = /^#[0-9a-f]{3,8}\b/i.exec(rest);
    if (hex) return { length: hex[0].length, token: "number" };
  }
  const num = /\w$/.test(before) ? null : /^-?\d[\d_]*(\.\d+)?(e-?\d+)?(px|rem|em|%|ms|s|vh|vw|deg|fr|ch)?/i.exec(rest);
  if (num) return { length: num[0].length, token: "number" };
  const word = /^[A-Za-z_$][\w$-]*/.exec(rest);
  if (word) {
    const w = lang === "rust" || lang === "js" || lang === "json" ? word[0].replace(/-.*$/, "") : word[0];
    const next = rest[w.length];
    const keyword =
      (lang === "js" && KEYWORDS.has(w)) || (lang === "rust" && RUST_KEYWORDS.has(w)) || (lang === "json" && (w === "true" || w === "false" || w === "null"));
    return { length: w.length, token: keyword ? "keyword" : next === "(" && lang !== "html" ? "fn" : undefined };
  }
  return null;
}

/** A line cut into runs, each with its kind of code (or none). */
export function paint(text: string, lang: Lang): Run[] {
  if (text.length > 2000) return [{ text }];
  const runs: { text: string; token?: Token }[] = [];
  const push = (s: string, token?: Token) => {
    if (!s) return;
    const last = runs[runs.length - 1];
    if (last && last.token === token) last.text += s;
    else runs.push(token ? { text: s, token } : { text: s });
  };
  let i = 0;
  while (i < text.length) {
    const m = matchAt(text.slice(i), lang, text.slice(0, i));
    if (m && m.length > 0) {
      push(text.slice(i, i + m.length), m.token);
      i += m.length;
    } else {
      push(text[i] ?? "");
      i++;
    }
  }
  return runs;
}

/** The runs of a line cut again where its changed part starts and ends, so that part can be marked over its colours. */
export function splitAt(runs: readonly Run[], changed?: [number, number]): Run[] {
  if (!changed) return [...runs];
  const out: Run[] = [];
  let at = 0;
  for (const r of runs) {
    const end = at + r.text.length;
    const cuts = [at, Math.max(at, Math.min(end, changed[0])), Math.max(at, Math.min(end, changed[1])), end];
    for (let k = 0; k < 3; k++) {
      const s = r.text.slice((cuts[k] ?? at) - at, (cuts[k + 1] ?? end) - at);
      if (s) out.push({ text: s, ...(r.token ? { token: r.token } : {}), ...(k === 1 ? { changed: true } : {}) });
    }
    at = end;
  }
  return out;
}
