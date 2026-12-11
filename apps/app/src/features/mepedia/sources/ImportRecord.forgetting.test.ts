// While a forget of this import is in flight the record says nothing of the import: no status line, no count, no quiet line, no hold (D6, C3). The record is rendered
// whole (react-native-web, as the app's other render tests) over the frames the forget passes through (the facts going one by one, the reading's facts gone), and the
// same record, not forgetting, still says its status.
import type { ListedSource } from "@sylo/protocol/client/frames";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  Reflect.set(globalThis, "__DEV__", false);
});
vi.mock("@/i18n/Provider", () => ({ useLanguageUpdates: () => {} }));
vi.mock("react-native", async () => await import("react-native-web"));
vi.mock("react-native-reanimated", () => ({}));
vi.mock("react-native-svg", () => ({}));
vi.mock("@/design", () => ({ announce: () => {} }));
vi.mock("@/features/settings/parts", async () => {
  const web = await import("react-native-web");
  const { createElement: h } = await import("react");
  return { Group: ({ children }: { children?: unknown }) => h(web.View, null, children as never), Row: () => null };
});
vi.mock("@/features/things/useNow", () => ({ useNow: () => Date.UTC(2026, 10, 9, 12, 0, 0) }));
vi.mock("@/state/onboarding", () => ({ useAgentName: () => "Sylo" }));
vi.mock("@/ui", async () => {
  const web = await import("react-native-web");
  const { createElement: h } = await import("react");
  const words = ({ children }: { children?: unknown }) => h(web.Text, null, children as never);
  const label = ({ label: text }: { label: string }) => h(web.Text, null, text);
  return { Text: words, Button: label, HoldToForget: label };
});
vi.mock("@/ui/Toast", () => ({ Toast: () => null }));
vi.mock("./SourceParts", async () => {
  const web = await import("react-native-web");
  const { createElement: h } = await import("react");
  return {
    ImportLines: ({ view }: { view: { progress: readonly string[] } }) => h(web.View, null, ...view.progress.map((line) => h(web.Text, { key: line }, line))),
    PastedWords: () => null,
  };
});
vi.mock("./use-sources", () => ({ useSourcesState: () => ({}) }));
vi.mock("./send-as-message", () => ({ sendAsMessage: { send: async () => false }, useSendAsMessage: () => "idle" }));

import { FORGETTING, importSource, NOW, X25 } from "../imports/status.fixtures";
import type { WireStatus } from "../imports/status-view";
import type { NotedLine } from "../noted/source";
import { ImportRecord } from "./ImportRecord";
import type { SourcesSource } from "./source";

const source = (facts: number, status: WireStatus | null = X25): ListedSource => importSource(status ?? undefined, { source: "s1", facts });
const lines = (n: number): NotedLine[] =>
  Array.from({ length: n }, (_, i) => ({ id: `f${i}`, text: "t", at: NOW, by: "import", sources: [{ source: "s1" }] }) as NotedLine);
const working = { kind: "working", source: "s1" } as never;

const drawn = (facts: number, held: number, forgot: unknown, status: WireStatus | null = X25): string =>
  renderToStaticMarkup(
    createElement(ImportRecord, {
      source: source(facts, status),
      lines: lines(held),
      sources: {} as SourcesSource,
      forgot: forgot as never,
      deleting: undefined,
      imports: true,
    }),
  );
const text = (markup: string): string => markup.replace(/<[^>]*>/gu, "|");

describe("a record while its import is being forgotten", () => {
  it("says nothing of the import on any frame the forget passes through", () => {
    // brought shrinking (10, 7, 3), then the reading's facts gone (none_kept)
    for (const [facts, held] of [
      [10, 10],
      [7, 7],
      [3, 3],
      [0, 0],
    ] as const) {
      const shown = text(drawn(facts, held, working));
      expect(shown, `${facts} facts`).not.toMatch(/new facts|None of its|about you|Hold to forget|facts? in your|brought/iu);
      expect(shown.replace(/\|/gu, "").trim(), `${facts} facts`).toBe("");
    }
  });

  it("says nothing either when the server's status says forgetting, whatever frames are held (C3)", () => {
    for (const [facts, held] of [
      [10, 10],
      [3, 3],
      [0, 0],
    ] as const) {
      const shown = text(drawn(facts, held, undefined, FORGETTING));
      expect(shown.replace(/\|/gu, "").trim(), `${facts} facts`).toBe("");
    }
  });

  it("is still the record when nothing is being forgotten, and says what the server says of it", () => {
    const shown = text(drawn(10, 10, undefined));
    expect(shown).toContain("25 new facts");
    expect(shown).toMatch(/Hold to forget/u);
    // the frame a forget reaches last (the reading's facts all gone) says what the server then says
    const none: WireStatus = { phase: "none_kept", title: X25.title, line: "None of its facts are kept now." };
    expect(text(drawn(0, 0, undefined, none))).toContain("None of its facts are kept now.");
    // and with no status at all, nothing of the import's state or count
    const bare = text(drawn(10, 10, undefined, null));
    expect(bare).not.toMatch(/new facts|None of its|Reading/u);
  });
});
