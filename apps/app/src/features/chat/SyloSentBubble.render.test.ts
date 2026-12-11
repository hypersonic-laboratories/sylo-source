// A line your Sylo sent draws as its own washed bubble with who sent it as its first line INSIDE it, over its words.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const state = vi.hoisted(() => ({ name: "Mochi" }));

vi.mock("react-native", async () => await import("react-native-web"));
vi.mock("expo-router", () => ({ router: { push: () => {} } }));
vi.mock("expo-symbols", async () => ({ SymbolView: (await import("react-native-web")).View }));
vi.mock("@/features/background/task", () => ({ taskHref: (id: string) => `/task/${id}` }));
vi.mock("./open-message", () => ({ openMessage: () => {} }));
vi.mock("@/ui", async () => {
  const { createElement: h } = await import("react");
  return { Text: ({ children, testID }: { children: unknown; testID?: string }) => h("span", { "data-testid": testID }, children as string) };
});
vi.mock("@/design", async () => {
  const { colors } = await import("@/design/tokens");
  return { announce: () => {}, haptic: () => {}, useTheme: () => ({ colors: colors.light, isDark: false, scheme: "light" }) };
});

import { filePathOf } from "../../../test-support/file-path";
import { SyloSentFace } from "./SyloSentBubble.tsx";

const html = (name: string, linked: boolean) =>
  renderToStaticMarkup(createElement(SyloSentFace, { name, linked, children: createElement("span", null, "Run the tests again") }));

describe("a Sylo-sent line", () => {
  it("says who sent it over its words", () => {
    const out = html(state.name, true);
    expect(out).toContain("From Mochi");
    expect(out).toContain("Run the tests again");
  });
  it("holds the caption inside the bubble, before the words (not over it, as the first outlined design did: guard)", () => {
    const out = html("Mochi", true);
    const face = out.indexOf('data-testid="sylo-sent-face"');
    const caption = out.indexOf('data-testid="sylo-sent-caption"');
    const words = out.indexOf("Run the tests again");
    expect(face).toBeGreaterThan(-1);
    expect(caption).toBeGreaterThan(face);
    expect(words).toBeGreaterThan(caption);
  });
  it("is its painted face and nothing around it, so the touch box is the bubble (guard: no wrapper with a cap or an alignment of its own)", () => {
    const out = html("Mochi", true);
    // the first element drawn is the face itself, and it is the one that holds the caption and the words
    expect(out.startsWith("<div")).toBe(true);
    expect(out.slice(0, out.indexOf(">") + 1)).toContain('data-testid="sylo-sent-face"');
    const source = fs.readFileSync(filePathOf(new URL("./SyloSentBubble.tsx", import.meta.url)), "utf8");
    expect(source).not.toContain("bubbleCap");
    expect(source).not.toContain("alignSelf");
  });
  it("says 'From your Sylo' for a Sylo with no name", () => {
    expect(html("your Sylo", false)).toContain("From your Sylo");
  });
});
