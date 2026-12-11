/**
 * How an added app stands under its buttons, drawn over stand-ins for the native views (client protocol, rule 837, capability hub_says): the standing, the paused
 * words and, under them, what the app said of itself as "<Title> says: <text>" in plain text. Each fails when the line is drawn as a link or markup, is not cut to one
 * line, goes missing, or is shown for an app that is not an app of the Hub.
 */
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { HubEntry } from "./catalogue";

// the screens redraw on a language change through the provider, which reads the device locale (a native module Node does not run): a render here needs only the hook
vi.mock("@/i18n/updates", () => ({ useLanguageUpdates: () => undefined }));
vi.mock("expo-router", () => ({ router: { push: () => undefined } }));
vi.mock("react-native", async () => {
  const { createElement: h } = await import("react");
  const box = (tag: string) => (props: { children?: ReactNode; testID?: string; style?: unknown }) =>
    h(tag, { "data-testid": props.testID, "data-style": JSON.stringify(props.style ?? null) }, props.children);
  return { View: box("div"), StyleSheet: { create: (sheet: object) => sheet, hairlineWidth: 1 } };
});
vi.mock("@/design", () => ({ haptic: () => undefined, useTheme: () => ({ colors: {} }) }));
vi.mock("@/ui", () => ({ Button: () => null, IconButton: () => null }));
vi.mock("./app-usage-route", () => ({ appUsageHref: () => "" }));
vi.mock("./detail-parts", () => ({ Block: () => null }));
vi.mock("./detail-sections", () => ({ AskCards: () => null, InfoGroup: () => null, InsideCard: () => null, Screens: () => null, SoulExchanges: () => null }));
vi.mock("./frame", () => ({ gutterFor: () => 0, toChat: () => undefined, useWide: () => false }));
vi.mock("./icons", () => ({ ShareIcon: () => null }));
vi.mock("./look", async () => {
  const { createElement: h } = await import("react");
  return {
    T: ({
      children,
      kind,
      lines,
      tone,
      testID,
      dir,
      selectable,
      style,
    }: {
      children?: ReactNode;
      kind?: string;
      lines?: number;
      tone?: string;
      testID?: string;
      dir?: string;
      selectable?: boolean;
      style?: unknown;
    }) =>
      h(
        "span",
        {
          "data-style": JSON.stringify(style ?? null),
          "data-kind": kind,
          "data-tone": tone,
          "data-lines": lines,
          "data-testid": testID,
          "data-dir": dir,
          "data-selectable": selectable,
        },
        children,
      ),
  };
});
vi.mock("./parts", () => ({ Audit: () => null, Picture: () => null }));
vi.mock("./preview-tag", () => ({ PreviewTag: () => null }));
vi.mock("./safety", () => ({ paragraphsOf: () => [], safetyOf: () => ({}) }));
vi.mock("./safety-card", () => ({ SafetyCard: () => null }));
vi.mock("./share", () => ({ shareEntry: async () => "shared" }));
vi.mock("./store", () => ({ Description: () => null, InfoGrid: () => null, Section: () => null, Tile: () => null }));
vi.mock("./use-actions", () => ({ said: () => undefined, tell: () => undefined }));

import { Stands } from "./HubDetail";
import type { HubActions } from "./use-actions";
import { HUB_LINES, saysText } from "./words";

const HASH = "c".repeat(64);
const app = { id: "meeting-notes", app: "meeting-notes", kind: "app", title: "Meeting notes", isolate: { manifestHash: HASH } } as unknown as HubEntry;
const skill = { id: "s", kind: "skill", title: "Book" } as unknown as HubEntry;

function drawn(entry: HubEntry, status: { state: "running" | "held" | "failing" | "off" | "paused"; manifest: string; says?: string } | undefined): string {
  const actions = { status: () => status, standing: () => "ok" } as unknown as HubActions;
  return renderToStaticMarkup(createElement(Stands, { entry, actions }));
}

describe("what an app says of itself, under how it stands", () => {
  const run = (html: string, id: string): { attrs: string; text: string } => {
    const found = new RegExp(`<span ([^>]*data-testid="${id}"[^>]*)>([^<]*)</span>`, "u").exec(html);
    return { attrs: found?.[1] ?? "", text: found?.[2] ?? "" };
  };

  it("client.says-line: is drawn as one plain run, '<Title> says:' and then the app's words, in the tertiary tone", () => {
    const html = drawn(app, { state: "running", manifest: HASH, says: "Checked 3 feeds" });
    expect(html).toContain("Added · Running");
    expect(html).toContain('data-testid="hub-says"');
    const line = run(html, "hub-says-text");
    expect(line.text).toBe(saysText("Meeting notes", "Checked 3 feeds"));
    // the literal bytes: the label, one space, U+2068 (first-strong isolate), the words, U+2069 (pop isolate)
    expect(line.text).toBe("Meeting notes says: \u2068Checked 3 feeds\u2069");
    expect(line.text.startsWith("Meeting notes says: ")).toBe(true);
    expect(line.attrs).toContain('data-tone="tertiary"');
    expect(line.attrs).toContain('data-kind="foot"');
    // the line's own box clips what is drawn outside it (stacked combining marks), and nothing cuts a line
    expect(html.match(/<div data-testid="hub-says" data-style="([^"]*)"/)?.[1]).toContain("overflow");
    // one run: the old frame and words boxes are gone
    expect(html).not.toContain("hub-says-frame");
    expect(html).not.toContain("hub-says-words");
  });

  it("client.says-line-whole: the line is never clamped, boxed in a row or given a direction of its own, in any mix of directions", () => {
    for (const says of ["مرحبا بالعالم، تم فحص ثلاثة مصادر اليوم", "Checked مرحبا بالعالم، تم فحص ثلاثة مصادر اليوم", "Checked שלום עולם", "שלום עולם"]) {
      const html = drawn(app, { state: "running", manifest: HASH, says });
      const line = run(html, "hub-says-text");
      expect(line.text).toBe(saysText("Meeting notes", says));
      expect(line.attrs).not.toContain("data-lines");
      expect(line.attrs).not.toContain("data-dir");
      expect(line.attrs).toContain('data-selectable="true"');
      expect(line.attrs).toContain('data-style="null"');
      // no row, no fixed direction, no flex box around the words
      expect(html).not.toMatch(/flexDirection|direction|writingDirection|flex&quot;/u);
    }
  });

  it("client.says-line-clean: a bidi control or invisible character in the app's words never reaches the drawn line, only our one isolate pair", () => {
    const html = drawn(app, { state: "running", manifest: HASH, says: "Checked \u202e\u2069\u200f\u200bفحص" });
    const text = run(html, "hub-says-text").text;
    expect(text).toBe(saysText("Meeting notes", "Checked فحص"));
    expect(text.match(/[\u202a-\u202e\u2066-\u2069\u200b-\u200f\u061c]/gu)).toEqual(["\u2068", "\u2069"]);
  });

  it("client.says-line: a link or markup in it is text, never a link or an element", () => {
    const html = drawn(app, { state: "running", manifest: HASH, says: "see https://example.com/x <b>bold</b> [a](b)" });
    expect(run(html, "hub-says-text").text).toBe(
      saysText("Meeting notes", "see https://example.com/x <b>bold</b> [a](b)").replaceAll("<", "&lt;").replaceAll(">", "&gt;"),
    );
    expect(html).not.toContain("<a ");
    expect(html).not.toContain("<b>");
  });

  it("client.says-line: draws the paused words as the standing, with the line beside them", () => {
    const html = drawn(app, { state: "paused", manifest: HASH, says: "Waiting for notes" });
    expect(html).toContain("Added · Paused until tomorrow: it made more AI calls today than an app should.");
    expect(run(html, "hub-says-text").text).toBe(saysText("Meeting notes", "Waiting for notes"));
    // a spent day is not good news: the standing line is in the caution tone, where "Running" is green
    expect(/<span ([^>]*)>Added · Paused until tomorrow/u.exec(html)?.[1]).toContain('data-tone="warning"');
    expect(/<span ([^>]*)>Added · Running/u.exec(drawn(app, { state: "running", manifest: HASH }))?.[1]).toContain('data-tone="success"');
  });

  it("draws no line for an app that has said nothing, a skill, or a standing that is not known", () => {
    expect(drawn(app, { state: "running", manifest: HASH })).not.toContain("says:");
    expect(drawn(skill, { state: "running", manifest: HASH, says: "x" })).not.toContain("says:");
    expect(drawn(app, undefined)).not.toContain("says:");
  });

  it("names the words without an em dash, and without calling the app an agent, assistant, bot or worker", () => {
    const lines = [HUB_LINES.standing.paused, HUB_LINES.says("Title", "text")];
    for (const line of lines) {
      expect(line).not.toMatch(/—|–/u);
      expect(line).not.toMatch(/\b(agent|assistant|bot|worker)\b/iu);
    }
  });
});
