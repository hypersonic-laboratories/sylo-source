import { describe, expect, it } from "vitest";

import { closedPicture, holdsFull, type Picture, shownPicture, standInAt } from "./closedPicture.ts";

/**
 * The closed view frame by frame (the live picture, while the browser is open, is the stream and not part of this), every 100 ms, from the pure rules the screen runs on (closedPicture, standInAt, shownPicture): what is drawn, and its
 * sharpness class. "sharp" is the 768-wide page still, "small" the 256-wide one drawn blown up, "plain" the box with no words.
 */
type Shown = "live" | "plain" | "small" | "sharp" | "words";

const THUMB = { uri: "t", at: 100, w: 256, h: 512 };
const SMALL_PAGE: Picture = { uri: "s", host: "news.example.com", at: 150, w: 256, h: 512 };
const FULL: Picture = { uri: "f", host: "news.example.com", at: 200, w: 768, h: 1536 };

function frames({
  began,
  closedAt,
  fullArrivesAt,
  thumbHeld,
  smallPageAt,
  noneAt,
}: {
  began: number;
  closedAt?: number;
  fullArrivesAt: number;
  thumbHeld: boolean;
  smallPageAt?: number;
  noneAt?: number;
}): Shown[] {
  const out: Shown[] = [];
  const due = standInAt({ since: began, closedAt });
  for (let t = 0; t <= 6000; t += 100) {
    if (closedAt !== undefined && t < closedAt) {
      out.push("live");
      continue;
    }
    const held =
      t >= fullArrivesAt ? FULL : smallPageAt !== undefined && t >= smallPageAt ? SMALL_PAGE : noneAt !== undefined && t >= noneAt ? "none" : undefined;
    const view = closedPicture({
      held,
      thumb: thumbHeld ? THUMB : undefined,
      asking: !holdsFull(held),
      standIn: t >= due,
    });
    if (view === "waiting") out.push("plain");
    else if (view === "none") out.push("words");
    else out.push(shownPicture(view, view.full === undefined ? undefined : view.full.at).w === 768 ? "sharp" : "small");
  }
  return out;
}

const squash = (shown: Shown[]): string => {
  const runs: string[] = [];
  let last: Shown | undefined;
  let from = 0;
  shown.forEach((each, i) => {
    if (each !== last) {
      if (last !== undefined) runs.push(`${last} ${from * 100}-${i * 100}ms`);
      last = each;
      from = i;
    }
  });
  runs.push(`${last} ${from * 100}-end`);
  return runs.join(" -> ");
};

describe("the close sequence, frame by frame", () => {
  const cases = [
    { name: "opened from the list, the page still already held", args: { began: 0, fullArrivesAt: 0, thumbHeld: true }, expectSmall: false },
    { name: "opened from the list, the page still answered in 600 ms", args: { began: 0, fullArrivesAt: 600, thumbHeld: true }, expectSmall: false },
    {
      name: "watching it close at 2000 ms, the page still kept as the stream drops (300 ms after)",
      args: { began: 0, closedAt: 2000, fullArrivesAt: 2300, thumbHeld: true },
      expectSmall: false,
    },
    {
      name: "watching it close at 2000 ms, the small page pushed at once and the full one 1400 ms after",
      args: { began: 0, closedAt: 2000, fullArrivesAt: 3400, smallPageAt: 2000, thumbHeld: true },
      expectSmall: false,
    },
    {
      name: "watching it close at 2000 ms, the server first says none (nothing kept yet), then the small page, then the full one",
      args: { began: 0, closedAt: 2000, noneAt: 2100, smallPageAt: 2600, fullArrivesAt: 3400, thumbHeld: true },
      expectSmall: false,
    },
    {
      name: "watching it close at 2000 ms, a slow box: the page still taken 1400 ms after",
      args: { began: 0, closedAt: 2000, fullArrivesAt: 3400, thumbHeld: true },
      expectSmall: false,
    },
    { name: "opened from the list, the page still late (2000 ms)", args: { began: 0, fullArrivesAt: 2000, thumbHeld: true }, expectSmall: true },
  ];
  for (const each of cases) {
    it(`${each.name}: ${each.expectSmall ? "the small one stands in only after the wait" : "no small, blurred step is ever drawn"}`, () => {
      const shown = frames(each.args);
      console.log(`SEQ ${each.name}: ${squash(shown)}`);
      expect(shown.includes("small")).toBe(each.expectSmall);
      // never a blurred picture before the sharp one has been waited for, and never sharp then blurred again
      const firstSharp = shown.indexOf("sharp");
      expect(shown.slice(firstSharp).every((frame) => frame === "sharp")).toBe(true);
      expect(shown.includes("words")).toBe(false);
    });
  }
});
