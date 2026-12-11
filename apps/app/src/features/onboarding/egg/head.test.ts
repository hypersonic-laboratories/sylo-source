// The speech bubble sits the same small gap above every creature's head, so a short creature (the penguin) doesn't get a bigger gap than
// a tall-eared one (the fox), and the tail never touches the tallest ears.
import { describe, expect, it } from "vitest";

import { BOT_SET } from "../../../presence/looks";
import { BODY_TOP, OUTLINE } from "../../../presence/plush/geometry";
import { SHAPE_IDS } from "../../../presence/plush/shapes";
import { SPECIES } from "../../../presence/rig/species";
import { BOT_FEET, BUBBLE_GAP, botBubbleBottom, bubbleBottom, FILMED_FEET, filmedBubbleBottom, hatchlingFrame, headTopUnits } from "./head";

const H = 812;
const GY = 463;
const BOX = 176;
const FEET = 187 / 200;
const art = (id: string) => SPECIES.find((s) => s.id === id) as (typeof SPECIES)[number];

describe("the speech bubble over the creature", () => {
  it("knows every creature's head", () => {
    for (const sp of SPECIES) {
      const top = headTopUnits(sp);
      expect(top, sp.id).toBeGreaterThan(15);
      expect(top, sp.id).toBeLessThan(50);
    }
  });

  it("sits lower over a short creature than over a tall-eared one, the same gap above each", () => {
    const fox = bubbleBottom(art("fox"), H, GY, BOX, FEET);
    const penguin = bubbleBottom(art("penguin"), H, GY, BOX, FEET);
    expect(fox - penguin).toBeGreaterThan(15);
    for (const sp of SPECIES) {
      const headTop = GY - BOX * FEET + headTopUnits(sp) * (BOX / 200);
      const tailTip = H - bubbleBottom(sp, H, GY, BOX, FEET) + 6 + (14 * Math.SQRT2 - 14) / 2;
      expect(headTop - tailTip, sp.id).toBeCloseTo(BUBBLE_GAP, 5);
    }
  });

  it("the hedgehog's spines, not its small ears, are the top of its head", () => {
    expect(headTopUnits(art("hedgehog"))).toBeLessThan(40);
  });
});

describe("the speech bubble over a shape bot", () => {
  it("knows every bot's body top, the round ones exactly from their circles", () => {
    for (const id of SHAPE_IDS) {
      expect(BODY_TOP[id], id).toBeGreaterThan(5);
      expect(BODY_TOP[id], id).toBeLessThan(30);
      const circles = OUTLINE[id].circles;
      if (circles && !OUTLINE[id].d) expect(BODY_TOP[id], id).toBeCloseTo(Math.min(...circles.map(([, y, r]) => y - r)), 0);
    }
  });

  it("sits the same small gap above each bot offered, its base on the ground", () => {
    for (const id of BOT_SET) {
      // the bot's canvas is 150 units from −40, standing with its base (90 units) on the ground
      expect(GY - BOX * BOT_FEET + ((90 + 40) / 150) * BOX).toBeCloseTo(GY, 5);
      const top = GY - BOX * BOT_FEET + ((BODY_TOP[id] + 40) / 150) * BOX;
      const tailTip = H - botBubbleBottom(BODY_TOP[id], H, GY, BOX) + 6 + (14 * Math.SQRT2 - 14) / 2;
      expect(top - tailTip, id).toBeCloseTo(BUBBLE_GAP, 5);
    }
    // a cloud's middle puff is lower than a star's point
    expect(botBubbleBottom(BODY_TOP.star, H, GY, BOX)).toBeGreaterThan(botBubbleBottom(BODY_TOP.cloud, H, GY, BOX));
  });
});

describe("what hatches, framed", () => {
  it("a bot stands on its base with its bubble over its body; a creature on its feet with its bubble over its head", () => {
    for (const id of BOT_SET) {
      expect(hatchlingFrame(id, SPECIES[0], H, GY, BOX, FEET), id).toEqual({ feet: BOT_FEET, bubbleBottom: botBubbleBottom(BODY_TOP[id], H, GY, BOX) });
    }
    for (const sp of SPECIES)
      expect(hatchlingFrame(null, sp, H, GY, BOX, FEET), sp.id).toEqual({ feet: FEET, bubbleBottom: bubbleBottom(sp, H, GY, BOX, FEET) });
  });

  it("stands a filmed creature on its paws, its bubble the same gap above its head (one frame for all six), and a bot over either", () => {
    for (const sp of SPECIES)
      expect(hatchlingFrame(null, sp, H, GY, BOX, FEET, true), sp.id).toEqual({ feet: FILMED_FEET, bubbleBottom: filmedBubbleBottom(H, GY, BOX) });
    // the head at 141 of 540 and the paws at 472: the bubble's tail tip stands BUBBLE_GAP over a head 108 pt above the ground
    const top = GY - BOX * FILMED_FEET + (141 / 540) * BOX;
    expect(GY - top).toBeCloseTo(BOX * (331 / 540), 5);
    expect(filmedBubbleBottom(H, GY, BOX)).toBeGreaterThan(H - top + BUBBLE_GAP);
    expect(hatchlingFrame("circle", SPECIES[0], H, GY, BOX, FEET, true).feet).toBe(BOT_FEET);
  });
});
