// A text link in the Hub is one line of type, shorter than a finger: its press area makes up the difference (link-hit.ts), the same way at every link, on the
// phones (`hitSlop`) and on the web (`<LinkHit>`, which draws the invisible box react-native-web's Pressable has no `hitSlop` for). This fails for a link that goes
// back to a hitSlop of its own, to none, to a web with no box, or to a height that is not the type token's. link-hit.render.test.ts draws it and measures every box
// holding a link, which is where a room nested inside a line-tall box is caught.
//
// Not links, so not here: the copy-hash line (detail-sections.tsx HashLine) is a row of a label over 64 digits, not one line of type, and the "Ask this" card is a card.
import { describe, expect, it } from "vitest";

import { layout } from "../../design/tokens";
import { linkHit, linkRoom, linkRowRoom } from "./link-hit";

// the app's tests have no Node types: the calls this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string; readdirSync(path: URL): string[] };
const dir = new URL("./", import.meta.url);
const read = (name: string) => fs.readFileSync(new URL(name, import.meta.url), "utf8");
const files = fs.readdirSync(dir).filter((name) => name.endsWith(".tsx") && !name.includes(".test."));

/** A line height of the type scale, read from the sources the app draws it from: look.tsx names the token, design/typography.ts the line. */
function lineOf(kind: string): number {
  const token = /^\s*(\w+): hubType\("([\w.]+)"/m;
  const tokens = new Map<string, string>();
  for (const line of read("./look.tsx").split("\n")) {
    const hit = token.exec(line);
    if (hit?.[1] && hit[2]) tokens.set(hit[1], hit[2]);
  }
  const name = tokens.get(kind);
  expect(name, `look.tsx has no ${kind} token`).toBeDefined();
  const scale = fs.readFileSync(new URL("../../design/typography.ts", import.meta.url), "utf8");
  const escaped = (name as string).replace(".", "\\.");
  const line = new RegExp(`^\\s*(?:"${escaped}"|${escaped}): t\\(\\{[^}]*lineHeight: (\\d+)`, "m").exec(scale);
  expect(line, `typography.ts has no ${name}`).not.toBeNull();
  return Number(line?.[1]);
}

/** The height an argument of linkHit names: `TYPE.<kind>.lineHeight`, a number, or a constant of the file's, each with a `+ n` after it. */
function heightOf(text: string, arg: string): number {
  const [head = "", ...plus] = arg.split("+").map((part) => part.trim());
  const extra = plus.reduce((sum, part) => sum + Number(part), 0);
  const kind = /^TYPE\.(\w+)\.lineHeight$/.exec(head)?.[1];
  if (kind) return lineOf(kind) + extra;
  if (/^\d+$/.test(head)) return Number(head) + extra;
  const named = new RegExp(`^const ${head} = (.+);$`, "m").exec(text)?.[1];
  expect(named, `no height for ${head}`).toBeDefined();
  return heightOf(text, named as string) + extra;
}

/** Every `<PressableScale ...>...</PressableScale>` of a file, with its opening tag read to its closing `>` (an arrow or a `{}` in a prop does not end it). */
function pressables(text: string): { open: string; whole: string }[] {
  const found: { open: string; whole: string }[] = [];
  let from = text.indexOf("<PressableScale");
  while (from !== -1) {
    let depth = 0;
    let end = from;
    for (; end < text.length; end++) {
      const ch = text[end];
      if (ch === "{") depth++;
      else if (ch === "}") depth--;
      else if (ch === ">" && depth === 0 && text[end - 1] !== "=") break;
    }
    const close = text.indexOf("</PressableScale>", end);
    found.push({ open: text.slice(from, end + 1), whole: text.slice(from, close === -1 ? end + 1 : close) });
    from = text.indexOf("<PressableScale", end);
  }
  return found;
}

/** The text links of the Hub: a press with `accessibilityRole="link"`, or one that is a line of `tone="link"` text (search's Cancel, a block's Show all). */
function links() {
  const found: { file: string; text: string; open: string; whole: string }[] = [];
  for (const file of files) {
    const text = read(file);
    for (const press of pressables(text)) {
      const role = /accessibilityRole=["{]+link/.test(press.open);
      // a card that holds link-coloured words (the Ask card) is a card, not a link
      const words = press.whole.includes('tone="link"') && !press.whole.includes('testID="hub-ask"');
      if (role || words) found.push({ file, text, ...press });
    }
  }
  return found;
}

describe("a text link reaches the 44 touch target", () => {
  it("is made up to layout.hit by linkHit for any line, and its row holds the room", () => {
    for (const line of [14, 16, 20, 22, 24, 28, 43, 44, 60]) {
      const slop = linkHit(line);
      expect(slop.top).toBe(slop.bottom);
      expect(slop.top + slop.bottom + line).toBeGreaterThanOrEqual(layout.hit);
    }
    // a line already tall enough takes no room, and a link keeps the 8 either side it had
    expect(linkHit(layout.hit).top).toBe(0);
    expect(linkHit(16)).toMatchObject({ left: 8, right: 8 });
    // a row of two links holds the larger room, and its margin takes all of it back
    expect(linkRowRoom(28, 16)).toEqual({ paddingVertical: linkRoom(16), marginVertical: -linkRoom(16) });
    expect(linkRowRoom(44)).toEqual({ paddingVertical: 0, marginVertical: 0 });
  });

  it("finds the Hub's links (if this drops, the scan has stopped finding them)", () => {
    // the shelf head's heading and "See all", the source line, search's Cancel, a block's Show all
    expect(links().length).toBeGreaterThanOrEqual(5);
  });

  it("gives every one a phone slop and a web box on the same line, and that line reaches 44", () => {
    for (const { file, text, open, whole } of links()) {
      const slop = /hitSlop=\{linkHit\(([^)]*)\)\}/.exec(open);
      expect(slop, `${file}: a text link with no linkHit`).not.toBeNull();
      const box = /<LinkHit height=\{([^}]*)\} \/>/.exec(whole);
      expect(box, `${file}: a text link with no web box`).not.toBeNull();
      expect(box?.[1], `${file}: the box and the slop name different lines`).toBe(slop?.[1]);
      const line = heightOf(text, slop?.[1] as string);
      expect(line + 2 * linkRoom(line), `${file}: ${slop?.[1]}`).toBeGreaterThanOrEqual(layout.hit);
      // a line is a body, sub or heading line: one of the scale's, never a guess
      expect(line, `${file}: ${slop?.[1]}`).toBeGreaterThan(0);
      expect(line, `${file}: ${slop?.[1]}`).toBeLessThan(layout.hit);
    }
  });

  it("reads a Hub link's line from the type scale, not from a number written at the link", () => {
    for (const { file, open } of links()) {
      const arg = /hitSlop=\{linkHit\(([^)]*)\)\}/.exec(open)?.[1] ?? "";
      expect(arg, `${file}: ${arg}`).not.toMatch(/^\d+$/);
    }
  });

  it("holds its room by the helper for its own line: a row's padding, or a call site's padding where the box is line-tall", () => {
    // every line the Hub holds a room for: a row (linkRowRoom, any of its links) or a call site (linkBlock's height, its second argument)
    const held = new Set<string>();
    for (const file of files) {
      const text = read(file);
      for (const call of text.matchAll(/linkRowRoom\(([^()]*)\)/g)) for (const one of (call[1] ?? "").split(",")) held.add(one.trim());
      for (const call of text.matchAll(/linkBlock\(\s*[^,()]+,([^()]*)\)/g)) held.add((call[1] ?? "").trim());
      // a box an ancestor pads itself for (the source line's cell)
      for (const call of text.matchAll(/(?<!function )linkRoom\(([^()]*)\)/g)) held.add((call[1] ?? "").trim());
    }
    for (const { file, open } of links()) {
      const arg = /hitSlop=\{linkHit\(([^)]*)\)\}/.exec(open)?.[1]?.trim() ?? "";
      expect([...held], `${file}: no room is held for ${arg}`).toContain(arg);
    }
  });
});
