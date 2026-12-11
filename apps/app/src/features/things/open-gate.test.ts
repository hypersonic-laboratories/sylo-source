import { describe, expect, it } from "vitest";

import { HOLD_MS, openGate } from "./open-gate";

function rig() {
  const state = { at: 0, path: "/things" };
  const gate = openGate(
    () => state.at,
    () => state.path,
  );
  return { state, gate };
}

describe("a row pressed twice in a row", () => {
  it("lets the first press through and refuses the second while the address has not changed", () => {
    const { state, gate } = rig();
    expect(gate.enter()).toBe(true);
    state.at = 40;
    expect(gate.enter()).toBe(false);
    state.at = 300;
    expect(gate.enter()).toBe(false);
  });

  it("lets the next press through once the address has moved on (the page it opened is there)", () => {
    const { state, gate } = rig();
    expect(gate.enter()).toBe(true);
    state.path = "/things/t-1";
    state.at = 200;
    expect(gate.enter()).toBe(true);
  });

  it("does not leave the rows dead when a navigation went nowhere", () => {
    const { state, gate } = rig();
    expect(gate.enter()).toBe(true);
    state.at = HOLD_MS + 1;
    expect(gate.enter()).toBe(true);
  });

  it("holds every press while a back is waiting to push, even after the address has changed", () => {
    const { state, gate } = rig();
    state.path = "/task/dev-run-3";
    expect(gate.enter()).toBe(true);
    gate.pin();
    state.path = "/things";
    state.at = 30;
    expect(gate.enter()).toBe(false);
    gate.unpin();
    expect(gate.enter()).toBe(true);
  });
});
