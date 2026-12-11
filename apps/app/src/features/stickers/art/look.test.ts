import { describe, expect, test } from "vitest";

import { type BuildHas, bookView } from "../book";
import type { EarnedSticker, StickersBook } from "../source";
import { stickerLook } from "./look";

const BUILD: BuildHas = { connectors: true, autonomy: false, wallet: false, computerUse: false };

describe("the look stickers are drawn in", () => {
  test("a creature with sticker art draws its own", () => {
    for (const species of ["hedgehog", "fox", "bunny", "bear", "penguin", "owl"]) expect(stickerLook({ species, bot: null })).toBe(species);
  });

  test("a custom avatar (a shape bot, or a newer app's look) has no sticker art and falls back to the hedgehog", () => {
    expect(stickerLook({ species: "fox", bot: "star" })).toBe("hedgehog");
    expect(stickerLook({ species: "fox", bot: null, newerLook: "dragon" })).toBe("hedgehog");
  });

  test("a species without sticker art falls back to the hedgehog", () => {
    expect(stickerLook({ species: "dragon" })).toBe("hedgehog");
    expect(stickerLook({ species: "" })).toBe("hedgehog");
    expect(stickerLook({ species: "toString" })).toBe("hedgehog");
  });

  test("an old fox sticker is drawn as the hedgehog after a switch back, and the book keeps fox as its history", () => {
    const old: EarnedSticker = { id: "hello-connected", at: 1, seen: true, species: "fox" };
    const book: StickersBook = { ready: true, earned: [old], offered: [], introduced: true };
    const slot = bookView(book, new Set(), BUILD).shelves.flatMap((shelf) => shelf.slots)[0]!;
    expect(slot).toMatchObject({ id: "hello-connected", state: "earned" });
    expect(slot).not.toHaveProperty("species");
    expect(book.earned[0]!.species).toBe("fox");
    expect(stickerLook({ species: "hedgehog", bot: null })).toBe("hedgehog");
    expect(stickerLook({ species: "fox", bot: null })).toBe("fox");
  });
});
