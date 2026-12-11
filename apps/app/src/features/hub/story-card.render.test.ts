/**
 * A story card and an entry's row, drawn over stand-ins for the native views, for what a person taps and what a screen reader hears:
 * - the card's bar (picture and name, `hub-story-open-<id>`) opens the entry, and its button does not;
 * - the card's art opens it for a finger but is out of the screen reader's tree and the Tab order, so the entry is not announced twice (the bar says the story too);
 * - a row says what it shows: its name and the line under it, the note a page gives it in place of the entry's own line.
 * Each fails when the bar's `onPress` is dropped, when the art is announced again, and when the label goes back to the entry's own subtitle.
 */
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { HubEntry } from "./catalogue";

type Seen = { testID?: string; label?: string; role?: string; hidden: boolean; focusable: boolean; accessible: boolean; onPress?: () => void };
const seen = vi.hoisted(() => ({ presses: [] as unknown[] }));

// the screens redraw on a language change through the provider, which reads the device locale (a native module Node does not run): a render here needs only the hook
vi.mock("@/i18n/updates", () => ({ useLanguageUpdates: () => undefined }));
vi.mock("react-native", async () => {
  const { createElement: h } = await import("react");
  const box =
    (tag: string) =>
    ({ children }: { children?: ReactNode }) =>
      h(tag, null, children);
  return {
    View: box("div"),
    Image: box("img"),
    Platform: { OS: "ios" },
    StyleSheet: { create: (sheet: object) => sheet, absoluteFill: {}, flatten: (style: unknown) => style },
  };
});
vi.mock("@/design", () => ({
  radius: { full: 999 },
  typeScale: { input: { fontSize: 16 } },
  navMaterial: { tonal: ["#fff", "#000"] },
  useTheme: () => ({ colors: { border: { subtle: "#ccc" } }, isDark: false }),
}));
vi.mock("@/ui", async () => {
  const { createElement: h } = await import("react");
  return {
    PressableScale: (props: Record<string, unknown> & { children?: ReactNode }) => {
      seen.presses.push(props);
      return h("div", null, props.children);
    },
    Button: ({ label }: { label: string }) => h("div", null, label),
    Clay: () => null,
  };
});
vi.mock("./look", async () => {
  const { createElement: h } = await import("react");
  const text = ({ children }: { children?: ReactNode }) => h("span", null, children);
  return {
    T: text,
    TYPE: { heading: { lineHeight: 28 }, body: { lineHeight: 22 }, sub: { lineHeight: 20 } },
    Disc: () => null,
    Tile: () => null,
    SoftFill: () => null,
    WashFill: () => null,
    WASH_ORDER: ["sky"],
  };
});
vi.mock("./frame", () => ({ useGutter: () => 16, useWide: () => false }));
vi.mock("./icons", () => ({ ChevronLeft: () => null, SearchIcon: () => null }));
vi.mock("./ask", () => ({ auditThis: () => "" }));
vi.mock("./report", () => ({ seeReport: () => undefined }));
// the tag an app's row wears is drawn and tested on its own (./preview.render.test.ts): here it is a mark, and its words are what the row says
vi.mock("./preview-tag", () => ({ PreviewTag: () => null }));
vi.mock("./preview", () => ({ PREVIEW_LINES: { tag: "Research preview" } }));

import { EntryRow, StoryCard } from "./parts";

const entry = {
  id: "weather",
  kind: "app",
  title: "Weather",
  subtitle: "Rain in an hour",
  picture: "x",
  story: { kicker: "New", title: "Know before you go", picture: "y" },
} as unknown as HubEntry;
const actions = { label: () => "Add", has: () => false, enabled: () => true, press: () => {} } as never;
const pressed = (): Seen[] =>
  (seen.presses as Record<string, unknown>[]).map((p) => ({
    testID: p.testID as string | undefined,
    label: p.accessibilityLabel as string | undefined,
    role: p.accessibilityRole as string | undefined,
    hidden: p["aria-hidden"] === true,
    focusable: p.focusable !== false,
    accessible: p.accessible !== false,
    onPress: p.onPress as (() => void) | undefined,
  }));

beforeEach(() => {
  seen.presses.length = 0;
});

describe("a story card", () => {
  it("opens the entry from its bar", () => {
    let opened = 0;
    renderToStaticMarkup(createElement(StoryCard, { entry, actions, index: 0, onOpen: () => void (opened += 1) }));
    const bar = pressed().find((p) => p.testID === "hub-story-open-weather");
    expect(typeof bar?.onPress).toBe("function");
    bar?.onPress?.();
    expect(opened).toBe(1);
  });

  it("is one stop for a screen reader and the Tab key: the bar says the story and the entry, the art is for a finger", () => {
    renderToStaticMarkup(createElement(StoryCard, { entry, actions, index: 0, onOpen: () => {} }));
    const opens = pressed().filter((p) => p.onPress !== undefined);
    const art = opens.find((p) => p.testID === undefined);
    expect(art?.hidden).toBe(true);
    expect(art?.focusable).toBe(false);
    expect(art?.accessible).toBe(false);
    expect(opens.filter((p) => !p.hidden)).toHaveLength(1);
    const bar = opens.find((p) => p.testID === "hub-story-open-weather");
    expect(bar?.label).toContain("Know before you go");
    expect(bar?.label).toContain("Weather");
  });
});

describe("an entry's row", () => {
  it("tells a screen reader the line it shows", () => {
    renderToStaticMarkup(createElement(EntryRow, { entry, actions, onOpen: () => {} }));
    // an app's row says it is in preview, between its name and its line
    expect(pressed().find((p) => p.testID === "hub-row-weather")?.label).toBe("Weather. Research preview. Rain in an hour");
  });

  it("tells it the note a page shows in place of the entry's own line", () => {
    renderToStaticMarkup(createElement(EntryRow, { entry, actions, onOpen: () => {}, note: "Saved from a routine" }));
    expect(pressed().find((p) => p.testID === "hub-row-weather")?.label).toBe("Weather. Research preview. Saved from a routine");
  });
});
