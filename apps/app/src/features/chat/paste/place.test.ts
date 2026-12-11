import { describe, expect, test } from "vitest";

import type { AssistantItem, ChatItem, UserItem } from "../store";
import type { LocalImport } from "./import-desk";
import type { Bubble } from "./paste-desk";
import { placeBubbles } from "./place";

const user = (id: string, at: number): UserItem => ({ kind: "user", id, text: id, at });
const reply = (id: string, startedAt: number): AssistantItem => ({ kind: "assistant", id, startedAt, text: "", phase: "done" }) as unknown as AssistantItem;
const bubble = (batch: string, at: number, more: Partial<Bubble> = {}): Bubble => ({
  id: `paste-${batch}`,
  batch,
  from: "ChatGPT",
  count: 12,
  at,
  thread: null,
  undoUntil: at + 600_000,
  phase: "in",
  ...more,
});

describe("placing the import bubbles", () => {
  test("a bubble stands among the messages by the time it was pasted, as the person's own row", () => {
    const items: ChatItem[] = [user("a", 100), reply("r", 150), user("b", 400)];
    const placed = placeBubbles(items, [bubble("one", 200)], 250);
    expect(placed.map((item) => item.id)).toEqual(["a", "r", "paste-one", "b"]);
    expect(placed[2]).toMatchObject({ kind: "user", text: "Pasted 12 facts from ChatGPT", pasted: { phase: "in", canUndo: true } });
  });

  test("one after the last message ends the thread, and none changes nothing", () => {
    const items: ChatItem[] = [user("a", 100)];
    expect(placeBubbles(items, [bubble("one", 500)], 600).map((item) => item.id)).toEqual(["a", "paste-one"]);
    expect(placeBubbles(items, [], 600)).toBe(items);
  });

  test("the undo is offered only until its time, and only where this device holds the words", () => {
    const placed = (more: Partial<Bubble>, now: number) => placeBubbles([], [bubble("one", 100, more)], now)[0] as UserItem;
    expect(placed({}, 100 + 599_999).pasted?.canUndo).toBe(true);
    expect(placed({}, 100 + 600_000).pasted?.canUndo).toBe(false);
    expect(placed({ undoUntil: null }, 200).pasted?.canUndo).toBe(false);
  });
});

describe("placing a paste going to your Sylo as a source", () => {
  const local = (importId: string, at: number, more: Partial<LocalImport> = {}): LocalImport => ({
    importId,
    id: `p:${importId}`,
    surface: "chat",
    thread: null,
    at,
    from: "claude",
    lines: 6,
    parts: 8,
    received: 3,
    status: "sending",
    again: false,
    ...more,
  });
  const at = (items: ChatItem[], id: string) => items.find((item) => item.id === id) as UserItem;

  test("while the parts go, a bubble of fixed words with the parts held", () => {
    const placed = placeBubbles([user("a", 100)], [], 500, [local("i1", 200)]);
    expect(placed.map((item) => item.id)).toEqual(["a", "p:i1"]);
    expect(at(placed, "p:i1")).toMatchObject({ text: "Pasting 3 of 8 parts", importing: { phase: "sending", importId: "i1", received: 3, parts: 8 } });
  });

  test("a refusal is said in words, with the try again it allows", () => {
    const row = at(placeBubbles([], [], 500, [local("i1", 200, { status: "refused", code: "busy", again: true })]), "p:i1");
    expect(row.text).toBe("Your Sylo is busy reading another one. Try again in a moment.");
    expect(row.importing).toMatchObject({ phase: "refused", code: "busy", again: true });
  });

  test("your Sylo's message with the same id replaces the bubble: it shows once, as the message", () => {
    const live: UserItem = { ...user("p:i1", 300), text: "Pasted 6 lines from Claude", importSource: "src1" };
    const placed = placeBubbles([user("a", 100), live], [], 500, [local("i1", 200, { status: "made", source: "src1" })]);
    expect(placed.filter((item) => item.id === "p:i1")).toHaveLength(1);
    expect(at(placed, "p:i1")).toBe(live);
  });

  test("made in a chat the message did not land in, it reads as the message does and opens the source", () => {
    const row = at(placeBubbles([], [], 500, [local("i1", 200, { status: "made", source: "src1", thread: "side-1" })]), "p:i1");
    expect(row).toMatchObject({ text: "Pasted 6 lines from Claude", importSource: "src1" });
    expect(row.importing).toBeUndefined();
  });
});
