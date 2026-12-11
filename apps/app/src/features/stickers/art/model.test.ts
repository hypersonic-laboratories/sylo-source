// The sticker art's pure logic: the seeded tilt, which pose and prop each sticker draws, where the creature and the prop sit, and the
// guard that fails when the catalog gains a sticker the app has no art for (its words: core/stickers/words.test.ts). Nothing here draws.
import { EVERY_STICKER, STICKER_PACK_SHAPES, stickerShapes } from "@sylo/protocol/client/stickers";
import { describe, expect, test } from "vitest";

import { wordsFor } from "../../../core/stickers/words";
import { PIVOTS, stillPose, svgTransform } from "../../../presence/rig/layers";
import { STATES } from "../../../presence/rig/pose";
import { SPECIES } from "../../../presence/rig/species";
import { ART, artFor, CREATURE_SPOTS, faceOf, HOLO_COLORS, holoWedges, PROP_SPOTS, propSpotOn, stickerTilt, TILT_MAX } from "./model";
import { PROPS, type Prop, propRoles } from "./props";
import { shapePath } from "./shapes";

describe("the seeded tilt", () => {
  test("is the same for an id every time", () => {
    for (const each of EVERY_STICKER) expect(stickerTilt(each.id)).toBe(stickerTilt(each.id));
  });

  test("stays within four degrees either way, for every sticker and for ids the catalog doesn't know", () => {
    for (const id of [...EVERY_STICKER.map((each) => each.id), "", "a", "a-newer-sticker", "x".repeat(32)]) {
      const tilt = stickerTilt(id);
      expect(Number.isFinite(tilt)).toBe(true);
      expect(Math.abs(tilt)).toBeLessThanOrEqual(TILT_MAX);
    }
  });

  test("leans both ways across the book, and the stickers don't all lean alike", () => {
    const tilts = EVERY_STICKER.map((each) => stickerTilt(each.id));
    expect(tilts.some((tilt) => tilt < -1)).toBe(true);
    expect(tilts.some((tilt) => tilt > 1)).toBe(true);
    // 81 tenths of a degree for 56 stickers: some share a lean, most don't.
    expect(new Set(tilts).size).toBeGreaterThan(EVERY_STICKER.length * 0.75);
  });

  test("is pinned for a few ids, so a change to the hash is a choice (every book would shift)", () => {
    expect(stickerTilt("hello-named")).toMatchInlineSnapshot(`-3.5`);
    expect(stickerTilt("day-sent")).toMatchInlineSnapshot(`1.2`);
    expect(stickerTilt("sec-one-year")).toMatchInlineSnapshot(`-2.9`);
  });
});

describe("every catalog sticker has its art", () => {
  test("a pose and a prop for each id (this fails when the catalog gains a sticker the app can't draw)", () => {
    const missing = EVERY_STICKER.filter((each) => !ART[each.id]).map((each) => each.id);
    expect(missing).toEqual([]);
  });

  test("no art for an id the catalog doesn't have (a typo would leave a sticker without it)", () => {
    const ids = new Set(EVERY_STICKER.map((each) => each.id));
    expect(Object.keys(ART).filter((id) => !ids.has(id))).toEqual([]);
  });

  test("every pose is one the rig can hold still, and every prop has a drawing", () => {
    for (const [id, art] of Object.entries(ART)) {
      expect(STATES, id).toContain(art.pose);
      expect(PROPS[art.prop], id).toBeDefined();
    }
  });

  test("each sticker has its own prop, but for the providers, which share their category's glyph", () => {
    const byProp = new Map<string, string[]>();
    for (const [id, art] of Object.entries(ART)) byProp.set(art.prop, [...(byProp.get(art.prop) ?? []), id]);
    const shared = [...byProp.values()].filter((ids) => ids.length > 1);
    expect(shared).toEqual([["link-gmail", "link-outlook"]]);
  });
});

describe("artFor", () => {
  test("takes the shape from the pack and the finish from the catalog", () => {
    for (const each of EVERY_STICKER) {
      const art = artFor(each.id);
      expect(art.known).toBe(true);
      expect(art.shape).toBe(STICKER_PACK_SHAPES[each.pack]);
      expect(art.finish).toBe(each.finish);
      expect(art.pose).toBe(ART[each.id].pose);
    }
  });

  test("draws an id the catalog doesn't know (a newer one) as a plain sticker, never nothing", () => {
    const art = artFor("party-hat");
    expect(art).toMatchObject({ known: false, shape: "circle", finish: "paper", pose: "happy", prop: "sparkle" });
  });

  test("the design's picks for a few: Sent! waves an envelope with wings, Night owl sleeps under the moon and stars", () => {
    expect(ART["day-sent"]).toEqual({ pose: "wave", prop: "winged-envelope" });
    expect(ART["sec-night-owl"]).toEqual({ pose: "sleeping", prop: "moon-stars" });
    expect(ART["hello-first-words"]).toEqual({ pose: "phoneTalk", prop: "speech-bubble" });
  });
});

describe("where things sit", () => {
  test("the creature has a spot on every shape, and the prop one for every pose, inside the sticker's 120-unit box", () => {
    for (const shape of stickerShapes) {
      const spot = CREATURE_SPOTS[shape];
      expect(spot.x).toBeGreaterThanOrEqual(0);
      expect(spot.y).toBeGreaterThanOrEqual(0);
      expect(spot.x + spot.size).toBeLessThanOrEqual(120);
      // the creature fills about 70% of the shape
      expect(spot.size).toBeGreaterThan(80);
      expect(spot.size).toBeLessThan(110);
    }
    for (const pose of STATES) {
      const spot = PROP_SPOTS[pose];
      expect(spot.x - spot.size / 2).toBeGreaterThanOrEqual(0);
      expect(spot.y - spot.size / 2).toBeGreaterThanOrEqual(0);
      expect(spot.x + spot.size / 2).toBeLessThanOrEqual(120);
      expect(spot.y + spot.size / 2).toBeLessThanOrEqual(120);
    }
  });

  test("on a star, every prop sits low in the middle, smaller (its arms are narrow; fit.test.ts checks the ink)", () => {
    for (const pose of STATES) {
      const spot = propSpotOn(pose, "star");
      // inside the star's inner circle (radius 28 about its centre) plus a little, so no prop hangs off an arm
      expect(Math.hypot(spot.x - 60, spot.y - 64), pose).toBeLessThanOrEqual(28);
      expect(spot.size).toBeLessThan(PROP_SPOTS[pose].size);
    }
    expect(propSpotOn("idle", "rounded-square")).toEqual(PROP_SPOTS.idle);
  });

  test("on a round shape the prop comes in toward the middle, the same size and turn", () => {
    const spot = propSpotOn("happy", "circle");
    expect(spot.size).toBe(PROP_SPOTS.happy.size);
    expect(spot.turn).toBe(PROP_SPOTS.happy.turn);
    expect(Math.hypot(spot.x - 60, spot.y - 60)).toBeLessThan(Math.hypot(PROP_SPOTS.happy.x - 60, PROP_SPOTS.happy.y - 60));
    expect(propSpotOn("wave", "scalloped-badge")).toEqual(propSpotOn("wave", "circle"));
  });

  test("each pack has its own face colour, a pale one the creature reads on", () => {
    const faces = EVERY_STICKER.map((each) => faceOf(each.pack));
    expect(new Set(faces).size).toBe(7);
    for (const face of faces) expect(face).toMatch(/^#[0-9A-F]{6}$/);
  });
});

describe("shapes", () => {
  test("each pack's shape is one closed path inside the box, leaving room for the rim and the shadow", () => {
    for (const shape of stickerShapes) {
      const { d } = shapePath(shape);
      expect(d.startsWith("M")).toBe(true);
      expect(d.trimEnd().endsWith("Z")).toBe(true);
      const numbers = (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
      expect(numbers.length).toBeGreaterThan(4);
      // arc flags and radii are small numbers too, so this only bounds what could be a coordinate
      for (const n of numbers) {
        expect(n).toBeGreaterThanOrEqual(0);
        expect(n).toBeLessThanOrEqual(114);
      }
    }
  });

  test("the page has its dog-ear and the ticket its tear line; the others have no detail", () => {
    expect(shapePath("dog-eared-page").detail).toBeTruthy();
    expect(shapePath("ticket-stub").detail).toBeTruthy();
    for (const shape of ["circle", "rounded-square", "scalloped-badge", "star"] as const) expect(shapePath(shape).detail).toBeUndefined();
  });
});

describe("props", () => {
  test("every drawing is a few paths in the creature's palette and one accent", () => {
    for (const [name, prop] of Object.entries(PROPS) as [string, Prop][]) {
      expect(prop.parts.length, name).toBeGreaterThan(0);
      expect(prop.parts.length, name).toBeLessThanOrEqual(8);
      expect(prop.accent, name).toMatch(/^#[0-9A-F]{6}$/);
      for (const part of prop.parts) {
        if ("text" in part) {
          expect(part.text.length, name).toBeGreaterThan(0);
          continue;
        }
        expect(part.d.startsWith("M"), name).toBe(true);
        expect(part.fill ?? part.stroke, name).toBeDefined();
      }
      for (const role of propRoles(prop)) expect(["body", "light", "paw", "ink", "accent", "white"], name).toContain(role);
    }
  });
});

describe("the holo sheen", () => {
  test("is a full wheel of the rainbow's colours", () => {
    const wedges = holoWedges(0);
    expect(wedges).toHaveLength(HOLO_COLORS.length);
    expect(wedges.map((wedge) => wedge.color)).toEqual([...HOLO_COLORS]);
    for (const wedge of wedges) expect(wedge.d).toMatch(/^M60 60 L/);
  });

  test("moves with the tilt, and comes back to the same place at the same tilt", () => {
    expect(holoWedges(3)[0].d).not.toBe(holoWedges(0)[0].d);
    expect(holoWedges(-3)[0].d).not.toBe(holoWedges(3)[0].d);
    expect(holoWedges(2.5)).toEqual(holoWedges(2.5));
  });
});

describe("the whole book, every way it can be drawn", () => {
  test("every catalog id, and an unknown one, in every species, state and scheme: art, prop, shape, words and the still creature, all whole", () => {
    const ids = [...EVERY_STICKER.map((each) => each.id), "a-newer-sticker"];
    let drawn = 0;
    for (const id of ids) {
      const art = artFor(id);
      const prop = PROPS[art.prop];
      const outline = shapePath(art.shape);
      const spot = propSpotOn(art.pose, art.shape);
      expect(prop, id).toBeDefined();
      expect(outline.d, id).toMatch(/^M.*Z$/);
      expect(faceOf(art.pack), id).toMatch(/^#[0-9A-F]{6}$/);
      for (const value of [spot.x, spot.y, spot.size, spot.turn, stickerTilt(id)]) expect(Number.isFinite(value), id).toBe(true);
      // the still creature this sticker draws: every layer flat, nothing a flat picture can't draw
      const still = stillPose(art.pose);
      for (const [name, look] of Object.entries(still.character)) {
        const pivot = PIVOTS[name as keyof typeof PIVOTS];
        expect(svgTransform(look, pivot) ?? "", `${id} ${name}`).not.toMatch(/NaN|Infinity/);
      }
      for (const species of SPECIES) {
        // every role a prop paints in has a colour from this creature's palette (or the prop's own)
        const palette: Record<string, string | undefined> = {
          body: species.body,
          light: species.light,
          paw: species.paw,
          ink: "ink",
          accent: prop.accent,
          white: "white",
        };
        for (const role of propRoles(prop)) expect(palette[role], `${id} ${species.id} ${role}`).toBeTruthy();
        for (const state of ["earned", "locked", "secret"] as const) {
          for (const scheme of ["light", "dark"] as const) {
            const words = wordsFor(id, state);
            expect(words.name.length > 0 && words.line.length > 0, `${id} ${species.id} ${state} ${scheme}`).toBe(true);
            drawn++;
          }
        }
      }
    }
    expect(drawn).toBe(ids.length * SPECIES.length * 3 * 2);
  });
});
