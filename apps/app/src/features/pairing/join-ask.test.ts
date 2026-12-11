// What an ask heard in the desktop app does (backend API spec, rule 156): it puts the sheet up and, while the person looks elsewhere, a
// notification that says only that a device asks; never anything that approves, and nothing over an approving screen already open.
import { describe, expect, it } from "vitest";
import type { DesktopNotice } from "../../core/desktop/hands-commands.ts";
import { heardOnDesktop, joinAsk } from "./join-ask.ts";

describe("an ask heard in the desktop app", () => {
  function deps(place: "busy" | "none" | "screen", looking: boolean) {
    const shown: DesktopNotice[] = [];
    return { shown, deps: { place: () => place, looking: () => looking, show: (notice: DesktopNotice) => shown.push(notice), name: "Hedgie" } };
  }

  it("puts the sheet up, and tells the system while the person looks elsewhere, with words that say only that a device asks", () => {
    joinAsk.done();
    const away = deps("none", false);
    heardOnDesktop(5, away.deps);
    expect(joinAsk.get()).toEqual({ at: 5 });
    expect(away.shown).toEqual([{ kind: "card", title: "Hedgie", body: "A device wants to join your Sylo", chat: "main" }]);
    // a second ask while the sheet is up keeps the sheet it is
    heardOnDesktop(6, deps("none", true).deps);
    expect(joinAsk.get()).toEqual({ at: 5 });
    joinAsk.done();
    const looking = deps("none", true);
    heardOnDesktop(7, looking.deps);
    expect(joinAsk.get()).toEqual({ at: 7 });
    expect(looking.shown).toEqual([]);
    joinAsk.done();
  });

  it("takes its sheet away once the backend holds no ask, unless the person has begun with it", () => {
    joinAsk.done();
    heardOnDesktop(8, deps("none", true).deps);
    joinAsk.cleared();
    expect(joinAsk.get()).toEqual({ at: undefined });
    heardOnDesktop(9, deps("none", true).deps);
    joinAsk.engage(true);
    joinAsk.cleared();
    expect(joinAsk.get()).toEqual({ at: 9 });
    joinAsk.done();
    // a sheet that is closed forgets that it was begun with
    heardOnDesktop(10, deps("none", true).deps);
    joinAsk.cleared();
    expect(joinAsk.get()).toEqual({ at: undefined });
  });

  it("opens nothing over an approving screen that is open or busy: the person is approving there", () => {
    for (const place of ["busy", "screen"] as const) {
      const one = deps(place, false);
      heardOnDesktop(9, one.deps);
      expect(joinAsk.get()).toEqual({ at: undefined });
      expect(one.shown).toEqual([]);
    }
  });
});
