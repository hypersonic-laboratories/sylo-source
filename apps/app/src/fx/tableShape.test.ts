import { describe, expect, test } from "vitest";
import { parseBlocks } from "./markdown";
import { reachAfterScroll, sameCells, snapTarget, tableFits, tableFollow, tableShape } from "./tableShape";

function shapeOf(md: string) {
  const t = parseBlocks(md).find((b) => b.kind === "table");
  if (!t || t.kind !== "table") throw new Error("no table");
  return tableShape(t.head, t.rows);
}

const W = 350; // a phone's bubble at 390
const WIDE =
  "| Processor | Resolution | Stabilization | Photography | Connectivity |\n|--|--|--|--|--|\n| Snapdragon | Ultrawide | Sensor-shift | Computational | Wi-Fi |";

describe("tableShape", () => {
  test("a 2-column spec table fits and the long column takes the room", () => {
    const s = shapeOf('| | iPhone 17 |\n|--|--|\n| Rear | Dual "Fusion" cameras with a long note |\n| Main | 48MP, 26mm |');
    expect(tableFits(s, W)).toBe(true);
    expect(s.weight[1]).toBeGreaterThan(s.weight[0]);
  });
  test("3 short columns fit", () => {
    expect(tableFits(shapeOf("| Spec | iPhone 17 | Pixel 10 |\n|--|--|--|\n| Main | 48MP | 48MP |"), W)).toBe(true);
  });
  test("5 columns of short values still fit at a phone width", () => {
    expect(tableFits(shapeOf("| A | B | C | D | E |\n|--|--|--|--|--|\n| 1 | 2 | 3 | 4 | 5 |"), W)).toBe(true);
  });
  test("5 columns of spec values like 10.8MP fit without breaking a word", () => {
    expect(
      tableFits(
        shapeOf(
          "| Model | Main | Ultra | Tele | Front |\n|--|--|--|--|--|\n| iPhone 17 | 48MP | 48MP | none | 18MP |\n| Pixel 10 | 48MP | 13MP | 10.8MP | 10.5MP |",
        ),
        W - 2,
      ),
    ).toBe(true);
  });
  test("5 columns of long words cannot fit and scroll at natural widths", () => {
    const s = shapeOf(WIDE);
    expect(tableFits(s, W)).toBe(false);
    expect(s.natural.every((n) => n >= 76)).toBe(true);
  });
  test("the same table fits at a desktop width", () => {
    expect(tableFits(shapeOf(WIDE), 720)).toBe(true);
  });
  test("a ragged row does not throw", () => {
    expect(() => shapeOf("| A | B |\n|--|--|\n| 1 |")).not.toThrow();
  });
});

describe("reachAfterScroll", () => {
  // React may run a state updater after the scroll event was released and its nativeEvent nulled: this crashed the chat on a swipe over a wide table
  test("reads the offset when the event arrives, so a released event cannot break the update", () => {
    const e: { nativeEvent: { contentOffset: { x: number } } | null } = { nativeEvent: { contentOffset: { x: 120 } } };
    const update = reachAfterScroll(e as never);
    e.nativeEvent = null;
    expect(update({ x: 0, content: 900 })).toEqual({ x: 120, content: 900 });
  });

  test("keeps the same state object when the offset has not moved", () => {
    const was = { x: 40, content: 900 };
    expect(reachAfterScroll({ nativeEvent: { contentOffset: { x: 40 } } })(was)).toBe(was);
  });
});

describe("tableFollow", () => {
  test("the columns follow the finger from where it went down, and stop at either end", () => {
    expect(tableFollow(0, 300, -120)).toBe(120); // finger left 120: columns go 120 right
    expect(tableFollow(120, 300, 80)).toBe(40); // finger back right 80
    expect(tableFollow(0, 300, 50)).toBe(0); // a rightward swipe at the left edge goes nowhere
    expect(tableFollow(250, 300, -200)).toBe(300);
  });
});

describe("sameCells", () => {
  const table = (md: string) => {
    const block = parseBlocks(md).find((b) => b.kind === "table");
    if (block?.kind !== "table") throw new Error("no table");
    return block;
  };
  test("a table parsed again as it streams keeps its whole rows equal, and only the row being written differs", () => {
    const was = table("| a | b |\n| --- | --- |\n| one | **two** |\n| thr");
    const now = table("| a | b |\n| --- | --- |\n| one | **two** |\n| three | fo");
    expect(was.rows[0]).not.toBe(now.rows[0]);
    expect(sameCells(was.rows[0] ?? [], now.rows[0] ?? [], 0, 2)).toBe(true);
    expect(sameCells(was.rows[1] ?? [], now.rows[1] ?? [], 0, 2)).toBe(false);
  });
  test("a mark counts, and only the columns asked about", () => {
    const plain = table("| a | b |\n| --- | --- |\n| x | y |").rows[0] ?? [];
    const bold = table("| a | b |\n| --- | --- |\n| x | **y** |").rows[0] ?? [];
    expect(sameCells(plain, bold, 0, 2)).toBe(false);
    expect(sameCells(plain, bold, 0, 1)).toBe(true);
  });
});

describe("snapTarget (a strip of cards settles on a card)", () => {
  test("takes the nearest card at rest, and a flick moves one card from where it started, never two", () => {
    expect(snapTarget(0, 150, 0, 300, 900)).toBe(300);
    expect(snapTarget(0, 120, 0, 300, 900)).toBe(0);
    expect(snapTarget(0, 40, 900, 300, 900)).toBe(300);
    expect(snapTarget(0, 700, 3000, 300, 900)).toBe(300);
    expect(snapTarget(600, 560, -900, 300, 900)).toBe(300);
    expect(snapTarget(300, 280, 0, 300, 900)).toBe(300);
  });
  test("never lands past either end", () => {
    expect(snapTarget(600, 650, 900, 300, 700)).toBe(700);
    expect(snapTarget(0, -20, -900, 300, 700)).toBe(0);
  });
});
