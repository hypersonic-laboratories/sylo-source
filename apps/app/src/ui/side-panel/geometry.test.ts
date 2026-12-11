import { describe, expect, it } from "vitest";

import { clampPanelWidth, detailPlace, panelFits, panelMax, panelWidth, parseChosenWidth, SIDE_PANEL, widthForDrag, widthForKey } from "./geometry";

// the page is the window less the 65 px sidebar
const page = (windowW: number) => windowW - 65;

describe("whether the panel docks", () => {
  it("needs the wide window and a page that keeps its column beside the narrowest panel", () => {
    expect(panelFits(899, page(899))).toBe(false);
    expect(panelFits(900, page(900))).toBe(true);
    expect(panelFits(1280, page(1280))).toBe(true);
    // a wide window whose page is cut short (the desktop window's open sidebar) still needs 360 + 420
    expect(panelFits(1000, 700)).toBe(false);
    expect(panelFits(1000, 780)).toBe(true);
  });
});

describe("the width", () => {
  it("opens at 480", () => {
    expect(panelWidth(1280, null, page(1280))).toBe(480);
    expect(panelWidth(1600, null, page(1600))).toBe(480);
  });

  it("is held between 360 and the widest the window allows", () => {
    expect(clampPanelWidth(100, 1280, page(1280))).toBe(360);
    // 1280 wide: the page (1215) less 420 is 795, three quarters of the window is 960
    expect(clampPanelWidth(5000, 1280, page(1280))).toBe(795);
    // 1600 wide: the page (1535) less 420 is 1115, three quarters of the window is 1200
    expect(clampPanelWidth(5000, 1600, page(1600))).toBe(1115);
    // a wide display: the page less 420 (the old 720 cap held it to a third of the window)
    expect(clampPanelWidth(5000, 2160, page(2160))).toBe(1620);
  });

  it("never takes more than 75% of the window, nor the page's last 420", () => {
    // 1000 wide: 75% is 750, the page (935) less 420 is 515, the lesser rules
    expect(panelMax(1000, page(1000))).toBe(515);
    // 900 wide: the page (835) less 420 is 415
    expect(panelMax(900, page(900))).toBe(415);
    expect(panelMax(1280, page(1280))).toBe(795);
    expect(panelMax(2560, page(2560))).toBe(1920);
  });

  it("keeps the person's width as the window changes, held to what each window allows", () => {
    expect(panelWidth(1600, 900, page(1600))).toBe(900);
    expect(panelWidth(1000, 900, page(1000))).toBe(515);
    // and comes back to 900 when the window does
    expect(panelWidth(1600, 900, page(1600))).toBe(900);
  });

  it("reads a kept width back only when it is a width", () => {
    expect(parseChosenWidth("520")).toBe(520);
    expect(parseChosenWidth("520.4")).toBe(520);
    expect(parseChosenWidth(undefined)).toBeNull();
    expect(parseChosenWidth("")).toBeNull();
    expect(parseChosenWidth("wide")).toBeNull();
    expect(parseChosenWidth("20")).toBeNull();
    expect(parseChosenWidth("1400")).toBe(1400);
    expect(parseChosenWidth("9000")).toBeNull();
  });
});

describe("the edge", () => {
  it("widens as the pointer moves left and narrows as it moves right", () => {
    expect(widthForDrag(480, 900, 800, 1280, page(1280))).toBe(580);
    expect(widthForDrag(480, 900, 1000, 1280, page(1280))).toBe(380);
  });

  it("stops at the minimum and the maximum under the pointer", () => {
    expect(widthForDrag(480, 900, 2000, 1280, page(1280))).toBe(SIDE_PANEL.min);
    expect(widthForDrag(480, 900, 0, 1280, page(1280))).toBe(795);
    // far past a third of a wide window: 480 + 1500 is held to the page less 420
    expect(widthForDrag(480, 1900, 400, 2160, page(2160))).toBe(1620);
    expect(widthForDrag(480, 1900, 1000, 2160, page(2160))).toBe(1380);
  });

  it("steps by 16 with the arrows, 64 with Shift, Left widening", () => {
    expect(widthForKey("ArrowLeft", false, 480, 1280, page(1280))).toBe(496);
    expect(widthForKey("ArrowRight", false, 480, 1280, page(1280))).toBe(464);
    expect(widthForKey("ArrowLeft", true, 480, 1280, page(1280))).toBe(544);
    expect(widthForKey("ArrowRight", true, 480, 1280, page(1280))).toBe(416);
  });

  it("goes to the narrowest on Home and the widest on End, and ignores other keys", () => {
    expect(widthForKey("Home", false, 480, 1280, page(1280))).toBe(360);
    expect(widthForKey("End", false, 480, 1280, page(1280))).toBe(795);
    expect(widthForKey("End", false, 480, 1000, page(1000))).toBe(515);
    expect(widthForKey("a", false, 480, 1280, page(1280))).toBeNull();
  });

  it("does not step past the ends", () => {
    expect(widthForKey("ArrowLeft", false, 795, 1280, page(1280))).toBe(795);
    expect(widthForKey("ArrowRight", false, 360, 1280, page(1280))).toBe(360);
  });
});

describe("where a detail opens", () => {
  const base = { web: true, docks: true, sheetBelow: 600 };

  it("is the right side panel for a detail on a wide web window", () => {
    expect(detailPlace({ ...base, windowW: 1280, pageW: page(1280) })).toBe("panel");
    expect(detailPlace({ ...base, windowW: 1600, pageW: page(1600) })).toBe("panel");
    expect(detailPlace({ ...base, windowW: 900, pageW: page(900) })).toBe("panel");
  });

  it("stays the card between a phone and the wide window", () => {
    expect(detailPlace({ ...base, windowW: 700, pageW: page(700) })).toBe("card");
    expect(detailPlace({ ...base, windowW: 899, pageW: page(899) })).toBe("card");
  });

  it("is the card inside a page that is on the right edge itself (Your Sylo's), at every wide width", () => {
    expect(detailPlace({ ...base, docking: false, windowW: 1280, pageW: page(1280) })).toBe("card");
    expect(detailPlace({ ...base, docking: false, windowW: 1600, pageW: page(1600) })).toBe("card");
    expect(detailPlace({ ...base, docking: true, windowW: 1280, pageW: page(1280) })).toBe("panel");
  });

  it("stays the bottom sheet at a phone's width", () => {
    expect(detailPlace({ ...base, windowW: 390, pageW: 390 })).toBe("sheet");
    expect(detailPlace({ ...base, windowW: 599, pageW: 599 })).toBe("sheet");
  });

  it("is never the panel on a phone or tablet app, whatever the window", () => {
    expect(detailPlace({ ...base, web: false, windowW: 1280, pageW: 1280 })).toBe("card");
    expect(detailPlace({ ...base, web: false, windowW: 1024, pageW: 1024 })).toBe("card");
  });

  it("is never the panel for a question or a form (a sheet that does not dock)", () => {
    expect(detailPlace({ ...base, docks: false, windowW: 1280, pageW: page(1280) })).toBe("card");
  });

  it("is the card when the page left beside the panel would be too narrow", () => {
    expect(detailPlace({ ...base, windowW: 1000, pageW: 700 })).toBe("card");
  });
});

describe("one widest for the drag, the End key and a saved width", () => {
  it.each([1024, 1280, 1600, 2560])("at %i wide they agree, and the page beside keeps its 420 past the sidebar", (windowW) => {
    const widest = panelMax(windowW, page(windowW));
    expect(widthForDrag(480, 900, -5000, windowW, page(windowW))).toBe(widest);
    expect(widthForKey("End", false, 480, windowW, page(windowW))).toBe(widest);
    expect(panelWidth(windowW, 4000, page(windowW))).toBe(widest);
    expect(page(windowW) - widest).toBeGreaterThanOrEqual(SIDE_PANEL.mainMin);
  });
});
