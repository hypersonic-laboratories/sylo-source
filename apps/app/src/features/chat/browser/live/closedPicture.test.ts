import { describe, expect, it } from "vitest";

import { captionUrl, closedPicture, holdsFull, STAND_IN_AFTER_CLOSE_MS, STAND_IN_MS, shownPicture, standInAt } from "./closedPicture.ts";

const full = { uri: "data:full", host: "airline.com", at: 200, w: 768, h: 1536 };
const thumb = { uri: "data:small", at: 100, w: 256, h: 512 };
const small = { ...thumb, host: "" };

describe("what a closed task's view shows", () => {
  it("takes a small page still, which a device that asked while the task worked is sent first, for a stand-in with its host, never for the full picture or the task's end", () => {
    const smallPage = { uri: "data:smallpage", host: "airline.com", at: 150, w: 256, h: 512 };
    expect(holdsFull(smallPage)).toBe(false);
    expect(holdsFull(full)).toBe(true);
    expect(holdsFull("none")).toBe(false);
    expect(holdsFull(undefined)).toBe(false);
    expect(closedPicture({ held: smallPage, thumb, asking: true, standIn: false })).toBe("waiting");
    expect(closedPicture({ held: smallPage, thumb, asking: true, standIn: true })).toEqual({ small: smallPage });
    expect(closedPicture({ held: full, thumb, asking: false, standIn: false })).toEqual({ full });
  });

  it("shows the full still alone while the small one's turn to stand in has not come, so no blur is ever drawn first", () => {
    expect(closedPicture({ held: full, thumb, asking: false, standIn: false })).toEqual({ full });
    expect(closedPicture({ held: full, thumb, asking: true, standIn: false })).toEqual({ full });
  });

  it("draws the full still alone once it is held, whether or not the small one's turn has come: it never goes under a blur", () => {
    expect(closedPicture({ held: full, thumb, asking: false, standIn: true })).toEqual({ full });
    expect(closedPicture({ held: undefined, thumb, asking: true, standIn: true })).toEqual({ small });
  });

  it("waits, plain and without words, for the full one while the small one is not yet due, and while an ask is out with nothing held", () => {
    expect(closedPicture({ held: undefined, thumb, asking: true, standIn: false })).toBe("waiting");
    expect(closedPicture({ held: undefined, thumb, asking: false, standIn: false })).toBe("waiting");
    expect(closedPicture({ held: undefined, thumb: undefined, asking: true, standIn: false })).toBe("waiting");
  });

  it('does not take an early "none" for final: the small still waits for its turn to stand in, as for any full one that has not come', () => {
    expect(closedPicture({ held: "none", thumb, asking: false, standIn: false })).toBe("waiting");
    expect(closedPicture({ held: "none", thumb: undefined, asking: false, standIn: false })).toBe("waiting");
    expect(closedPicture({ held: "none", thumb, asking: false, standIn: true })).toEqual({ small });
  });

  it("keeps a small one that is already on screen under the full one until it has loaded, so the box is never empty between them", () => {
    expect(closedPicture({ held: full, thumb, asking: false, standIn: true, stood: true })).toEqual({ full, small });
    expect(closedPicture({ held: full, thumb, asking: false, standIn: true, stood: false })).toEqual({ full });
  });

  it("says none when nothing is held and nothing is coming", () => {
    expect(closedPicture({ held: "none", thumb: undefined, asking: false, standIn: true })).toBe("none");
    expect(closedPicture({ held: undefined, thumb: undefined, asking: false, standIn: true })).toBe("none");
  });

  it("never gives a picture-less answer once a full still is held", () => {
    for (const standIn of [true, false]) {
      for (const asking of [true, false]) {
        expect(typeof closedPicture({ held: full, thumb, asking, standIn })).toBe("object");
        expect(typeof closedPicture({ held: full, thumb: undefined, asking, standIn })).toBe("object");
      }
    }
  });
});

describe("when the small one may stand in", () => {
  it("is a moment after the screen began, and a few seconds after a browser closed in front of the person", () => {
    expect(standInAt({ since: 1000, closedAt: undefined })).toBe(1000 + STAND_IN_MS);
    expect(standInAt({ since: 1000, closedAt: 900 })).toBe(900 + STAND_IN_AFTER_CLOSE_MS);
    // a browser that closed long ago has its page still ready: no more than the moment
    expect(standInAt({ since: 100_000, closedAt: 900 })).toBe(100_000 + STAND_IN_MS);
  });
});

describe("the picture drawn", () => {
  it("keeps the small one until the full one has loaded, then the full one", () => {
    const view = { full, small };
    expect(shownPicture(view, undefined)).toBe(small);
    expect(shownPicture(view, 199)).toBe(small);
    expect(shownPicture(view, 200)).toBe(full);
  });

  it("draws the full one at once when nothing smaller is on screen", () => {
    expect(shownPicture({ full }, undefined)).toBe(full);
    expect(shownPicture({ small }, undefined)).toBe(small);
  });
});

describe("the caption", () => {
  it("names the host the shown picture was taken on", () => {
    expect(captionUrl("airline.com", "https://other.com/checkout")).toBe("airline.com");
  });

  it("keeps the task's own address when the picture names no host or there is no picture", () => {
    expect(captionUrl("", "other.com/checkout")).toBe("other.com/checkout");
    expect(captionUrl(undefined, "other.com/checkout")).toBe("other.com/checkout");
    expect(captionUrl(small.host, "other.com/checkout")).toBe("other.com/checkout");
  });
});
