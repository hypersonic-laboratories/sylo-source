// The switch for a server of the person's own (./switch.ts): on for staging and local builds first. A build it is off for (production's, until
// its store build lists it) never reads a pin (./install-pin.ts), so it starts, stores and connects exactly as before.
import { describe, expect, it } from "vitest";
import { OWN_SERVER_ENVS, ownServerOn } from "./switch.ts";

describe("the switch for a server of the person's own", () => {
  it("is on for staging and local builds first, and off for production until its store build lists it", () => {
    expect(OWN_SERVER_ENVS).toEqual(["", "local", "staging"]);
    for (const env of [undefined, "", "local", "staging"]) {
      expect(ownServerOn(env)).toBe(true);
    }
    for (const env of ["production", "elsewhere"]) {
      expect(ownServerOn(env)).toBe(false);
    }
  });
});
