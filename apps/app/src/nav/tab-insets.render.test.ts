// The safe area a tab's pages read on the iPhone's system bar (./TabInsets.tsx), drawn: the component is rendered with the tab's own provider stood in
// for (the value UIKit has given it so far) and a page under it says what it reads. ./tab-bottom.test.ts holds the rule; this holds that the pages get it.
import { createContext, createElement, use } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Insets = { top: number; right: number; bottom: number; left: number };

const world = vi.hoisted(() => ({ nativeTabs: true }));

// the real module needs react-native: its context and its hook, as plain React, and an iPhone's window (a home indicator of 34 pt)
vi.mock("react-native-safe-area-context", () => {
  const SafeAreaInsetsContext = createContext<Insets | null>(null);
  return {
    SafeAreaInsetsContext,
    useSafeAreaInsets: () => use(SafeAreaInsetsContext),
    initialWindowMetrics: { insets: { top: 59, right: 0, bottom: 34, left: 0 }, frame: { x: 0, y: 0, width: 402, height: 874 } },
  };
});
vi.mock("./native-tabs", () => ({
  get NATIVE_TABS() {
    return world.nativeTabs;
  },
}));

const WINDOW: Insets = { top: 59, right: 0, bottom: 34, left: 0 };
const KEY = "sylo.chat.barBottom.v2";

/** A page: what it reads of the safe area. */
function Page() {
  return JSON.stringify(use(safeArea.SafeAreaInsetsContext));
}

let safeArea: { SafeAreaInsetsContext: React.Context<Insets | null> };

/**
 * What a page under TabInsets reads while UIKit has given the tab `live`. Modules are loaded fresh, as an app start reads what the device kept: `kept` is the
 * inset Chat wrote there on an earlier run, `saw` what another tab has heard from UIKit in this one.
 */
async function read(live: Insets, { kept, saw }: { kept?: number; saw?: number } = {}): Promise<Insets> {
  vi.resetModules();
  safeArea = (await import("react-native-safe-area-context")) as unknown as typeof safeArea;
  const { kv } = await import("@/state/storage");
  if (kept === undefined) kv.remove(KEY);
  else kv.set(KEY, kept);
  const { BAR_BOTTOM_KEY, systemBarBottom } = await import("./system-bar-bottom");
  expect(BAR_BOTTOM_KEY).toBe(KEY);
  if (saw !== undefined) systemBarBottom.saw(saw);
  const { TabInsets } = await import("./TabInsets");
  const html = renderToStaticMarkup(
    createElement(safeArea.SafeAreaInsetsContext.Provider, { value: live }, createElement(TabInsets, null, createElement(Page))),
  );
  return JSON.parse(html.replace(/&quot;/g, '"')) as Insets;
}

beforeEach(() => {
  world.nativeTabs = true;
});

describe("a tab's pages on the iPhone's system bar", () => {
  it("read the bar's inset on the first frame of a tab UIKit has not shown yet (the bug: the window's 34, then 83 a few frames into the switch)", async () => {
    expect(await read(WINDOW)).toEqual({ ...WINDOW, bottom: 83 });
  });

  it("read the inset Chat last measured on this device, where one is kept", async () => {
    expect(await read(WINDOW, { kept: 90 })).toEqual({ ...WINDOW, bottom: 90 });
  });

  it("read what another tab has heard from UIKit in this run, over what was kept", async () => {
    expect(await read(WINDOW, { kept: 90, saw: 86 })).toEqual({ ...WINDOW, bottom: 86 });
  });

  it("read UIKit's own figure once it has given one, whatever is remembered: the accessory over the bar", async () => {
    expect(await read({ ...WINDOW, bottom: 139 }, { kept: 83 })).toEqual({ ...WINDOW, bottom: 139 });
  });

  it("leave the top and the sides as they are", async () => {
    const live = { top: 47, right: 12, bottom: 34, left: 12 };
    expect(await read(live)).toEqual({ ...live, bottom: 83 });
  });
});

describe("off the system bar (Android, the web, an iPad, iOS below 26)", () => {
  it("the pages read what they are given: the shell hands each tab its insets itself, and nothing is remembered", async () => {
    world.nativeTabs = false;
    expect(await read(WINDOW, { kept: 90 })).toEqual(WINDOW);
    expect(await read({ ...WINDOW, bottom: 0 }, { kept: 90 })).toEqual({ ...WINDOW, bottom: 0 });
  });
});
