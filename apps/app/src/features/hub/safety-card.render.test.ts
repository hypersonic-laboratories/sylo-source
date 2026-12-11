/**
 * The Safety card, drawn over stand-ins for the native views: a skill, an app and a soul all come out of the one shared card, and none of them keeps a Safety of its
 * own. Each fails when a kind goes back to its own drawing (the soul's clay pictures, the skill's warning colour on a title, a page that does not use the shared card).
 */
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { AppPageEntry, SkillEntry, SoulEntry } from "./catalogue";

vi.mock("react-native", async () => {
  const { createElement: h } = await import("react");
  const box = (tag: string) => (props: { children?: ReactNode; testID?: string }) => h(tag, { "data-testid": props.testID }, props.children);
  return { View: box("div"), StyleSheet: { create: (sheet: object) => sheet, hairlineWidth: 1 } };
});
vi.mock("@/design", () => ({
  useTheme: () => ({
    colors: {
      bg: { surface: "#fff" },
      border: { subtle: "#ccc" },
      separator: "#ddd",
      accent: { text: "#08f" },
      status: { dangerText: "#c00", warningText: "#a60" },
    },
  }),
}));
vi.mock("./frame", () => ({ useWide: () => false }));
vi.mock("./look", async () => {
  const { createElement: h } = await import("react");
  return { T: ({ children, kind }: { children?: ReactNode; kind?: string }) => h("span", { "data-kind": kind }, children) };
});
vi.mock("./detail-parts", async () => {
  const { createElement: h } = await import("react");
  return {
    Card: ({ children }: { children?: ReactNode }) => h("section", { "data-card": "1" }, children),
    Sites: ({ sites }: { sites: readonly string[] }) => h("i", null, sites.join(",")),
  };
});
vi.mock("./icons", async () => {
  const { createElement: h } = await import("react");
  const icon = (name: string) => () => h("svg", { "data-icon": name });
  return { CloseIcon: icon("close"), GlobeIcon: icon("globe"), LockIcon: icon("lock"), PlugIcon: icon("plug"), SparkIcon: icon("spark") };
});

import { safetyOf } from "./safety";
import { SafetyCard } from "./safety-card";

const base = { version: 1, subtitle: "s", description: "d", reviewed: "2026-10-21", rank: 1, picture: "p", pictureHash: "p", source: "https://example.com/x" };
const skill: SkillEntry = {
  ...base,
  id: "s",
  kind: "skill",
  title: "Book",
  asks: ["a"],
  uses: ["web search", "browser fill", "browser pay"],
  sites: [],
  needs: [],
  hash: "h",
  body: "b",
  files: [],
};
const app = {
  ...base,
  id: "a",
  kind: "app",
  title: "A",
  app: "a",
  abilities: [],
  reaches: [{ what: "Your sessions", why: "To show them" }],
  never: ["Reads your keys"],
  works: ["web"],
  pictures: [],
  icons: [],
} as unknown as AppPageEntry;
const soul = { ...base, id: "c", kind: "soul", title: "C", tone: "warm", sample: [], body: "b", hash: "h" } as unknown as SoulEntry;

const html = (entry: SkillEntry | AppPageEntry | SoulEntry) => renderToStaticMarkup(createElement(SafetyCard, { safe: safetyOf(entry) }));

describe("the Safety card is one component for every kind", () => {
  it("draws a skill, an app and a soul as one card, each with the page's one Safety testID", () => {
    for (const entry of [skill, app, soul]) {
      const out = html(entry);
      expect(out.match(/data-card="1"/g)).toHaveLength(1);
      expect(out.match(/data-testid="hub-safety"/g)).toHaveLength(1);
    }
  });

  it('a skill has a lock and "It can use" over its rows, and "It never" with a red cross for each guarantee', () => {
    const out = html(skill);
    expect(out).toContain("It can use");
    expect(out).toContain("Fill in forms");
    expect(out).toContain("Sign-in details are filled by your device, never read by your Sylo.");
    expect(out).toContain("It never");
    expect(out).toContain("Reads your sign-in details");
    expect(out.match(/data-icon="close"/g)?.length).toBe(1 + 4);
    expect(out).toContain('data-icon="lock"');
  });

  it('an app keeps its two columns and a soul keeps "It changes" and "Stays yours" with no cross and no picture', () => {
    expect(html(app)).toContain("It can reach");
    const out = html(soul);
    expect(out).toContain("It changes");
    expect(out).toContain("Stays yours");
    expect(out).toContain('data-icon="spark"');
    expect(out).toContain('data-icon="lock"');
    expect(out).not.toContain('data-icon="close"');
    expect(out).not.toContain("<img");
  });
});
