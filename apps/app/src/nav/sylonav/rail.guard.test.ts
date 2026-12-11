import { describe, expect, it } from "vitest";

import { chatHeaderHasMenu } from "../dock";
import { desk, deskStart, sidebarListsApps } from "./desk";
import { CELL, GAP, PAD_TOP, RULE_AIR, RULE_WIDTH } from "./rail-fit";

// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
const read = (rel: string) => fs.readFileSync(new URL(rel, import.meta.url), "utf8");

/**
 * The shell publishes what it covers once, and every screen sits in what is left: the rail down a wide window's left edge is the page's start (the one
 * `shell.start` the page's <main> pads by), and a wide window has no bottom bar to clear. A screen never writes its own room for either, so nothing a screen
 * draws can sit under the rail or the bar (Drive's storage message did, under the old bar's ☰, at 1280).
 */
describe("the shell's room, published once", () => {
  const widths = [desk.breakpoint, 800, 1024, 1280, 1440, 1600, 1920, 2560];

  it("starts the page past the rail at every wide width, whether the sidebar is open or put away", () => {
    for (const w of widths) {
      expect(deskStart(w, false), `${w}, sidebar away`).toBe(desk.rail);
      expect(deskStart(w, true), `${w}, sidebar open`).toBe(desk.rail + desk.width);
    }
  });

  it("has no rail narrower than the breakpoint, where the bar is the navigation", () => {
    for (const w of [320, 390, 600, desk.breakpoint - 1]) expect(deskStart(w, true), `${w}`).toBeNull();
  });

  it("leaves a wide page at least a phone's column beside the rail and the open sidebar", () => {
    expect(desk.breakpoint - desk.rail - desk.width).toBeGreaterThanOrEqual(400);
  });

  it("pads the page's <main> by that start, and puts the rail where the padding is", () => {
    const shell = read("../../app/(app)/_layout.tsx");
    expect(shell).toMatch(/paddingStart: shell\.start/);
    expect(shell).toMatch(/<Rail key=\{locale\} tab=\{lit\} \/>/);
    const css = read("./Rail.web.tsx");
    // absolute at the window's start edge, its own width, above the page (the page's padding is what keeps content out from under it)
    expect(css).toMatch(/\.sr-rail \{ position: absolute; top: 0; bottom: 0; inset-inline-start: 0; width: \$\{desk\.rail\}px;/);
  });

  it("draws no bottom bar where the rail is, and takes no bottom room for one", () => {
    const bar = read("./SyloNav.web.tsx");
    expect(bar).toMatch(/\{rail \? null : \(\s*<nav className="sn-row"/);
    expect(bar).toMatch(/inset\(showsAccessory, !rail\)/);
    const shell = read("../../app/(app)/_layout.tsx");
    expect(shell).toMatch(/inset\(shows, !rail\)/);
    const layout = read("./layout.ts");
    expect(layout).toMatch(/export function hasRail/);
  });

  it("lets no screen pad for the rail or the bar on its own (the one inset is the shell's)", () => {
    const frame = read("../frame.ts");
    expect(frame).not.toMatch(/desk\.rail/);
  });
});

describe("who holds ☰ and who lists the apps", () => {
  it("gives Main chat's header the ☰ at every phone width, and none beside the rail", () => {
    for (const w of [320, 360, 390, 430, 600, desk.breakpoint - 1]) expect(chatHeaderHasMenu(true, deskStart(w, true) !== null), `${w}`).toBe(true);
    for (const w of [desk.breakpoint, 1280, 1600]) expect(chatHeaderHasMenu(true, deskStart(w, true) !== null), `${w}`).toBe(false);
    expect(chatHeaderHasMenu(false, false), "a build without side chats has no sidebar to open").toBe(false);
  });

  it("wires Chat's header to that rule, and draws ☰ whenever the header is given one", () => {
    const chat = read("../../app/(app)/chat/index.tsx");
    expect(chat).toMatch(
      /onMenu=\{\s*chatHeaderHasMenu\(RELEASE\.chat\.sideChats, railShown\) \|\| \(RELEASE\.chat\.sideChats && \(\(websiteWide && !sidebarOpen\) \|\| besidePage\)\)\s*\? toggleSidebar\s*: undefined\s*\}/,
    );
    // the website beside the rail: ≡ is the header's own circle, called Chats (the rail keeps no ☰ there); the chat beside a page has it in every wide web
    // window, the desktop app's too, where it lists the chats over the page
    expect(chat).toMatch(/const menuPill = websiteWide \|\| besidePage \? t`Chats` : undefined;/);
    expect(chat).toMatch(/menuPill=\{menuPill\}/);
    expect(chat).toMatch(/const besidePage = useBesideShown\(\);/);
    const header = read("../../features/chat/ChatHeader.tsx");
    expect(header).toMatch(/\{onMenu \? \(\s*<[\s\S]*?<MenuButton\s+onPress=\{onMenu\}/);
  });

  it("keeps ☰ out of the bar for every app: a phone's is at the top left of each page (nav/TabHeader.tsx), never beside the apps", () => {
    for (const bar of ["./SyloNav.tsx", "./SyloNav.web.tsx", "../NativeShell.ios.tsx"]) expect(read(bar), bar).not.toMatch(/bar\.menu|SidebarButton|sn-menu/);
    expect(read("./useBar.ts")).not.toMatch(/barHasMenu|\bmenu,/);
  });

  it("says a ⌘ digit only on a docked app: the key opens the dock's place, so the slot's app and the rail's others carry none", () => {
    const bar = read("./useBar.ts");
    // the build's table gives every tab a digit by its own order (Mepedia's is 5); off the dock that would name the key of the app docked fifth
    expect(bar).toMatch(/const slot = [^;]*\? withFields\(appSpec\(slotApp\), \{ shortcut: "" \}\) : null;/);
    expect(bar).toMatch(/const spec = withFields\(appSpec\(id\), \{ shortcut: "" \}\);/);
    // and the item writes the attribute only where there is a digit
    expect(read("./NavItem.web.tsx")).toMatch(/aria-keyshortcuts=\{shortcuts && spec\.shortcut !== "" \?/);
  });

  it("lists the apps in a phone's sidebar only: beside the page the rail already holds them", () => {
    expect(sidebarListsApps(false)).toBe(true);
    expect(sidebarListsApps(true)).toBe(false);
    const body = read("../../features/sidechats/SidebarBody.tsx");
    expect(body).toMatch(/const listsApps = sidebarListsApps\(docked\)/);
    // an app that lists its own things (Remote's sessions) has the sidebar to itself: no apps list for it either
    expect(body).toMatch(/const own = appSide\?\.ownList === true/);
    expect(body).toContain("const mainInApps = listsApps && !own;");
    expect(body).toMatch(/\{mainInApps \? \(\s*<>\s*<AppsList\s/);
  });

  it("focuses the chats panel once it is visible, not on the frame it mounts", () => {
    const drawer = read("../../features/sidechats/SideDrawer.web.tsx");
    expect(drawer).toMatch(/focusWhenReady\(/);
    expect(drawer).toMatch(/dialog\?\.contains\(document\.activeElement\)/);
  });
});

/**
 * The rail is as roomy as Sylo RS's (measured on the same screen, 2026-11-05): places a 44 square on a 58 pitch, the face with 14 of air each side, a 28 divider
 * with no air beyond the gap. Each number is pinned here, so a change of one is a decision, not a drift (rail-fit.test derives its formulas from the same
 * constants, and passes whatever they are).
 */
describe("the rail's room, as Sylo RS's rail has it", () => {
  it("keeps the face's 48 slot at the foot for the menu, so the dock's arithmetic is the same (the face itself is gone, Nov 25)", () => {
    const rail = read("./Rail.web.tsx");
    expect(rail).toMatch(/<div className="sr-face">\s*<RailMenu \/>\s*<\/div>/);
    expect(rail).not.toMatch(/<TabAvatar/);
    expect(desk.face).toBe(48);
  });

  it("keeps 14 of air each side of the face", () => {
    expect((desk.rail - desk.face) / 2).toBe(14);
    expect(desk.rail).toBe(76);
  });

  it("sets the places on a 58 pitch: a 44 square and 14 of air", () => {
    expect(CELL).toBe(44);
    expect(GAP).toBe(14);
    expect(CELL + GAP).toBe(58);
  });

  it("starts the column 10 below the rail's top, and gives the divider 28 and no air of its own", () => {
    expect(PAD_TOP).toBe(10);
    expect(RULE_AIR).toBe(0);
    expect(RULE_WIDTH).toBe(28);
  });

  it("draws all of it from those numbers, none written again in the CSS", () => {
    const css = read("./Rail.web.tsx");
    expect(css).toMatch(/padding: calc\(var\(--title-row, 0px\) \+ \$\{PAD_TOP\}px\) 0 \$\{PAD_BOTTOM\}px;/);
    expect(css).toMatch(/gap: \$\{GAP\}px;/);
    expect(css).toMatch(/margin: \$\{RULE_AIR\}px 0;/);
    expect(css).toMatch(/width: \$\{RULE_WIDTH\}px;/);
    expect(css).toMatch(/width: \$\{CELL\}px; height: \$\{CELL\}px;/);
  });
});
