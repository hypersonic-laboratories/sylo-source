/**
 * clamp-diag-2, failing test 2 (client half): a Tasks row's line is cut in one place, the clamp, and never before it. Drop into
 * apps/app/src/features/things/.
 *
 * A row showed "...a real 15–20 minute convers · Done · 10:42 PM" on web at 1200 px. The line reached the row already cut at a letter,
 * TaskRow took its "…" off and put the meta after it, and at that width nothing clamped it, so half a word showed. Any text cut before the clamp is a cut
 * the clamp cannot see: it is drawn whole at any width wide enough, with the half word in the middle of it.
 *
 * The server half (the run's one line arrives cut) is packages/loop's summaryOf: summaryCut.test.ts.
 */
import { describe, expect, test } from "vitest";

import { writtenBy } from "./runs";

// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as {
  readFileSync(path: URL, enc: "utf8"): string;
  readdirSync(path: URL, options: { withFileTypes: true }): { name: string; isDirectory(): boolean }[];
};

/**
 * Cuts that are not display text cut at a width before the clamp, by file (a path from `features/`), each with its reason. Anything else the sweep finds is a
 * text cut where the clamp cannot see it: the fix is to keep the text whole and let the screen clamp it (`ClampedText`, or `numberOfLines` on a `Text`).
 */
const ALLOWED: readonly { readonly at: string; readonly why: string }[] = [
  {
    at: "background/task.ts",
    why: "a step's or label's words cut by the loop at the wire's 80 are shown cut at a word with the loop's own mark closed; a wire value, not a width",
  },
  {
    at: "background/model.ts",
    why: "sentence() takes the trailing full stop or ellipsis off a log line, which nothing is written after",
  },
  {
    at: "things/run-title.ts",
    why: "a title's trailing full stop or ellipsis is taken off, which nothing is written after",
  },
];

/** A dollar sign, so the sweep's examples can hold a template's placeholder in a string. */
const D = "$";
const ELLIPSIS = /…|\u2026/u;
/** A cut at a letter: a slice or substring from 0 to some length. */
const LETTER_CUT = /\.(?:slice|substring)\(\s*0\s*,/u;
/** A strip of a trailing "…" with a regex, which a text is then joined to or written after. */
const STRIP_ELLIPSIS = /\.replace\(\s*\/\[[^\]]*…[^\]]*\][+*]?\$\//u;

/** The 1-based lines of `lines` where text is cut at a letter with a "…" within the next few lines, or a "…" is stripped off the end. Comments are not code. */
function cutLines(lines: readonly string[]): number[] {
  const code = lines.map((line) => (/^\s*(?:\/\/|\*|\/\*)/u.test(line) ? "" : line));
  const found: number[] = [];
  code.forEach((line, i) => {
    const letterCut = LETTER_CUT.test(line) && code.slice(i - 1 < 0 ? 0 : i - 1, i + 4).some((near) => ELLIPSIS.test(near));
    if (letterCut || STRIP_ELLIPSIS.test(line)) found.push(i + 1);
  });
  return found;
}

/** `file:line` for each cut found in the non-test sources under `dirs` (relative to this folder), as a path from `features/`. */
function cutsBeforeTheClamp(dirs: readonly string[]): string[] {
  const out: string[] = [];
  const walk = (dir: URL, shown: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const path = `${shown}/${entry.name}`;
      if (entry.isDirectory()) walk(new URL(`${entry.name}/`, dir), path);
      else if (/\.tsx?$/u.test(entry.name) && !/\.test\.tsx?$/u.test(entry.name)) {
        for (const line of cutLines(fs.readFileSync(new URL(entry.name, dir), "utf8").split("\n"))) out.push(`${path}:${line}`);
      }
    }
  };
  for (const dir of dirs) walk(new URL(`${dir}/`, import.meta.url), dir.replace("../", ""));
  return out;
}

const AT = 1_761_950_000_000;
const said = (text: string) =>
  ({ kind: "sylo", key: "m1", at: AT, runId: "r1", isStreaming: false, text }) as unknown as Parameters<typeof writtenBy>[0][number];

/** A finding as a run writes it: longer than the 600 the client keeps today, and its 600th letter falls inside a word. */
const FINDING = [
  "I put together a plan for a real 15–20 minute conversation with your landlord about the lease renewal, the rent increase and the repairs that are still open in the kitchen and the bathroom.",
  "It starts with the two repairs, because those are the ones the lease says he has to make, and the dates you reported them are in your email.",
  "Then the rent: the three listings nearby that I found are all lower per square foot, and I put them side by side so you can show him on your phone.",
  "Lastly, what to ask for if he will not move on the number: a longer lease at the same rent, or the repairs done before the renewal starts.",
  "Everything is on the page, with what to say in your own words.",
].join(" ");

const WORD = /[\p{L}\p{N}]/u;

/** Whether `line` holds a cut made at a letter: a "…" (kept, or taken off and followed by more words) right after a letter, inside a word of `whole`. */
function cutInside(line: string, whole: string): boolean {
  const end = line.endsWith("…") ? line.length - 1 : line.length;
  const head = line.slice(0, end);
  return whole.startsWith(head) && head.length < whole.length && WORD.test(head.slice(-1)) && WORD.test(whole.charAt(head.length));
}

describe("a row's line is never cut before the clamp (fails on main)", () => {
  test("what a run wrote reaches the row whole: the clamp is the one cut (runs.ts writtenBy cuts at 600, at a letter)", () => {
    expect(FINDING.length).toBeGreaterThan(600);
    expect(WORD.test(FINDING.charAt(599)) && WORD.test(FINDING.charAt(600))).toBe(true);
    const written = writtenBy([said(FINDING)]).get("r1")?.[0]?.text ?? "";
    expect(cutInside(written, FINDING)).toBe(false);
    expect(written).toBe(FINDING);
  });

  test('no display text in features/things or features/background is cut with a "…" before the clamp (a sweep, not one file)', () => {
    const hits = cutsBeforeTheClamp(["../things", "../background"]).filter((hit) => !ALLOWED.some((ok) => hit.startsWith(ok.at)));
    expect(hits).toEqual([]);
  });

  test('the sweep sees a letter cut, a strip of a "…" and its own allow-list, so it can fail', () => {
    expect(cutLines([`const a = \`${D}{text.slice(0, 160)}…\`;`])).toEqual([1]);
    expect(cutLines(["const a = text.length > 9 ? text.slice(0, 8)", '  .trimEnd() + "…" : text;'])).toEqual([1]);
    expect(cutLines([`const a = \`${D}{line.replace(/[.…]+$/, "")} · ${D}{meta}\`;`])).toEqual([1]);
    expect(cutLines(["// a comment about text.slice(0, 160) and …", "const ok = text.slice(0, 8);"])).toEqual([]);
    expect(ALLOWED.every((ok) => ok.why.length > 20)).toBe(true);
  });
});
