// The signed-in source of the Journal's items (./live.ts): reads sent once the connection is open, answered by opId, refused in the screen's words, and
// changes heard.
import type { JournalItemsFrame, JournalPeriodFrame } from "@sylo/protocol/client/journal-items";
import { describe, expect, it } from "vitest";

import type { JournalEvent } from "@/core/chat/store";

import { ANSWER_MS, type ItemsLink, LiveItems, WAIT_MS } from "./live";
import type { Changed } from "./types";

class FakeChat implements ItemsLink {
  takesJournal = true;
  journal = undefined;
  open = true;
  sent: { read: string; opId: string; args: unknown[] }[] = [];
  readonly #subs = new Set<() => void>();
  readonly #heard = new Set<(event: JournalEvent) => void>();
  getSnapshot = () => ({ isOpen: this.open });
  subscribe = (listener: () => void) => {
    this.#subs.add(listener);
    return () => this.#subs.delete(listener);
  };
  onJournal = (listener: (event: JournalEvent) => void) => {
    this.#heard.add(listener);
    return () => this.#heard.delete(listener);
  };
  readJournalItems = (opId: string, day: string, after?: number) => {
    this.sent.push({ read: "items", opId, args: [day, after] });
    return true;
  };
  readJournalPeriod = (opId: string, kind: string, key: string) => {
    this.sent.push({ read: "period", opId, args: [kind, key] });
    return true;
  };
  tell(event: JournalEvent) {
    for (const listener of this.#heard) listener(event);
  }
  changed() {
    for (const listener of this.#subs) listener();
  }
}

type Timer = { run: () => void; ms: number; live: boolean };
function setup() {
  const chat = new FakeChat();
  const timers: Timer[] = [];
  let n = 0;
  const live = new LiveItems({
    newId: () => `op${++n}`,
    setTimer: (run, ms) => {
      const t = { run, ms, live: true };
      timers.push(t);
      return t;
    },
    clearTimer: (t) => void ((t as Timer).live = false),
  });
  live.link(chat as unknown as ItemsLink);
  return { chat, live, timers };
}

const dayFrame = (opId: string): JournalItemsFrame => ({
  type: "journal_items",
  opId,
  day: "2026-11-04",
  items: [{ id: "i1", day: "2026-11-04", at: 1, updatedAt: 1, ask: "Ask", state: "done", n: 1 }],
  more: true,
  live: [{ group: "tasks", line: "Working", since: 1 }],
});

describe("the live items", () => {
  it("reads a day and answers with its items, whether more remain and what is going", async () => {
    const { chat, live } = setup();
    const read = live.day("2026-11-04", 5);
    await Promise.resolve();
    expect(chat.sent).toEqual([{ read: "items", opId: "op1", args: ["2026-11-04", 5] }]);
    chat.tell({ kind: "journal_items", opId: "op1", frame: dayFrame("op1") } as JournalEvent);
    const page = await read;
    expect(page.items).toHaveLength(1);
    expect(page.more).toBe(true);
    expect(page.live).toHaveLength(1);
  });

  it("reads a period and answers with its state, days and parts", async () => {
    const { chat, live } = setup();
    const read = live.period("week", "2026-11-02");
    await Promise.resolve();
    const frame: JournalPeriodFrame = {
      type: "journal_period",
      opId: "op1",
      kind: "week",
      key: "2026-11-02",
      state: "none",
      days: [{ day: "2026-11-02", count: 2, groups: { chat: 2 } }],
      parts: [],
    };
    chat.tell({ kind: "journal_period", opId: "op1", frame } as JournalEvent);
    expect(await read).toMatchObject({ kind: "week", key: "2026-11-02", state: "none", days: [{ count: 2 }] });
  });

  it("keeps what a period says of its parts and apps, and a summary being made", async () => {
    const { chat, live } = setup();
    const read = live.period("month", "2026-10");
    await Promise.resolve();
    const frame: JournalPeriodFrame = {
      type: "journal_period",
      opId: "op1",
      kind: "month",
      key: "2026-10",
      state: "making",
      days: [{ day: "2026-10-05", count: 3, groups: { app: 3 }, apps: { "a-expenses": 3 } }],
      parts: [{ kind: "week", key: "2026-10-05", count: 3, groups: { app: 3 }, apps: { "a-expenses": 3 }, headline: "Receipts kept up" }],
    };
    chat.tell({ kind: "journal_period", opId: "op1", frame } as JournalEvent);
    expect(await read).toMatchObject({
      state: "making",
      days: [{ apps: { "a-expenses": 3 } }],
      parts: [{ groups: { app: 3 }, apps: { "a-expenses": 3 }, headline: "Receipts kept up" }],
    });
  });

  it("says why a read was refused, in the journal's own words", async () => {
    const { chat, live } = setup();
    const read = live.day("2026-11-04");
    await Promise.resolve();
    chat.tell({ kind: "journal_result", opId: "op1", outcome: "refused", code: "no_keys" } as JournalEvent);
    await expect(read).rejects.toMatchObject({ why: "locked" });
    const second = live.day("2026-11-04");
    await Promise.resolve();
    chat.tell({ kind: "journal_result", opId: "op2", outcome: "unsupported" } as JournalEvent);
    await expect(second).rejects.toMatchObject({ why: "unsupported" });
  });

  it("says offline when the connection never opens, and unsupported when the Sylo is older", async () => {
    const closed = setup();
    closed.chat.open = false;
    const read = closed.live.day("2026-11-04");
    closed.timers.find((t) => t.ms === WAIT_MS)?.run();
    await expect(read).rejects.toMatchObject({ why: "offline" });

    const old = setup();
    old.chat.takesJournal = false;
    await expect(old.live.period("year", "2026")).rejects.toMatchObject({ why: "unsupported" });
  });

  it("gives up on a read that is never answered", async () => {
    const { live, timers } = setup();
    const read = live.day("2026-11-04");
    await Promise.resolve();
    timers.find((t) => t.ms === ANSWER_MS)?.run();
    await expect(read).rejects.toMatchObject({ why: "unavailable" });
  });

  it("tells what changed on your Sylo's side, and that a connection opened again", () => {
    const { chat, live } = setup();
    const told: (Changed | "open")[] = [];
    live.changed((c) => told.push(c));
    chat.tell({ kind: "journal_changed", days: ["2026-11-04"], periods: [{ kind: "week", key: "2026-11-02" }] } as JournalEvent);
    expect(told).toEqual([{ days: ["2026-11-04"], periods: [{ kind: "week", key: "2026-11-02" }] }]);
    chat.open = false;
    chat.changed();
    chat.open = true;
    chat.changed();
    expect(told.at(-1)).toBe("open");
  });

  it("lets go of a chat that is no longer the session's: waiting reads are refused", async () => {
    const { chat, live } = setup();
    const read = live.day("2026-11-04");
    await Promise.resolve();
    live.unlink(chat as unknown as ItemsLink);
    await expect(read).rejects.toMatchObject({ why: "offline" });
  });
});
