// What a build's release cut makes of the tab table (./tab-table.ts): which tabs, a bar or none, each tab's ⌘ digit, and
// whether the presence accessory shows. This build has Chat, Feed, Today, Tasks and Mepedia, all in the one bar
// (tools/src/things-screens.test.ts and tools/src/mepedia-screens.test.ts hold release.ts to that cut).
import { describe, expect, test } from "vitest";

import { ALL_TABS, buildTabs, PAGE_APPS, rootToPopTo, routeNameOf, type TabId, tabIdOfRoute, tabPressed } from "./tab-table";

const only = (...ids: TabId[]): Record<TabId, boolean> => ({
  chat: ids.includes("chat"),
  feed: ids.includes("feed"),
  ideas: ids.includes("ideas"),
  today: ids.includes("today"),
  things: ids.includes("things"),
  library: ids.includes("library"),
  mepedia: ids.includes("mepedia"),
});
const ALL = only("chat", "feed", "ideas", "today", "things", "library", "mepedia");

describe("the tab table", () => {
  test("this build's first order: Chat, Tasks, Feed, Today and Mepedia, ⌘1 to ⌘5, no accessory on any", () => {
    const table = buildTabs(ALL_TABS, { tabs: only("chat", "feed", "today", "things", "mepedia"), accessory: false });
    expect(table.tabs.map((t) => [t.id, t.label, t.href, t.shortcut, t.accessory, t.badge])).toEqual([
      ["chat", "Chat", "/chat", "1", false, "chat"],
      ["things", "Tasks", "/things", "2", false, "tasks"],
      ["feed", "Feed", "/feed", "3", false, null],
      ["today", "Today", "/today", "4", false, null],
      ["mepedia", "Mepedia", "/mepedia", "5", false, null],
    ]);
    expect(table.hasBar).toBe(true);
    // Mepedia is an ordinary tab, the last in the one bar, named for what it is
    expect(table.tabs.at(-1)?.a11yLabel).toBe("Mepedia");
  });

  test("a build with Ideas in Today's place: Chat, Tasks, Feed, Ideas and Mepedia, ⌘1 to ⌘5, the accessory on all but Chat", () => {
    const table = buildTabs(ALL_TABS, { tabs: only("chat", "feed", "ideas", "things", "mepedia"), accessory: true });
    expect(table.tabs.map((t) => [t.id, t.label, t.href, t.shortcut, t.accessory])).toEqual([
      ["chat", "Chat", "/chat", "1", false],
      ["things", "Tasks", "/things", "2", true],
      ["feed", "Feed", "/feed", "3", true],
      ["ideas", "Ideas", "/ideas", "4", true],
      ["mepedia", "Mepedia", "/mepedia", "5", true],
    ]);
    // Today is hidden from the bar, and stays nameable
    expect(table.byId.today.label).toBe("Today");
    expect(table.tabs.some((t) => t.id === "today")).toBe(false);
  });

  test("a build without Mepedia: Chat and Tasks, a bar of two, ⌘1 and ⌘2, no accessory on either", () => {
    const table = buildTabs(ALL_TABS, { tabs: only("chat", "things"), accessory: false });
    expect(table.tabs.map((t) => [t.id, t.label, t.href, t.shortcut, t.accessory, t.badge])).toEqual([
      ["chat", "Chat", "/chat", "1", false, "chat"],
      ["things", "Tasks", "/things", "2", false, "tasks"],
    ]);
    expect(table.hasBar).toBe(true);
    expect(table.byId.things.accessory).toBe(false);
  });

  test("one tab: no bar", () => {
    const table = buildTabs(ALL_TABS, { tabs: only("chat"), accessory: false });
    expect(table.tabs.map((t) => t.id)).toEqual(["chat"]);
    expect(table.hasBar).toBe(false);
  });

  test("the whole design: seven tabs, ⌘1 to ⌘7, the accessory everywhere but Chat", () => {
    const table = buildTabs(ALL_TABS, { tabs: ALL, accessory: true });
    expect(table.tabs.map((t) => `${t.id} ${t.shortcut}`)).toEqual(["chat 1", "things 2", "feed 3", "ideas 4", "today 5", "library 6", "mepedia 7"]);
    expect(table.tabs.filter((t) => t.accessory).map((t) => t.id)).toEqual(["things", "feed", "ideas", "today", "library", "mepedia"]);
  });

  test("the accessory needs both the design's yes for the tab and the build's: off in the build, no tab shows it", () => {
    const table = buildTabs(ALL_TABS, { tabs: ALL, accessory: false });
    expect(table.tabs.some((t) => t.accessory)).toBe(false);
    expect(Object.values(table.byId).some((t) => t.accessory)).toBe(false);
  });

  test("the ⌘ digits follow the bar as built, with no gap and no digit used twice", () => {
    for (const ids of [
      ["chat", "things"],
      ["chat", "library", "mepedia"],
      ["chat", "feed", "things"],
    ] as TabId[][]) {
      const table = buildTabs(ALL_TABS, { tabs: only(...ids), accessory: false });
      expect(table.tabs.map((t) => t.shortcut)).toEqual(ids.map((_, i) => String(i + 1)));
    }
  });

  test("a hidden tab stays nameable (its routes redirect by name), and the design's table is left as it was", () => {
    const table = buildTabs(ALL_TABS, { tabs: only("chat", "things"), accessory: false });
    expect(table.byId.mepedia.label).toBe("Mepedia");
    expect(ALL_TABS.find((t) => t.id === "things")?.shortcut).toBe("2");
    expect(ALL_TABS.find((t) => t.id === "things")?.accessory).toBe(true);
  });
});

describe("Drive, the tab that was the Library", () => {
  test("is called Drive, in its label and what is spoken, at /drive, while its id stays the app id `library`", () => {
    const drive = ALL_TABS.find((t) => t.id === "library");
    expect(drive).toMatchObject({ id: "library", segment: "drive", href: "/drive", label: "Drive", a11yLabel: "Drive" });
  });

  test("every tab's address is its route folder, and only Drive's folder differs from its id", () => {
    for (const tab of ALL_TABS) expect(tab.href).toBe(`/${tab.segment}`);
    expect(ALL_TABS.filter((t) => t.segment !== t.id).map((t) => t.id)).toEqual(["library"]);
  });

  test("a navigator route is turned back into its tab id, and anything that is not a tab is left alone", () => {
    expect(tabIdOfRoute("drive")).toBe("library");
    expect(tabIdOfRoute("today")).toBe("today");
    expect(tabIdOfRoute("library")).toBe("library");
    expect(tabIdOfRoute("settings")).toBe("settings");
  });
});

describe("pressing the tab you are on", () => {
  test("goes back to the tab's own page from one of its pages, and does nothing at it or from a route over the app", () => {
    expect(rootToPopTo("/things", "/things/t-abcdefghij")).toBe("/things");
    expect(rootToPopTo("/mepedia", "/mepedia/maya/history")).toBe("/mepedia");
    expect(rootToPopTo("/things", "/things")).toBeNull();
    expect(rootToPopTo("/things", "/settings/autonomy")).toBeNull();
    expect(rootToPopTo("/things", "/thingsy/x")).toBeNull();
  });

  test("is the same on every tab: a page of it goes back to its own page", () => {
    for (const tab of ALL_TABS) {
      expect(rootToPopTo(String(tab.href), `${tab.href}/some-page`)).toBe(String(tab.href));
      expect(rootToPopTo(String(tab.href), String(tab.href))).toBeNull();
    }
  });

  test("a tap on the tab you are on is a press, and a drag that ends back on it is not", () => {
    expect(tabPressed("things", "things", true)).toBe(true);
    expect(tabPressed("things", "things", false)).toBe(false);
    expect(tabPressed("chat", "things", false)).toBe(true);
    expect(tabPressed("chat", null, false)).toBe(true);
  });
});

describe("what a press on the bar switches to", () => {
  test("Drive routes to /drive, never to its id's old folder, and the page apps to their own", () => {
    expect(routeNameOf("library")).toBe("drive");
    expect(ALL_TABS.find((t) => t.id === "library")?.href).toBe("/drive");
    expect(routeNameOf("remote")).toBe("code");
    expect(PAGE_APPS.remote.href).toBe("/code");
    expect(routeNameOf("hub")).toBe("hub");
    // every tab's route is its href's folder
    for (const t of ALL_TABS) expect(`/${routeNameOf(t.id)}`).toBe(t.href);
  });
});
