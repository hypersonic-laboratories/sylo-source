// A quit after the hatch reopens on the hatched Sylo (Egg.tsx: `hatchedBefore` starts the sim at the moment after the hatch): with or
// without Reduce Motion, it is out, has greeted (so Continue is offered at once and a screen reader's focus goes to the greeting), and
// nothing of the hatch is said or felt again.
import { describe, expect, it } from "vitest";

import { devStart } from "./devStates";
import { eggGeo } from "./geometry";
import { TWINS, type Twin } from "./machine";

describe("the egg reopened once it hatched", () => {
  for (const twin of Object.keys(TWINS) as Twin[]) {
    it(`opens hatched and greeting, Continue at once, nothing replayed (${twin})`, () => {
      for (const seed of [1, 7, 42, 991]) {
        const geo = eggGeo(seed);
        const meta = geo.pieces.map(({ cx, cy, r }) => ({ cx, cy, r }));
        const { sim, frozen } = devStart("hatched", { twin, seed, drop: 600 }, meta);
        expect(sim.emerged).toBe(true);
        expect(sim.greeted).toBe(true);
        expect(frozen).toBe(false);
        expect(sim.ev).toHaveLength(0);
      }
    });
  }
});
