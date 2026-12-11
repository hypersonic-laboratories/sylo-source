/**
 * The press half of the folder picker's rule (Pick.render.test.ts has the markup): "Another folder" is a row until it is pressed, and pressing it turns it into the
 * field, which has the keyboard. Run by the real reconciler (src/fx/test-hook-root.ts) over stand-ins that record what is drawn and keep the rows' presses.
 */
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { hookRoot } from "@/fx/test-hook-root";

const drawn = vi.hoisted(() => ({ presses: new Map<string, () => void>(), fields: [] as { label: string; autoFocus: boolean }[] }));

vi.mock("react-native", () => ({ StyleSheet: { create: <T>(styles: T) => styles }, View: ({ children }: { children?: ReactNode }) => children ?? null }));
vi.mock("expo-symbols", () => ({ SymbolView: () => null }));
vi.mock("@/design/theme", async () => {
  const tokens = await import("@/design/tokens");
  return { useTheme: () => ({ scheme: "light", colors: tokens.colors.light }) };
});
vi.mock("@/ui/Text", () => ({ Text: () => null }));
vi.mock("@/ui/SheetParts", () => ({ SheetCard: ({ children }: { children?: ReactNode }) => children ?? null }));
vi.mock("@/ui/Field", () => ({
  Field: (props: { label: string; autoFocus?: boolean }) => {
    drawn.fields.push({ label: props.label, autoFocus: props.autoFocus === true });
    return null;
  },
}));
vi.mock("@/ui/PressableScale", () => ({
  PressableScale: (props: { accessibilityLabel: string; onPress: () => void }) => {
    drawn.presses.set(props.accessibilityLabel, props.onPress);
    return null;
  },
}));

import { PickBody, type PickSection } from "./PickBody";

const section: PickSection = {
  key: "h1",
  rows: [{ id: "~/Developer/sylo-cloud", label: "sylo-cloud", line: "~/Developer/sylo-cloud" }],
  type: { label: "Another folder", placeholder: "~/Developer/app", accept: () => undefined },
};

afterEach(() => {
  drawn.presses.clear();
  drawn.fields.length = 0;
});

describe("the folder picker's Another folder row", () => {
  it("is a row with no field until pressed, then the field with the keyboard and no row", () => {
    const root = hookRoot();
    root.render(createElement(PickBody, { section, onPick: () => {} }));
    expect(drawn.presses.has("Another folder")).toBe(true);
    expect(drawn.fields).toEqual([]);

    const press = drawn.presses.get("Another folder");
    drawn.presses.clear();
    press?.();
    root.flush();
    expect(drawn.fields).toEqual([{ label: "Another folder", autoFocus: true }]);
    // the row is gone with the press (a redraw of the sheet's rows no longer offers it), the listed folder stays
    expect(drawn.presses.has("Another folder")).toBe(false);
    expect(drawn.presses.has("sylo-cloud, ~/Developer/sylo-cloud")).toBe(true);
    root.unmount();
  });
});
