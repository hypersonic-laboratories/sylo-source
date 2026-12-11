import { describe, expect, it } from "vitest";

import { dockOf } from "../dock-room";
import { CELL, GAP, listHeight, RULE, RULE_AIR, railRoom } from "./rail-fit";

/** The height of the rail's list when `docked` apps are docked and one place sits below the divider: what the CSS draws, summed from the same numbers. */
const drawn = (docked: number) => docked * CELL + (docked - 1) * GAP + (GAP + RULE + 2 * RULE_AIR + GAP) + CELL;

describe("how many apps the rail docks", () => {
  it("is what its height holds above the divider, with one place still showing below it", () => {
    for (const h of [420, 500, 600, 720, 800, 900, 1080, 1440]) {
      const room = railRoom(h);
      // never past the height, unless the window is too short for even Main chat and one more (the list scrolls)
      if (room > 2) expect(drawn(room)).toBeLessThanOrEqual(listHeight(h));
      // and not one app short: the next would not fit
      expect(drawn(room + 1)).toBeGreaterThan(listHeight(h));
    }
  });

  it("grows with the window and is more than a phone's five in a window of a laptop's height", () => {
    expect(railRoom(800)).toBeGreaterThan(5);
    expect(railRoom(900)).toBeGreaterThan(railRoom(800));
    expect(railRoom(1200)).toBeGreaterThan(railRoom(900));
  });

  it("holds Main chat and one more in a window too short for the rest (the list scrolls)", () => {
    expect(railRoom(200)).toBe(2);
    expect(railRoom(0)).toBe(2);
  });

  it("is derived from the icon's size: a taller icon holds fewer in the same height", () => {
    // the room is the column's arithmetic, so one more cell of height is exactly one more app
    const h = 800;
    expect(railRoom(h + CELL + GAP)).toBe(railRoom(h) + 1);
  });
});

describe("the dock of a window", () => {
  it("is a phone's five whatever the height beside no rail", () => {
    for (const h of [300, 800, 2000]) expect(dockOf("bar", h)).toEqual({ room: 5, draws: 5 });
  });

  it("draws every docked app beside the rail and docks what its height holds", () => {
    expect(dockOf("rail", 800)).toEqual({ room: railRoom(800), draws: Number.POSITIVE_INFINITY });
    expect(dockOf("rail", 800).room).toBeGreaterThan(dockOf("bar", 800).room);
  });

  it("docks no more than a phone's five on a connection to a server that keeps no more (client protocol 1.232), at every height, and still draws every docked app", () => {
    for (const h of [300, 420, 600, 800, 1440]) {
      expect(dockOf("rail", h, false).room).toBe(Math.min(railRoom(h), 5));
      expect(dockOf("rail", h, false).room).toBeLessThanOrEqual(5);
      expect(dockOf("rail", h, true)).toEqual(dockOf("rail", h));
    }
    expect(dockOf("rail", 1440, false)).toEqual({ room: 5, draws: Number.POSITIVE_INFINITY });
    expect(dockOf("bar", 800, false)).toEqual({ room: 5, draws: 5 });
    // Android's bar holds six, on a server that keeps a sixth docked app; an iPhone's and the web's hold five whatever the server keeps
    expect(dockOf("bar", 800, true, 6)).toEqual({ room: 6, draws: 6 });
    expect(dockOf("bar", 800, false, 6)).toEqual({ room: 5, draws: 5 });
    expect(dockOf("bar", 800, true, 5)).toEqual({ room: 5, draws: 5 });
    expect(dockOf("rail", 800, true, 6)).toEqual(dockOf("rail", 800));
  });
});
