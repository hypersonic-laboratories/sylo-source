/**
 * The folder picker lists first, as Sylo RS's does (a bare text input for the folder gave no list of the workspaces): a computer's folders are rows
 * (the name, the path under it), and "Another folder" is a quiet last row in the same card, which becomes a field only when it is pressed, never when the sheet opens.
 * Drawn by react-native-web, the web build's renderer; the press itself is checked in the web build (the scripted host, 390 wide).
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  (globalThis as { __DEV__?: boolean }).__DEV__ = false;
});
vi.mock("react-native", async () => await import("react-native-web"));
vi.mock("react-native-reanimated", async () => {
  const web = await import("react-native-web");
  const curve = () => () => 0;
  return {
    default: { View: web.View },
    useSharedValue: (value: number) => ({ get: () => value, set: () => {} }),
    useAnimatedStyle: () => ({}),
    withSpring: (value: number) => value,
    withTiming: (value: number) => value,
    cubicBezier: curve,
    Easing: { bezier: curve, linear: () => 0 },
    ReduceMotion: { Never: "never", System: "system", Always: "always" },
  };
});
vi.mock("@/../modules/sylo-clamp", () => ({ SyloClampText: () => null }));
vi.mock("expo-symbols", () => ({ SymbolView: () => null }));
vi.mock("@/design/haptics", () => ({ haptic: () => {} }));
vi.mock("@/design/theme", async () => {
  const tokens = await import("@/design/tokens");
  return { useTheme: () => ({ scheme: "light", colors: tokens.colors.light }) };
});
vi.mock("@/design", async () => {
  const tokens = await import("@/design/tokens");
  return { radius: tokens.radius, layout: tokens.layout, useTheme: () => ({ scheme: "light", colors: tokens.colors.light }) };
});

import { PickBody, type PickSection } from "./PickBody.tsx";

const section = (over: Partial<PickSection> = {}): PickSection => ({
  key: "h1",
  rows: [
    { id: "~/Developer/sylo-cloud", label: "sylo-cloud", line: "~/Developer/sylo-cloud", on: true },
    { id: "~/Developer/quoll-workspace", label: "quoll-workspace", line: "~/Developer/quoll-workspace" },
  ],
  type: { label: "Another folder", placeholder: "~/Developer/app", accept: () => undefined },
  ...over,
});
const html = (s: PickSection) => renderToStaticMarkup(createElement(PickBody, { section: s, onPick: () => {} }));

describe("the folder picker", () => {
  it("lists the folders as rows, each with its path under the name, and ends with a quiet Another folder row", () => {
    const out = html(section());
    const at = (text: string) => out.indexOf(text);
    expect(at("sylo-cloud")).toBeGreaterThan(-1);
    expect(at("quoll-workspace")).toBeGreaterThan(at("sylo-cloud"));
    expect(out).toContain("~/Developer/quoll-workspace");
    expect(at("Another folder")).toBeGreaterThan(at("quoll-workspace"));
  });

  it("shows no text field when it opens: the field comes only from pressing Another folder", () => {
    expect(html(section())).not.toMatch(/<input|<textarea/);
    expect(html(section({ rows: [], none: "No folders on Bison yet." }))).not.toMatch(/<input|<textarea/);
  });

  it("with no folder to list says so and still offers Another folder", () => {
    const out = html(section({ rows: [], none: "No folders on Bison yet." }));
    expect(out).toContain("No folders on Bison yet.");
    expect(out).toContain("Another folder");
  });

  it("offers no Another folder row to a section that takes no typed choice", () => {
    const { type: _type, ...plain } = section();
    expect(html(plain)).not.toContain("Another folder");
  });

  it("a computer that did not answer says so and offers Try again, above Another folder", () => {
    const out = html(section({ rows: [], none: "Bison didn't answer yet.", retry: { label: "Try again", onPress: () => {} } }));
    expect(out).toContain("Bison didn&#x27;t answer yet.");
    expect(out.indexOf("Try again")).toBeGreaterThan(-1);
    expect(out.indexOf("Another folder")).toBeGreaterThan(out.indexOf("Try again"));
    expect(html(section({ retry: { label: "Try again", onPress: () => {} } }))).toContain("Try again");
    expect(html(section())).not.toContain("Try again");
  });

  it("a computer that did not answer says so and offers Try again over the folders it has", () => {
    const out = html(section({ none: "Bison didn't answer yet.", retry: { label: "Try again", onPress: () => {} } }));
    expect(out).toContain("Bison didn&#x27;t answer yet.");
    expect(out).toContain("Try again");
    expect(out).toContain("quoll-workspace");
    expect(out.indexOf("Try again")).toBeLessThan(out.indexOf("quoll-workspace"));
  });
});
