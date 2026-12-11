import { describe, expect, it } from "vitest";

import { pageHoldsSidebar, STEP, STEPS_WIDTH } from "./page-steps";
import { CELL, FACE, FOOT, FOOT_GAP, TOP } from "./sylonav/rail-fit";

// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
const read = (rel: string) => fs.readFileSync(new URL(rel, import.meta.url), "utf8");

describe("Back, Forward and the sidebar in Code's header, beside the rail", () => {
  it("is the desktop app's Code alone: every other app, and the website's Code, keeps the rail's ☰", () => {
    expect(pageHoldsSidebar("remote", true)).toBe(true);
    expect(pageHoldsSidebar("remote", false), "a browser tab").toBe(false);
    for (const id of ["chat", "things", "feed", "ideas", "mepedia", "hub"] as const) expect(pageHoldsSidebar(id, true), id).toBe(false);
    expect(pageHoldsSidebar(null, true)).toBe(false);
    expect(read("./PageSteps.web.tsx")).toMatch(/if \(!DESKTOP\) return null;/);
  });

  it("is three places wide, so the header's two ends match and the pill stays centred", () => {
    expect(STEPS_WIDTH).toBe(3 * STEP.size + 2 * STEP.gap);
    const header = read("../apps/code/CodeHeader.tsx");
    expect(header).toMatch(/steps \? \{ width: STEPS_WIDTH \}/);
    expect(header).toMatch(/style=\{\[styles\.slot, slotWidth\]\}/);
    expect(header).toMatch(/style=\{\[styles\.slot, styles\.end, slotWidth\]\}/);
  });

  it("takes ≡'s place in the header on a wide window, whether the sidebar is open or put away", () => {
    const header = read("../apps/code/CodeHeader.tsx");
    expect(header).toMatch(/\{steps \? \(\s*<PageSteps dot=\{menuNeedsYou\} \/>\s*\) : onMenu \?/);
    // a phone, and a narrow window, has no rail and keeps ≡
    expect(read("./PageSteps.tsx")).toMatch(/export function usePageSteps\(\): boolean \{\s*return false;/);
    expect(read("./PageSteps.web.tsx")).toMatch(/return hasRail\(useWindowDimensions\(\)\.width\);/);
  });

  it("goes through the browser's own history, so the router follows it and Back never leaves the app where the browser can tell", () => {
    const steps = read("./history-steps.web.ts");
    expect(steps).toMatch(/window\.history\.back\(\)/);
    expect(steps).toMatch(/window\.history\.forward\(\)/);
    expect(steps).toMatch(/canGoBack/);
  });
});

describe("the rail's top and foot", () => {
  it("leaves its ☰ out while the page in front holds one, and keeps the room so the apps never move", () => {
    const rail = read("./sylonav/Rail.web.tsx");
    expect(rail).toMatch(/\{titleRow \|\| website \|\| pageHoldsSidebar\(tab\) \? null : \(/);
    expect(rail).toMatch(/\.sr-top \{[^}]*min-height: \$\{TOP\}px;/);
    expect(TOP).toBe(CELL);
  });

  it("stacks the update, this week's Sparks and the menu (in the face's old slot) at the foot, in that order", () => {
    const rail = read("./sylonav/Rail.web.tsx");
    expect(rail).toMatch(
      /<div className="sr-foot">\s*<RailUpdate \/>\s*<RailSparks \/>\s*(?:\{\/\*[\s\S]*?\*\/\}\s*)?<div className="sr-face">\s*<RailMenu \/>/,
    );
  });

  it("keeps the update's room while there is none, so a version arriving never sends a docked app below the divider", () => {
    expect(FOOT).toBe(CELL + FOOT_GAP + CELL + FOOT_GAP + FACE);
  });

  it("shows the update only in the desktop window, and only while the app holds one to act on", () => {
    const foot = read("./sylonav/RailFoot.web.tsx");
    expect(foot).toMatch(/if \(!DESKTOP \|\| \(!waits && busy === undefined\)\) return null;/);
    // ✕ on the line over the window hides the line, not the button
    expect(foot).toMatch(/bannerFor\(status, undefined, failed, nothing\)/);
  });
});

describe("the desktop window on Tasks, Feed, Ideas, Mepedia and Drive: the panel is the chat beside the page, as the website's", () => {
  it("shares the chat beside a page with every wide web window, the desktop app's too", () => {
    const beside = read("./chat-beside.ts");
    expect(beside).toMatch(/const wide = useBesideWindow\(\);/);
    expect(beside).not.toMatch(/DESKTOP/);
    expect(read("./frame.ts")).toMatch(/const wide = useBesideWindow\(\);\s*const open = useChatBeside/);
    expect(read("./website.web.ts")).toMatch(
      /export function useBesideWindow\(\): boolean \{\s*const \{ width \} = useWindowDimensions\(\);\s*return hasRail\(width\);/,
    );
  });

  it("asks for it with the title row's ▯ on the Mac window (and ⌘\\ with it); Chat's and Code's ▯ open the sidebar", () => {
    const steps = read("./PageSteps.web.tsx");
    expect(steps).toMatch(/const beside = besidePage\(useShell\(\(s\) => s\.tab\)\);/);
    expect(steps).toMatch(/onClick=\{beside \? toggleChatBeside : toggleSidebar\}/);
    expect(read("../features/sidechats/SideDrawer.web.tsx")).toMatch(
      /if \(titleRowOn\(\) && besidePage\(useShell\.getState\(\)\.tab\)\) return toggleChatBeside\(\);/,
    );
    // the page's own circle is the website's (and a desktop window with no title row): the Mac window draws none, and its page keeps its top
    const toggle = read("./ChatBesideToggle.web.tsx");
    expect(toggle).toMatch(/const on = wide && besidePage\(tab\);/);
    expect(toggle).toMatch(/if \(!on \|\| titleRow\) return null;/);
    expect(read("./TabScreens.tsx")).toMatch(/const topInset = besidePageNow && !titleRow \? top \+ BESIDE_ROW : top;/);
  });

  it("puts the chats over the page away with the chat beside it, flag and all", () => {
    // the title row's ▯ (or Back, or leaving the page) can put the chat away while its chats are over the page: the panel unmounts, and the flag must go too
    expect(read("../features/sidechats/SideDrawer.web.tsx")).toMatch(
      /if \(besideWas\.current && !beside && docked && useSideChats\.getState\(\)\.drawer\) useSideChats\.getState\(\)\.setDrawer\(false\);/,
    );
  });

  it("keeps the title row the window's: the chats over the page and Background tasks start under it", () => {
    for (const f of ["../features/sidechats/SideDrawer.web.tsx", "../features/background/TasksFlyout.web.tsx"]) {
      expect(read(f), f).toMatch(/const top = useTitleRow\(\) \? TITLE_ROW_H : 0;/);
    }
  });
});
