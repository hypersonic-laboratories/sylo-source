import { describe, expect, test } from "vitest";
import { outsideInView, PrivateWork, readsMail, readsPrivate, replyLeftOut } from "./history-guard.ts";
import type { OutsideStorage } from "./outside-met.ts";

describe("which replies the memory sweep never reads", () => {
  test("those at or below the floor, and those noted as private work; any other is read", () => {
    const noted = (seq: number): boolean => seq === 9;
    expect(replyLeftOut(5, 5, noted)).toBe(true);
    expect(replyLeftOut(3, 5, noted)).toBe(true);
    expect(replyLeftOut(9, 5, noted)).toBe(true);
    expect(replyLeftOut(6, 5, noted)).toBe(false);
    expect(replyLeftOut(1, 0, () => false)).toBe(false);
  });
});

describe("which answers are the person's private data", () => {
  const ran = (
    namespace: string,
    action: string,
    flags: Record<string, unknown> = {},
  ): { namespace: string; action: string; flags: Record<string, unknown> } => ({
    namespace,
    action,
    flags,
  });

  test("Personal Info and the Vault are private, and so is every command of the mail namespace", () => {
    expect(readsPrivate(ran("details", "list"))).toBe(true);
    expect(readsPrivate(ran("vault", "get"))).toBe(true);
    expect(readsPrivate(ran("mail", "read"))).toBe(true);
    expect(readsPrivate(ran("people", "inbox"))).toBe(true);
    expect(readsPrivate(ran("people", "list"))).toBe(false);
    expect(readsPrivate(ran("people", "tell"))).toBe(false);
    expect(readsPrivate(ran("web", "read"))).toBe(false);
    expect(readsPrivate(ran("note", "add"))).toBe(false);
  });

  test("the Mac's mail reads are mail, its sends and drafts are not", () => {
    expect(readsMail(ran("mac", "mail-read"))).toBe(true);
    expect(readsMail(ran("mac", "mail-search"))).toBe(true);
    expect(readsMail(ran("mac", "mail-send"))).toBe(false);
    expect(readsMail(ran("mac", "mail-draft"))).toBe(false);
    expect(readsMail(ran("mac", "calendar-list"))).toBe(false);
  });

  test("a connected app's mail read is mail; its send, draft and reply are not; an app that is not mail is not", () => {
    expect(readsMail(ran("app", "call", { tool: "gmail_search_messages" }))).toBe(true);
    expect(readsMail(ran("app", "call", { tool: "outlook_list_inbox" }))).toBe(true);
    expect(readsMail(ran("app", "call", { tool: "gmail_send_message" }))).toBe(false);
    expect(readsMail(ran("app", "call", { tool: "gmail_create_draft" }))).toBe(false);
    expect(readsMail(ran("app", "call", { tool: "slack_post" }))).toBe(false);
    expect(readsMail(ran("app", "call", {}))).toBe(false);
    expect(readsMail(ran("browser", "open", { tool: "gmail_search" }))).toBe(false);
  });
});

describe("when a view of the history holds outside words", () => {
  const view = { notes: false, runs: ["r1"], seqs: [3, 4] };
  const none = { runs: () => false, replies: () => false, restated: () => false };

  test("each of its four sources is enough, and with none it holds none", () => {
    expect(outsideInView(view, none)).toBe(false);
    expect(outsideInView({ ...view, notes: true }, none)).toBe(true);
    expect(outsideInView(view, { ...none, runs: (runs) => runs.includes("r1") })).toBe(true);
    expect(outsideInView(view, { ...none, replies: (seqs) => seqs.includes(4) })).toBe(true);
    expect(outsideInView(view, { ...none, restated: (seqs) => seqs.includes(3) })).toBe(true);
  });

  test("each source is asked about what is in the view, and no other", () => {
    expect(outsideInView(view, { ...none, runs: (runs) => runs.includes("r2") })).toBe(false);
    expect(outsideInView(view, { ...none, replies: (seqs) => seqs.includes(9) })).toBe(false);
  });
});

describe("which work read private data", () => {
  const storage = (): OutsideStorage => {
    const held = new Map<string, unknown>();
    return { get: (key) => held.get(key), put: (key, value) => void held.set(key, value), delete: (key) => held.delete(key), list: () => [] };
  };

  test("is remembered in storage: a fresh object over the same storage, as after a restart, still knows it, however many works came after", () => {
    const kv = storage();
    new PrivateWork(kv).note("run-1");
    for (let each = 0; each < 200; each += 1) {
      new PrivateWork(kv).note(`later-${each}`);
    }
    const restarted = new PrivateWork(kv);
    expect(restarted.has("run-1")).toBe(true);
    expect(restarted.has("run-never-read")).toBe(false);
  });

  test("keeps the newest 1,000 and no id twice", () => {
    const kv = storage();
    const work = new PrivateWork(kv);
    for (let each = 0; each < 1005; each += 1) {
      work.note(`w-${each}`);
      work.note(`w-${each}`);
    }
    expect(work.has("w-4")).toBe(false);
    expect(work.has("w-5")).toBe(true);
    expect(work.has("w-1004")).toBe(true);
  });
});
