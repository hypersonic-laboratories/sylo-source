/**
 * The rail's menu: your Sylo's face at the rail's foot became a menu (./RailMenu.web.tsx) with Your Sylo, Keyboard
 * shortcuts, Report an issue (with a screenshot of the app), Help and Settings; Settings lives there for good on the web and the desktop window,
 * so the sidebar's foot keeps Search alone, at the composer's height. Read from the sources, as the rail's other guards are.
 */
import { describe, expect, it } from "vitest";

// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
const read = (rel: string) => fs.readFileSync(new URL(rel, import.meta.url), "utf8");

describe("the rail's menu", () => {
  const menu = read("./RailMenu.web.tsx");

  it("lists Your Sylo, then Keyboard shortcuts, Report an issue, Help, then Settings, in that order", () => {
    const keys = [...menu.matchAll(/key: "([a-z]+)"/g)].map((m) => m[1]);
    expect(keys).toEqual(["sylo", "shortcuts", "report", "help", "settings"]);
  });

  it("says the shortcuts' keys only while keyboard shortcuts are on, and opens the dialog through the shell's ask", () => {
    expect(menu).toMatch(/shortcut: o\.shortcuts \? chord\(SHORTCUTS\.shortcuts\.key\) : undefined/);
    expect(menu).toMatch(/shortcut: o\.shortcuts \? chord\(SHORTCUTS\.settings\.key\) : undefined/);
    expect(menu).toMatch(/onPress: askShortcuts/);
    expect(read("./SyloNav.web.tsx")).toMatch(/useShortcutsAsk\(\(s\) => s\.asked\)/);
  });

  it("takes the report's screenshot as Report an issue opens, and opens beside its button", () => {
    expect(menu).toMatch(/void takeShot\(o\.canvas\);\s*openSettingsPage\("report"\)/);
    expect(menu).toMatch(/<BarMenu\s+beside/);
  });

  it("is naked as the foot's other buttons and moves on hover, as every rail icon does", () => {
    const rail = read("./Rail.web.tsx");
    const rule = rail.split("\n").find((line) => line.startsWith(".sr-more { position")) ?? "";
    expect(rule).toMatch(/background: transparent/);
    expect(rule).not.toMatch(/border-radius: 50%/);
    expect(menu).toMatch(/onPointerEnter=\{\(e\) => playFoot\(e\.currentTarget, MENU_PLAY, reduced, e\.pointerType\)\}/);
    expect(read("./RailFoot.web.tsx")).toMatch(/onPointerEnter=\{\(e\) => playFoot\(e\.currentTarget, SPARKS_PLAY, reduced, e\.pointerType\)\}/);
    expect(rail).toMatch(/:root\[data-reduce-motion\] \.sr-more \.rm-top/);
  });
});

describe("the sidebar's foot beside the rail", () => {
  const body = read("../../features/sidechats/SidebarBody.tsx");

  it("has no Settings of the app's own (the rail's menu holds it); an app's own settings keep theirs", () => {
    expect(body).toMatch(/const gear = docked && !appSide\?\.settings \? null : settings;/);
  });

  it("stands at the composer's height, a touch slimmer than a phone's", () => {
    expect(body).toMatch(/const footH = docked \? layout\.hit : RAISED_H;/);
    expect(body).toMatch(/<SearchLauncher raised height=\{footH\}/);
  });
});

describe("the report's screenshot", () => {
  const capture = read("../../features/settings/report-capture.web.ts");

  it("draws the page alone: never a dialog, a menu or a loading stand-in over it", () => {
    expect(capture).toMatch(/document\.getElementById\("root"\)/);
    expect(capture).toMatch(/aria-modal[\s\S]*role[\s\S]*data-no-capture/);
    expect(read("../../lazy/fallback.tsx")).toMatch(/dataSet: \{ noCapture: "" \}/);
  });

  it("stays under the report's limit and starts no animation in its copy", () => {
    expect(capture).toMatch(/blob\.size <= feedbackLimits\.screenshot/);
    expect(capture).toMatch(/animation: none !important/);
  });
});
