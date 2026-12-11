// A held message's prompt: a full device offers Allow; a browser login (a companion) cannot allow, so it says where to, and offers no button.
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type HookRoot, hookRoot } from "@/fx/test-hook-root";

const drawn = vi.hoisted(() => ({ words: [] as string[], buttons: [] as string[] }));
vi.mock("react-native", () => ({
  StyleSheet: { create: (s: unknown) => s },
  View: ({ children }: { children?: ReactNode }) => children ?? null,
}));
vi.mock("@/design", () => ({ radius: { row: 12 }, useTheme: () => ({ colors: { bg: { sunken: "#eee" } } }) }));
vi.mock("@/i18n/updates", () => ({ useLanguageUpdates: () => {} }));
vi.mock("@/ui", () => ({
  Text: ({ children }: { children?: string }) => {
    drawn.words.push(String(children));
    return null;
  },
  Button: ({ label }: { label: string }) => {
    drawn.buttons.push(label);
    return null;
  },
}));

import { HeldAllow } from "./HeldAllow";

let root: HookRoot;
beforeEach(() => {
  drawn.words = [];
  drawn.buttons = [];
  root = hookRoot();
});
afterEach(() => root.unmount());

describe("the prompt on a held message", () => {
  it("offers Allow on a full device", () => {
    root.render(createElement(HeldAllow, { hostName: "Bison", onAllow: async () => true }));
    expect(drawn.buttons).toEqual(["Allow"]);
    expect(drawn.words.join(" ")).toContain("Allow messages from Sylo?");
  });

  it("on a companion says to allow it from the phone or computer, and offers no button", () => {
    root.render(createElement(HeldAllow, { hostName: "Bison", onAllow: async () => true, companion: true }));
    expect(drawn.buttons).toEqual([]);
    expect(drawn.words.join(" ")).toContain("on your phone or computer");
    expect(drawn.words.join(" ")).not.toMatch(/passkey|agent|assistant|bot/i);
  });
});
