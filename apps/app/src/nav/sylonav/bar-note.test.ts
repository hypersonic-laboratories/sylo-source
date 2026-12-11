import { describe, expect, it } from "vitest";

import { displacedHint } from "@/nav/apps";

import { appsLoading, pinNote } from "./bar-note";

describe("what the bar says after a Pin", () => {
  it("says nothing when nothing moved, and who moved to the sidebar when a full dock gave a place up", () => {
    expect(pinNote(undefined, "bar")).toBeNull();
    expect(pinNote(undefined, "rail")).toBeNull();
    expect(pinNote("mepedia", "bar")).toBe(displacedHint("Mepedia", "bar"));
    expect(pinNote("tasks", "bar")).toBe(displacedHint("Tasks", "bar"));
  });

  it("says it plainly: no dash, never agent, assistant or bot", () => {
    for (const line of [pinNote("mepedia", "bar"), pinNote("mepedia", "rail"), appsLoading()]) {
      expect(line).not.toMatch(/[\u2013\u2014]|\b(agent|assistant|bot)\b/i);
    }
  });
});
