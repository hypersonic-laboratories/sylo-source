/**
 * What keeps a tab switch cheap on the phone, held as source (no renderer here can run Android's Activity or a transition):
 *
 * - the router's switch runs as a transition, so React cuts what the new route draws into slices that give way to a touch (it was one 200-400 ms run
 *   behind the page appearing, with the thread closed to touches);
 * - a screen's focus (`useScreenFocused`) reaches its readers as a transition too, not through the library's `useIsFocused`, whose store update is
 *   urgent: a switch flipped it for every reader in both tabs and drew 200-450 components in each of them in the one commit after the tap.
 *
 * Measured on a release build on an emulator: tap to the page drawn (JS free for two frames), 16 switches, median 615 ms before, 166 ms with both.
 *
 * And on the iPhone's system bar (UIKit switches the page itself, so what is left is work that lands after the switch; on a phone, switching was
 * sometimes fast and sometimes glitchy):
 *
 * - a tab's first visit draws its page once: its pages read the bar's inset from their first frame (./TabInsets.tsx), where they read the window's and drew
 *   again a few frames into the switch, the veil under the bar popping in (./tab-bottom.test.ts and ./tab-insets.render.test.ts hold the rule);
 * - a switch draws the bar's shell once, not twice, and never Chat's whole screen: neither reads the focused tab back from the store the shell writes it to;
 * - nothing in a tab that stays mounted follows the address as a hook for what it only needs at a press.
 */
import { describe, expect, it } from "vitest";

// the app's tests have no Node types: the few calls this makes, typed here (as stack-hidden.guard.test.ts does)
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
const read = (rel: string) => fs.readFileSync(new URL(rel, import.meta.url), "utf8");
/** Comments that explain what is absent may name it: code only. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

describe("a tab switch is cheap", () => {
  it("runs the router's switch as a transition, after the page is put in front", () => {
    expect(code(read("./sylonav/useBar.ts"))).toMatch(/pendTab\(id\)\) setTimeout\(\(\) => startTransition\(\(\) => switchTab\(route, \{\}\)\), 0\)/);
  });

  it("gives a screen's focus to its readers as a transition, never through useIsFocused", () => {
    const hook = code(read("../design/useReducedMotion.ts"));
    expect(hook).toMatch(/startTransition\(\(\) => setFocused\(navigation\.isFocused\(\)\)\)/);
    expect(hook).not.toMatch(/useIsFocused/);
  });

  it("has no tab's data hook read the focus urgently either (the Feed's asks)", () => {
    expect(code(read("../features/feed/live.ts"))).not.toMatch(/useIsFocused/);
  });
});

describe("on the iPhone's system bar, a switch leaves no work behind it", () => {
  it("every tab's stack but Chat's reads the steady safe area", () => {
    const stack = code(read("./TabStack.tsx"));
    expect(stack).toContain('import { TabInsets } from "./TabInsets";');
    expect(stack).toMatch(/\{tab === "chat" \? page : <TabInsets>\{page\}<\/TabInsets>\}/);
  });

  it("hands the pages one object while its numbers hold, and UIKit's own figure from the render it arrives in", () => {
    const insets = code(read("./TabInsets.tsx"));
    // a new object for the same numbers would draw every reader of the safe area again, which is the second draw this removes
    expect(insets).toMatch(/const insets = useMemo\(\(\) => \(\{ top, left, right, bottom \}\), \[top, left, right, bottom\]\);/);
    expect(insets).toContain("<SafeAreaInsetsContext.Provider value={insets}>");
    expect(insets).toMatch(/if \(bar && !told\) setTold\(true\);/);
    expect(insets).toMatch(/tabBottom\(\{ safeBottom: live\.bottom, told: told \|\| bar, floor: barFloor\(WINDOW_BOTTOM, known\) \}\)/);
    // only where UIKit draws the bar: the JS bar's shell hands each tab its insets itself (./TabScreens.tsx)
    expect(insets).toMatch(/= NATIVE_TABS \? SystemBarInsets : AsItIs;/);
  });

  it("has Chat tell the other tabs the bar's inset it measured, under the key it keeps it by", () => {
    const chat = code(read("../app/(app)/chat/index.tsx"));
    expect(chat).toContain("const BAR_BOTTOM = BAR_BOTTOM_KEY;");
    expect(chat).toContain("systemBarBottom.saw(barBottom);");
    expect(code(read("./system-bar-bottom.ts"))).toContain("if (NATIVE_TABS) systemBarBottom.remember(kv.getNumber(BAR_BOTTOM_KEY));");
  });

  it("draws the bar's shell once a switch: the accessory is asked about the app this render has in front, not the one the store is told after it", () => {
    expect(code(read("./NativeShell.ios.tsx"))).toContain("const active = useAccessoryShown(tab);");
    const store = code(read("./accessory/store.ts"));
    expect(store).toMatch(/export function useAccessoryShown\(front\?: AppId \| null\): boolean \{/);
    expect(store).toMatch(/const stored = useShell\(\(s\) => \(front === undefined \? s\.tab : null\)\);/);
  });

  it("never draws Chat's screen for a switch between two other tabs: it asks only whether Chat is in front, and only for the Mac window's row", () => {
    const chat = code(read("../app/(app)/chat/index.tsx"));
    expect(chat).not.toMatch(/useShell\(\(s\) => s\.tab\)/);
    expect(chat).toContain('const chatInFront = useShell((s) => titleRow && s.tab === "chat");');
  });

  it("reads the address at a press, not as a hook, in the tabs that stay mounted (Tasks' Routines)", () => {
    const routines = code(read("../features/things/RoutinesSection.tsx"));
    expect(routines).not.toMatch(/useGlobalSearchParams|usePathname|useSegments/);
    expect(routines).toContain('currentUrlParam("routines")');
  });
});
