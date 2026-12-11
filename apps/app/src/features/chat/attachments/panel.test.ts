import { describe, expect, it } from "vitest";

import { choiceFit, PANEL_EDGE, PANEL_MAX, PANEL_MIN, panelFrame, WORD_EMS, WORD_SIZE } from "./panel";

const at = (x: number, column?: { x: number; width: number }) => ({ x, y: 600, width: 34, height: 34, column });

describe("the wide panel's frame", () => {
  it("is as wide as the composer it opens from, left edge on the composer's", () => {
    expect(panelFrame(840, at(150, { x: 140, width: 560 }))).toEqual({ left: 140, width: 560 });
    expect(panelFrame(620, at(26, { x: 26, width: 568 }))).toEqual({ left: 26, width: 568 });
    expect(panelFrame(700, at(60, { x: 52, width: 480 }))).toEqual({ left: 52, width: 480 });
  });

  it("grows with a wider window up to its widest, then stays put", () => {
    expect(panelFrame(1400, at(400, { x: 380, width: 640 })).width).toBe(640);
    expect(panelFrame(1400, at(400, { x: 380, width: 768 })).width).toBe(PANEL_MAX);
  });

  it("keeps its narrowest for a composer narrower than that, and stays inside the window", () => {
    expect(panelFrame(800, at(300, { x: 296, width: 300 })).width).toBe(PANEL_MIN);
    for (const w of [320, 360, 412, 600, 840, 1280]) {
      for (const column of [undefined, { x: 4, width: 700 }, { x: w - 100, width: 640 }]) {
        const { left, width } = panelFrame(w, at(column?.x ?? w - 40, column));
        expect(left, `${w}`).toBeGreaterThanOrEqual(PANEL_EDGE);
        expect(left + width, `${w}`).toBeLessThanOrEqual(w - PANEL_EDGE);
      }
    }
  });

  it("is its narrowest at the plus with no composer measured, and centred with nothing measured", () => {
    expect(panelFrame(900, at(200))).toEqual({ left: 200, width: PANEL_MIN });
    expect(panelFrame(900, undefined)).toEqual({ left: (900 - PANEL_MIN) / 2, width: PANEL_MIN });
  });

  it("follows the window when it changes: the same composer in a window that grows or shrinks", () => {
    const wide = panelFrame(900, at(150, { x: 130, width: 640 }));
    const narrow = panelFrame(620, at(26, { x: 26, width: 568 }));
    expect(wide.width).toBe(PANEL_MAX);
    expect(narrow).toEqual({ left: 26, width: 568 });
    expect(wide.width).toBeGreaterThan(narrow.width);
  });
});

describe("how the three choices lie", () => {
  it("sit beside their icons where the room is, and give way to stacked, then a list, as it narrows", () => {
    expect(choiceFit(560, 3, 1)).toBe("inline");
    expect(choiceFit(340, 3, 1)).toBe("inline");
    expect(choiceFit(320, 3, 1)).toBe("stacked");
    expect(choiceFit(340, 3, 1.3)).toBe("stacked");
    expect(choiceFit(320, 3, 1.3)).toBe("stacked");
    expect(choiceFit(412, 3, 2)).toBe("stacked");
    expect(choiceFit(320, 3, 2)).toBe("list");
  });

  it("show every word whole from 320 up at the usual text sizes: never inline where the word would be cut", () => {
    for (const panel of [288, 320, 340, 412, 520]) {
      for (const scale of [1, 1.15, 1.3]) {
        const fit = choiceFit(panel, 3, scale);
        const each = (panel - 32 - 16) / 3 - 16;
        const word = WORD_SIZE * scale * WORD_EMS;
        if (fit === "inline") expect(each, `${panel}@${scale}`).toBeGreaterThanOrEqual(20 + 8 + word);
        if (fit === "stacked") expect(each, `${panel}@${scale}`).toBeGreaterThanOrEqual(word);
      }
    }
  });

  it("falls to a list for the largest text, so no word is ever cut", () => {
    for (const panel of [320, 360, 412, 560]) expect(choiceFit(panel, 3, 3)).not.toBe("inline");
    expect(choiceFit(320, 3, 3)).toBe("list");
    expect(choiceFit(412, 3, 3)).toBe("list");
  });

  it("gives two choices (no camera) more room each", () => {
    expect(choiceFit(340, 2, 1)).toBe("inline");
  });

  it("never reads a text scale under 1 as room it does not have", () => {
    expect(choiceFit(340, 3, 0.8)).toBe(choiceFit(340, 3, 1));
  });
});
