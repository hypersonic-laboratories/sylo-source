// Your Sylo → Approvals on real approvals: the rows the list shows for the chat's open cards and the latest receipts, and where a row leads.
import { describe, expect, test, vi } from "vitest";

import type { ApprovalWords } from "@/core/chat/approval";
import type { ApprovalReceipt, ApprovalView } from "@/core/chat/store";

import { liveApprovalsList } from "./approvals-list";

const NOW = new Date(2026, 9, 6, 12, 0, 0).getTime();
const SEND: ApprovalWords = {
  kind: "send",
  ask: "send a message",
  account: "me@example.com",
  rows: [
    { label: "To", value: "ana@example.com, bo@example.com" },
    { label: "Subject", value: "Friday" },
  ],
  body: "Lunch at 1?",
};
const DELETE: ApprovalWords = { kind: "delete", ask: "delete 2 emails", account: "me@example.com", rows: [{ label: "Items", value: "m1\nm2" }] };

const view = (cardId: string, words: ApprovalWords | undefined, more: Partial<ApprovalView> = {}): ApprovalView => ({
  cardId,
  expires: NOW + 3_600_000,
  words,
  answer: { kind: "none" },
  ...more,
});

function list(approvals: ApprovalView[], receipts: ApprovalReceipt[] = [], more: { isOpen?: boolean; hasSynced?: boolean } = {}) {
  const open = vi.fn();
  return { open, ...liveApprovalsList({ approvals, receipts, now: NOW, isOpen: more.isOpen ?? true, hasSynced: more.hasSynced ?? true, open }) };
}

describe("waiting rows", () => {
  test("are the chat's open cards, oldest first, each saying the act, the account, its first detail and how long it waits", () => {
    const { waiting } = list([view("card-1", SEND), view("card-2", DELETE)]);
    expect(waiting.map((row) => row.id)).toEqual(["card-1", "card-2"]);
    expect(waiting[0]).toMatchObject({ title: "Send a message", line: "me@example.com\nTo: ana@example.com, bo@example.com", leading: { glyph: "send" } });
    expect(waiting[0]?.meta).toMatch(/^Waits until /);
    expect(waiting[1]).toMatchObject({ title: "Delete 2 emails", line: "me@example.com\nItems: m1, m2", leading: { glyph: "delete" } });
  });

  test("open the chat the card waits in, and answer nothing: the yes is said on the card", () => {
    const { waiting, open } = list([view("card-1", SEND), view("card-2", DELETE, { thread: "side-1" })]);
    waiting[0]?.open?.();
    expect(open).toHaveBeenLastCalledWith(null);
    waiting[1]?.open?.();
    expect(open).toHaveBeenLastCalledWith("side-1");
    expect(waiting[0]?.hint).toBe("Opens Chat, where you can answer");
    // a row holds a way to its card and nothing that answers it
    expect(Object.keys(waiting[0] ?? {}).sort()).toEqual(["hint", "id", "leading", "line", "meta", "open", "title"]);
  });

  test("say when this device can't read one", () => {
    const { waiting } = list([view("card-1", undefined)]);
    expect(waiting[0]).toMatchObject({ title: "A request this device can’t read", line: "Answer it on another of your devices.", leading: { glyph: "other" } });
  });

  test("say when one changed while it waited, name nothing of it, and send nobody to approve it elsewhere", () => {
    const { waiting } = list([view("card-1", undefined, { isChanged: true })]);
    expect(waiting[0]).toMatchObject({
      title: "A request that changed while it waited",
      line: "This device won’t approve it. Ask again if you still want it.",
      leading: { glyph: "other" },
      hint: "Opens Chat, where you can answer",
    });
  });
});

describe("answered rows", () => {
  const receipts: ApprovalReceipt[] = [
    { cardId: "card-1", state: "declined", words: SEND },
    { cardId: "card-2", state: "approved", outcome: "failed", words: DELETE },
    { cardId: "card-3", state: "expired", words: undefined },
  ];

  test("are what became of the latest cards this device saw, newest first, in the receipt's own words, and lead nowhere", () => {
    const { answered } = list([], receipts);
    expect(answered.map((row) => [row.id, row.title, row.meta])).toEqual([
      ["card-3", "A request this device couldn’t read", "That waited too long, so nothing was done."],
      ["card-2", "Delete 2 emails", "Approved, but it didn’t work."],
      ["card-1", "Send a message", "You said no. Nothing was done."],
    ]);
    expect(answered.every((row) => row.open === undefined)).toBe(true);
  });

  test("come with a line saying how far back they go", () => {
    expect(list([], receipts).note).toBe("The latest few answers since the app opened.");
  });
});

describe("the list's state", () => {
  test("is ready once your Sylo has said what's waiting, checking until then, and away when it can't be reached", () => {
    expect(list([]).state).toBe("ready");
    expect(list([], [], { hasSynced: false }).state).toBe("checking");
    expect(list([view("card-1", SEND)], [], { isOpen: false }).state).toBe("away");
    expect(list([], [], { isOpen: false, hasSynced: false }).state).toBe("away");
  });
});
