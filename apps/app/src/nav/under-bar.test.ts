import { beforeEach, describe, expect, it } from "vitest";

import { barReading, claim, frostBlur, runsPastBar, underBar, useBarClaims } from "./under-bar-state";

describe("the bar blurs only while something is under it", () => {
  beforeEach(() => useBarClaims.setState({ claims: {} }));

  it("counts a page that has said nothing, and the time before the first focus, as content", () => {
    expect(underBar({}, null)).toBe(true);
    expect(underBar({}, "feed")).toBe(true);
    expect(underBar({ feed: {} }, "feed")).toBe(true);
  });

  it("is clear when every claim of the tab says clear, and on again when any surface says content", () => {
    expect(underBar({ chat: { transcript: false } }, "chat")).toBe(false);
    // Chat's open-message sheet scrolls under the bar over Chat's own "clear"
    expect(underBar({ chat: { transcript: false, sheet: true } }, "chat")).toBe(true);
  });

  it("reads only its own tab's claims", () => {
    expect(underBar({ chat: { a: false } }, "feed")).toBe(true);
    expect(underBar({ feed: { a: false }, chat: { b: true } }, "feed")).toBe(false);
  });

  it("takes a claim while the surface is mounted and lets it go after", () => {
    const now = () => underBar(useBarClaims.getState().claims, "chat");
    claim("chat", "transcript", false);
    expect(now()).toBe(false);
    claim("chat", "sheet", true);
    expect(now()).toBe(true);
    claim("chat", "sheet", null);
    expect(now()).toBe(false);
    claim("chat", "transcript", null);
    expect(now()).toBe(true);
  });

  it("reads a scroller: past the bar while content is left below its foot, not at the end, not on a page that fits", () => {
    expect(runsPastBar(0, 800, 2400)).toBe(true);
    expect(runsPastBar(1600, 800, 2400)).toBe(false);
    expect(runsPastBar(1650, 800, 2400)).toBe(false); // pulled past the end
    expect(runsPastBar(0, 800, 600)).toBe(false);
    expect(runsPastBar(0, 800, 800)).toBe(false);
  });
});

describe("a claim counts only while its screen is in front", () => {
  beforeEach(() => useBarClaims.setState({ claims: {} }));
  const now = () => underBar(useBarClaims.getState().claims, "things");

  it("a screen opened over a list that said clear, and has said nothing yet, leaves the tab unknown: the blur is on", () => {
    claim("things", "list", false);
    expect(now()).toBe(false);
    // the list is covered (a task sheet, a pushed page): the hook drops its claim; the new screen has not reported
    claim("things", "list", null);
    expect(now()).toBe(true);
    // it reports clear: clear. It closes, the list is in front again and sends its last value again
    claim("things", "sheet", false);
    expect(now()).toBe(false);
    claim("things", "sheet", null);
    claim("things", "list", false);
    expect(now()).toBe(false);
  });
});

describe("a scroller's whole state", () => {
  it("is unknown until it has been laid out", () => {
    expect(barReading({ offset: 0, viewport: 0, content: 0 })).toBeNull();
    expect(barReading({ offset: 0, viewport: 800, content: 0 })).toBeNull();
  });

  it("reads under the bar when its content grows while it sits at its end, and clear when it shrinks back, with no scroll in between", () => {
    const atEnd = { offset: 1600, viewport: 800, content: 2400 };
    expect(barReading(atEnd)).toBe(false);
    expect(barReading({ ...atEnd, content: 3200 })).toBe(true); // the Feed loaded more rows
    expect(barReading({ ...atEnd, content: 2400 })).toBe(false);
  });

  it("reads under the bar when its viewport shrinks (a rotation, a window resize)", () => {
    expect(barReading({ offset: 1600, viewport: 800, content: 2400 })).toBe(false);
    expect(barReading({ offset: 1600, viewport: 500, content: 2400 })).toBe(true);
  });
});

describe("the bar is wired", () => {
  it("the frost blur follows the claim", () => {
    expect(frostBlur(true)).toBe("dimezisBlurViewSdk31Plus");
    expect(frostBlur(false)).toBe("none");
  });
});
