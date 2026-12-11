/**
 * Owner decision (and before it #539 after #507): iPhone on iOS 26+ draws UIKit's own tab bar (NativeTabs, the system Liquid Glass). It was
 * replaced by a JS bar twice (#507, #1966). Don't edit this test to land a redesign: ask the owner.
 *
 * Both times the bar went, the same pull request rewrote the test that held it, so a guard alone was not enough: this one says why it exists. What it holds:
 *  1. The shell draws NativeShell where nav/native-tabs.ts says (an iPhone, iOS 26+, a build with a bar), before any hook.
 *  2. NativeShell.ios.tsx is UIKit's bar: NativeTabs, icon-only triggers with spoken labels, count badges, icons by asset-catalog name, hidden for a call.
 *     It draws none of SyloNav's JS bar.
 *  3. Android and the web never load it (the stub imports nothing native), so they keep SyloNav as they are.
 *  4. Chat's composer floats on the system bar there (`ON_SYSTEM_BAR`), and the symbol sets the bar draws ship with every tab.
 *  5. An app that isn't docked opens: UIKit shows only a route that is an item of its bar, so the route in front is one (the slot, nav/systemBar.ts), and a
 *     hidden trigger stays a route the router can reach (patches/expo-router@57.0.24.patch). Without either, a link to it went nowhere or showed Chat.
 */
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../test-support/file-path";
import { ALL_TABS } from "./tab-table";

// the app's tests have no Node types: the few calls this makes, typed here (as layout-source.guard.test.ts does)
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as {
  readFileSync(path: string, encoding: "utf8"): string;
  existsSync(path: string): boolean;
};

const SRC = filePathOf(new URL("..", import.meta.url));
const APP = filePathOf(new URL("../..", import.meta.url));
const REPO = filePathOf(new URL("../../../..", import.meta.url));

/** Comments may name what they explain: code only. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const read = (path: string) => code(fs.readFileSync(`${SRC}${path}`, "utf8"));

describe("the iOS system tab bar (owner decision: ask the owner before changing this test)", () => {
  it("is drawn on an iPhone on iOS 26+, with a bar, where Liquid Glass is available", () => {
    expect(read("nav/native-tabs.ts")).toMatch(
      /export const NATIVE_TABS = Platform\.OS === "ios" && !Platform\.isPad && HAS_TAB_BAR && isLiquidGlassAvailable\(\);/,
    );
  });

  it("is what the shell returns there, before any hook", () => {
    const layout = read("app/(app)/_layout.tsx");
    expect(layout).toContain('import { NativeShell } from "@/nav/NativeShell";');
    expect(layout).toContain('import { NATIVE_TABS } from "@/nav/native-tabs";');
    expect(layout).toMatch(/export default function AppTabs\(\) \{\s*if \(NATIVE_TABS\)\s*return \(\s*<NativeShell>/);
  });

  it("is UIKit's own bar: NativeTabs, icons alone with their names spoken, count badges, icons by name, out of the way for a call", () => {
    const shell = read("nav/NativeShell.ios.tsx");
    expect(shell).toContain('import { NativeTabs } from "expo-router/unstable-native-tabs";');
    expect(shell).toContain("<NativeTabs.Trigger");
    expect(shell).toContain("<NativeTabs.Trigger.Label hidden>");
    expect(shell).toContain("<NativeTabs.Trigger.Badge");
    expect(shell).toContain("accessibilityLabel={spokenTab(");
    // the system bar stays UIKit's: it stands aside for a call, and (if a custom app has its own bottom navigation, we don't
    // show ours) for an app your Sylo made that draws its own (nav/bar-yield.ts, bundle rule 48)
    expect(shell).toContain("hidden={callNav || yielded}");
    expect(shell).toContain("const yielded = useBarYielded();");
    expect(shell).toContain("useNavIsCall()");
    expect(shell).toContain("unstable_nativeProps={{ ios: tabIcons(");
    expect(shell).toContain("minimizeBehavior={minimize}");
    expect(shell).toContain("<NativeTabs.BottomAccessory>");
  });

  it("draws none of the JS bar", () => {
    const shell = read("nav/NativeShell.ios.tsx");
    // by alias or by path: "@/nav/sylonav", "./sylonav/SyloNav", "../nav/sylonav/..."
    expect(shell).not.toMatch(/from "(@\/nav\/|(\.{1,2}\/)+(nav\/)?)sylonav(\/[^"]*)?"/);
    expect(shell).not.toContain("<SyloNav");
    expect(shell).not.toContain("NavGlass");
    expect(shell).not.toMatch(/from "expo-router\/ui"/);
    expect(shell).not.toMatch(/<(Tabs|TabSlot|TabList)\b/);
  });

  it("stays out of Android and the web: the stub loads nothing native, and no other file draws NativeTabs", () => {
    const stub = read("nav/NativeShell.tsx");
    expect(stub).not.toContain("unstable-native-tabs");
    expect(stub).toMatch(/export function NativeShell\([^)]*\): null \{\s*return null;\s*\}/);
    // an `.ios` route file can't share the shell with _layout.tsx (it would resolve to itself): the branch lives in _layout.tsx, and there is none
    expect(fs.existsSync(`${SRC}app/(app)/_layout.ios.tsx`)).toBe(false);
    // and no platform file shadows the choice or the stub: `.ios` would win over native-tabs.ts on every iPhone, `.native` over both on Android too
    for (const shadow of ["nav/native-tabs.ios.ts", "nav/native-tabs.native.ts", "nav/NativeShell.native.tsx"]) {
      expect(fs.existsSync(`${SRC}${shadow}`), shadow).toBe(false);
    }
  });

  it("opens an app that isn't docked: the route in front is an item of the bar, and a hidden trigger is still a route", () => {
    const shell = read("nav/NativeShell.ios.tsx");
    expect(shell).toContain("useRoute()");
    // the address's app backs the navigator's (the opened app takes the last spot, never UIKit's More page)
    expect(shell).toMatch(/const front = surestFront\(frontRoute\(route, now\.asked, ROUTE_NAMES\), address, ROUTE_NAMES\);/);
    // an ask from outside the shell is answered by the address and dropped: one that stood for good put a sixth tab, and UIKit's More, in the bar
    expect(shell).toContain("const now = seeShellRoute(seen, route, address);");
    expect(shell).toContain("useState<ShellSeen>(() => firstShellSeen(route, address))");
    expect(shell).toMatch(/const bar = systemBarItems\(/);
    expect(shell).toContain("hidden={!drawn.has(name)}");
    const patch = fs.readFileSync(`${REPO}patches/expo-router@57.0.24.patch`, "utf8");
    expect(patch).toContain("diff --git a/build/layouts/withLayoutContext.js b/build/layouts/withLayoutContext.js");
    expect(patch).toMatch(/^-\s+protectedScreens\.add\(child\.props\.name\);$/m);
    expect(patch).toContain("diff --git a/build/native-tabs/NativeBottomTabsNavigator.js b/build/native-tabs/NativeBottomTabsNavigator.js");
    expect(patch).toContain("+        .filter((route) => descriptors[route.key].options?.hidden !== true || route.key === focusedKey)");
  });

  it("carries Chat's composer on the system bar", () => {
    const chat = read("app/(app)/chat/index.tsx");
    expect(chat).toContain("const ON_SYSTEM_BAR = NATIVE_TABS;");
    expect(chat).toMatch(/chatBarBottom\(\{[^}]*onSystemBar: ON_SYSTEM_BAR/);
  });

  it("ships the symbol sets it draws: the plugin, and a filled set and a selected image for every tab", () => {
    expect(fs.readFileSync(`${APP}app.json`, "utf8")).toContain("./plugins/withSyloSymbols.js");
    for (const tab of ALL_TABS) {
      expect(fs.existsSync(`${APP}assets/ios-symbols/sylo.${tab.id}.fill.symbolset`), tab.id).toBe(true);
      expect(fs.existsSync(`${APP}assets/ios-symbols/sylo.${tab.id}.selected.imageset`), tab.id).toBe(true);
    }
    expect(fs.existsSync(`${APP}assets/ios-symbols/sylo.remote.fill.symbolset`)).toBe(true);
    expect(fs.existsSync(`${APP}assets/ios-symbols/sylo.remote.selected.imageset`)).toBe(true);
  });
});
