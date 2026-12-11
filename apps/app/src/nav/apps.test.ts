import { afterEach, describe, expect, it } from "vitest";
import { addApp, entriesOf, keepApp, placeApp, valid } from "@/apps/places";
import { type PodApp, resetPodApps, setPodApps } from "@/apps/registry";

import {
  type AppId,
  appsFor,
  defaultPlacement,
  displacedHint,
  fromEntries,
  groupOf,
  isBuiltIn,
  menuKeys,
  normalize,
  type Placement,
  place,
  recordId,
  samePlacement,
  sidebarList,
  TAB_BAR_MAX,
  toEntries,
} from "./apps";

const APPS: AppId[] = ["chat", "things", "feed", "ideas", "mepedia", "library"];
const BASE: Placement = { tabbar: ["chat", "things", "feed", "ideas", "mepedia"], sidebar: ["library"], hidden: [] };
const every = (p: Placement) => [...p.tabbar, ...p.sidebar, ...p.hidden];

describe("defaultPlacement", () => {
  it("puts the first five in the tab bar and the rest in the sidebar", () => {
    expect(defaultPlacement(APPS, null)).toEqual(BASE);
  });

  it("follows the order a person had already set, Main chat first whatever it said", () => {
    const p = defaultPlacement(APPS, ["feed", "library", "chat", "mepedia", "things", "ideas"]);
    expect(p.tabbar).toEqual(["chat", "feed", "library", "mepedia", "things"]);
    expect(p.sidebar).toEqual(["ideas"]);
  });

  it("ignores ids this build lacks and a tab named twice", () => {
    const p = defaultPlacement(APPS, ["today", "ideas", "ideas", "chat"]);
    expect(p.tabbar).toEqual(["chat", "ideas", "things", "feed", "mepedia"]);
    expect(p.sidebar).toEqual(["library"]);
  });

  it("fills a build with fewer apps than the bar holds", () => {
    expect(defaultPlacement(["chat", "feed"], null)).toEqual({ tabbar: ["chat", "feed"], sidebar: [], hidden: [] });
  });
});

describe("normalize", () => {
  it("keeps one place for each app, the first group that names it", () => {
    const p = normalize(APPS, { tabbar: ["chat", "feed"], sidebar: ["feed", "things", "ideas"], hidden: ["ideas", "mepedia"] });
    expect(p).toEqual({ tabbar: ["chat", "feed"], sidebar: ["things", "ideas", "library"], hidden: ["mepedia"] });
    expect(every(p).sort()).toEqual([...APPS].sort());
  });

  it("holds Main chat first in the bar, wherever it was put", () => {
    expect(normalize(APPS, { tabbar: ["feed"], sidebar: ["chat"] }).tabbar).toEqual(["chat", "feed"]);
    expect(normalize(APPS, { hidden: ["chat"] }).tabbar[0]).toBe("chat");
  });

  it("sends the sixth app of an over-full bar to the front of the sidebar", () => {
    const p = normalize(APPS, { tabbar: ["chat", "things", "feed", "ideas", "mepedia", "library"], sidebar: [] });
    expect(p.tabbar).toHaveLength(TAB_BAR_MAX);
    expect(p.sidebar).toEqual(["library"]);
  });

  it("drops ids this build lacks and places a new app at the end of the sidebar", () => {
    const p = normalize(APPS, { tabbar: ["chat", "today" as AppId], sidebar: ["library"] });
    expect(p.tabbar).toEqual(["chat"]);
    expect(p.sidebar).toEqual(["library", "things", "feed", "ideas", "mepedia"]);
  });
});

describe("the record", () => {
  const entries = [
    { app: "chat", place: "tab" },
    { app: "tasks", place: "tab" },
    { app: "feed", place: "sidebar" },
    { app: "ideas", place: "hidden" },
    { app: "mepedia", place: "tab" },
    { app: "library", place: "sidebar" },
  ] as const;
  it("reads places in the record's order, Tasks under its record name", () => {
    expect(fromEntries(APPS, entries)).toEqual({ tabbar: ["chat", "things", "mepedia"], sidebar: ["feed", "library"], hidden: ["ideas"] });
    expect(recordId("things")).toBe("tasks");
  });
  it("writes back what it read, and keeps an app this build lacks where it was", () => {
    const p = fromEntries(APPS, entries);
    expect(toEntries(APPS, p, entries)).toEqual([
      { app: "chat", place: "tab" },
      { app: "tasks", place: "tab" },
      { app: "mepedia", place: "tab" },
      { app: "feed", place: "sidebar" },
      { app: "library", place: "sidebar" },
      { app: "ideas", place: "hidden" },
    ]);
    const withNewer = [...entries.slice(0, 3), { app: "newer", place: "sidebar" as const }, ...entries.slice(3)];
    expect(
      toEntries(APPS, fromEntries(APPS, withNewer), withNewer)
        .filter((e) => e.place === "sidebar")
        .map((e) => e.app),
    ).toEqual(["feed", "newer", "library"]);
  });
  it("never writes a bar of more than five when an app this build lacks holds one of its places (rule 4)", () => {
    const record = [
      { app: "chat", place: "tab" },
      { app: "tasks", place: "tab" },
      { app: "newer", place: "tab" },
      { app: "feed", place: "tab" },
      { app: "ideas", place: "tab" },
      { app: "mepedia", place: "sidebar" },
      { app: "library", place: "sidebar" },
    ] as const;
    const read = fromEntries(APPS, record);
    expect(read.tabbar).toEqual(["chat", "things", "feed", "ideas"]);
    expect(read.reserved).toBe(1);
    // the bar is full for this build: Mepedia dropped on it takes the last place and the bar's last app gives way, while `newer` stays
    const moved = place(APPS, read, "mepedia", "tabbar");
    expect(moved.displaced).toBe("ideas");
    const written = toEntries(APPS, moved.placement, record);
    const tab = written.filter((e) => e.place === "tab").map((e) => e.app);
    expect(tab).toEqual(["chat", "tasks", "newer", "feed", "mepedia"]);
    expect(written.filter((e) => e.place === "sidebar").map((e) => e.app)).toEqual(["ideas", "library"]);
    expect(tab.length).toBeLessThanOrEqual(TAB_BAR_MAX);
    expect(written.map((e) => e.app).sort()).toEqual(record.map((e) => e.app).sort());
  });
  it("leaves a bar whose other places all belong to apps this build lacks as it is", () => {
    const record = [
      { app: "chat", place: "tab" },
      { app: "n1", place: "tab" },
      { app: "n2", place: "tab" },
      { app: "n3", place: "tab" },
      { app: "n4", place: "tab" },
      { app: "feed", place: "sidebar" },
    ] as const;
    const read = fromEntries(APPS, record);
    expect(read.tabbar).toEqual(["chat"]);
    expect(place(APPS, read, "things", "tabbar").placement).toBe(read);
  });
  it("writes every app once, even from a placement that knows nothing of the unknown ones (a window decides how many it draws, the record no longer caps them)", () => {
    const record = [
      { app: "chat", place: "tab" },
      { app: "newer", place: "tab" },
      { app: "tasks", place: "sidebar" },
      { app: "feed", place: "sidebar" },
    ] as const;
    const stale: Placement = { tabbar: ["chat", "things", "feed", "ideas", "mepedia"], sidebar: [], hidden: ["library"] };
    const written = toEntries(APPS, stale, record);
    expect(written.map((e) => e.app).sort()).toEqual(["chat", "feed", "ideas", "library", "mepedia", "newer", "tasks"]);
  });
  it("makes a record without Main chat whole", () => {
    expect(fromEntries(APPS, [{ app: "feed", place: "sidebar" }]).tabbar[0]).toBe("chat");
  });
});

describe("place", () => {
  it("moves an app to the sidebar and keeps every app once", () => {
    const { placement, displaced } = place(APPS, BASE, "feed", "sidebar");
    expect(placement.tabbar).toEqual(["chat", "things", "ideas", "mepedia"]);
    expect(placement.sidebar).toEqual(["library", "feed"]);
    expect(displaced).toBeNull();
    expect(every(placement).sort()).toEqual([...APPS].sort());
  });

  it("places an app at a place of its group", () => {
    expect(place(APPS, BASE, "mepedia", "sidebar", 0).placement.sidebar).toEqual(["mepedia", "library"]);
    expect(place(APPS, BASE, "mepedia", "tabbar", 1).placement.tabbar).toEqual(["chat", "mepedia", "things", "feed", "ideas"]);
  });

  it("never moves Main chat and never puts anything before it", () => {
    expect(place(APPS, BASE, "chat", "sidebar").placement).toBe(BASE);
    expect(place(APPS, BASE, "chat", "hidden").placement).toBe(BASE);
    expect(place(APPS, BASE, "feed", "tabbar", 0).placement.tabbar[0]).toBe("chat");
  });

  it("hides an app", () => {
    const { placement } = place(APPS, BASE, "ideas", "hidden");
    expect(placement.hidden).toEqual(["ideas"]);
    expect(placement.tabbar).not.toContain("ideas");
  });

  it("swaps with the app under the slot on a full tab bar, which goes where the dragged one came from", () => {
    const from: Placement = { tabbar: BASE.tabbar, sidebar: ["library", "today" as AppId], hidden: [] };
    const { placement, displaced } = place([...APPS, "today"], from, "today" as AppId, "tabbar", 3);
    expect(placement.tabbar).toEqual(["chat", "things", "feed", "today", "mepedia"]);
    expect(displaced).toBe("ideas");
    expect(placement.sidebar).toEqual(["library", "ideas"]);
  });

  it("sends the displaced app to the top of the sidebar when the dragged one came from Not shown", () => {
    const from: Placement = { tabbar: BASE.tabbar, sidebar: ["library"], hidden: ["feed"] };
    const { placement, displaced } = place(APPS, { ...from, tabbar: ["chat", "things", "ideas", "mepedia", "library"], sidebar: [] }, "feed", "tabbar", 2);
    expect(displaced).toBe("ideas");
    expect(placement.tabbar).toEqual(["chat", "things", "feed", "mepedia", "library"]);
    expect(placement.sidebar).toEqual(["ideas"]);
    expect(placement.hidden).toEqual([]);
  });

  it("makes the bar's last app give way when no slot is named (the menu), and never the first slot", () => {
    const { placement, displaced } = place(APPS, BASE, "library", "tabbar");
    expect(displaced).toBe("mepedia");
    expect(placement.tabbar).toEqual(["chat", "things", "feed", "ideas", "library"]);
    expect(place(APPS, BASE, "library", "tabbar", 0).placement.tabbar[0]).toBe("chat");
  });

  it("reorders inside the bar without displacing anything", () => {
    const { placement, displaced } = place(APPS, BASE, "mepedia", "tabbar", 1);
    expect(displaced).toBeNull();
    expect(placement.tabbar).toEqual(["chat", "mepedia", "things", "feed", "ideas"]);
  });

  it("changes nothing for an app it does not have", () => {
    expect(place(APPS, BASE, "today" as AppId, "sidebar").placement).toBe(BASE);
  });

  it("leaves the placement it was given as it was", () => {
    const copy = structuredClone(BASE);
    place(APPS, BASE, "feed", "hidden");
    expect(BASE).toEqual(copy);
  });
});

describe("samePlacement", () => {
  it("is true for the same places and false for any move, even a reorder", () => {
    expect(samePlacement(BASE, structuredClone(BASE))).toBe(true);
    expect(samePlacement(BASE, place(APPS, BASE, "feed", "sidebar").placement)).toBe(false);
    expect(samePlacement(BASE, place(APPS, BASE, "mepedia", "tabbar", 1).placement)).toBe(false);
    expect(samePlacement(BASE, place(APPS, BASE, "mepedia", "tabbar", 4).placement)).toBe(true);
  });
});

describe("groupOf", () => {
  it("names the group an app is in", () => {
    expect(groupOf(BASE, "feed")).toBe("tabbar");
    expect(groupOf(BASE, "library")).toBe("sidebar");
    expect(groupOf(BASE, "today")).toBeNull();
  });
});

describe("menuKeys", () => {
  it("offers Edit, where else it can go, and Hide, and never Uninstall for a built-in app", () => {
    expect(menuKeys("feed", "tabbar")).toEqual(["edit", "toSidebar", "toHidden"]);
    expect(menuKeys("library", "sidebar")).toEqual(["edit", "toTabbar", "toHidden"]);
    expect(menuKeys("ideas", "hidden")).toEqual(["edit", "toTabbar", "toSidebar"]);
  });

  it("gives Main chat no menu", () => {
    expect(menuKeys("chat", "tabbar")).toEqual([]);
  });
  it("offers Move up and Move down where the app has room inside its group (the bar's first place is Main chat's)", () => {
    expect(menuKeys("feed", "tabbar", { index: 2, count: 5 })).toEqual(["edit", "moveUp", "moveDown", "toSidebar", "toHidden"]);
    expect(menuKeys("things", "tabbar", { index: 1, count: 5 })).toEqual(["edit", "moveDown", "toSidebar", "toHidden"]);
    expect(menuKeys("mepedia", "tabbar", { index: 4, count: 5 })).toEqual(["edit", "moveUp", "toSidebar", "toHidden"]);
    expect(menuKeys("library", "sidebar", { index: 0, count: 1 })).toEqual(["edit", "toTabbar", "toHidden"]);
  });
});

describe("displacedHint", () => {
  it("names the app that moved", () => {
    expect(displacedHint("Mepedia", "bar")).toBe("The tab bar is full. Mepedia moves to your sidebar.");
  });
});

describe("sidebarList", () => {
  const P: Placement = { tabbar: ["chat", "things"], sidebar: ["library", "feed"], hidden: ["ideas"] };

  it("lists the tab bar's apps first, a hairline, then the sidebar's, on a phone as beside the page", () => {
    expect(sidebarList(P)).toEqual({ ids: ["chat", "things", "library", "feed"], rule: 2 });
  });

  it("has no hairline when either side is empty, and never lists Not shown", () => {
    expect(sidebarList({ ...P, sidebar: [] })).toEqual({ ids: ["chat", "things"], rule: null });
    expect(sidebarList({ ...P, tabbar: [] })).toEqual({ ids: ["library", "feed"], rule: null });
    expect(sidebarList(P).ids).not.toContain("ideas");
  });
});

describe("an installed app moves into and out of the tab bar", () => {
  // the apps the person has: what the build lists and the addable ones they added (the record), as `useApps().apps` derives them
  const installed = (added: readonly string[]) =>
    appsFor(
      ["chat", "things", "feed", "ideas", "mepedia", "library"],
      ["remote"],
      added.map((app) => ({ app, place: "sidebar" as const })),
    );

  it("lists an addable app once the person added it, and not before", () => {
    expect(installed([])).not.toContain("remote");
    expect(installed(["remote"])).toContain("remote");
  });

  it("moves Remote in and out through the rules, which take the installed list", () => {
    const apps = installed(["remote"]);
    const p: Placement = { tabbar: ["chat", "things", "feed", "ideas"], sidebar: ["mepedia", "library", "remote"], hidden: [] };
    const into = place(apps, p, "remote", "tabbar");
    expect(into.placement.tabbar).toEqual(["chat", "things", "feed", "ideas", "remote"]);
    expect(place(apps, into.placement, "remote", "sidebar").placement.tabbar).toEqual(["chat", "things", "feed", "ideas"]);
    // a full bar gives its last place up, never a sixth
    const full = place(apps, into.placement, "mepedia", "tabbar");
    expect(full.placement.tabbar).toHaveLength(TAB_BAR_MAX);
    expect(full.displaced).toBe("remote");
  });

  it("the bar names every app to the record by the record's id, so Pin takes every installed app into the tab bar", () => {
    const everyone = installed(["remote"]);
    for (const id of everyone) {
      if (id === "chat") continue;
      let entries = addApp(entriesOf(undefined), recordId(id));
      entries = placeApp(entries, recordId(id), "sidebar");
      const kept = keepApp(entries, recordId(id));
      expect(kept.entries.find((e) => e.app === recordId(id))?.place, `Pin ${id}`).toBe("tab");
      expect(valid(kept.entries), `Pin ${id}`).toBe(true);
    }
  });

  it("the bar's own id is not the record's for Tasks: handing the record the bar's id pins nothing", () => {
    const entries = placeApp(entriesOf(undefined), "tasks", "sidebar");
    expect(recordId("things")).toBe("tasks");
    expect(keepApp(entries, "things").entries).toEqual(entries);
    expect(keepApp(entries, recordId("things")).entries.find((e) => e.app === "tasks")?.place).toBe("tab");
  });
});

describe("one record, a phone's bar and a rail", () => {
  const NINE: AppId[] = ["chat", "things", "feed", "ideas", "mepedia", "library", "remote", "drive" as AppId, "hub" as AppId];
  const record = [
    { app: "chat", place: "tab" },
    { app: "tasks", place: "tab" },
    { app: "feed", place: "tab" },
    { app: "ideas", place: "tab" },
    { app: "mepedia", place: "tab" },
    { app: "library", place: "tab" },
    { app: "remote", place: "tab" },
  ] as const;
  const IDS: AppId[] = ["chat", "things", "feed", "ideas", "mepedia", "library", "remote"];
  const bar = { room: 5, draws: 5 };
  const rail = (room: number) => ({ room, draws: Number.POSITIVE_INFINITY });
  void NINE;

  it("draws five on a phone and says the rest are the sidebar's, still docked in the record", () => {
    const p = fromEntries(IDS, record, bar);
    expect(p.tabbar).toEqual(["chat", "things", "feed", "ideas", "mepedia"]);
    expect(p.sidebar).toEqual(["library", "remote"]);
    expect(p.overflow).toEqual(["library", "remote"]);
    expect(p.room).toBeUndefined();
  });

  it("draws every docked app on a rail, whatever its room, and keeps the room for what a Pin may fill", () => {
    const p = fromEntries(IDS, record, rail(9));
    expect(p.tabbar).toEqual(IDS);
    expect(p.sidebar).toEqual([]);
    expect(p.overflow).toBeUndefined();
    expect(p.room).toBe(9);
  });

  it("writes the apps a phone had no room for back as docked, so editing on a phone does not undo a desktop's dock", () => {
    const p = fromEntries(IDS, record, bar);
    const unpinned = place(IDS, p, "feed", "hidden").placement;
    const written = toEntries(IDS, unpinned, record);
    // Feed left; Library and Remote, which the bar could not show, are still docked (and now the first of them takes the bar's open place)
    expect(written.filter((e) => e.place === "tab").map((e) => e.app)).toEqual(["chat", "tasks", "ideas", "mepedia", "library", "remote"]);
    expect(written.find((e) => e.app === "feed")?.place).toBe("hidden");
  });

  it("lets the person move an app the bar had no room for: it stops being docked", () => {
    const p = fromEntries(IDS, record, bar);
    const hidden = place(IDS, p, "remote", "hidden").placement;
    const written = toEntries(IDS, hidden, record);
    expect(written.find((e) => e.app === "remote")?.place).toBe("hidden");
    expect(written.find((e) => e.app === "library")?.place).toBe("tab");
  });

  it("round-trips a record untouched, on a phone and on a rail", () => {
    for (const dock of [bar, rail(9), rail(3)]) {
      expect(toEntries(IDS, fromEntries(IDS, record, dock), record)).toEqual(record);
    }
  });

  it("takes an app into a rail with room without giving any up, and gives the last one up only when it is full", () => {
    const sidebar: Placement = { tabbar: ["chat", "things", "feed"], sidebar: ["ideas", "mepedia"], hidden: [] };
    const roomy = place(IDS, { ...sidebar, room: 8 }, "ideas", "tabbar");
    expect(roomy.displaced).toBeNull();
    expect(roomy.placement.tabbar).toEqual(["chat", "things", "feed", "ideas"]);
    const full = place(IDS, { ...sidebar, room: 3 }, "ideas", "tabbar");
    expect(full.displaced).toBe("feed");
    expect(full.placement.tabbar).toEqual(["chat", "things", "ideas"]);
    expect(full.placement.sidebar[0]).toBe("feed");
  });

  it("holds a phone to five when nothing says otherwise", () => {
    const five: Placement = { tabbar: ["chat", "things", "feed", "ideas", "mepedia"], sidebar: ["library"], hidden: [] };
    expect(place(IDS, five, "library", "tabbar").displaced).toBe("mepedia");
  });

  it("does not let apps this build lacks take a rail's room, which cannot draw them", () => {
    const withUnknown = [...record, { app: "newer", place: "tab" }] as const;
    expect(fromEntries(IDS, withUnknown, rail(9)).reserved).toBeUndefined();
    expect(fromEntries(IDS, withUnknown, bar).reserved).toBe(1);
  });
});

describe("pod apps", () => {
  const usage: PodApp = { id: "a-usage", name: "Usage", kind: "view", source: { kind: "own" } };
  const tool: PodApp = { id: "notes-tool", name: "Notes tool", kind: "tool", source: { kind: "hub" } };
  afterEach(resetPodApps);

  it("tells the built-in apps from the installed ones, so Uninstall is offered for the others", () => {
    expect(isBuiltIn("chat")).toBe(true);
    expect(isBuiltIn("things")).toBe(true);
    expect(isBuiltIn("a-usage" as AppId)).toBe(false);
    expect(isBuiltIn("remote")).toBe(false);
    expect(menuKeys("a-usage" as AppId, "sidebar")).toContain("uninstall");
    expect(menuKeys("feed", "sidebar")).not.toContain("uninstall");
  });

  it("offers Details to a pod app with a screen, and Keys and sign-ins only when it declares keys", () => {
    setPodApps([usage]);
    expect(menuKeys("a-usage" as AppId, "sidebar")).toContain("details");
    expect(menuKeys("a-usage" as AppId, "sidebar")).not.toContain("keys");
    expect(menuKeys("a-usage" as AppId, "sidebar", { index: 0, count: 1, keys: true })).toContain("keys");
    expect(menuKeys("feed", "sidebar", { index: 0, count: 1, keys: true })).not.toContain("details");
    expect(menuKeys("feed", "sidebar", { index: 0, count: 1, keys: true })).not.toContain("keys");
  });

  it("places an app the registry knows, whether or not the record lists it", () => {
    const ids = appsFor(APPS, [], [], ["a-usage" as AppId]);
    expect(ids).toEqual([...APPS, "a-usage"]);
    expect(appsFor(APPS, [], [], ["a-usage" as AppId, "a-usage" as AppId, "feed"])).toEqual([...APPS, "a-usage"]);
    expect(normalize(ids, {}).sidebar).toContain("a-usage");
  });

  it("keeps a pod app where the record put it, and writes it back under its own id", () => {
    const ids = appsFor(APPS, [], [], ["a-usage" as AppId]);
    const p = fromEntries(ids, [
      { app: "chat", place: "tab" },
      { app: "a-usage", place: "tab" },
    ]);
    expect(p.tabbar).toContain("a-usage");
    expect(toEntries(ids, p, []).some((e) => e.app === "a-usage" && e.place === "tab")).toBe(true);
  });

  it("lets an app with no screen sit only in Not shown, and offers it only Uninstall", () => {
    setPodApps([usage, tool]);
    const ids = appsFor(APPS, [], [], ["a-usage", "notes-tool"] as AppId[]);
    expect(normalize(ids, {}).hidden).toEqual(["notes-tool"]);
    expect(fromEntries(ids, [{ app: "notes-tool", place: "tab" }]).tabbar).not.toContain("notes-tool");
    const p = normalize(ids, {});
    expect(place(ids, p, "notes-tool" as AppId, "sidebar").placement).toBe(p);
    expect(place(ids, p, "a-usage" as AppId, "hidden").placement.hidden).toContain("a-usage");
    expect(menuKeys("notes-tool" as AppId, "hidden")).toEqual(["uninstall"]);
  });
});
