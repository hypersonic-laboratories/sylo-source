import ts from "typescript";
import { describe, expect, test } from "vitest";
import { filePathOf } from "../../../test-support/file-path";
import { HIT_TARGET } from "../../ui/hit-area";
import { MIN_TARGET, ROW_PLAY } from "./targets";

/** TypeScript's own reader: the app's tests have no Node types. */
const read = (file: string) => {
  const text = ts.sys.readFile(filePathOf(new URL(file, import.meta.url)));
  if (text === undefined) throw new Error(`can't read ${file}`);
  return text;
};

describe("the Calls list's play button", () => {
  test("its press target is at least 44 by 44, whatever the disc drawn inside it", () => {
    expect(MIN_TARGET).toBe(44);
    expect(ROW_PLAY.hit.width).toBeGreaterThanOrEqual(MIN_TARGET);
    expect(ROW_PLAY.hit.height).toBeGreaterThanOrEqual(MIN_TARGET);
    expect(ROW_PLAY.disc.width).toBeLessThanOrEqual(ROW_PLAY.hit.width);
    expect(ROW_PLAY.disc.height).toBeLessThanOrEqual(ROW_PLAY.hit.height);
  });

  test("calls' floor is the app's one, the binding in ui/hit-area, not a second 44", () => {
    expect(MIN_TARGET).toBe(HIT_TARGET);
    const source = read("./targets.ts");
    expect(source).toMatch(/import \{ HIT_TARGET \} from "\.\.\/\.\.\/ui\/hit-area";/);
    expect(source).toMatch(/export const MIN_TARGET = HIT_TARGET;/);
    expect(source).not.toMatch(/MIN_TARGET = \d/);
  });
});

describe("the list uses those targets", () => {
  test("the row's play button is pressed through the 44 pt hit area, and its disc is drawn inside it", () => {
    const source = read("./CallsScreen.tsx");
    // the button's press target takes the hit style (not the disc), and the disc is a child of it; removing either would shrink the target
    expect(source).toMatch(/playHit: ROW_PLAY\.hit,/);
    expect(source).toMatch(/play: ROW_PLAY\.disc,/);
    expect(source).toMatch(/style=\{styles\.playHit\}/);
    expect(source).toMatch(/style=\{\[styles\.play, /);
  });
});

/** The body of a style entry `name: {...}` or `name: ...,` in a StyleSheet source, to its closing brace or end of line. */
function entry(source: string, name: string): string {
  const start = source.search(new RegExp(`^\\s+${name}: `, "m"));
  if (start < 0) throw new Error(`no style ${name}`);
  const from = source.indexOf(":", start) + 1;
  const rest = source.slice(from);
  if (!rest.trimStart().startsWith("{")) return rest.split("\n")[0] ?? "";
  let depth = 0;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "{") depth++;
    if (rest[i] === "}" && --depth === 0) return rest.slice(0, i + 1);
  }
  throw new Error(`unclosed ${name}`);
}

describe("every control on a calls surface is HIT_TARGET to press, each way, as laid out (the web ignores hitSlop)", () => {
  const dock = read("../call/CallDock.tsx");
  const screen = read("../call/CallScreen.tsx");
  const live = read("../chat/cards/phone/LiveCallCard.tsx");

  test("the End and Dismiss button is one size wherever the call's dock draws it, a press box of HIT_TARGET", () => {
    expect(dock).toMatch(/function EndButton\(\) \{/);
    expect(dock).not.toMatch(/<EndButton size=/);
    const end = entry(dock, "end");
    expect(end).toMatch(/width: HIT_TARGET/);
    expect(end).toMatch(/height: HIT_TARGET/);
    // the card's head keeps the room for it
    expect(entry(dock, "buttonRoom")).toMatch(/width: HIT_TARGET/);
    // and it no longer takes a width or a height of its own from a caller
    expect(dock).not.toMatch(/styles\.end, \{ width/);
  });

  test("the box for your words: its send button, its field, the answer link, the jump pill, the way back and the two round buttons", () => {
    const send = entry(screen, "send");
    expect(send).toMatch(/width: HIT_TARGET/);
    expect(send).toMatch(/height: HIT_TARGET/);
    expect(entry(screen, "input")).toMatch(/minHeight: HIT_TARGET/);
    expect(entry(screen, "answerHit")).toMatch(/minHeight: HIT_TARGET/);
    expect(entry(screen, "cueBack")).toMatch(/minHeight: HIT_TARGET/);
    expect(entry(screen, "jump")).toMatch(/minHeight: HIT_TARGET/);
    expect(entry(screen, "circle")).toMatch(/width: HIT_TARGET/);
    expect(entry(screen, "textButton")).toMatch(/minHeight: HIT_TARGET/);
    // "Type an answer" is pressed through the tall box; the pill drawn in it stays 32
    expect(screen).toMatch(/style=\{styles\.answerHit\}/);
    expect(entry(screen, "answerHere")).toMatch(/minHeight: 32/);
  });

  test("the call cards' buttons and links take HIT_TARGET, not a number", () => {
    expect(entry(live, "button")).toMatch(/minHeight: HIT_TARGET/);
    expect(entry(live, "link")).toMatch(/minHeight: HIT_TARGET/);
  });

  test("the question's reply buttons are at least HIT_TARGET tall", () => {
    const reply = Number(/minHeight: (\d+)/.exec(entry(read("../chat/cards/phone/CallAskBlock.tsx"), "reply"))?.[1]);
    expect(reply).toBeGreaterThanOrEqual(HIT_TARGET);
  });
});
