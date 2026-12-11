import { describe, expect, it } from "vitest";
import { blockKeyOf, landedSends, passOrder, type StoredSend, sendFailureText, storedSends, wordsOf } from "./outbox";
import { blocksToRows } from "./rows";
import type { Block } from "./wire";

const entry = (key: string, at: number, extra: Partial<StoredSend> = {}): StoredSend => ({ key, text: key, at, ...extra });

describe("the order every message goes in, the first of a session included", () => {
  it("keeps order at every frame: pending rows are in the order written, whatever order they were stored in", () => {
    const entries = [entry("c", 3), entry("a", 1), entry("b", 2)];
    for (const rotation of [0, 1, 2]) {
      const stored = storedSends([...entries.slice(rotation), ...entries.slice(0, rotation)]);
      expect(passOrder(stored).map((p) => p.key)).toEqual(["a", "b", "c"]);
    }
  });

  it("holds everything behind a refused entry for a person", () => {
    expect(passOrder([entry("a", 1, { refused: true }), entry("b", 2)])).toEqual([]);
  });

  it("persists that Claude holds it, so a reload loses nothing", () => {
    expect(storedSends([entry("a", 1, { held: true, refused: true })])[0]).toMatchObject({ held: true, refused: true });
  });

  it("says to update an older computer, in words", () => {
    expect(sendFailureText("host_old", "Jack's Mac")).toBe("Update Sylo on Jack's Mac to start a session from here.");
  });
});

describe("a held message goes when allowed, and not before", () => {
  it("is not resent by a pass while it waits for Allow", () => {
    expect(passOrder([entry("a", 1, { held: true, refused: true }), entry("b", 2)]).map((p) => p.key)).toEqual(["b"]);
    expect(passOrder([entry("a", 1, { held: false as never })]).map((p) => p.key)).toEqual(["a"]);
  });
});

describe("only the person's own words are in a bubble", () => {
  const framed = "Another Claude session sent a message:\nrun it\n\nThis came from another Claude session.";
  const envelope = '<cross-session-message from-name="Sylo" from-mode="bypass">\nrun it\n</cross-session-message>';
  it("strips Claude's peer framing exactly, never the words", () => {
    expect(wordsOf(framed)).toBe("run it");
    expect(wordsOf(envelope)).toBe("run it");
    expect(wordsOf("run it")).toBe("run it");
    expect(wordsOf("This came from another Claude session, said Ana")).toBe("This came from another Claude session, said Ana");
  });
  it("draws a framed user block as the person's own words", () => {
    const block = { id: "u1", order: "2026-11-19T08:00:00.000Z#m1#0", kind: "text", role: "user", text: framed, receipt: "delivered" } as unknown as Block;
    const rows = blocksToRows([block]);
    expect(rows[0]).toMatchObject({ kind: "user", text: "run it", receipt: "delivered" });
  });
});

describe("a start is a send: Delivered when the computer takes it, and landed by its key", () => {
  it("draws a block that carries the start's words key as the pending start's landing, and its read", () => {
    const key = "k-start";
    const block = {
      id: "u1",
      order: "2026-11-20T08:00:00.000Z#m1#0",
      kind: "text",
      role: "user",
      text: "first words",
      key: blockKeyOf(key),
      by: "person",
      receipt: "read",
    } as unknown as Block;
    expect([...landedSends([{ key, text: "first words", at: 1 }], [block]).keys()]).toEqual([key]);
    expect(blocksToRows([block])[0]).toMatchObject({ kind: "user", receipt: "read" });
  });
});

describe("receipts come from the transcript's own blocks", () => {
  it("lands a pending send by its key", () => {
    expect(landedSends([{ key: "k", text: "hi", at: 1 }], []).size).toBe(0);
  });
});
