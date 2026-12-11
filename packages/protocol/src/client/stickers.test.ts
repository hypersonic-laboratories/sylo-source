// The stickers catalog: what your Sylo and the app agree a sticker is. These checks hold the catalog together (unique ids, every pack known,
// secret stickers in the Secret pack, claims only of stickers that exist) and pin every id ever shipped, since a book keeps an earned id for
// good: an id may be added to the pinned list, never changed or taken out of it. A sticker that is no longer awarded moves to the retired
// list, which keeps it readable.
import { describe, expect, it } from "vitest";
import {
  CLAIMABLE_STICKERS,
  EVERY_STICKER,
  isClaimable,
  isRetired,
  MAX_STICKER_ID,
  RETIRED_STICKERS,
  STICKER_ID,
  STICKER_PACK_SHAPES,
  STICKERS,
  STICKERS_CATALOG_VERSION,
  stickerActionKinds,
  stickerFinishes,
  stickerFor,
  stickerPacks,
  stickerShapes,
  stickersIn,
} from "./stickers.ts";

/** Every id ever shipped, in catalog order. Add new ones; never edit or remove one (a person's book may hold it). */
const PINNED_IDS = [
  "hello-named",
  "hello-kept-words",
  "hello-connected",
  "hello-imported",
  "hello-autonomy",
  "hello-first-words",
  "day-looked-up",
  "day-your-yes",
  "day-sent",
  "day-routine",
  "day-while-away",
  "day-bagged",
  "day-card",
  "day-penciled",
  "mem-noted",
  "mem-your-words",
  "mem-ten",
  "mem-hundred",
  "mem-page-one",
  "mem-small-world",
  "mem-big-world",
  "mem-house-rules",
  "link-gmail",
  "link-outlook",
  "link-mac",
  "link-three",
  "beat-three",
  "beat-week",
  "beat-month",
  "sec-night-owl",
  "sec-early-bird",
  "sec-second-thoughts",
  "sec-hold-on",
  "sec-not-that-one",
  "sec-one-year",
  // catalog version 2
  "day-ran-now",
  "day-done",
  "tog-side-chat",
  "tog-replied",
  "tog-steered",
  "tog-reacted",
  "tog-sylo-reacted",
  "tog-pinned",
  "mem-thousand",
  "mem-world-born",
  "mem-just-so",
  "mem-your-page",
  "mem-kept-current",
  "mem-shelf",
  "hello-introduced",
  "hello-feed",
  "beat-two-weeks",
  "beat-ten-days",
  "beat-weekend",
  "sec-all-in",
  "sec-full-set",
  "sec-new-year",
] as const;

/** What the catalog still awards and offers: one per moment that matters, none for a streak, a count, a time of day or a feature used. */
const ACTIVE_IDS = [
  "hello-kept-words",
  "hello-connected",
  "hello-imported",
  "hello-feed",
  "day-sent",
  "day-routine",
  "day-while-away",
  "day-bagged",
  "day-penciled",
  "day-done",
  "mem-noted",
  "mem-page-one",
  "mem-house-rules",
  "mem-kept-current",
  "link-mac",
] as const;

const EVER = EVERY_STICKER;

const SOURCE = /^(?:always|wallet|hosts|autonomy|feed|provider:[a-z][a-z0-9]*(?:-[a-z0-9]+)*|providers:[1-9][0-9]*|action:[a-z]+)$/;

describe("the stickers catalog", () => {
  it("never loses or changes an id it shipped, retired ones included", () => {
    const ids = EVER.map((each) => each.id);
    for (const id of PINNED_IDS) {
      expect(ids, id).toContain(id);
    }
  });

  it("pins every id it has, so a new one is added to the pinned list too", () => {
    expect(EVER.map((each) => each.id).filter((id) => !(PINNED_IDS as readonly string[]).includes(id))).toEqual([]);
  });

  it("awards 15 stickers and keeps 42 retired ones readable, 57 in all, at version 4", () => {
    expect(STICKERS_CATALOG_VERSION).toBe(4);
    expect(STICKERS.map((each) => each.id)).toEqual([...ACTIVE_IDS]);
    expect(RETIRED_STICKERS).toHaveLength(42);
    expect(EVER).toHaveLength(57);
  });

  it("never offers a retired sticker, and never lists one in both", () => {
    const active = new Set(STICKERS.map((each) => each.id));
    for (const each of RETIRED_STICKERS) {
      expect(active.has(each.id), each.id).toBe(false);
      expect(isRetired(each.id), each.id).toBe(true);
      expect(stickerFor(each.id), each.id).toEqual(each);
    }
    for (const each of STICKERS) {
      expect(isRetired(each.id), each.id).toBe(false);
    }
    expect(isRetired("a-newer-sticker")).toBe(false);
  });

  it("retires every streak, time-of-day and count sticker, and the secret pack with them", () => {
    for (const id of ["beat-three", "beat-month", "sec-night-owl", "sec-early-bird", "sec-new-year", "mem-ten", "mem-thousand", "link-three", "tog-reacted"]) {
      expect(isRetired(id), id).toBe(true);
    }
    expect(STICKERS.some((each) => each.pack === "secret" || each.pack === "rhythm" || each.pack === "together")).toBe(false);
  });

  it("gives every sticker its own id, kebab-case and short", () => {
    const ids = EVER.map((each) => each.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      expect(id, id).toMatch(STICKER_ID);
      expect(id.length, id).toBeLessThanOrEqual(MAX_STICKER_ID);
    }
  });

  it("puts every sticker in a known pack with a known finish and a source of the known forms", () => {
    for (const each of EVER) {
      expect(stickerPacks, each.id).toContain(each.pack);
      expect(stickerFinishes, each.id).toContain(each.finish);
      expect(each.source, each.id).toMatch(SOURCE);
      if (each.source.startsWith("action:")) {
        expect(stickerActionKinds, each.id).toContain(each.source.slice("action:".length));
      }
    }
  });

  it("has shipped something in every pack, and lists what it awards pack by pack in the book's order", () => {
    for (const pack of stickerPacks) {
      expect(EVER.filter((each) => each.pack === pack).length, pack).toBeGreaterThan(0);
    }
    expect(STICKERS).toEqual(stickerPacks.flatMap((pack) => stickersIn(pack)));
    expect(stickerPacks).toEqual(["hello", "everyday", "together", "memory", "connections", "rhythm", "secret"]);
  });

  it("gives each pack its own shape", () => {
    expect(Object.keys(STICKER_PACK_SHAPES).sort()).toEqual([...stickerPacks].sort());
    const shapes = stickerPacks.map((pack) => STICKER_PACK_SHAPES[pack]);
    expect(new Set(shapes).size).toBe(stickerPacks.length);
    for (const shape of shapes) {
      expect(stickerShapes).toContain(shape);
    }
  });

  it("keeps secret stickers in the Secret pack, and only there", () => {
    for (const each of EVER) {
      expect(each.secret, each.id).toBe(each.pack === "secret");
    }
  });

  it("lets a device claim only stickers that are still awarded, today the recovery words", () => {
    expect(CLAIMABLE_STICKERS).toEqual(["hello-kept-words"]);
    for (const id of CLAIMABLE_STICKERS) {
      expect(stickerFor(id), id).toBeDefined();
      expect(isRetired(id), id).toBe(false);
      expect(isClaimable(id)).toBe(true);
    }
    expect(isClaimable("hello-named")).toBe(false);
    expect(isClaimable("not-a-sticker")).toBe(false);
  });

  it("finds a sticker by id, and nothing for an id it doesn't know", () => {
    expect(stickerFor("link-mac")).toEqual({ id: "link-mac", pack: "connections", finish: "foil", secret: false, source: "hosts" });
    // a retired one is found as it was shipped
    expect(stickerFor("link-gmail")).toEqual({ id: "link-gmail", pack: "connections", finish: "paper", secret: false, source: "provider:gmail" });
    expect(stickerFor("a-newer-sticker")).toBeUndefined();
  });

  it("is frozen, so no reader can change it for the others", () => {
    expect(Object.isFrozen(STICKERS)).toBe(true);
    expect(Object.isFrozen(RETIRED_STICKERS)).toBe(true);
    expect(EVER.every((each) => Object.isFrozen(each))).toBe(true);
    expect(Object.isFrozen(CLAIMABLE_STICKERS)).toBe(true);
    expect(Object.isFrozen(STICKER_PACK_SHAPES)).toBe(true);
  });
});
