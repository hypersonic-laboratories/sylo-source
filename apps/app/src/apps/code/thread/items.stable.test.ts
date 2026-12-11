/** The store's placeholder for a row that is not the person's is one object per list item, so a frame that changes one row hands the chat's list pipeline the same objects for the rest. */
import { describe, expect, it } from "vitest";

import type { Row } from "../data/rows";
import { chatItemOf, listItemsOf } from "./items";

const rows: Row[] = [
  { kind: "user", id: "u1", text: "hello", ts: "2026-11-11T10:00:00Z" } as Row,
  { kind: "assistant", id: "a1", text: "hi", ts: "2026-11-11T10:00:01Z" } as Row,
  { kind: "assistant", id: "a2", text: "more", ts: "2026-11-11T10:00:02Z" } as Row,
];

describe("chatItemOf", () => {
  it("is the same object for the same list item, and the person's own message for a user row", () => {
    const items = listItemsOf(rows, new Map(), Date.parse("2026-11-11T10:05:00Z"), () => 1);
    for (const l of items) {
      expect(chatItemOf(l)).toBe(chatItemOf(l));
    }
    const user = items.find((l) => l.id === "u1");
    expect(user && chatItemOf(user)).toBe(user?.item);
  });

  it("keeps the placeholder of a row that did not change when another row did", () => {
    const first = listItemsOf(rows, new Map(), 1_800_000_000_000, () => 1);
    const held = new Map(first.map((l) => [l.id, l]));
    const next = listItemsOf(
      [...rows.slice(0, 2), { kind: "assistant", id: "a2", text: "more words", ts: "2026-11-11T10:00:02Z" } as Row],
      held,
      1_800_000_000_000,
      () => 1,
    );
    const a1 = (list: typeof first) => list.find((l) => l.id === "a1");
    const a2 = (list: typeof first) => list.find((l) => l.id === "a2");
    expect(chatItemOf(a1(next) as never)).toBe(chatItemOf(a1(first) as never));
    expect(chatItemOf(a2(next) as never)).not.toBe(chatItemOf(a2(first) as never));
  });
});

describe("the receipt of the newest message", () => {
  const at = Date.parse("2026-11-11T10:05:00Z");
  const user = (id: string, more: object = {}) => ({ kind: "user", id, text: id, ts: "2026-11-11T10:00:00Z", receipt: "read", ...more }) as Row;
  const reply = { kind: "assistant", id: "a", text: "done", ts: "2026-11-11T10:00:05Z" } as Row;
  const steps = { kind: "steps", id: "s", steps: [], ts: "2026-11-11T10:00:05Z" } as Row;
  const receipts = (rows: Row[]) => listItemsOf(rows, new Map(), at, () => 1).flatMap((l) => (l.item ? [[l.id, l.item.receipt] as const] : []));

  it("is Read on the newest landed message, and none on older ones", () => {
    expect(receipts([user("u1"), reply, user("u2"), steps]).sort()).toEqual([
      ["u1", undefined],
      ["u2", "read"],
    ]);
  });

  it("is Read once words of the session follow it, though the computer said less", () => {
    expect(receipts([user("u1"), reply])).toEqual([["u1", "read"]]);
    expect(receipts([user("u1", { receipt: "delivered" }), steps])).toEqual([["u1", "read"]]);
    expect(receipts([user("u1", { receipt: undefined })])).toEqual([["u1", "delivered"]]);
    expect(receipts([user("u1", { receipt: "sent" })])).toEqual([["u1", "delivered"]]);
  });

  it("is Delivered on a message the session holds, though words follow it", () => {
    expect(receipts([user("u1"), reply, user("u2", { queued: true, receipt: undefined })])).toEqual([
      ["u2", "delivered"],
      ["u1", undefined],
    ]);
  });

  it("is on the newest message only, and none when that one is Sylo's, held or in doubt", () => {
    expect(receipts([user("u1"), reply, user("u2", { bySylo: true })]).map(([, r]) => r)).toEqual([undefined, undefined]);
    expect(receipts([user("u1"), reply, user("u2", { held: true, pending: true })]).map(([, r]) => r)).toEqual([undefined, undefined]);
  });

  it.each([
    ["pending", { pending: true }],
    ["failed", { pending: true, failed: true }],
    ["held", { held: true }],
    ["by Sylo", { bySylo: true }],
    ["in doubt", { doubt: "late" }],
  ])("is none on a message that is %s", (_name, more) => {
    expect(receipts([user("u1", more)])).toEqual([["u1", undefined]]);
  });

  it("keeps Read on the held item when a reply arrives, and never goes down", () => {
    const first = listItemsOf([user("u1", { receipt: "delivered" })], new Map(), at, () => 1);
    expect(first[0]?.item?.receipt).toBe("delivered");
    const next = listItemsOf([user("u1", { receipt: "delivered" }), reply], new Map(first.map((l) => [l.id, l])), at, () => 1);
    expect(next.find((l) => l.id === "u1")?.item?.receipt).toBe("read");
    const again = listItemsOf([user("u1", { receipt: "read" }), reply], new Map(next.map((l) => [l.id, l])), at, () => 1);
    expect(again.find((l) => l.id === "u1")?.item?.receipt).toBe("read");
  });
});
