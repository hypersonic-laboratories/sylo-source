/**
 * A long sidebar list (hundreds of side chats or Remote sessions) draws only the rows near the view. Measured before: the archive icon took 3 to 4 s with
 * 400 side chats because every row of both lists was mounted. windowRange is the arithmetic; the render below is the proof that a list of 400 draws a few
 * dozen rows and still takes the height of all 400.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", async () => await import("react-native-web"));

import { filePathOf } from "../../../test-support/file-path";
import { ROW_H, setScrollWindow, WINDOW_FROM, WindowedRows, windowRange } from "./scroll-window";

describe("windowRange", () => {
  const base = { y: 0, h: 600, top: 100, rowH: 44, count: 400 };

  it("draws a view's worth beyond the view each way, in steps of whole chunks", () => {
    const { start, end } = windowRange(base);
    expect(start).toBe(0);
    expect(end % 8).toBe(0);
    // what is on screen (rows 0 to 11) and a view more
    expect(end).toBeGreaterThanOrEqual(Math.ceil((600 - 100 + 800) / 44));
    expect(end).toBeLessThan(60);
  });

  it("follows the scroll offset and never leaves the list", () => {
    const mid = windowRange({ ...base, y: 8000 });
    expect(mid.start).toBeGreaterThan(100);
    expect(mid.end - mid.start).toBeLessThan(80);
    expect(mid.start * 44).toBeLessThanOrEqual(8000 - 100);
    expect(mid.end * 44).toBeGreaterThanOrEqual(8000 + 600 - 100);
    const past = windowRange({ ...base, y: 1e6 });
    expect(past).toEqual({ start: 400, end: 400 });
    expect(windowRange({ ...base, count: 0 })).toEqual({ start: 0, end: 0 });
  });

  it("holds still while the offset moves inside one chunk", () => {
    const a = windowRange({ ...base, y: 4000 });
    const b = windowRange({ ...base, y: 4040 });
    expect(b).toEqual(a);
  });
});

describe("WindowedRows", () => {
  it("draws a few dozen of 400 rows, and the spacers keep the height of all of them", () => {
    setScrollWindow(0, 600);
    let drawn = 0;
    const html = renderToStaticMarkup(
      createElement(WindowedRows, {
        count: 400,
        keyOf: (i) => `row-${i}`,
        draw: (i) => {
          drawn++;
          return createElement("span", null, `chat ${i}`);
        },
      }),
    );
    expect(drawn).toBeGreaterThan(10);
    expect(drawn).toBeLessThan(80);
    expect(html).toContain("chat 0<");
    expect(html).not.toContain("chat 399<");
    const heights = [...html.matchAll(/height:(\d+)px/g)].map((m) => Number(m[1]));
    // the bottom spacer, and the rows' own minimum, add up to the 400 rows
    expect(Math.max(...heights)).toBe((400 - drawn) * ROW_H);
    expect(WINDOW_FROM).toBeLessThan(400);
  });

  it("keeps each drawn row's own height in the spacers, so a taller row leaving the range moves nothing in view", () => {
    const text = ts.sys.readFile(filePathOf(new URL("./scroll-window.tsx", import.meta.url))) ?? "";
    expect(text).toMatch(/heights\.current\.set\(i, h\)/);
    expect(text).toMatch(/height: spaceFor\(0, start\)/);
    expect(text).toMatch(/height: spaceFor\(end, count\)/);
  });
});
