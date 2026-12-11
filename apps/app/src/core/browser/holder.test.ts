// Whose hold a held task is, from one screen's side: the one function every surface words a hold by.
import { describe, expect, it } from "vitest";
import { heldElsewhereWord, holderOf, holderOfHold } from "./holder.ts";

const ME = "AAAAAAAAAAAAAAAAAAAAAA";
const OTHER = "BBBBBBBBBBBBBBBBBBBBBB";

describe("holderOf", () => {
  it("is none for a run that is not held, whoever it names", () => {
    expect(holderOf(undefined, ME)).toBe("none");
    expect(holderOf({}, ME)).toBe("none");
    expect(holderOf({ heldBy: OTHER }, ME)).toBe("none");
  });

  it("is mine / other by the screen the run names", () => {
    expect(holderOf({ control: "person", heldBy: ME }, ME)).toBe("mine");
    expect(holderOf({ control: "person", heldBy: OTHER }, ME)).toBe("other");
  });

  it("is unknown for a hold that names no screen (made before the run named its holder, or an edge that does not speak it)", () => {
    expect(holderOf({ control: "person" }, ME)).toBe("unknown");
  });

  it("reads a task as this device keeps it the same way", () => {
    expect(holderOfHold(undefined, ME)).toBe("none");
    expect(holderOfHold(null, ME)).toBe("none");
    expect(holderOfHold({ by: ME }, ME)).toBe("mine");
    expect(holderOfHold({ by: OTHER }, ME)).toBe("other");
    expect(holderOfHold({}, ME)).toBe("unknown");
  });

  it("has the words for another screen's hold", () => {
    expect(heldElsewhereWord()).toBe("Held on another screen");
  });
});
