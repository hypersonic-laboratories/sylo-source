import { describe, expect, it } from "vitest";

import { argbOf, indexAtPoint, offersSelect, pointNow, selectingState, wordRangeAt } from "./select-start";

describe("where Select starts", () => {
  const text = "Passed that to the browser, maker@example.com and it’s 10:30 now";
  const word = (i: number) => {
    const r = wordRangeAt(text, i);
    return text.slice(r.start, r.end);
  };

  it("takes the word under the finger", () => {
    expect(word(text.indexOf("browser") + 2)).toBe("browser");
    expect(word(0)).toBe("Passed");
  });

  it("keeps an address, a contraction and a time whole, as Android's own selection does", () => {
    expect(word(text.indexOf("example") + 3)).toBe("maker@example.com");
    expect(word(text.indexOf("it’s") + 3)).toBe("it’s");
    expect(word(text.indexOf("10:30") + 1)).toBe("10:30");
  });

  it("takes the nearer word when the finger is between two", () => {
    expect(word(text.indexOf(", maker") + 1)).toBe("browser");
    expect(word(text.length + 5)).toBe("now");
  });

  it("takes everything when there is no word to take", () => {
    expect(wordRangeAt("…", 0)).toEqual({ start: 0, end: 1 });
    expect(wordRangeAt("", 0)).toEqual({ start: 0, end: 0 });
  });
});

describe("the character under a point", () => {
  const lines = [
    { text: "Passed that to the ", x: 0, y: 0, width: 190, height: 22 },
    { text: "browser working on", x: 0, y: 22, width: 180, height: 22 },
  ];

  it("finds the line, then how far along it", () => {
    expect(indexAtPoint(lines, 0, 5)).toBe(0);
    expect(indexAtPoint(lines, 95, 5)).toBe(10);
    expect(indexAtPoint(lines, 90, 30)).toBe(19 + 9);
  });

  it("stays in the text past its edges", () => {
    expect(indexAtPoint(lines, 400, 5)).toBe(18);
    expect(indexAtPoint(lines, -20, 100)).toBe(19);
    expect(indexAtPoint(lines, 400, 100)).toBe(19 + 17);
    expect(indexAtPoint([], 10, 10)).toBe(0);
  });
});

describe("who Select is offered on", () => {
  it("offers it on your own words as well as your Sylo's", () => {
    expect(offersSelect("you", "Fondo uses my Google account")).toBe(true);
    expect(offersSelect("sylo", "Passed that to the browser")).toBe(true);
  });
  it("leaves it off a message with no words", () => {
    expect(offersSelect("you", "")).toBe(false);
    expect(offersSelect("you", "  \n")).toBe(false);
  });
});

describe("Select's starting point", () => {
  it("keeps where the hold was with the message it selects, and drops both when Select ends", () => {
    expect(selectingState("m1", { x: 120, y: 340 })).toEqual({ selecting: "m1", selectAt: { x: 120, y: 340 }, selectFrom: null });
    expect(selectingState(null, { x: 1, y: 2 })).toEqual({ selecting: null, selectAt: null, selectFrom: null });
  });
  it("keeps where the held bubble stood, and the point follows the bubble when the list moves it", () => {
    const state = selectingState("m1", { x: 120, y: 340 }, { x: 40, y: 300 });
    expect(state.selectFrom).toEqual({ x: 40, y: 300 });
    expect(pointNow({ x: 120, y: 340 }, { x: 40, y: 300 }, { x: 40, y: 300 })).toEqual({ x: 120, y: 340 });
    expect(pointNow({ x: 120, y: 340 }, { x: 40, y: 300 }, { x: 40, y: 80 })).toEqual({ x: 120, y: 120 });
    expect(pointNow({ x: 120, y: 340 }, null, { x: 5, y: 5 })).toEqual({ x: 120, y: 340 });
  });
  it("has no point when Select is chosen without one (a screen reader's action)", () => {
    expect(selectingState("m2")).toEqual({ selecting: "m2", selectAt: null, selectFrom: null });
  });
});

describe("the colour the native handles take", () => {
  it("is the highlight colour as an ARGB integer, opaque for a hex colour", () => {
    expect(argbOf("#2A70B8")).toBe(0xff2a70b8 | 0);
    expect(argbOf("#fff")).toBe(0xffffffff | 0);
  });

  it("keeps an rgba() colour's alpha", () => {
    expect(argbOf("rgba(42,112,184,0.3)")).toBe((77 << 24) | (42 << 16) | (112 << 8) | 184 | 0);
    expect(argbOf("rgb(0, 0, 0)")).toBe(0xff000000 | 0);
  });
});
