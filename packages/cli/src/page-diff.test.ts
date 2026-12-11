// What a browser task is told of a page after an action, where the mode tells changes: the lines added, removed and changed with their refs, what places them,
// the count of the rest, and the whole page wherever a comparison could mislead.
import { CONTENT_LINE, readObservation } from "@sylo/protocol/box/observation";
import { describe, expect, test } from "vitest";
import {
  CHANGES_LINE,
  editScript,
  MAX_EDITS,
  MAX_TABS,
  MAX_TOLD,
  MIN_LINES,
  type PageChanges,
  type PageReading,
  PageReadings,
  pageChanges,
  pageFormOf,
  readingOf,
  toldText,
  unchangedLine,
} from "./page-diff.ts";

const URL = "https://shop.example.com/cart";

function page(lines: readonly string[], options: { url?: string; tab?: string; action?: string; more?: number } = {}): string {
  const head = [
    ...(options.action === undefined ? [] : [options.action]),
    'Page: "Cart"',
    `URL: ${options.url ?? URL}`,
    "Tabs:",
    `  ${options.tab ?? "t1"} (this one)`,
    CONTENT_LINE,
  ];
  return [...head, ...lines, ...(options.more === undefined ? [] : [`[more not shown: ${options.more} more lines]`])].join("\n");
}

function reading(text: string, id = "run:1:1"): PageReading {
  const read = readObservation(text);
  if (!read.ok) {
    throw new Error("not an observation");
  }
  const found = readingOf(text, read.observation, id);
  if (found === undefined) {
    throw new Error("no reading");
  }
  return found;
}

/** A page of `count` lines: a text and a button in turn, the button's ref its line's number. */
function rows(count: number, from = 1): string[] {
  return Array.from({ length: count }, (_, at) => (at % 2 === 0 ? `  text "Row ${from + at}"` : `  e${from + at} button "Remove ${from + at}"`));
}

const changesOf = (before: readonly string[], after: readonly string[]): PageChanges | undefined => pageChanges(reading(page(before)), reading(page(after)));
const marked = (changes: PageChanges | undefined): string[] => (changes?.lines ?? []).filter((line) => !line.startsWith("= "));

describe("the changes of a page", () => {
  test("tell lines added, removed and changed with their refs, each run placed by the nearest line with a ref above it", () => {
    const before = rows(40);
    const after = before.flatMap((line) => {
      if (line === '  text "Row 11"') {
        return [];
      }
      if (line === '  e20 button "Remove 20"') {
        return [line, '  e900 button "Undo"'];
      }
      return [line === '  e32 button "Remove 32"' ? '  e32 button "Remove 32" [disabled]' : line];
    });
    const changes = changesOf(before, after);
    expect(changes?.lines).toEqual([
      '=   e10 button "Remove 10"',
      '-   text "Row 11"',
      '=   e20 button "Remove 20"',
      '+   e900 button "Undo"',
      '=   e30 button "Remove 30"',
      '~   e32 button "Remove 32" [disabled]',
    ]);
    // The count is of the unchanged lines not written: 38 unchanged, 3 of them written to place the changes.
    expect(changes?.unchanged).toBe(35);
  });

  test("place a change among lines that repeat by the element above it, and a nested one by its parents too", () => {
    const items = Array.from({ length: 8 }, (_, at) => ['  text "In stock"', '  text "Qty 1"', `  e${at + 1} button "Remove item ${at + 1}"`]).flat();
    const qty = [...items];
    qty[16] = '  text "Qty 2"';
    expect(changesOf(items, qty)?.lines).toEqual(['=   e5 button "Remove item 5"', '-   text "Qty 1"', '+   text "Qty 2"']);
    const nested = [
      '  e1 dialog "Basket"',
      '    text "Apples"',
      '    e2 button "Remove apples"',
      '  e3 region "Recommended"',
      '    e4 heading 2 "For you"',
      '    text "Apples"',
      '    text "Pears"',
      ...rows(20, 10),
    ].map((line) => line.replace(" dialog ", " button ").replace(" region ", " button ").replace(" heading 2 ", " link "));
    const now = [...nested];
    now[6] = '    text "Pears, ripe"';
    expect(changesOf(nested, now)?.lines).toEqual(['=   e3 button "Recommended"', '=     e4 link "For you"', '-     text "Pears"', '+     text "Pears, ripe"']);
  });

  test("tell an element that moved once, where it is now, and one that moved and changed as both", () => {
    const before = rows(30);
    const moved = [...before];
    const [line] = moved.splice(3, 1);
    moved.splice(25, 0, line ?? "");
    expect(marked(changesOf(before, moved))).toEqual(['>   e4 button "Remove 4"']);
    const both = moved.map((each) => (each === line ? '  e4 button "Remove 4" [focused]' : each));
    expect(marked(changesOf(before, both))).toEqual(['~>   e4 button "Remove 4" [focused]']);
  });

  test("tell the lines under an element that moved as moved with it, not as gone", () => {
    const block = ['  e50 button "Card"', '    text "Visa"', '    text "Expires 08/29"'];
    const before = [...block, ...rows(30)];
    const after = [...rows(30), ...block];
    expect(marked(changesOf(before, after))).toEqual(['>   e50 button "Card"', '>     text "Visa"', '>     text "Expires 08/29"']);
  });

  test("leave out lines gone at the end of a page the box cut, which it only stopped earlier on", () => {
    const before = rows(40);
    const after = [...before.slice(0, 35)];
    after[5] = '  e6 button "Remove 6" [focused]';
    const changes = pageChanges(reading(page(before, { more: 3 })), reading(page(after, { more: 8 })));
    expect(marked(changes)).toEqual(['~   e6 button "Remove 6" [focused]']);
  });

  test("stand in the result's node lines only where its form says they are, keeping the header and the cut lines", () => {
    const before = rows(30);
    const after = [...before, '  e31 button "Pay"'];
    const text = page(after, { action: "Clicked e2.", more: 12 });
    const base = reading(page(before, { more: 12 }), "run:1:1");
    const now = reading(text, "run:1:2");
    const form = pageFormOf(now, base, pageChanges(base, now));
    expect(form).toMatchObject({ id: "run:1:2", tab: "t1", base: "run:1:1", lines: 31 });
    expect(toldText(text, form)?.split("\n")).toEqual([
      "Clicked e2.",
      'Page: "Cart"',
      `URL: ${URL}`,
      "Tabs:",
      "  t1 (this one)",
      CHANGES_LINE,
      '=   e30 button "Remove 30"',
      '+   e31 button "Pay"',
      unchangedLine(29),
      "[more not shown: 12 more lines]",
    ]);
    // Text that is not where the form says (cut, or changed on the way) is read whole.
    expect(toldText(text.replace('"Pay"', '"Pay now"'), form)).toBeUndefined();
    expect(toldText(text, pageFormOf(now))).toBeUndefined();
  });
});

describe("the whole page instead", () => {
  test("when the address changed, the tab is another, or the page is short", () => {
    const base = reading(page(rows(30)));
    expect(pageChanges(base, reading(page(rows(30), { url: "https://shop.example.com/checkout" })))).toBeUndefined();
    expect(pageChanges(base, reading(page(rows(30), { tab: "t2" })))).toBeUndefined();
    const short = reading(page(rows(MIN_LINES - 1)));
    expect(pageChanges(short, short)).toBeUndefined();
  });

  test("when more than half the page changed, counted in characters", () => {
    const before = rows(40);
    expect(
      changesOf(
        before,
        before.map((line, at) => (at < 22 && line.includes("text") ? line.replace("Row", "Item") : line)),
      ),
    ).toBeUndefined();
    expect(
      changesOf(
        before,
        before.map((line, at) => (at < 6 && line.includes("text") ? line.replace("Row", "Item") : line)),
      ),
    ).toBeDefined();
  });

  test("when a ref names an element of another role: the box numbered its refs again, so no ref of the last look means the same", () => {
    const before = rows(30);
    expect(
      changesOf(
        before,
        before.map((line) => line.replace(/ e([0-9]+) button /u, " e$1 link ")),
      ),
    ).toBeUndefined();
  });

  test("when no ref of the last look is on the page, or neither page has one: nothing shows it is the same document", () => {
    const before = rows(30);
    expect(
      changesOf(
        before,
        before.map((line) => line.replace(/ e([0-9]+) /u, (_, n: string) => ` e${Number(n) + 500} `)),
      ),
    ).toBeUndefined();
    const plain = Array.from({ length: 30 }, (_, at) => `  text "Line ${at}"`);
    expect(changesOf(plain, plain)).toBeUndefined();
  });

  test("when a sign-in field or a filled field came or went, so the box's mask of the page may differ", () => {
    const before = rows(30);
    expect(changesOf(before, [...before, '  e41 password "Password"'])).toBeUndefined();
    expect(changesOf([...before, '  e31 textbox "Card number"'], [...before, '  e31 textbox "Card number" [filled]'])).toBeUndefined();
  });

  test("after as many results told as changes in a row as there may be", () => {
    const base = reading(page(rows(30)));
    expect(pageChanges({ ...base, told: MAX_TOLD - 1 }, base)).toBeDefined();
    expect(pageChanges({ ...base, told: MAX_TOLD }, base)).toBeUndefined();
  });
});

describe("a value the box masked", () => {
  test("never shows in the changes: each line is one the box wrote, a gone line one of the last look and every other one of the page now", () => {
    const before = [...rows(30), '  e40 textbox "Code" = "[masked]"', '  text "Your code is ••••••"'];
    const after = [...rows(30), '  e40 textbox "Code" = "[masked]" [focused]', '  text "Sent: ••••••"'];
    const changes = changesOf(before, after);
    expect(changes).toBeDefined();
    for (const line of changes?.lines ?? []) {
      expect(line.startsWith("- ") ? before : after).toContain(line.slice(line.indexOf(" ") + 1));
    }
  });
});

describe("a big page", () => {
  test("is compared in about linear time, and a change past the edit bound gives the whole page", () => {
    const before = rows(5000);
    const after = [...before];
    for (let at = 100; at < 5000; at += 500) {
      after[at] = `  text "Changed ${at}"`;
    }
    const started = performance.now();
    expect(editScript(before, after)?.filter((op) => op.kind !== "same")).toHaveLength(20);
    expect(performance.now() - started).toBeLessThan(2000);
    const bounded = performance.now();
    expect(
      editScript(
        before,
        before.map((line, at) => (at % 3 === 0 ? `${line} [focused]` : line)),
      ),
    ).toBeUndefined();
    expect(performance.now() - bounded).toBeLessThan(5000);
    expect(MAX_EDITS).toBeLessThan(1000);
  });
});

describe("the readings kept", () => {
  const base = reading(page(rows(30)));

  test("are compared against as they were when the command began, its own read of the page aside, and kept once shown", () => {
    const readings = new PageReadings();
    readings.shown(base, undefined);
    readings.begin("run:1:2");
    readings.reading("run:1:2:observe", () => readings.noted("t1"));
    expect(readings.before("run:1:2:step1", "t1")).toBe(base);
    expect(readings.idOf("run:1:2:step1")).toBe("run:1:2");
    expect(readings.idOf("run:1:20")).toBeUndefined();
    readings.end("run:1:2");
    expect(readings.before("run:1:2", "t1")).toBeUndefined();
  });

  test("give each command its own starting point by its key, and keep no page of a tab two commands under way both read", () => {
    const readings = new PageReadings();
    readings.shown(base, undefined);
    readings.begin("run:1:2");
    readings.begin("run:1:3");
    expect(readings.idOf("run:1:2")).toBe("run:1:2");
    expect(readings.idOf("run:1:3")).toBe("run:1:3");
    readings.reading("run:1:3", () => readings.noted("t1"));
    expect(readings.before("run:1:2", "t1")).toBeUndefined();
    readings.reading("run:1:2", () => readings.noted("t1"));
    readings.shown(base, "run:1:3");
    readings.shown(base, "run:1:2");
    readings.end("run:1:2");
    readings.end("run:1:3");
    readings.begin("run:1:4");
    expect(readings.before("run:1:4", "t1")).toBeUndefined();
  });

  test("drop a tab's reading once a page of it is read some other way, from every command under way", () => {
    const readings = new PageReadings();
    readings.shown(base, undefined);
    readings.begin("run:1:2");
    readings.noted("t1");
    expect(readings.before("run:1:2", "t1")).toBeUndefined();
  });

  test("are let go by a sign-in, a fill or a payment, for the commands under way too", () => {
    const readings = new PageReadings();
    readings.shown(base, undefined);
    readings.begin("run:1:2");
    readings.clear();
    expect(readings.before("run:1:2", "t1")).toBeUndefined();
    readings.begin("run:1:3");
    expect(readings.before("run:1:3", "t1")).toBeUndefined();
  });

  test("keep nothing a command read when a sign-in, a fill or a payment let every reading go while it ran, however many times", () => {
    const readings = new PageReadings();
    readings.shown(base, undefined);
    readings.begin("run:1:2");
    expect(readings.clearedSince("run:1:2")).toBe(false);
    readings.clear();
    readings.clear();
    expect(readings.clearedSince("run:1:2:step1")).toBe(true);
    readings.shown({ ...base, id: "run:1:2" }, "run:1:2");
    readings.end("run:1:2");
    readings.begin("run:1:3");
    expect(readings.before("run:1:3", "t1")).toBeUndefined();
  });

  test("never keep a result that comes before one already shown of the tab in call order, nor one whose order can't be told", () => {
    const readings = new PageReadings();
    readings.shown({ ...base, id: "run:2:1" }, undefined);
    readings.shown({ ...base, id: "run:2:0" }, undefined);
    readings.begin("run:3:0");
    expect(readings.before("run:3:0", "t1")).toBeUndefined();
    readings.end("run:3:0");
    readings.shown({ ...base, id: "run:3:0" }, undefined);
    readings.begin("run:3:1");
    expect(readings.before("run:3:1", "t1")?.id).toBe("run:3:0");
    readings.end("run:3:1");
    readings.shown({ ...base, id: "unordered" }, undefined);
    readings.begin("run:4:0");
    expect(readings.before("run:4:0", "t1")).toBeUndefined();
  });

  test("keep one per tab, the last few", () => {
    const readings = new PageReadings();
    for (const tab of ["t1", "t2", "t3", "t4", "t5"]) {
      readings.shown({ ...base, tab }, undefined);
    }
    readings.noted("t5");
    readings.begin("k");
    expect(["t1", "t2", "t3", "t4", "t5"].map((tab) => readings.before("k", tab) !== undefined)).toEqual([false, true, true, true, false]);
    expect(MAX_TABS).toBe(4);
  });
});

describe("a page of the box's minor 44 (browser-box change eyes-and-hands)", () => {
  test("compares its lines without the mark of a ref new to a look, and tells the changes in the text's own place", () => {
    const before = rows(30);
    const after = [...rows(30), '  *e99 button "Undo"'];
    const changes = pageChanges(reading(page(before)), reading(page(after)));
    expect(marked(changes)).toEqual(['+   e99 button "Undo"']);
    // The same page with a mark on a line read before: nothing changed.
    const remarked = rows(30).map((line) => line.replace("  e2 ", "  *e2 "));
    expect(marked(pageChanges(reading(page(before)), reading(page(remarked))))).toEqual([]);
    const text = page(after, { action: "Clicked e3. Outcome: page changed." });
    const form = pageFormOf(reading(text, "run:1:2"), reading(page(before)), changes);
    expect(toldText(text, form)?.split("\n").slice(0, 5)).toEqual(text.split("\n").slice(0, 5));
    expect(toldText(text, form)).toContain(CHANGES_LINE);
  });

  test("reads the lines around a gap as the page's, and puts the changes where the gap's block stood", () => {
    const gapped = (lines: readonly string[]): string => page([...lines.slice(0, 20), "[more not shown here: 500 more lines]", ...lines.slice(20)]);
    const before = reading(gapped(rows(30)));
    expect(before.lines).toHaveLength(30);
    expect(before.cut).toBe(true);
    const text = gapped([...rows(29), '  e30 button "Remove all"']);
    const after = reading(text, "run:1:2");
    const changes = pageChanges(before, after);
    const told = toldText(text, pageFormOf(after, before, changes));
    expect(told === undefined || !told.includes("[more not shown here")).toBe(true);
  });
});
