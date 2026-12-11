// The sidebar's Apps as one list (./apps-order.ts): which app a drop moved, and whether it now lives on the bar or in the sidebar. The move itself is
// nav/apps.ts `place` (its own tests hold the bar's room, Main chat's place and what a full bar gives up).
import { describe, expect, it } from "vitest";
import { moveKey } from "@/features/things/order";
import { place } from "@/nav/apps";

import { dropOf, keysOf, movedKey, RULE } from "./apps-order";

const P = { tabbar: ["chat", "ideas", "feed", "things", "library"], sidebar: ["mepedia"], hidden: [] } as never;
const APPS = ["chat", "ideas", "feed", "things", "library", "mepedia"] as never;

describe("the sidebar's Apps as one list", () => {
  it("is the bar's apps, the hairline, then the sidebar's", () => {
    expect(keysOf(P)).toEqual(["chat", "ideas", "feed", "things", "library", RULE, "mepedia"]);
    expect(keysOf({ tabbar: ["chat"], sidebar: [] } as never)).toEqual(["chat", RULE]);
  });

  it("names the app a drop moved, whichever way and however far, and never the hairline", () => {
    const keys = keysOf(P);
    const still = (key: string | undefined) => key === RULE || key === "chat";
    for (let from = 0; from < keys.length; from++) {
      // the hairline and Main chat are never lifted
      if (still(keys[from])) continue;
      for (let to = 0; to < keys.length; to++) {
        if (to === from) continue;
        const moved = movedKey(keys, moveKey(keys, from, to));
        // two apps side by side that passed each other: either's move, the order is the same
        const either = Math.abs(from - to) === 1 && !still(keys[to]) ? [keys[from], keys[to]] : [keys[from]];
        expect(either, `${from}→${to}`).toContain(moved);
      }
    }
    // nothing moved: no key
    expect(movedKey(keys, keys)).toBeNull();
    // the hairline's neighbour stepped over it (a screen reader's Move down): the app moved, not the hairline
    expect(movedKey(keys, moveKey(keys, 4, 5))).toBe("library");
    expect(movedKey(keys, moveKey(keys, 6, 5))).toBe("mepedia");
  });

  it("says where the app now lives: its place on the bar, or under the hairline", () => {
    const keys = keysOf(P);
    expect(dropOf(moveKey(keys, 2, 1), "feed")).toEqual({ group: "tabbar", at: 1 });
    expect(dropOf(moveKey(keys, 2, 6), "feed")).toEqual({ group: "sidebar", at: 1 });
    expect(dropOf(moveKey(keys, 4, 5), "library")).toEqual({ group: "sidebar", at: 0 });
    expect(dropOf(moveKey(keys, 6, 3), "mepedia")).toEqual({ group: "tabbar", at: 3 });
  });

  it("with the move itself: off the bar, back on, and Main chat keeps the first place whatever is dropped over it", () => {
    const keys = keysOf(P);
    // Drive under the hairline
    const off = dropOf(moveKey(keys, 4, 5), "library");
    const a = place(APPS, P, "library" as never, off.group, off.at).placement;
    expect(a.tabbar).toEqual(["chat", "ideas", "feed", "things"]);
    expect(a.sidebar).toEqual(["library", "mepedia"]);
    // Mepedia onto the bar, which has room again
    const on = dropOf(moveKey(keysOf(a), 6, 2), "mepedia");
    const b = place(APPS, a, "mepedia" as never, on.group, on.at).placement;
    expect(b.tabbar).toEqual(["chat", "ideas", "mepedia", "feed", "things"]);
    // dropped above Main chat: it lands second
    const top = dropOf(moveKey(keys, 3, 0), "things");
    expect(place(APPS, P, "things" as never, top.group, top.at).placement.tabbar).toEqual(["chat", "things", "ideas", "feed", "library"]);
    // a full bar gives up the app whose place was taken
    const full = dropOf(moveKey(keys, 6, 2), "mepedia");
    const swapped = place(APPS, P, "mepedia" as never, full.group, full.at);
    expect(swapped.placement.tabbar).toEqual(["chat", "ideas", "mepedia", "things", "library"]);
    expect(swapped.displaced).toBe("feed");
  });
});
