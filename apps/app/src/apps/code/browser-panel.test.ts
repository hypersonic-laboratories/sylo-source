import { beforeEach, describe, expect, it } from "vitest";

import { addressOf } from "@/core/desktop/browser-shared";
import { closeBrowserTab, newTab, openBrowser, pagesRead, tabName, tabOpened, useBrowserPanel } from "./browser-panel";

// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
const read = (rel: string) => fs.readFileSync(new URL(rel, import.meta.url), "utf8");

describe("the address bar", () => {
  it("keeps an address with its scheme, makes a name an https address, and searches anything else", () => {
    expect(addressOf("https://www.youtube.com/watch?v=1")).toBe("https://www.youtube.com/watch?v=1");
    expect(addressOf("  youtube.com  ")).toBe("https://youtube.com");
    expect(addressOf("docs.sylo.im/start")).toBe("https://docs.sylo.im/start");
    expect(addressOf("how to center a div")).toBe("https://duckduckgo.com/?q=how%20to%20center%20a%20div");
    expect(addressOf("localhost")).toBe("https://duckduckgo.com/?q=localhost");
  });
});

describe("the Browser panel's tabs", () => {
  beforeEach(() => useBrowserPanel.setState({ open: false, tabs: [], active: undefined, full: false }));

  it("opens on a new tab of its own, with no page until an address is loaded", () => {
    openBrowser();
    const { tabs, active, open } = useBrowserPanel.getState();
    expect(open).toBe(true);
    expect(tabs).toHaveLength(1);
    expect(tabs[0]?.native).toBeUndefined();
    expect(active).toBe(tabs[0]?.key);
    expect(tabName(tabs[0] ?? { key: "" }, "New tab")).toBe("New tab");
  });

  it("names a tab by the page's title, else its host, as the window reads them", () => {
    openBrowser();
    const key = useBrowserPanel.getState().active as string;
    tabOpened(key, 7, "https://www.youtube.com/");
    expect(tabName(useBrowserPanel.getState().tabs[0] ?? { key }, "New tab")).toBe("www.youtube.com");
    pagesRead([{ tab: 7, url: "https://www.youtube.com/", title: "YouTube", loading: false }]);
    expect(tabName(useBrowserPanel.getState().tabs[0] ?? { key }, "New tab")).toBe("YouTube");
  });

  it("shows the tab beside one that closes, and closes the panel with its last tab", () => {
    openBrowser();
    newTab();
    const [first, second] = useBrowserPanel.getState().tabs;
    closeBrowserTab(second?.key as string);
    expect(useBrowserPanel.getState().active).toBe(first?.key);
    closeBrowserTab(first?.key as string);
    expect(useBrowserPanel.getState().open).toBe(false);
  });

  it("is the desktop app's alone: a tab of the side panel, offered and open only where DESKTOP", () => {
    const view = read("./thread/ThreadView.tsx");
    // the toolbar has the session rail and the side panel's button; the Browser is opened from the side panel's list or a panel's +
    expect(view).toMatch(/<ToolbarButton icon="side"/);
    expect(read("./PanelDock.web.tsx")).toMatch(/return PANES\.filter\(\(pane\) => desktop \|\| pane === "files" \|\| pane === "tasks"\);/);
    expect(view).toMatch(/\{wide \? <PanelDock session=\{session\} tasks=\{tasks\} host=\{host\} \/> : null\}/);
    expect(read("./PanelDock.web.tsx")).toMatch(/useBrowserPanel\(\(s\) => DESKTOP && s\.open\)/);
    expect(read("./BrowserPanel.tsx")).toMatch(/return null;/);
  });

  it("puts a picture of the page in its place while a menu of the panel is open, so the menu is in sight and the page stays", () => {
    const panel = read("./BrowserPanel.web.tsx");
    expect(panel).toMatch(/if \(menu \|\| active\?\.native === undefined\) \{/);
    // the picture is taken before the page steps aside
    expect(panel).toMatch(/pictureOf\(active\.native\)\.then\(\(data\) => \{[\s\S]*?setPicture[\s\S]*?void hideTabs\(\);/);
    expect(panel).toContain('className="bp-shot"');
  });
});

describe("the browser's viewport and zoom", () => {
  it("draws the page at a tablet's or a phone's width, centred, when the frame is wider; at the frame's own otherwise", async () => {
    const { pageFrame } = await import("./browser-panel");
    const frame = { x: 100, y: 50, w: 1000, h: 600 };
    expect(pageFrame(frame, "responsive")).toEqual(frame);
    expect(pageFrame(frame, "mobile")).toEqual({ x: 405, y: 50, w: 390, h: 600 });
    expect(pageFrame({ ...frame, w: 300 }, "tablet")).toEqual({ ...frame, w: 300 });
  });

  it("zooms through a browser's steps, and back to the page's own size", async () => {
    const { zoomStep } = await import("./browser-panel");
    expect(zoomStep(1, 1)).toBe(1.1);
    expect(zoomStep(1, -1)).toBe(0.9);
    expect(zoomStep(3, 1)).toBe(3);
    expect(zoomStep(0.5, -1)).toBe(0.5);
    expect(zoomStep(1.25, 0)).toBe(1);
  });
});
