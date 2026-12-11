// A row in a list never takes its height from the list. Android's Yoga hands a Legend row container (absolutely placed in a layer as tall as the whole list)
// that height, and a child that grows on the main axis (`flex: 1`, `flexGrow: 1`) swells to it: at text size 2.0 the "Remembered" capsule became a
// 403,000 px column that painted over the thread. A grow style is written for a row ("it takes the room beside the actions"); when the layout stacks
// into a column for large text, the same style grows the wrong way. So: wherever a `...Stacked` column style is applied, nothing inside it (its
// children, and the components of the same file they name) applies a growing style unless the style expression drops it when stacked (`!stacked && …`,
// `stacked ? … : grows`) or ends it (a `flexGrow: 0` style beside it). A style written inline is read the same way.
//
// Static, so it needs no device, and it reads one file at a time (a style from another file is not seen). The device bar is
// apps/app/scripts/row-heights.py: at each text size no row of Chat is taller than the list's content.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const FEATURES = fileURLToPath(new URL("../../apps/app/src/features/", import.meta.url));
/** The directories whose rows live in a Legend list (the transcript's rows and cards, Tasks, Routines, the Mepedia tab and its notes). */
const LISTS = ["chat", "things", "routines", "mepedia"];

const GROWS = /(^|[\s,])(flex|flexGrow):\s*[1-9]/;
const INLINE_GROWS = /\b(flex|flexGrow):\s*[1-9]/g;
const ENDS_GROWTH = /(^|[\s,])(flex|flexGrow):\s*0\b/;
const COLUMN = /flexDirection:\s*"column"/;
const STACKED_KEY = /stack|under$|column$/i;
const NO_FLAG = new Set<string>();

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = `${dir}${name}`;
    if (statSync(path).isDirectory()) {
      return sourceFiles(`${path}/`);
    }
    return /\.tsx$/.test(name) && !/\.test\./.test(name) ? [path] : [];
  });
}

/** The index of the `}` that closes the `{` at `open`. */
function matching(source: string, open: number): number {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "{") {
      depth++;
    } else if (source[i] === "}" && --depth === 0) {
      return i;
    }
  }
  return source.length;
}

/** The keys of the file's `StyleSheet.create({ ... })` with each one's body, and where the call sits. */
function styleSheet(source: string): { keys: Map<string, string>; start: number; end: number } {
  const keys = new Map<string, string>();
  const call = source.indexOf("StyleSheet.create({");
  if (call < 0) {
    return { keys, start: -1, end: -1 };
  }
  const open = source.indexOf("{", call);
  const end = matching(source, open);
  for (let i = open + 1; i < end; i++) {
    const m = source.slice(i, i + 80).match(/^(\w+):\s*\{/);
    if (m && /[\s,{]/.test(source[i - 1] ?? "")) {
      const close = matching(source, i + m[0].length - 1);
      keys.set(m[1] as string, source.slice(i + m[0].length, close));
      i = close;
    }
  }
  return { keys, start: call, end };
}

/** The index of the `{` that encloses `at`, or 0. */
function enclosingOpen(source: string, at: number): number {
  let depth = 0;
  for (let open = at; open > 0; open--) {
    const c = source[open];
    if (c === "}") {
      depth++;
    } else if (c === "{" && depth-- === 0) {
      return open;
    }
  }
  return 0;
}

/** The `{ ... }` of the style attribute an index sits in (an object inside an array inside `style={…}` is read with the rest of the attribute). */
function attributeExpression(source: string, at: number): { expr: string; from: number } {
  let open = enclosingOpen(source, at);
  while (open > 0 && !/[Ss]tyle=$/.test(source.slice(Math.max(0, open - 12), open))) {
    open = enclosingOpen(source, open - 1);
  }
  return { expr: source.slice(open + 1, matching(source, open)), from: open + 1 };
}

type Tag = { name: string; end: number; selfClosing: boolean };

/** The opening tag at `start` (`<Name attr={…}>`): its name, where it ends, and whether it closes itself. */
function openingTag(source: string, start: number): Tag | undefined {
  const name = source.slice(start, start + 80).match(/^<([A-Za-z][\w.]*)/)?.[1];
  if (!name) {
    return undefined;
  }
  let braces = 0;
  let end = start + 1 + name.length;
  for (; end < source.length; end++) {
    const c = source[end];
    if (c === "{") {
      braces++;
    } else if (c === "}") {
      braces--;
    } else if (braces === 0 && c === ">") {
      break;
    }
  }
  return { name, end: end + 1, selfClosing: source[end - 1] === "/" };
}

/** Where the element opened by `tag` ends: the index of its closing tag (the nesting of same-named elements counted). */
function closingAt(source: string, tag: Tag): number {
  const close = `</${tag.name}>`;
  let depth = 1;
  let i = tag.end;
  while (i < source.length) {
    const nextOpen = source.indexOf(`<${tag.name}`, i);
    const nextClose = source.indexOf(close, i);
    if (nextClose < 0) {
      return source.length;
    }
    const nested = nextOpen >= 0 && nextOpen < nextClose && /[\s>/]/.test(source[nextOpen + tag.name.length + 1] ?? "");
    if (!nested) {
      depth--;
      if (depth === 0) {
        return nextClose;
      }
      i = nextClose + close.length;
      continue;
    }
    const inner = openingTag(source, nextOpen);
    depth += inner && !inner.selfClosing ? 1 : 0;
    i = inner ? inner.end : nextOpen + 1;
  }
  return source.length;
}

/** What sits between the element's opening and closing tags, for the element whose attribute is at `at`. */
function elementBody(source: string, at: number): string {
  const tag = openingTag(source, source.lastIndexOf("<", at));
  return !tag || tag.selfClosing ? "" : source.slice(tag.end, closingAt(source, tag));
}

/** The body of `function Name(...) { ... }` in the file, so a stacked element's child component is read too. */
function componentBody(source: string, name: string): string {
  const at = source.search(new RegExp(`function ${name}\\b`));
  if (at < 0) {
    return "";
  }
  let parens = 0;
  let p = source.indexOf("(", at);
  for (; p < source.length; p++) {
    if (source[p] === "(") {
      parens++;
    } else if (source[p] === ")" && --parens === 0) {
      break;
    }
  }
  const open = source.indexOf("{", p);
  return source.slice(open, matching(source, open));
}

/** The element a `...Stacked` style is applied to, with the components of this file that it names. */
function stackedBody(source: string, column: string, start: number, end: number): string[] {
  const bodies: string[] = [];
  for (const use of source.matchAll(new RegExp(`styles\\.${column}\\b`, "g"))) {
    if (use.index === undefined || (use.index >= start && use.index < end)) {
      continue;
    }
    let body = elementBody(source, use.index);
    for (const name of new Set([...body.matchAll(/<([A-Z]\w*)/g)].map((m) => m[1] as string))) {
      body += `\n${componentBody(source, name)}`;
    }
    bodies.push(body);
  }
  return bodies;
}

/** A flag the stacked column style is switched on: `stacked ? styles.cardStacked : null`, `stacked && styles.rowStacked`. */
function flagsOf(source: string, column: string): string[] {
  const flags = [...source.matchAll(new RegExp(`(!?)\\s*(\\w+)\\s*(?:\\?|&&)\\s*styles\\.${column}\\b`, "g"))];
  return flags.filter((m) => m[1] === "").map((m) => m[2] as string);
}

/** Whether a style at `at` in the attribute `expr` is left out or ended when the layout is stacked. */
function neutralised(expr: string, at: number, flags: Set<string>, ends: string[]): boolean {
  const before = expr.slice(0, at);
  for (const flag of flags) {
    if (ends.some((key) => new RegExp(`\\b${flag}\\b\\s*(?:\\?|&&)\\s*styles\\.${key}\\b`).test(expr))) {
      return true;
    }
    if (new RegExp(`!\\s*${flag}\\b`).test(before)) {
      return true;
    }
    const ternary = before.lastIndexOf(`${flag} ?`);
    if (ternary >= 0 && elseBranch(before.slice(ternary + flag.length + 2))) {
      return true;
    }
  }
  return false;
}

/** Whether `text` (what follows a `?`) has closed its then-branch: a `:` outside any bracket. */
function elseBranch(text: string): boolean {
  let depth = 0;
  for (const c of text) {
    if ("([{".includes(c)) {
      depth++;
    } else if (")]}".includes(c)) {
      depth--;
    } else if (c === ":" && depth === 0) {
      return true;
    }
  }
  return false;
}

/** The growing styles `body` applies, named or inline, that the stacked layout keeps. */
function kept(body: string, growers: string[], flags: Set<string>, ends: string[]): string[] {
  const found: string[] = [];
  const uses = growers.flatMap((grower) => [...body.matchAll(new RegExp(`styles\\.${grower}\\b`, "g"))].map((m) => ({ name: grower, index: m.index ?? 0 })));
  const inline = [...body.matchAll(INLINE_GROWS)].map((m) => ({ name: `inline ${m[0]}`, index: m.index ?? 0 }));
  for (const use of [...uses, ...inline]) {
    const { expr, from } = attributeExpression(body, use.index);
    if (!neutralised(expr, use.index - from, flags, ends)) {
      found.push(use.name);
    }
  }
  return found;
}

/** Every place a growing style sits inside a stacked column without being dropped or ended when it is stacked. */
export function growsInStack(source: string): string[] {
  const { keys, start, end } = styleSheet(source);
  if (start < 0) {
    return [];
  }
  const growers = [...keys].filter(([, body]) => GROWS.test(body)).map(([key]) => key);
  const ends = [...keys].filter(([, body]) => ENDS_GROWTH.test(body)).map(([key]) => key);
  const columns = [...keys].filter(([key, body]) => COLUMN.test(body) && STACKED_KEY.test(key)).map(([key]) => key);
  const found = new Set<string>();
  for (const column of columns) {
    const flags = new Set(flagsOf(source, column));
    for (const body of stackedBody(source, column, start, end)) {
      for (const grower of kept(body, growers, flags.size ? flags : NO_FLAG, ends)) {
        found.add(`${column} holds ${grower}`);
      }
    }
  }
  return [...found];
}

describe("a stacked layout never keeps a style that grows", () => {
  const sheet = `const styles = StyleSheet.create({
    capsuleStacked: { flexDirection: "column" },
    head: { flexDirection: "row", flexGrow: 1 },
    noGrow: { flexGrow: 0 },
    other: { gap: 2 },
  });`;
  const cardWith = (style: string) => `function Card({ stacked }) {
    return <View style={[styles.card, stacked ? styles.capsuleStacked : null]}><Head stacked={stacked} /></View>;
  }
  function Head({ stacked }) { return <View ${style} />; }
  ${sheet}`;

  it("finds the capsule's head (the check can come back different)", () => {
    expect(growsInStack(cardWith("style={styles.head}"))).toEqual(["capsuleStacked holds head"]);
  });

  it("finds a growing style the stacked branch keeps, however the flag is spelled around it", () => {
    for (const style of [
      "style={stacked ? styles.head : null}",
      "style={[styles.head, stacked ? styles.other : null]}",
      "style={[styles.head, wrapper ? styles.noGrow : null]}",
      "style={{ flex: 1 }}",
      "style={[styles.other, { flexGrow: 1 }]}",
    ]) {
      expect(growsInStack(cardWith(style)), style).not.toEqual([]);
    }
  });

  it("lets a growing style go that the stacked branch drops or ends", () => {
    for (const style of [
      "style={stacked ? null : styles.head}",
      "style={stacked ? styles.other : styles.head}",
      "style={!stacked && styles.head}",
      "style={[styles.head, stacked ? styles.noGrow : null]}",
      "style={stacked ? null : { flex: 1 }}",
      "style={styles.other}",
    ]) {
      expect(growsInStack(cardWith(style)), style).toEqual([]);
    }
  });

  const files = LISTS.flatMap((dir) => sourceFiles(`${FEATURES}${dir}/`));
  it("reads the lists' row files", () => {
    expect(files.length).toBeGreaterThan(40);
  });
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    const { keys } = styleSheet(source);
    if ([...keys].some(([key, body]) => COLUMN.test(body) && STACKED_KEY.test(key))) {
      it(file.slice(FEATURES.length), () => {
        expect(growsInStack(source)).toEqual([]);
      });
    }
  }
});
