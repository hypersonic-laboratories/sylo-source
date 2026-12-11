import { describe, expect, it } from "vitest";

import { byOwnOrder, dropped, FRESH, placeOf, readKept, sectionName } from "./code-sidebar";

const withSection = { ...FRESH, sections: [{ id: "a", name: "hello world", keys: ["s2"] }] };

describe("Code's sidebar groups", () => {
  it("places a session: pinned, in a section, or Recents", () => {
    const state = { ...withSection, pinned: ["s1"] };
    expect(placeOf(state, "s1")).toBe("pinned");
    expect(placeOf(state, "s2")).toEqual({ section: "a" });
    expect(placeOf(state, "s3")).toBe("recents");
  });

  it("moves a dropped session out of where it was: one place at a time", () => {
    const pinned = dropped(withSection, "s2", "pinned");
    expect(pinned.pinned).toEqual(["s2"]);
    expect(pinned.sections[0]?.keys).toEqual([]);
    const back = dropped(pinned, "s2", { section: "a" });
    expect(back.pinned).toEqual([]);
    expect(back.sections[0]?.keys).toEqual(["s2"]);
    const recents = dropped(back, "s2", "recents");
    expect(recents.sections[0]?.keys).toEqual([]);
    expect(recents.sort).toBe("updated");
  });

  it("drops onto a row of Recents to stand before it, in the person's own order", () => {
    const state = dropped(FRESH, "s3", "recents", "s1");
    expect(state.sort).toBe("manual");
    expect(state.order).toEqual(["s3"]);
    const list = [{ key: "s1" }, { key: "s2" }, { key: "s3" }];
    expect(byOwnOrder(list, ["s3", "s1"]).map((s) => s.key)).toEqual(["s3", "s1", "s2"]);
  });

  it("keeps a section's name to one line and refuses a blank one", () => {
    expect(sectionName("  hello\n  world ")).toBe("hello world");
    expect(sectionName("   ")).toBeNull();
    expect(sectionName("x".repeat(200))?.length).toBe(60);
  });

  it("reads back what it kept, and the fresh state from anything else", () => {
    expect(readKept(undefined)).toEqual(FRESH);
    expect(readKept("not json")).toEqual(FRESH);
    const kept = readKept(JSON.stringify({ organize: "list", sort: "manual", pinned: ["a", 3], sections: [{ id: "x", name: "n", keys: ["k"] }, { bad: 1 }] }));
    expect(kept.organize).toBe("list");
    expect(kept.sort).toBe("manual");
    expect(kept.pinned).toEqual(["a"]);
    expect(kept.sections).toEqual([{ id: "x", name: "n", keys: ["k"] }]);
  });
});
