import wordsKeyVectors from "@sylo/protocol/vectors/words-key.json" with { type: "json" };
import { describe, expect, it } from "vitest";
import { blockKeyOf } from "./outbox";
import { blocksToRows } from "./rows";
import type { Block } from "./wire";

const user = (part: number, text: string, key: string | undefined): Block =>
  ({ id: `u#${part}`, order: `2026-11-20T08:00:00.000Z#m1#${part}`, kind: "text", role: "user", text, ...(key ? { key } : {}) }) as unknown as Block;

describe("two messages the person typed are two bubbles", () => {
  it("does not fold the parts of one record that carry different keys, and keeps their order", () => {
    const rows = blocksToRows([user(1, "M3", "key-m3"), user(0, "M2", "key-m2")]);
    expect(rows.map((r) => (r.kind === "user" ? [r.text, r.key] : r.kind))).toEqual([
      ["M2", "key-m2"],
      ["M3", "key-m3"],
    ]);
  });

  it("still folds the parts of one message that carry no key, or the same one (a message and its attached files)", () => {
    expect(blocksToRows([user(0, "words", "k"), user(1, "[file: note.txt]", undefined)])).toHaveLength(1);
    expect(blocksToRows([user(0, "a", "k"), user(1, "b", "k")])).toHaveLength(1);
  });
});

describe("the key of typed words", () => {
  it("is the one the edge makes for a request (the shared vectors)", () => {
    for (const { requestId, digest } of wordsKeyVectors.vectors) expect(blockKeyOf(requestId)).toBe(digest);
  });
});

describe("a send the Mac still marks as another session's", () => {
  it("draws as the person's bubble once it carries a send key, so the pending row lands", () => {
    const req = "req-remote";
    const block = {
      id: "u#0",
      order: "2026-12-14T22:54:22.602Z#m1#0",
      kind: "text",
      role: "user",
      text: "> A quote from the thread\n\nDo 1 and 2",
      from: "Remote",
      key: blockKeyOf(req),
      receipt: "read",
      ts: "2026-12-14T22:54:22.602Z",
    } as unknown as Block;
    expect(blocksToRows([block])).toEqual([
      {
        kind: "user",
        id: "u#0",
        text: "> A quote from the thread\n\nDo 1 and 2",
        ts: "2026-12-14T22:54:22.602Z",
        key: blockKeyOf(req),
        receipt: "read",
      },
    ]);
  });

  it("stays a peer row when no send key names it", () => {
    const block = {
      id: "u#1",
      order: "2026-12-14T22:54:22.602Z#m2#0",
      kind: "text",
      role: "user",
      text: "from another session",
      from: "Remote",
    } as unknown as Block;
    expect(blocksToRows([block])).toEqual([{ kind: "peer", id: "u#1", from: "Remote", text: "from another session" }]);
  });
});

describe("a teammate's report", () => {
  it("is a row from the teammate with its words, never a bubble of the person's", () => {
    const report = {
      id: "t#0",
      order: "2026-11-24T10:00:00.000Z#m2#0",
      kind: "text",
      role: "user",
      text: "Both changes landed.\n\n**(2) Window**\n- one",
      from: "ci-gate-tune",
    };
    const rows = blocksToRows([report as unknown as Block]);
    expect(rows).toEqual([{ kind: "peer", id: "t#0", from: "ci-gate-tune", text: "Both changes landed.\n\n**(2) Window**\n- one" }]);
  });
});
