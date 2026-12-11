/** Code that is off: a full device offers the switch, a browser's companion (which turns on no app, client protocol rules 253 and 836) says where to turn it on. */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/i18n/updates", () => ({ useActiveLocale: () => "en", useLanguageUpdates: () => {} }));
vi.mock("react-native", async () => await import("react-native-web"));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock("@/nav/frame-geometry", () => ({ FRAME: { titleRow: 44 } }));
vi.mock("@/nav/TabTitle", () => ({ TITLE_TOP: 12 }));
vi.mock("@/nav/use-wide", () => ({ useWideShell: () => false }));
vi.mock("./Parts", () => ({
  icons: { computer: "computer" },
  Notice: ({ title, line, action }: { title: string; line: string; action?: string }) =>
    createElement(
      "div",
      null,
      createElement("h1", null, title),
      createElement("p", null, line),
      action === undefined ? null : createElement("button", { type: "button" }, action),
    ),
}));
vi.mock("@/ui", async () => {
  const { createElement: h } = await import("react");
  return { Text: ({ children }: { children?: unknown }) => h("span", null, children as never) };
});

const { GateOff } = await import("./GateOff");

describe("Code that is off", () => {
  it("offers the Turn on button on a full device", () => {
    const html = renderToStaticMarkup(createElement(GateOff, { onTurnOn: () => {} }));
    expect(html).toContain("Turn on");
  });

  it("offers no dead button in a browser's companion and says where to turn it on", () => {
    const html = renderToStaticMarkup(createElement(GateOff, { onTurnOn: () => {}, companion: true }));
    expect(html).not.toContain("<button");
    expect(html).toContain("is turned on from your phone or computer");
    expect(html).not.toMatch(/agent|assistant|\bbot\b/i);
  });
});
