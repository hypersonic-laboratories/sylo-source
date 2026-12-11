// The iOS system tab bar's numbers and rules (./systemBar.ts): what the shell, Chat and the call nav read of the bar UIKit draws.
import { describe, expect, test } from "vitest";

import { RELEASE } from "../release";
import {
  chatBarBottom,
  firstShellSeen,
  fitsSystemBar,
  frontRoute,
  insetFromAccessory,
  type ShellSeen,
  SYSTEM_BAR,
  seeShellRoute,
  surestFront,
  systemAccessoryHidden,
  systemBadge,
  systemBarItems,
  systemBarRow,
  systemBarScheme,
  systemTabLabel,
} from "./systemBar";
import { ALL_TABS, buildTabs } from "./tab-table";

describe("the system bar's tabs", () => {
  test("two to five fit; one is no bar, and a sixth would make UIKit add a More tab", () => {
    expect([1, 2, 5, 6].map(fitsSystemBar)).toEqual([false, true, true, false]);
  });

  test("this build's bar fits it, so iOS draws the system bar", () => {
    const table = buildTabs(ALL_TABS, { tabs: RELEASE.tabs, accessory: RELEASE.chat.accessory });
    expect(fitsSystemBar(table.tabs.length)).toBe(true);
  });
});

describe("the bar's side inset", () => {
  test("is half of what the accessory leaves of the window, in device pixels at 3x", () => {
    expect(insetFromAccessory(360, 402)).toBe(21);
    expect(insetFromAccessory(351, 393.5)).toBeCloseTo(64 / 3, 5);
  });

  test("says nothing before the accessory has a width, or when it fills the window", () => {
    expect(insetFromAccessory(0, 402)).toBeNull();
    expect(insetFromAccessory(402, 402)).toBeNull();
  });

  test("says nothing of a width that is the accessory mid-layout: the composer is padded by this inset on both sides and would have none left", () => {
    // the bug: a few points of width (the accessory opening or squeezed) gave an inset of 190 pt on a 402 pt window, and Chat's composer drew 22 pt wide
    expect(insetFromAccessory(22, 402)).toBeNull();
    expect(insetFromAccessory(120, 402)).toBeNull();
    // a bar half the window wide still counts
    expect(insetFromAccessory(201, 402)).toBeCloseTo(302 / 3, 5);
  });
});

describe("Chat's bottom on the system bar", () => {
  const iPhone = { windowBottom: 34, onSystemBar: true };

  test("before the safe area has the bar, it takes the inset last measured on this device", () => {
    expect(chatBarBottom({ ...iPhone, safeBottom: 34, measured: null, remembered: 84 })).toBe(84);
  });

  test("on a first launch, the window's inset plus a standard bar", () => {
    expect(chatBarBottom({ ...iPhone, safeBottom: 34, measured: null, remembered: null })).toBe(34 + SYSTEM_BAR.standardHeight);
  });

  test("once the bar's inset comes, that is the bottom", () => {
    expect(chatBarBottom({ ...iPhone, safeBottom: 84, measured: null, remembered: 80 })).toBe(84);
  });

  test("the smallest inset measured wins, so a larger one never lifts the composer off the bar", () => {
    expect(chatBarBottom({ ...iPhone, safeBottom: 130, measured: 84, remembered: 84 })).toBe(84);
  });

  test("off the system bar (Android, the web, an iPad) it is the safe area as it is", () => {
    expect(chatBarBottom({ safeBottom: 24, windowBottom: 24, measured: null, remembered: 84, onSystemBar: false })).toBe(24);
  });
});

describe("the call nav's row on iOS", () => {
  test("takes the bar's footprint: its edges, 62 tall, a 62 pill 9 beside it, 12 into the home inset", () => {
    expect(systemBarRow({ safeBottom: 34, width: 402, inset: 21 })).toEqual({ side: 21, bar: 62, circle: 62, gap: 9, bottom: 22, rowW: 360 });
  });

  test("keeps off the bottom edge on a home-button iPhone", () => {
    expect(systemBarRow({ safeBottom: 0, width: 375, inset: 21 }).bottom).toBe(8);
  });
});

describe("the system accessory", () => {
  test("shows only after the bar's first layout, on a tab that takes it, while something is happening", () => {
    expect(systemAccessoryHidden({ laidOut: true, tabTakesIt: true, active: true })).toBe(false);
    expect(systemAccessoryHidden({ laidOut: false, tabTakesIt: true, active: true })).toBe(true);
    expect(systemAccessoryHidden({ laidOut: true, tabTakesIt: false, active: true })).toBe(true);
    expect(systemAccessoryHidden({ laidOut: true, tabTakesIt: true, active: false })).toBe(true);
  });
});

describe("a badge on the system bar", () => {
  test("is a count, after the first layout, never the empty dot", () => {
    expect(systemBadge("3", true)).toBe("3");
    expect(systemBadge("3", false)).toBeNull();
    expect(systemBadge("", true)).toBeNull();
    expect(systemBadge(null, true)).toBeNull();
  });

  test("is spoken with the tab's name", () => {
    expect(systemTabLabel("Chat", "chat", "3")).toBe("Chat, 3 waiting on you");
    expect(systemTabLabel("Chat", "chat", null)).toBe("Chat");
    expect(systemTabLabel("Tasks", "tasks", "2")).toBe("Tasks, 2 in progress");
  });
});

describe("the bar's colour scheme", () => {
  test("inherits until the bar has drawn, then follows a forced Light or Dark", () => {
    expect(systemBarScheme(false, "dark", "dark")).toBe("inherit");
    expect(systemBarScheme(true, "system", "dark")).toBe("inherit");
    expect(systemBarScheme(true, "light", "light")).toBe("light");
  });
});

describe("the system bar's items: the app in front is always one of them", () => {
  const four = ["chat", "things", "feed", "ideas"];
  const five = [...four, "mepedia"];

  test("the docked apps alone while a docked app is in front and nothing was opened from the sidebar", () => {
    expect(systemBarItems(five, "feed", null)).toEqual({ items: five, slot: null, more: null });
    expect(systemBarItems(five, null, null)).toEqual({ items: five, slot: null, more: null });
  });

  test("an app not docked in front takes the slot after the docked ones, and keeps it when you go back to a docked app", () => {
    expect(systemBarItems(four, "remote", null)).toEqual({ items: [...four, "remote"], slot: "remote", more: null });
    expect(systemBarItems(four, "chat", "remote")).toEqual({ items: [...four, "remote"], slot: "remote", more: null });
    expect(systemBarItems(four, "hub", "remote")).toEqual({ items: [...four, "hub"], slot: "hub", more: null });
  });

  test("never a sixth item: with a full dock the slot borrows the last place only while its app is in front", () => {
    expect(systemBarItems(five, "apps", null)).toEqual({ items: [...four, "apps"], slot: "apps", more: "apps" });
    expect(systemBarItems(five, "chat", "apps")).toEqual({ items: five, slot: "apps", more: null });
    expect(systemBarItems(five, "mepedia", "apps")).toEqual({ items: five, slot: "apps", more: null });
    for (const front of [...five, "remote", "hub", "apps", "today"]) {
      expect(systemBarItems([...five, "library"], front, "remote").items.length).toBeLessThanOrEqual(SYSTEM_BAR.maxTabs);
      expect(systemBarItems([...five, "library"], front, "remote").items).toContain(front);
    }
  });

  test("an app that is docked now leaves the slot", () => {
    expect(systemBarItems([...four, "remote"], "chat", "remote")).toEqual({ items: [...four, "remote"], slot: null, more: null });
  });
});

describe("the route in front, off the shell's own route", () => {
  const known = new Set(["chat", "things", "remote", "apps"]);

  test("the navigator's index, or the router's first route before the navigator has one (the tab router rehydrates it so)", () => {
    expect(frontRoute({ state: { index: 1, routes: [{ name: "chat" }, { name: "remote" }] } }, null, known)).toBe("remote");
    expect(frontRoute({ state: { routes: [{ name: "apps" }] } }, null, known)).toBe("apps");
    expect(frontRoute({ state: { routes: [{ name: "things" }, { name: "chat" }] } }, null, known)).toBe("things");
  });

  test("a screen just asked for wins over a state not caught up; the params' screen with no ask pending says nothing (it stays on the route for good)", () => {
    expect(frontRoute({ state: { index: 0, routes: [{ name: "chat" }] }, params: { screen: "remote" } }, "remote", known)).toBe("remote");
    expect(frontRoute({ params: { screen: "remote" } }, "remote", known)).toBe("remote");
    expect(frontRoute({ params: { screen: "remote" } }, null, known)).toBeNull();
  });

  test("none for nothing said, or a route the bar has no trigger for (a stale link), whose ask the navigator drops", () => {
    expect(frontRoute({}, null, known)).toBeNull();
    expect(frontRoute({ state: { routes: [] } }, null, known)).toBeNull();
    expect(frontRoute({ state: { routes: [{ name: "today" }] } }, null, known)).toBeNull();
    expect(frontRoute({ state: { index: 0, routes: [{ name: "chat" }] } }, "today", known)).toBe("chat");
  });
});

describe("the shell's route seen again", () => {
  const chat = { index: 0, routes: [{ name: "chat" }, { name: "remote" }] };
  const remote = { ...chat, index: 1 };

  test("new params asking for a screen are an ask, until a state moves (where the route carries one)", () => {
    const first = { params: undefined, state: chat, asked: null };
    const asked = seeShellRoute(first, { params: { screen: "remote" }, state: chat }, "chat");
    expect(asked.asked).toBe("remote");
    // the same route again, the address not there yet: nothing changes
    expect(seeShellRoute(asked, { params: asked.params, state: chat }, "chat")).toBe(asked);
    // the state catches up: the ask is settled, and the state says the same
    const settled = seeShellRoute(asked, { params: asked.params, state: remote }, "chat");
    expect(settled.asked).toBeNull();
    expect(frontRoute({ state: remote }, settled.asked, new Set(["chat", "remote"]))).toBe("remote");
  });

  test("a state that moves on its own (a tab press, a navigation inside the shell) asks nothing", () => {
    const params = { screen: "remote" };
    expect(seeShellRoute({ params, state: chat, asked: null }, { params, state: remote }).asked).toBeNull();
  });

  // The router hands a screen its route without the navigator's state (useRouteCache), so on a phone no state ever moves: the address answers an ask.
  test("an ask is dropped once the address says its screen, or has moved to another", () => {
    const params = { screen: "remote" };
    const asked = seeShellRoute({ params: undefined, state: undefined, asked: null }, { params }, "chat");
    expect(asked).toMatchObject({ asked: "remote", askedOver: "chat" });
    // a render later the address says it
    const answered = seeShellRoute(asked, { params }, "remote");
    expect(answered.asked).toBeNull();
    // and it stays dropped, the same object from then on (no render loop)
    expect(seeShellRoute(answered, { params }, "remote")).toBe(answered);
    expect(seeShellRoute(answered, { params }, "things")).toBe(answered);
    // overtaken: the address went somewhere else instead
    expect(seeShellRoute(asked, { params }, "things").asked).toBeNull();
  });

  test("params asking for the screen the address already shows are no ask; nor are params that ask for none", () => {
    expect(seeShellRoute({ params: undefined, state: undefined, asked: null }, { params: { screen: "chat" } }, "chat").asked).toBeNull();
    expect(seeShellRoute({ params: undefined, state: undefined, asked: "remote", askedOver: "chat" }, { params: {} }, "chat").asked).toBeNull();
  });

  test("first seen: a launch into a link is an ask until the address knows the app; a launch the address already shows is none", () => {
    expect(firstShellSeen({ params: { screen: "remote" } }, null)).toMatchObject({ asked: "remote", askedOver: null });
    expect(firstShellSeen({ params: { screen: "chat" } }, "chat").asked).toBeNull();
    expect(firstShellSeen({}, "chat").asked).toBeNull();
  });
});

// On a phone, an import from another app sent the person to Chat (a navigation from outside the shell), they opened Mepedia from the sidebar, and
// the bar showed UIKit's own More tab, with a black page listing Drive and Mepedia. The shell still took Chat for the route in front, so the bar's items were the
// five docked apps and Mepedia, in front, was a sixth.
describe("the bar never holds a sixth tab: a screen asked for from outside the shell does not stand as the route in front for good", () => {
  const docked = ["chat", "ideas", "feed", "things", "library"];
  const known = new Set([...docked, "mepedia"]);
  /** A render of the shell: the route as the router hands it (params only, no state), the address's route, and what was seen before. */
  const render = (seen: ShellSeen, params: object | undefined, address: string | null, held: string | null) => {
    const now = seeShellRoute(seen, { params }, address);
    const front = surestFront(frontRoute({ params }, now.asked, known), address, known);
    return { now, front, bar: systemBarItems(docked, front, held) };
  };

  test("an import opens Chat, then Mepedia is opened inside the shell: Mepedia takes the last spot, and the bar holds five", () => {
    const toChat = { screen: "chat" };
    // on Ideas; the import's sheet sends you to Chat (new params on the shell's route), and the navigator is there in this render
    let step = render(firstShellSeen({}, "ideas"), toChat, "ideas", null);
    expect(step.front).toBe("chat");
    // the address says Chat a render later: the ask is answered
    step = render(step.now, toChat, "chat", step.bar.slot);
    expect(step.now.asked).toBeNull();
    // Mepedia from the sidebar: a navigation inside the shell, so the shell's params still say Chat
    step = render(step.now, toChat, "mepedia", step.bar.slot);
    expect(step.front).toBe("mepedia");
    expect(step.bar.items).toEqual(["chat", "ideas", "feed", "things", "mepedia"]);
    expect(step.bar.items).toHaveLength(5);
    // back to Drive by its place in the bar: the dock has its five again
    step = render(step.now, toChat, "library", step.bar.slot);
    expect(step.bar.items).toEqual(docked);
  });

  test("whatever was asked for from outside, and wherever you go after, the route in front is one of at most five items", () => {
    for (const askedFor of [...docked, "mepedia"]) {
      const params = { screen: askedFor };
      let step = render(firstShellSeen({}, "chat"), params, "chat", null);
      step = render(step.now, params, askedFor, step.bar.slot);
      for (const next of [...docked, "mepedia", "chat", "mepedia", "library"]) {
        step = render(step.now, params, next, step.bar.slot);
        expect(step.front, `${askedFor} then ${next}`).toBe(next);
        expect(step.bar.items, `${askedFor} then ${next}`).toContain(next);
        expect(step.bar.items.length, `${askedFor} then ${next}`).toBeLessThanOrEqual(5);
      }
    }
  });
});

describe("the route in front, made sure of", () => {
  const known = new Set(["chat", "things", "feed", "ideas", "mepedia", "code"]);
  test("takes the navigator's when it has one, and the address's app when it doesn't, so a full dock still lends the slot", () => {
    expect(surestFront("feed", "code", known)).toBe("feed");
    expect(surestFront(null, "code", known)).toBe("code");
    expect(surestFront(null, "settings", known)).toBeNull();
    expect(surestFront(null, null, known)).toBeNull();
    const docked = ["chat", "things", "feed", "ideas", "mepedia"];
    expect(systemBarItems(docked, surestFront(null, "code", known), null).items).toEqual(["chat", "things", "feed", "ideas", "code"]);
  });
});
