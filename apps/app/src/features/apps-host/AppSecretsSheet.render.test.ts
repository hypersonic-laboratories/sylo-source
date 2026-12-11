/**
 * The Keys sheet drawn by react-native-web: each declared key with its label, help and where it is sent; Not set before a key is saved, and after one only the state and its last
 * four characters (never a value); the field masked; Save always, Clear only for a key that is set; the asked-for key first; and nothing to type where the connection cannot take keys.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// the screens redraw on a language change through the provider, which reads the device locale (a native module Node does not run): a render here needs only the hook
vi.mock("@/i18n/updates", () => ({ useLanguageUpdates: () => undefined }));
vi.mock("react-native", async () => await import("react-native-web"));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock("@/design", async () => {
  const { colors } = await import("../../design/tokens");
  return { useTheme: () => ({ scheme: "light", colors: colors.light }), radius: { card: 16 } };
});
vi.mock("@/ui", () => ({
  Text: ({ children, testID }: { children: unknown; testID?: string }) => createElement("p", { "data-testid": testID }, children as never),
  Button: ({ label, testID }: { label: string; testID: string }) => createElement("button", { type: "button", "data-testid": testID }, label),
  Field: ({ label, secureTextEntry, testID }: { label: string; secureTextEntry?: boolean; testID: string }) =>
    createElement("input", { "aria-label": label, type: secureTextEntry ? "password" : "text", "data-testid": testID }),
}));

import { AppSecretsSheet, sentWords, stateWords } from "./AppSecretsSheet";

const keys = [
  { name: "claude", label: "Claude sign-in", help: "Paste the credentials file.", origins: ["https://platform.claude.com", "https://api.anthropic.com"] },
  { name: "codex", label: "ChatGPT sign-in", origins: ["https://chatgpt.com"] },
];
const draw = (over: Partial<Parameters<typeof AppSecretsSheet>[0]>) =>
  renderToStaticMarkup(
    createElement(AppSecretsSheet, {
      app: "Usage",
      keys,
      state: {},
      outcome: {},
      available: true,
      onSave: () => {},
      onClear: () => {},
      onClose: () => {},
      ...over,
    }),
  );

describe("the words", () => {
  it("says where a key is sent and what state it is in", () => {
    expect(sentWords(["https://api.anthropic.com"])).toBe("Sent only to api.anthropic.com");
    expect(sentWords(["https://a.com", "https://b.com", "https://c.com"])).toBe("Sent only to a.com, b.com and c.com");
    expect(stateWords(undefined)).toBe("Not set");
    expect(stateWords({ set: false })).toBe("Not set");
    expect(stateWords({ set: true, tail: "abcd", at: 0 })).toBe("Set · ends in …abcd");
    expect(stateWords({ set: true })).toBe("Set");
  });
});

describe("AppSecretsSheet", () => {
  it("empty: every key Not set, with its help, where it goes, a masked field, Save and no Clear", () => {
    const html = draw({});
    expect(html.match(/Not set/g)).toHaveLength(2);
    for (const text of [
      "Claude sign-in",
      "Paste the credentials file.",
      "Sent only to platform.claude.com and api.anthropic.com",
      "Sent only to chatgpt.com",
      "keys-done",
    ])
      expect(html).toContain(text);
    expect(html).toContain('type="password"');
    expect(html).toContain("key-save-claude");
    expect(html).not.toContain("key-clear-");
  });

  it("set: the state and last four characters, a Clear, and a field that starts empty and offers to replace", () => {
    const html = draw({ state: { claude: { set: true, tail: "wxyz", at: 1_700_000_000_000 } } });
    expect(html).toContain("ends in …wxyz");
    expect(html).toContain("key-clear-claude");
    expect(html).not.toContain("key-clear-codex");
    expect(html).toContain('aria-label="Replace it"');
    expect(html).not.toContain("value=");
  });

  it("puts the key an app asked for first", () => {
    const html = draw({ focus: "codex" });
    expect(html.indexOf("key-codex")).toBeLessThan(html.indexOf("key-claude"));
  });

  it("offers nothing to type where the connection cannot take keys", () => {
    const html = draw({ available: false });
    expect(html).toContain("keys-unavailable");
    expect(html).not.toContain("key-save-");
  });
});
