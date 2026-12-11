import { describe, expect, it } from "vitest";

import { barActionLabel, barActions, closed, FRESH, heldSlot, opened, placed, railExtras, unpinned } from "./dock";

// the app's tests have no Node types (the convention of its other tests that read a file): the one Node module this needs, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
const read = (rel: string) => fs.readFileSync(new URL(rel, import.meta.url), "utf8");

const DOCKED = ["chat", "things", "feed", "ideas", "mepedia"] as const;

describe("the dock", () => {
  it("offers Unpin on a docked app, nothing on Main chat, Pin and Close on the slot's app, Close alone on the Hub", () => {
    expect(barActions("feed", DOCKED)).toEqual(["unpin"]);
    expect(barActions("chat", DOCKED)).toEqual([]);
    expect(barActions("remote", DOCKED)).toEqual(["pin", "close"]);
    expect(barActions("library", DOCKED)).toEqual(["pin", "close"]);
    expect(barActions("hub", DOCKED)).toEqual(["close"]);
  });

  it("words each action with the app's name", () => {
    expect(barActionLabel("pin", "Remote")).toBe("Pin Remote");
    expect(barActionLabel("unpin", "Feed")).toBe("Unpin Feed");
    expect(barActionLabel("close", "Remote")).toBe("Close Remote");
  });

  it("puts the app opened last that is not docked in the slot, and keeps it while a docked app is open", () => {
    let run = opened(FRESH, "remote", DOCKED);
    expect(run.slot).toBe("remote");
    run = opened(run, "chat", DOCKED);
    expect(run.slot).toBe("remote");
    run = opened(run, "library", DOCKED);
    expect(run.slot).toBe("library");
    expect(run.recent).toEqual(["library", "chat", "remote"]);
  });

  it("leaves the slot alone while the shell is not in front (a route over it)", () => {
    const run = opened(FRESH, "remote", DOCKED);
    expect(opened(run, null, DOCKED)).toBe(run);
  });

  it("empties the slot when its app becomes docked", () => {
    const run = opened(FRESH, "remote", DOCKED);
    expect(placed(run, [...DOCKED.slice(0, 4), "remote"]).slot).toBeNull();
    expect(opened(run, "chat", [...DOCKED, "remote"]).slot).toBeNull();
  });

  it("keeps an unpinned app in view when it is the one open", () => {
    const run = unpinned(FRESH, "feed", "feed");
    expect(run.slot).toBe("feed");
    expect(unpinned(FRESH, "feed", "chat").slot).toBeNull();
  });

  it("closes the slot's app and lands on the app before it, Chat when there is none", () => {
    let run = opened(FRESH, "things", DOCKED);
    run = opened(run, "remote", DOCKED);
    const first = closed(run, "remote", "remote", DOCKED);
    expect(first.run.slot).toBeNull();
    expect(first.land).toBe("things");
    const alone = closed(opened(FRESH, "remote", DOCKED), "remote", "remote", DOCKED);
    expect(alone.land).toBe("chat");
  });

  it("closes a parked slot without moving the person", () => {
    let run = opened(FRESH, "remote", DOCKED);
    run = opened(run, "feed", DOCKED);
    const out = closed(run, "remote", "feed", DOCKED);
    expect(out.run.slot).toBeNull();
    expect(out.land).toBeNull();
  });

  it("draws the rail's apps from the same docked list as the bar, then the apps that are not docked", () => {
    // the sidebar's apps in the record's order, the Hub after them, and the slot's app (Remote, opened but never placed) last
    expect(railExtras(DOCKED, ["library"], "remote", true)).toEqual(["library", "hub", "remote"]);
    // an app is on the rail once: the slot's app that the record also lists, and an app that is docked, are not repeated
    expect(railExtras(DOCKED, ["library", "remote", "feed"], "remote", false)).toEqual(["library", "remote"]);
    expect(railExtras(DOCKED, [], null, false)).toEqual([]);
  });

  it("keeps ☰ off the bar for every app, docked or not: the sidebar opens from the top left of each page", () => {
    // the bars draw apps only: none of them has a sidebar button, and the rule that once put one there is gone
    expect(read("./dock.ts")).not.toMatch(/barHasMenu/);
    for (const bar of ["./sylonav/SyloNav.tsx", "./sylonav/SyloNav.web.tsx", "./NativeShell.ios.tsx"]) {
      const source = read(bar);
      expect(source, bar).not.toMatch(/SidebarButton|sn-menu|bar\.menu/);
    }
    // so every page that can be in front on a phone has its own, at its top left:
    // an app your Sylo made (over the running app and its waiting states), the Hub's home (wherever the window has no rail), Code's header
    expect(read("../screens/(app)/apps/[id].tsx").match(/\{rail \? null : <TabHeaderRow \/>\}/g)).toHaveLength(2);
    const hub = read("../features/hub/HubHome.tsx");
    expect(hub).toMatch(/<WideTop query=\{query\} onQuery=\{setQuery\} lead=\{rail \? undefined : <SidebarRound \/>\} \/>/);
    // a phone's home has Chat's own header, as every tab (nav/TabHeader.tsx): its ☰ at the top left, the search circle at the end
    expect(hub).toMatch(/chatHead=\{chatTop \? <TabHeaderRow trailing=\{<SearchRound /);
    expect(hub).toMatch(/const chatTop = !wide && !rail && query === undefined;/);
    expect(read("../apps/code/CodeHeader.tsx")).toMatch(/<MenuButton onPress=\{onMenu\}/);
    // and Code's pages that have no header of their own (off, waiting for its first list) draw the row on a phone
    const code = read("../apps/code/CodeScreen.tsx");
    expect(read("../apps/code/PhoneTop.tsx")).toMatch(/return useWideShell\(\) \? null : <TabHeaderRow \/>;/);
    expect(code.match(/<PhoneTop \/>/g)).toHaveLength(2);
    // and over the layout's wait, which covers the page's own header
    expect(read("../apps/code/CodeApp.tsx")).toMatch(/\{hiding \? <WaitFrame \/> : null\}[\s\S]{0,160}\{hiding \? <PhoneTop \/> : null\}/);
    // and a tab's page has it in the header that stays at its top: Chat's own, its ☰ the sidebar's
    const header = read("./TabHeader.tsx");
    expect(header).toMatch(/<ChatHeader[\s\S]*onMenu=\{toggleSidebar\}/);
    expect(header).toMatch(/\{rail \? null : <TabHeaderRow \{\.\.\.buttons\} \/>\}/);
  });
});

describe("the slot of an app the person no longer has", () => {
  it("is empty once the app is out of the apps (uninstalled while open), and the app's own while it is in", () => {
    expect(heldSlot("music", ["chat", "library"])).toBeNull();
    expect(heldSlot("music", ["chat", "music"])).toBe("music");
    expect(heldSlot(null, ["chat"])).toBeNull();
  });
});
