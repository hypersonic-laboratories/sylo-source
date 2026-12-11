/**
 * A render error inside the live view stops at the view (./ViewerBoundary.tsx): the screen it leaves is calm and has a way back, the error is reported
 * once, and "Open again" draws the view afresh. The real boundary and the real fallback run in a headless React root; the buttons and words are stand-ins
 * that record what they were given.
 */
import { createElement, isValidElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { type HookRoot, hookRoot } from "../../../fx/test-hook-root";

const seen = vi.hoisted(() => ({ pills: [] as { label: string; onPress: () => void }[], words: [] as string[] }));
const nav = vi.hoisted(() => ({ canGoBack: true, back: vi.fn(), replace: vi.fn() }));
const reported = vi.hoisted(() => vi.fn());

vi.mock("react-native", () => ({
  StyleSheet: { create: <T>(styles: T): T => styles },
  View: ({ children }: { children?: ReactNode }) => children ?? null,
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock("expo-router", () => ({ router: { canGoBack: () => nav.canGoBack, back: nav.back, replace: nav.replace } }));
vi.mock("../../../ui", () => ({
  Text: ({ children }: { children?: ReactNode }) => {
    // a line written with <Trans> arrives as its element: the English message is its text
    seen.words.push(isValidElement(children) ? String((children.props as { message?: string }).message) : String(children));
    return null;
  },
}));
vi.mock("./takeover/Pill", () => ({
  Pill: ({ label, onPress }: { label: string; onPress: () => void }) => {
    seen.pills.push({ label, onPress });
    return null;
  },
}));
vi.mock("./takeover/TakeoverPanel", () => ({ PANEL: { page: "#050505", text: "#FFFFFF", dim: "#A3A3A3" } }));
vi.mock("../../../core/errors/reporting.ts", () => ({ reportError: reported }));
vi.mock("../../../core/theme/tokens.ts", () => ({ SPACE: { xl: 24, md: 12 } }));
vi.mock("../../../core/ui/button.tsx", () => ({ Button: () => null }));
vi.mock("../../../core/ui/text.tsx", () => ({ Text: () => null }));

const { ViewerBoundary } = await import("./ViewerBoundary");

let root: HookRoot;
let broken = true;
let drawn = 0;

function View2() {
  drawn++;
  if (broken) {
    throw new Error("Maximum update depth exceeded");
  }
  return null;
}

const draw = () => root.render(createElement(ViewerBoundary, null, createElement(View2)));
const pill = (label: string) => seen.pills.findLast((each) => each.label === label);

beforeEach(() => {
  root = hookRoot();
  broken = true;
  drawn = 0;
  seen.pills.length = 0;
  seen.words.length = 0;
  nav.canGoBack = true;
  nav.back.mockClear();
  nav.replace.mockClear();
  reported.mockClear();
  // React logs a caught render error to the console; the test knows
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("a crash inside the live view", () => {
  it("leaves a calm screen with a way back instead of a blank app, and reports the error once", () => {
    draw();
    expect(seen.words).toContain("The live view stopped");
    expect(pill("Open again")).toBeDefined();
    expect(pill("Close")).toBeDefined();
    expect(reported).toHaveBeenCalledTimes(1);
    expect(reported.mock.calls[0]?.[1]).toBe("app.render");
    // no word of the screen says what went wrong inside it, and none names an agent, assistant or bot
    for (const words of seen.words) {
      expect(words).not.toMatch(/agent|assistant|bot|Maximum|—/i);
    }
  });

  it("Close goes back to what was under the view, or to the chat when nothing is", () => {
    draw();
    pill("Close")?.onPress();
    expect(nav.back).toHaveBeenCalledTimes(1);
    nav.canGoBack = false;
    pill("Close")?.onPress();
    expect(nav.replace).toHaveBeenCalledWith("/chat");
  });

  it("Open again draws the view afresh: a view that works now is back, one that fails again stops at the same screen", () => {
    draw();
    // it fails again: the same screen
    pill("Open again")?.onPress();
    root.flush();
    expect(pill("Open again")).toBeDefined();
    expect(reported).toHaveBeenCalledTimes(2);
    // it works now: the screen is gone and the view is drawn
    broken = false;
    const again = pill("Open again");
    seen.pills.length = 0;
    const before = drawn;
    again?.onPress();
    root.flush();
    expect(drawn).toBeGreaterThan(before);
    expect(seen.pills).toHaveLength(0);
  });

  it("a view that does not fail is drawn as it is, with nothing of the boundary", () => {
    broken = false;
    draw();
    expect(seen.pills).toHaveLength(0);
    expect(reported).not.toHaveBeenCalled();
  });
});
