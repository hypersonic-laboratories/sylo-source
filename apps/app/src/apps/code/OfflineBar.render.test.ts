/**
 * The top bar of a thread whose computer is away: its words name the computer, the link's own words are another, and it waits two seconds before it shows (a Mac that
 * restarts, or a deploy that closes the link, says nothing).
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/i18n/updates", () => ({ useActiveLocale: () => "en", useLanguageUpdates: () => {} }));
vi.mock("react-native", async () => await import("react-native-web"));
vi.mock("@/design", () => ({
  radius: { card: 16 },
  useTheme: () => ({ colors: { bg: { surface: "#fff" } }, elevation: { card: "none" } }),
}));
vi.mock("@/ui", async () => {
  const { createElement: h } = await import("react");
  return { Text: ({ children }: { children?: unknown }) => h("span", null, children as never) };
});

const { OFFLINE_BAR_AFTER_MS, OfflineBar } = await import("./OfflineBar");

describe("the offline bar", () => {
  it("names the computer and says what happens to what is sent", () => {
    const html = renderToStaticMarkup(createElement(OfflineBar, { computer: "Bison", unreachable: false, top: 60, onHeight: () => {} }));
    expect(html).toContain("Bison is offline. What you send goes when it’s back.");
    expect(html).toContain('data-testid="code-offline-bar"');
  });

  it("says the link is the trouble when it is your Sylo that cannot be reached", () => {
    const html = renderToStaticMarkup(createElement(OfflineBar, { computer: "Bison", unreachable: true, top: 60, onHeight: () => {} }));
    expect(html).toContain("Can’t reach your Sylo. What you send goes when you’re back online.");
    expect(html).not.toContain("Bison");
  });

  it("never calls the being by a name the copy lint refuses", () => {
    const html = renderToStaticMarkup(createElement(OfflineBar, { computer: "Bison", unreachable: false, top: 0, onHeight: () => {} }));
    expect(html).not.toMatch(/agent|assistant|\bbot\b|machine/i);
  });

  it("waits two seconds before a thread shows it", () => {
    expect(OFFLINE_BAR_AFTER_MS).toBe(2000);
  });
});
