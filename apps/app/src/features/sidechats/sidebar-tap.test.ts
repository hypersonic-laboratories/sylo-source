// A ☰ that opens the sidebar never loses a touch (./sidebar-tap.ts): a touch the tap gesture let go (held past a tap's half second, or cut off
// mid-way) is the press's to act on. Staging build 11 on an iPhone: a slow tap on Chat's ☰ did nothing, the press thinking the gesture had it.
import ts from "typescript";
import { beforeEach, describe, expect, it, vi } from "vitest";

type TapConfig = { hitSlop?: number; onBegin: () => void; onActivate: () => void };
const seen = vi.hoisted(() => ({ config: undefined as TapConfig | undefined }));
vi.mock("react", () => ({ useRef: <T>(v: T) => ({ current: v }) }));
vi.mock("react-native-gesture-handler", () => ({
  useTapGesture: (config: TapConfig) => {
    seen.config = config;
    return {};
  },
}));
// one value for both threads, as the synchronous read gives JS
vi.mock("react-native-reanimated", () => ({
  useSharedValue: <T>(v: T) => {
    let value = v;
    return { get: () => value, set: (next: T) => (value = next) };
  },
}));
vi.mock("react-native-worklets", () => ({ scheduleOnRN: (fn: () => void) => fn() }));
vi.mock("./drawer-motion", () => ({ useDrawerToggle: () => null }));

import { filePathOf } from "../../../test-support/file-path";
import { pressActs, TAP_SLOP, useSidebarTap } from "./sidebar-tap.ts";

let toggles = 0;
let sidebar: ReturnType<typeof useSidebarTap>;
let tap: TapConfig;
beforeEach(() => {
  toggles = 0;
  sidebar = useSidebarTap(() => toggles++);
  if (!seen.config) throw new Error("no tap gesture");
  tap = seen.config;
});

describe("a press on the sidebar's ☰", () => {
  it("decides by whether the gesture took the touch", () => {
    expect(pressActs(true, true)).toBe(false);
    expect(pressActs(true, false)).toBe(true);
    expect(pressActs(false, false)).toBe(true);
    expect(pressActs(false, true)).toBe(true);
  });

  it("moves the drawer once on a quick tap: the gesture takes it, and the press heard after it does nothing", () => {
    tap.onBegin();
    sidebar.pressIn();
    tap.onActivate();
    sidebar.press();
    expect(toggles).toBe(1);
  });

  it("moves it once on a slow tap the gesture let go (held past half a second): the press acts", () => {
    tap.onBegin();
    sidebar.pressIn();
    sidebar.press();
    expect(toggles).toBe(1);
  });

  it("moves it on a slow tap after a quick one whose press never ran (Android cancels it): the new touch clears the old mark", () => {
    tap.onBegin();
    sidebar.pressIn();
    tap.onActivate();
    sidebar.pressOut();
    expect(toggles).toBe(1);
    // the press never ran; the next touch is held too long for a tap
    tap.onBegin();
    sidebar.pressIn();
    sidebar.press();
    expect(toggles).toBe(2);
  });

  it("moves it once on a screen reader's click, which has no touch, whatever an earlier tap left", () => {
    tap.onBegin();
    tap.onActivate();
    sidebar.press();
    expect(toggles).toBe(2);
  });

  it("begins on every touch the press can get: the gesture reaches as far past the circle as the press does", () => {
    expect(tap.hitSlop).toBe(TAP_SLOP);
    const pressable = ts.sys.readFile(filePathOf(new URL("../../ui/PressableScale.tsx", import.meta.url))) ?? "";
    expect(pressable).toContain(`hitSlop = ${TAP_SLOP},`);
    // the ☰ is a glass button on the press's default reach: one of its own would outgrow the gesture's
    const glass = ts.sys.readFile(filePathOf(new URL("../../ui/GlassIconButton.tsx", import.meta.url))) ?? "";
    expect(glass).not.toContain("hitSlop");
  });

  it("leaves the mark to the gesture: a write from JS lands on the UI thread late and could clear a later tap's mark", () => {
    const hook = ts.sys.readFile(filePathOf(new URL("./sidebar-tap.ts", import.meta.url))) ?? "";
    const press = hook.slice(hook.indexOf("press: () => {"), hook.indexOf("pressOut:"));
    expect(press).toContain("took.get()");
    expect(press).not.toContain("took.set");
  });
});

describe("the phone's sidebar under the app's card", () => {
  it("takes a touch as soon as it shows, not once JS has heard the drawer open (the ☰ moves it on the UI thread)", () => {
    const drawer = ts.sys.readFile(filePathOf(new URL("./SideDrawer.tsx", import.meta.url))) ?? "";
    const sidebar = drawer.slice(drawer.indexOf("<GestureDetector gesture={sweep}>"), drawer.indexOf("<SidebarHere"));
    expect(sidebar).toContain('pointerEvents="auto"');
    expect(sidebar).not.toContain("pointerEvents={open");
  });
});
