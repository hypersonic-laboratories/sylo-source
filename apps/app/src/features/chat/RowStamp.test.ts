import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };

vi.mock("react-native", async () => await import("react-native-web"));
vi.mock("@/ui", async () => {
  const { createElement: h } = await import("react");
  return { Text: ({ children }: { children: unknown }) => h("span", null, children as string) };
});

import { filePathOf } from "../../../test-support/file-path";
import { RowTimes, STAMP_ABOVE, stampOver, topOf, useSaidAt } from "./RowStamp";
import { STAMP_GAP, stampLabel } from "./stamps";
import type { AssistantItem, ChatItem, UserItem } from "./store";

const NOW = new Date(2026, 10, 10, 18, 0).getTime();
const you = (id: string, at: number): UserItem => ({ kind: "user", id, text: "Hi", at });
const sylo = (id: string, at: number): AssistantItem => ({
  kind: "assistant",
  id,
  trigger: "message",
  startedAt: at,
  firstEventAt: at,
  steps: [],
  text: "Hello",
  textAt: at,
  textDone: true,
  phase: "done",
  completedAt: at,
});

describe("the time over a row (stampOver)", () => {
  it("opens the conversation and starts a new stretch after STAMP_GAP, and says the time the way the chat does", () => {
    const first = you("a", NOW);
    expect(stampOver(undefined, first, NOW)).toBe(stampLabel(NOW, NOW));
    expect(stampOver(first, sylo("b", NOW + STAMP_GAP - 1), NOW + STAMP_GAP)).toBeNull();
    expect(stampOver(first, sylo("b", NOW + STAMP_GAP), NOW + STAMP_GAP)).toBe(stampLabel(NOW + STAMP_GAP, NOW + STAMP_GAP));
  });

  it("puts none over a row with no time of its own, and one over the row after it", () => {
    const none: ChatItem = you("a", 0);
    expect(stampOver(undefined, none, NOW)).toBeNull();
    expect(stampOver(none, you("b", NOW), NOW)).toBe(stampLabel(NOW, NOW));
  });

  it("asks the thread's own clock for when a row was said", () => {
    const unknown = () => undefined;
    expect(stampOver(you("a", NOW), you("b", NOW + STAMP_GAP), NOW + STAMP_GAP, unknown)).toBeNull();
    expect(stampOver(you("a", NOW), you("b", NOW), NOW, (it) => (it?.id === "a" ? undefined : NOW))).toBe(stampLabel(NOW, NOW));
  });

  it("gives a row with a time over it STAMP_ABOVE at least, never over the first row", () => {
    const prev = you("a", NOW);
    expect(topOf(4, "6:00 PM", prev)).toBe(STAMP_ABOVE);
    expect(topOf(40, "6:00 PM", prev)).toBe(40);
    expect(topOf(4, null, prev)).toBe(4);
    expect(topOf(0, "6:00 PM", undefined)).toBe(0);
  });
});

describe("a message's own time in its menu", () => {
  const at = new Date(2026, 10, 10, 15, 48).getTime();

  it("takes the time from the thread's own clock: the chat's for a row, none for a line a Remote thread has no time of", () => {
    const Probe = ({ item }: { item: ChatItem }) => createElement("i", { "data-said": JSON.stringify(useSaidAt(item)) });
    const row = you("a", at);
    expect(renderToStaticMarkup(createElement(Probe, { item: row }))).toContain(`&quot;said&quot;:${at}`);
    expect(renderToStaticMarkup(createElement(Probe, { item: you("b", 0) }))).toContain('data-said="{}"');
    const history = (item: ChatItem | undefined) => (item?.id === "h" ? undefined : at);
    const inRemote = (item: ChatItem) => renderToStaticMarkup(createElement(RowTimes, { value: history }, createElement(Probe, { item })));
    expect(inRemote(you("h", NOW))).toContain('data-said="{}"');
    expect(inRemote(you("live", NOW))).toContain(`&quot;said&quot;:${at}`);
  });

  // the wiring that makes the time show on every message of both threads (fails if a bubble stops handing it on or Remote stops giving its clock)
  it("is handed on by all three kinds of bubble and by the Remote thread", () => {
    const read = (file: string) => fs.readFileSync(filePathOf(new URL(file, import.meta.url)), "utf8");
    const messages = read("./Messages.tsx");
    expect(messages.match(/\.\.\.saidAt/g)?.length).toBe(3);
    // a phone's hold menu, and on a computer the head of the More menu beside the bubble
    expect(messages).toMatch(/<HoverActions ref=\{bar\} message=\{message\}/);
    expect(read("./HoverActions.tsx")).toMatch(/menuTimeLabel\(message\.said, /);
    expect(read("./MessageMenu.tsx")).toMatch(/held\.said/);
    // the Remote thread's rows carry their own real time (`at`), so it leaves RowTimes at the chat's clock and draws the stamp through the one RowStamp
    expect(read("../../apps/code/thread/items.ts")).toMatch(/at,\n\s+\.\.\.\(refs\.length/);
    expect(read("../../apps/code/thread/Row.tsx")).toContain("<RowStamp label={l.stamp} />");
    expect(read("../../apps/code/thread/ThreadView.tsx")).not.toContain("RowTimes");
    // every thread of history that is not the chat's own gives its clock, or a line it has no time of would show the moment it was read
    expect(read("../../apps/code/TaskTranscript.tsx")).toMatch(/<RowTimes value=\{timeIn\(stamps\)\}>/);
  });
});
