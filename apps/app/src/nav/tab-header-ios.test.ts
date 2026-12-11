import { describe, expect, it } from "vitest";

// The bar: messages under the floating header stay sharp and fade into the page, with no backdrop blur and no dark band. On iOS 26 UIKit's
// bar does the opposite (its scroll-edge effect blurs and dims what scrolls under it), so no screen under a tab's stack has a system header at all: a tab's
// root draws its own title and a pushed screen its own way back (nav/PageTop), both under the same EdgeFade as Android and the web. This reads the source so
// a system header cannot come back to any screen unnoticed; ./tab-header-ios.render.test.ts draws the screens and reads what they put on the page.

// the app's tests have no Node types (the convention of its other tests that read a file): the one Node module this needs, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
const read = (path: string) => fs.readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const fsx = node.getBuiltinModule("node:fs") as unknown as { readdirSync(path: URL, opts: { recursive: true }): string[] };

/** The tab roots: each draws TabTitle in its own content and TabHeader (the fade, and a phone's header row) over it, on every platform. */
const TAB_ROOTS = [
  "features/things/ThingsScreen.tsx",
  "features/feed/FeedScreen.tsx",
  "features/ideas/IdeasScreen.tsx",
  "features/mepedia/tab/MepediaTab.tsx",
  "features/today/TodayScreen.tsx",
  "features/library/LibraryScreen.tsx",
];

/** The screens pushed inside a tab: each draws its own way back with PageTop (Mepedia's other pushed pages, Forget, Remove, What Sylo keeps and Sources, are SettingsPage's). */
const PUSHED = [
  "features/mepedia/PageScreen.tsx",
  "features/mepedia/HistoryScreen.tsx",
  "features/mepedia/ImportScreen.tsx",
  "features/mepedia/imports/ImportLiveScreen.tsx",
  "features/mepedia/graph/GrowScreen.tsx",
  "features/library/storage/pages.tsx",
];

/** The code of a file, comments removed, so a sentence about a thing is not mistaken for the thing. */
function code(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

describe("iOS tabs draw their own header like Android and the web", () => {
  const stack = code(read("nav/TabStack.tsx"));

  it("gives a tab's screens no system header, so UIKit has no bar to blur under", () => {
    // no large title anywhere in the stack's defaults, and no toolbar of system buttons in place of TabTitle's
    expect(stack).not.toMatch(/headerLargeTitleEnabled:\s*true/);
    expect(stack).not.toContain("Stack.Toolbar");
  });

  it("declares the tab's own page first, so the stack opens on it and not on the first screen a layout adds (Mepedia's memory sheet)", () => {
    const index = stack.indexOf('<Stack.Screen name="index"');
    expect(index).toBeGreaterThan(-1);
    expect(index).toBeLessThan(stack.indexOf("{children}"));
  });

  it("asks UIKit for no top scroll-edge effect of its own", () => {
    expect(stack).not.toMatch(/scrollEdgeEffects:\s*\{[^}]*\btop\b/);
  });

  it("draws the title and the fade on every platform, not only Android and the web", () => {
    const title = code(read("nav/TabTitle.tsx"));
    expect(title).not.toMatch(/if\s*\(!DRAWS_OWN_TITLE[^)]*\)\s*return null/);
    const edge = title.slice(title.indexOf("export function ScrollEdge"));
    expect(edge).toContain("<EdgeFade");
    expect(edge).not.toContain("DRAWS_OWN_TITLE");
    // the roots' TabHeader is that fade on every platform, with a phone's header row over it and no platform branch of its own
    const header = code(read("nav/TabHeader.tsx"));
    expect(header).toMatch(/\{fade \? <ScrollEdge progress=\{progress\} color=\{color\} room=\{rail \? undefined : room\} \/> : null\}/);
    expect(header).toMatch(/fade = true/);
    expect(header).not.toMatch(/Platform\.OS|DRAWS_OWN_TITLE/);
  });

  it("keeps the face at 56 on iOS too (the system toolbar that cropped it is gone)", () => {
    expect(read("nav/tab-avatar-size.ts")).toMatch(/export const TAB_AVATAR = 56;/);
  });

  for (const path of TAB_ROOTS) {
    it(`${path} takes no iOS-only branch: one page top, the fade over it`, () => {
      const text = code(read(path));
      expect(text).not.toContain("DRAWS_OWN_TITLE");
      expect(text).not.toContain("contentInsetAdjustmentBehavior");
      expect(text).not.toContain("Stack.Screen");
      // the fade's element itself (never the row alone, which is `<TabHeaderRow`)
      expect(text).toMatch(/<TabHeader\s/);
      expect(text).toMatch(/<TabTitle|TabTitle /);
    });
  }

  it("Today's pull-to-poke tells the header fade where the page scrolls, since its handler owns the scroll on iOS", () => {
    const poke = code(read("features/today/PullPoke.tsx"));
    expect(poke).toMatch(/edge\.set\(scrollProgress\(/);
    expect(code(read("features/today/TodayScreen.tsx"))).toMatch(/usePullPoke\(\{[^}]*edge:\s*edge\.progress/);
  });

  it("keeps every system blur, large title and toolbar out of the tabs' stack (a tab's layout only names its tab)", () => {
    // the stack all six tabs share
    expect(stack).not.toMatch(/headerBlurEffect/);
    expect(stack).not.toMatch(/headerLargeTitleEnabled:\s*(true|Platform)/);
    expect(stack).not.toMatch(/unstable_header|headerSearchBarOptions|headerRight|headerLeft/);
    // the tabs' layouts add nothing to the root screen's options: no `index` entry that could bring a header back
    for (const tab of ["things", "feed", "ideas", "mepedia", "today", "drive"]) {
      const layout = code(read(`screens/(app)/${tab}/_layout.tsx`));
      expect(layout, `${tab}/_layout uses TabStack`).toContain("<TabStack");
      expect(layout, `${tab}/_layout leaves the root screen to TabStack`).not.toMatch(/name="index"/);
      expect(layout, `${tab}/_layout brings no large title`).not.toMatch(/headerLargeTitleEnabled:\s*true/);
      expect(layout, `${tab}/_layout brings no blur`).not.toMatch(/headerBlurEffect|scrollEdgeEffects/);
    }
  });

  it("no file in the app asks UIKit for a large title, a header blur, a top scroll-edge effect or a toolbar of system buttons", () => {
    const files = fsx.readdirSync(new URL("../", import.meta.url), { recursive: true }).filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f));
    for (const f of files) {
      const text = code(read(f));
      expect(text, `${f} turns a large title on`).not.toMatch(/headerLargeTitleEnabled:\s*true/);
      expect(text, `${f} asks for a header blur`).not.toMatch(/headerBlurEffect/);
      expect(text, `${f} asks UIKit for a top scroll-edge effect`).not.toMatch(/scrollEdgeEffects:\s*\{[^}]*\btop\b/);
      expect(text, `${f} puts system buttons in a bar`).not.toContain("Stack.Toolbar");
    }
  });

  it("names no file that still branches on a system bar for iOS (DRAWS_OWN_TITLE, NATIVE_HEADER), and none that insets a scroller for one", () => {
    const files = fsx.readdirSync(new URL("../", import.meta.url), { recursive: true }).filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f));
    for (const f of files) {
      const text = code(read(f));
      expect(text, `${f} still keys its top on the system bar`).not.toMatch(/DRAWS_OWN_TITLE|NATIVE_HEADER/);
    }
    for (const f of [...PUSHED, "features/settings/parts.tsx"]) {
      expect(code(read(f)), `${f} lets UIKit inset its scroller for a bar`).not.toContain("contentInsetAdjustmentBehavior");
    }
  });

  it("gives no screen under a tab's stack a system header: TabStack hides it for every screen, and no layout brings one back", () => {
    expect(stack).toMatch(/screenOptions=\{\{[\s\S]*?headerShown:\s*false/);
    // no way for a tab to opt a screen in (a `header` prop), and no header option of any kind in the stack's defaults
    expect(stack).not.toMatch(/\bheader\??\s*[:=]\s*(true|false)|header = true|headerShown:\s*(true|header|Platform)/);
    expect(stack).not.toMatch(/headerTransparent|headerTintColor|headerShadowVisible|headerTitle|headerBackTitle/);
    for (const tab of ["things", "feed", "ideas", "mepedia", "today", "drive"]) {
      const layout = code(read(`screens/(app)/${tab}/_layout.tsx`));
      expect(layout, `${tab}/_layout shows a header`).not.toMatch(/header[A-Z]\w*\s*:|headerShown/);
      expect(layout, `${tab}/_layout titles a screen for a bar that is not drawn`).not.toMatch(/title:\s*["'`]/);
    }
    expect(code(read("app/(app)/chat/_layout.tsx"))).not.toMatch(/header[A-Z]\w*\s*:|header=/);
  });

  it("gives Settings' own stack no system header either: each page draws its top with SettingsPage", () => {
    const settings = code(read("screens/settings/_layout.tsx"));
    expect(settings).toMatch(/screenOptions=\{\{[\s\S]*?headerShown:\s*false/);
    expect(settings).not.toMatch(/headerLargeTitleEnabled|headerTransparent|unstable_header|Stack\.Toolbar|headerShown:\s*(ios|Platform)/);
    const parts = code(read("features/settings/parts.tsx"));
    // Settings' pages draw their own one header (features/settings/SettingsHeader: the title, then Close or Back on the right), and on a phone the
    // bar that stays as the page scrolls, on the header fade (SettingsBar draws ui/EdgeFade)
    expect(parts).toContain("<SettingsHeader");
    expect(parts).toContain("<SettingsBar");
    expect(code(read("features/settings/SettingsHeader.tsx"))).toContain("<EdgeFade");
    expect(parts).not.toMatch(/Stack\.Screen|headerTitle/);
  });

  for (const path of PUSHED) {
    it(`${path}: a screen pushed inside a tab draws its own way back and takes no system bar`, () => {
      const text = code(read(path));
      expect(text).toContain("<PageTop");
      expect(text).not.toContain("Stack.Screen");
      expect(text).not.toMatch(/headerBackTitle|headerLargeTitleEnabled|headerTitle|Stack\.Toolbar/);
      // under the status bar a scroller's content dissolves into the page's colour, never slicing under the clock (Grow's graph does not scroll)
      if (!path.endsWith("GrowScreen.tsx")) expect(text, `${path} has no header fade`).toContain("<ScrollEdge");
    });
  }

  it("gives the fade no backdrop blur on any platform", () => {
    const fade = code(read("ui/EdgeFade.tsx"));
    expect(fade).not.toMatch(/BlurView|expo-blur|backdropFilter|backdrop-filter/);
  });
});
