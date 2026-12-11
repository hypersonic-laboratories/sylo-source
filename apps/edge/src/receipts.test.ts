// The receipts desk (client protocol, rules 860 to 866): what it keeps of a turn's change to a note or a page, and what it tells in a sync. At
// the desk, over a store held in memory: a correction that only filed a note moves its card on instead of making another, a change that is not a
// turn's leaves none, a lost pointer never fails the change, and a sync passes over a kind it does not tell and a target it cannot read.
import { type KeptReceipt, RECEIPT_AGE_MS, type ReceiptStore } from "@sylo/loop/receipt-store";
import type { NoteFrame, PageReceiptFrame } from "@sylo/protocol/client/frames";
import { MAX_RECEIPTS_REPLAYED, RECEIPT_SCHEDULE_MINOR, RECEIPTS_MINOR } from "@sylo/protocol/client/receipts";
import { describe, expect, it } from "vitest";
import type { LogEvent } from "./log.ts";
import { isFilingOnly, MAX_KEPT_PER_TURN, ReceiptDesk, type ReceiptKindReader } from "./receipts.ts";
import { SealedStoreLocked } from "./sealed-store.ts";

function memory(): ReceiptStore & { readonly rows: KeptReceipt[]; failing?: Error } {
  const rows: KeptReceipt[] = [];
  const store: ReceiptStore & { readonly rows: KeptReceipt[]; failing?: Error } = {
    rows,
    async keep(receipt, _now, how) {
      if (store.failing !== undefined) {
        throw store.failing;
      }
      if (how?.replacing === true) {
        for (let at = rows.length - 1; at >= 0; at -= 1) {
          const held = rows[at];
          if (held?.kind === receipt.kind && held.target === receipt.target && held.turn === receipt.turn && held.change === receipt.change) {
            rows.splice(at, 1);
          }
        }
      }
      rows.push(receipt);
    },
    async moveOn(kind, target, turn, change, version) {
      const at = rows.findLastIndex((row) => row.kind === kind && row.target === target && row.turn === turn && row.change === change);
      const held = rows[at];
      if (held === undefined || held.version === undefined || version <= held.version) {
        return false;
      }
      rows[at] = { ...held, version };
      return true;
    },
    async expire(before) {
      for (let at = rows.length - 1; at >= 0; at -= 1) {
        if ((rows[at]?.at ?? 0) < before) {
          rows.splice(at, 1);
        }
      }
    },
    async latest(limit, since) {
      return rows.filter((row) => row.at >= since).slice(-limit);
    },
    async erasedThread(thread) {
      for (let at = rows.length - 1; at >= 0; at -= 1) {
        if (rows[at]?.thread === thread) {
          rows.splice(at, 1);
        }
      }
    },
    async count() {
      return rows.length;
    },
  };
  return store;
}

const NOW = 5_000_000;
const PAGE = "AAECAwQFBgcICQoLDA0ODw";

function desk(store: ReceiptStore, kinds: Record<string, ReceiptKindReader> = {}) {
  const failures: unknown[] = [];
  const logged: LogEvent[] = [];
  const made = new ReceiptDesk({ store, now: () => NOW, failed: (error) => failures.push(error), log: (event) => logged.push(event), kinds });
  return { made, failures, logged };
}

const kept = (version: number, extra: Partial<NoteFrame> = {}): NoteFrame => ({
  type: "note",
  note: 7,
  version,
  at: 1000,
  by: "sylo",
  text: "Dentist on Friday",
  cause: "turn",
  turn: "turn-1",
  ...extra,
});

const unturned = (extra: Partial<NoteFrame> = {}): NoteFrame => {
  const { turn: _turn, ...rest } = kept(1, extra);
  return rest;
};

describe("what the desk keeps of a turn's change", () => {
  it("keeps a note kept, corrected and forgotten in a turn as added, changed and forgot, with the turn, its thread and the message it rests on", async () => {
    const store = memory();
    const { made } = desk(store);
    await made.note(kept(1, { thread: "side-1", seq: 4 }));
    await made.note(kept(2, { text: "Dentist on Monday", was: { text: "Dentist on Friday" } }));
    await made.note({ type: "note", note: 7, version: 3, gone: 9000, cause: "turn", turn: "turn-2" });
    expect(store.rows).toEqual([
      { kind: "note", target: "7", change: "added", version: 1, at: NOW, turn: "turn-1", thread: "side-1", seq: 4 },
      { kind: "note", target: "7", change: "changed", version: 2, at: NOW, turn: "turn-1" },
      { kind: "note", target: "7", change: "forgot", version: 3, at: 9000, turn: "turn-2" },
    ]);
  });

  it("keeps nothing for a device's change, a run's, a sweep's, or a turn's frame that names no turn", async () => {
    const store = memory();
    const { made } = desk(store);
    await made.note(unturned({ cause: "device" }));
    await made.note(unturned({ cause: "run", runId: "run-1" }));
    await made.note(unturned({ cause: "sweep" }));
    await made.note(unturned());
    expect(store.rows).toEqual([]);
  });

  it("moves the card of a note on when the same turn only filed it, and makes another when it changed its words or the card is another turn's", async () => {
    const store = memory();
    const { made } = desk(store);
    await made.note(kept(1));
    // The turn files the note it remembered: the words and topic as they were, who it is about now added.
    await made.note(kept(2, { about: [{ name: "Ana", kind: "person" }], was: { text: "Dentist on Friday" } }));
    expect(store.rows).toEqual([{ kind: "note", target: "7", change: "added", version: 2, at: NOW, turn: "turn-1" }]);
    // New words in the same turn: a card of its own.
    await made.note(kept(3, { text: "Dentist on Monday", was: { text: "Dentist on Friday" } }));
    // Another turn's filing of a note its card was made in turn-1: nothing to move on, so it is a card of its own.
    await made.note(kept(4, { turn: "turn-2", about: [{ name: "Ana", kind: "person" }], was: { text: "Dentist on Monday" } }));
    expect(store.rows.map(({ change, version, turn }) => [change, version, turn])).toEqual([
      ["added", 2, "turn-1"],
      ["changed", 3, "turn-1"],
      ["changed", 4, "turn-2"],
    ]);
  });

  it("moves the card on for a filing of a sensitive note too, though its frame holds no words before", async () => {
    const store = memory();
    const { made } = desk(store);
    await made.note(kept(1));
    // The frame of a correction of a sensitive fact carries no `was` (rule 372): the note's own desk says it only filed the fact.
    await made.note(kept(2, { about: [{ name: "Ana", kind: "person" }] }), { filingOnly: true });
    expect(store.rows).toEqual([{ kind: "note", target: "7", change: "added", version: 2, at: NOW, turn: "turn-1" }]);
    // A correction of its words is a card of its own, and a change, though the frame holds no words before.
    await made.note(kept(3, { text: "Dentist on Monday" }), { filingOnly: false });
    expect(store.rows.map(({ change, version }) => [change, version])).toEqual([
      ["added", 2],
      ["changed", 3],
    ]);
  });

  it("tells a filing from a correction: the words and the topic as they were, and no more", () => {
    expect(isFilingOnly(kept(2, { was: { text: "Dentist on Friday" } }))).toBe(true);
    expect(isFilingOnly(kept(2, { topic: "Health", was: { text: "Dentist on Friday", topic: "Health" } }))).toBe(true);
    expect(isFilingOnly(kept(2, { topic: "Health", was: { text: "Dentist on Friday" } }))).toBe(false);
    expect(isFilingOnly(kept(2, { text: "Dentist on Monday", was: { text: "Dentist on Friday" } }))).toBe(false);
    expect(isFilingOnly(kept(1))).toBe(false);
  });

  it("keeps a page receipt's pointer, and none for one that names no turn", async () => {
    const store = memory();
    const { made } = desk(store);
    const receipt: PageReceiptFrame = {
      type: "page_receipt",
      page: PAGE,
      version: 2,
      change: "written",
      cause: "turn",
      turn: "turn-1",
      thread: "side-1",
      seq: 4,
      held: 1,
    };
    await made.page(receipt);
    await made.page({ type: "page_receipt", page: PAGE, version: 3, change: "written", cause: "turn" });
    expect(store.rows).toEqual([{ kind: "page", target: PAGE, change: "written", version: 2, at: NOW, turn: "turn-1", thread: "side-1", seq: 4, held: 1 }]);
  });

  it("never fails the change for a pointer it could not keep: it counts it, and reports it unless the keys only went", async () => {
    const store = memory();
    const { made, failures, logged } = desk(store);
    store.failing = new Error("disk");
    await made.note(kept(1));
    store.failing = new SealedStoreLocked();
    await made.note(kept(2, { note: 8 }));
    expect(logged).toEqual(["receipts.unkept", "receipts.unkept"]);
    expect(failures).toHaveLength(1);
    expect(store.rows).toEqual([]);
  });

  it("lets go of a side thread's pointers when it is erased", async () => {
    const store = memory();
    const { made } = desk(store);
    await made.note(kept(1, { thread: "side-1" }));
    await made.note(kept(1, { note: 8 }));
    await made.erasedThread("side-1");
    expect(store.rows.map((row) => row.target)).toEqual(["8"]);
  });
});

describe("what a sync tells of them", () => {
  const row = (target: string, extra: Partial<KeptReceipt> = {}): KeptReceipt => ({
    kind: "note",
    target,
    change: "added",
    version: 1,
    at: NOW - 1000,
    turn: "turn-1",
    ...extra,
  });

  it("tells a card at the version its reading names, so a first save shown as it reads now is one the wire carries", async () => {
    const store = memory();
    store.rows.push(row("1"), row("2"));
    const { made, logged } = desk(store, {
      note: async (receipt) =>
        receipt.target === "1"
          ? { standing: "current", version: 2, shown: { note: 1, version: 2, at: 1000, by: "sylo", text: "Dentist", topic: "health" } }
          : { standing: "current" },
    });
    const frames = await made.syncFrames(RECEIPTS_MINOR);
    expect(frames.map(({ target, version, standing }) => [target, version, standing])).toEqual([
      ["1", 2, "current"],
      ["2", 1, "current"],
    ]);
    expect(logged).toEqual([]);
  });

  it("tells each pointer with how its target reads now, oldest first, and passes over a kind it does not tell and a target it cannot read", async () => {
    const store = memory();
    store.rows.push(row("1"), row("2", { kind: "detail" }), row("3"), row("4"), row(PAGE, { kind: "page", change: "made" }));
    const { made, logged, failures } = desk(store, {
      note: async (receipt) => {
        if (receipt.target === "3") {
          return undefined;
        }
        if (receipt.target === "4") {
          throw new Error("unreadable");
        }
        return { standing: "current", shown: { note: 1, version: 1, at: 1000, by: "you", text: "Dentist" } };
      },
      page: async () => ({ standing: "gone" }),
    });
    const frames = await made.syncFrames(RECEIPTS_MINOR);
    expect(frames.map(({ kind, target, standing }) => [kind, target, standing])).toEqual([
      ["note", "1", "current"],
      ["page", PAGE, "gone"],
    ]);
    expect(frames[0]).toMatchObject({ type: "receipt", change: "added", version: 1, at: NOW - 1000, turn: "turn-1", shown: { text: "Dentist" } });
    // the card of the target it cannot read is counted as left out, a kind it does not tell is not
    expect(logged).toEqual(["receipts.unreadable", "receipts.unresolved"]);
    expect(failures).toHaveLength(1);
  });

  it("tells a connection of the minor before the cards none, and none past their age", async () => {
    const store = memory();
    store.rows.push(row("1"), row("2", { at: NOW - RECEIPT_AGE_MS - 1 }));
    const { made } = desk(store, { note: async () => ({ standing: "current" }) });
    expect(await made.syncFrames(RECEIPTS_MINOR - 1)).toEqual([]);
    expect((await made.syncFrames(RECEIPTS_MINOR)).map((frame) => frame.target)).toEqual(["1"]);
    // and the sync lets go of what is past its age, kept or not
    expect(await store.count()).toBe(1);
  });

  it("reads a target once for the cards of one change", async () => {
    const store = memory();
    store.rows.push(row("1", { turn: "turn-1" }), row("1", { turn: "turn-2" }), row("2"));
    let reads = 0;
    const { made } = desk(store, {
      note: async () => {
        reads += 1;
        return { standing: "current" };
      },
    });
    expect(await made.syncFrames(RECEIPTS_MINOR)).toHaveLength(3);
    expect(reads).toBe(2);
  });

  it("tells the newest hundred, and drops a frame no codec would take rather than send it", async () => {
    const store = memory();
    for (let n = 1; n <= MAX_RECEIPTS_REPLAYED + 5; n += 1) {
      store.rows.push(row(String(n)));
    }
    const { made } = desk(store, { note: async () => ({ standing: "current" }) });
    const frames = await made.syncFrames(RECEIPTS_MINOR);
    expect(frames).toHaveLength(MAX_RECEIPTS_REPLAYED);
    expect(frames[0]?.target).toBe("6");
    // A note card that claims a standing of gone and shows the note, which the codec refuses: not sent.
    const bad = memory();
    bad.rows.push(row("1"));
    const { made: strict, logged } = desk(bad, { note: async () => ({ standing: "gone", shown: { note: 1, version: 1, at: 1, by: "you", text: "x" } }) });
    expect(await strict.syncFrames(RECEIPTS_MINOR)).toEqual([]);
    expect(logged).toEqual(["receipts.unsendable"]);
  });

  it("tells none while the keys are gone", async () => {
    const store = memory();
    store.latest = async () => {
      throw new SealedStoreLocked();
    };
    const { made, failures } = desk(store);
    expect(await made.syncFrames(RECEIPTS_MINOR)).toEqual([]);
    expect(failures).toEqual([]);
  });
});

describe("the card for a to-do or a reminder, told live (rule 1011)", () => {
  const work = { turn: "turn-9", thread: () => "side-1" as string | undefined, seq: () => 4 as number | undefined };
  const card = { kind: "todo", target: "t-abcdefg234", change: "added", shown: { title: "Buy oat milk", count: 8 } } as const;

  it("sends the card as a receipt that is current, with its words and count, and keeps what it showed with the pointer, for the card to read the same after a reopen", async () => {
    const store = memory();
    const sent: unknown[] = [];
    const failures: unknown[] = [];
    const made = new ReceiptDesk({ store, now: () => NOW, failed: (error) => failures.push(error), kinds: {}, broadcast: (frame) => sent.push(frame) });
    expect(await made.told(card, work)).toBe(true);
    expect(sent).toEqual([
      {
        type: "receipt",
        kind: "todo",
        target: "t-abcdefg234",
        change: "added",
        at: NOW,
        turn: "turn-9",
        thread: "side-1",
        seq: 4,
        standing: "current",
        shown: { title: "Buy oat milk", count: 8 },
      },
    ]);
    expect(store.rows).toEqual([
      { kind: "todo", target: "t-abcdefg234", change: "added", at: NOW, turn: "turn-9", thread: "side-1", seq: 4, shown: { title: "Buy oat milk", count: 8 } },
    ]);
    expect(failures).toEqual([]);
  });

  it("sends a card for the main thread without a thread, and none the codec would refuse", async () => {
    const store = memory();
    const sent: unknown[] = [];
    const { made, logged } = desk(store);
    const live = new ReceiptDesk({
      store,
      now: () => NOW,
      failed: () => undefined,
      kinds: {},
      broadcast: (frame) => sent.push(frame),
      log: (event) => logged.push(event),
    });
    expect(made).toBeDefined();
    expect(await live.told(card, { ...work, thread: () => undefined })).toBe(true);
    expect(sent[0]).not.toHaveProperty("thread");
    // a title with a break in it is not a card
    expect(await live.told({ ...card, shown: { title: "two\nlines", count: 1 } }, work)).toBe(false);
    expect(sent).toHaveLength(1);
    expect(logged).toEqual(["receipts.unsendable"]);
    expect(store.rows).toHaveLength(1);
  });

  it("keeps the list's card as it stood under its reply, with its rows, and one pointer for the turn as its changes move it, the last", async () => {
    const store = memory();
    const sent: unknown[] = [];
    const made = new ReceiptDesk({ store, now: () => NOW, failed: () => undefined, kinds: {}, broadcast: (frame) => sent.push(frame) });
    const rows = [{ kind: "item", id: "t-abcdefg234", title: "Buy oat milk" }] as const;
    expect(await made.told({ kind: "todo", target: "list", change: "listed", shown: { count: 1, rows: [...rows] } }, work)).toBe(true);
    expect(sent).toHaveLength(1);
    expect(store.rows).toEqual([
      { kind: "todo", target: "list", change: "listed", at: NOW, turn: "turn-9", thread: "side-1", seq: 4, shown: { count: 1, rows: [...rows] } },
    ]);
    // told again as a change moves it: the turn keeps one pointer, the last, which is the card a sync tells
    for (let at = 2; at < 14; at += 1) {
      const more = Array.from({ length: at }, (_, each) => ({ kind: "item" as const, id: `t-abcdefg${String(each).padStart(3, "0")}`, title: `Item ${each}` }));
      await made.told({ kind: "todo", target: "list", change: "listed", shown: { count: at, rows: more } }, work);
    }
    expect(store.rows.filter((row) => row.change === "listed").map((row) => (row.shown as { count: number }).count)).toEqual([13]);
    // another turn's list is its own
    await made.told({ kind: "todo", target: "list", change: "listed", shown: { count: 1, rows: [...rows] } }, { ...work, turn: "turn-10" });
    expect(store.rows.filter((row) => row.change === "listed")).toHaveLength(2);
  });

  it("replays a card told again in its turn once, as the newest pointer left it, to a connection that tells the list", async () => {
    const store = memory();
    const { made } = desk(store, { todo: async (receipt) => ({ standing: "current", ...(receipt.shown === undefined ? {} : { shown: receipt.shown }) }) });
    const one = [{ kind: "item", id: "t-abcdefg234", title: "Buy oat milk" }] as const;
    const two = [...one, { kind: "item", id: "t-hijklmn567", title: "Call the plumber" }] as const;
    await made.told({ kind: "todo", target: "list", change: "listed", shown: { count: 1, rows: [...one] } }, work);
    await made.told({ kind: "todo", target: "t-hijklmn567", change: "added", shown: { title: "Call the plumber", count: 2 } }, work);
    await made.told({ kind: "todo", target: "list", change: "listed", shown: { count: 2, rows: [...two] } }, work);
    const frames = await made.syncFrames(RECEIPT_SCHEDULE_MINOR);
    expect(frames.map(({ target, change, shown }) => [target, change, (shown as { count?: number }).count])).toEqual([
      ["t-hijklmn567", "added", 2],
      ["list", "listed", 2],
    ]);
  });

  it("tells a connection below the minor that tells the list the cards as it always had them: no card of the list, and no count an earlier change showed", async () => {
    const store = memory();
    const { made } = desk(store, { todo: async (receipt) => ({ standing: "current", ...(receipt.shown === undefined ? {} : { shown: receipt.shown }) }) });
    store.rows.push(
      {
        kind: "todo",
        target: "list",
        change: "listed",
        at: NOW - 10,
        turn: "turn-9",
        shown: { count: 1, rows: [{ kind: "item", id: "t-abcdefg234", title: "Buy oat milk" }] },
      },
      { kind: "todo", target: "t-hijklmn567", change: "added", at: NOW - 5, turn: "turn-9", shown: { title: "Call the plumber", count: 2 } },
    );
    const older = await made.syncFrames(RECEIPT_SCHEDULE_MINOR - 1);
    expect(older.map(({ target, shown }) => [target, shown])).toEqual([["t-hijklmn567", { title: "Call the plumber" }]]);
    const newer = await made.syncFrames(RECEIPT_SCHEDULE_MINOR);
    expect(newer.map(({ target }) => target)).toEqual(["list", "t-hijklmn567"]);
    expect(newer[1]?.shown).toEqual({ title: "Call the plumber", count: 2 });
  });

  it("keeps pointers for the first ten cards of a turn only, so one turn cannot push every other card out of the store", async () => {
    const store = memory();
    const sent: unknown[] = [];
    const made = new ReceiptDesk({ store, now: () => NOW, failed: () => undefined, kinds: {}, broadcast: (frame) => sent.push(frame) });
    for (let at = 0; at < 14; at += 1) {
      await made.told({ ...card, target: `t-${String.fromCharCode(97 + at)}bcdefg234` }, work);
    }
    expect(sent).toHaveLength(14);
    expect(store.rows).toHaveLength(MAX_KEPT_PER_TURN);
    // the next turn starts again
    await made.told(card, { ...work, turn: "turn-10" });
    expect(store.rows).toHaveLength(MAX_KEPT_PER_TURN + 1);
  });

  it("still tells the card when the pointer cannot be kept, and counts the lost pointer", async () => {
    const store = memory();
    store.failing = new Error("disk");
    const sent: unknown[] = [];
    const logged: LogEvent[] = [];
    const made = new ReceiptDesk({
      store,
      now: () => NOW,
      failed: () => undefined,
      kinds: {},
      broadcast: (frame) => sent.push(frame),
      log: (event) => logged.push(event),
    });
    expect(await made.told(card, work)).toBe(true);
    expect(sent).toHaveLength(1);
    expect(logged).toEqual(["receipts.unkept"]);
  });

  it("replays the card in a sync as the item stands, with its words while it is current and none once it has changed; the pointer holds no title", async () => {
    const store = memory();
    const { made, logged } = desk(store, {
      todo: async (receipt) => (receipt.target === "t-abcdefg234" ? { standing: "current", shown: { title: "Buy oat milk" } } : { standing: "changed" }),
    });
    store.rows.push(
      { kind: "todo", target: "t-abcdefg234", change: "added", at: NOW - 10, turn: "turn-9" },
      { kind: "todo", target: "t-hijklmn567", change: "added", at: NOW - 5, turn: "turn-9" },
    );
    const frames = await made.syncFrames(RECEIPTS_MINOR);
    expect(frames.map(({ kind, target, standing, shown }) => [kind, target, standing, shown])).toEqual([
      ["todo", "t-abcdefg234", "current", { title: "Buy oat milk" }],
      ["todo", "t-hijklmn567", "changed", undefined],
    ]);
    expect(logged).toEqual([]);
  });

  it("replays a card of an item that has changed with what it showed, and drops one the codec refuses", async () => {
    const store = memory();
    const { made } = desk(store, { todo: async () => ({ standing: "changed", shown: { title: "Buy oat milk", count: 8 } }) });
    store.rows.push({ kind: "todo", target: "t-abcdefg234", change: "added", at: NOW - 10, turn: "turn-9" });
    expect((await made.syncFrames(RECEIPT_SCHEDULE_MINOR)).map((frame) => [frame.standing, frame.shown])).toEqual([
      ["changed", { title: "Buy oat milk", count: 8 }],
    ]);
    const refused = desk(store, { todo: async () => ({ standing: "changed", shown: { title: "two\nlines" } }) });
    expect(await refused.made.syncFrames(RECEIPT_SCHEDULE_MINOR)).toEqual([]);
    expect(refused.logged).toEqual(["receipts.unsendable"]);
  });
});

describe("the cards of the nightly tidy", () => {
  const proposal = {
    id: "p1a2b3c4d",
    kind: "page",
    title: "A page for Priya",
    detail: "Based on 2 of your facts.",
    refs: [1, 2],
    subject: { name: "Priya", kind: "person" },
  } as const;
  const dreamDesk = (store: ReturnType<typeof memory>, told: unknown[]): ReceiptDesk =>
    new ReceiptDesk({
      store,
      now: () => 5_000,
      failed: (error) => {
        throw error;
      },
      broadcast: (frame) => void told.push(frame),
      kinds: { dream: async (receipt) => ({ standing: "current", ...(receipt.shown === undefined ? {} : { shown: receipt.shown }) }) },
    });

  it("tells a card to the connections and keeps it sealed with its words, the newest state of each read back", async () => {
    const store = memory();
    const told: unknown[] = [];
    const receipts = dreamDesk(store, told);
    await receipts.dreamTold({ proposal, state: "proposed", at: 1_000 });
    await receipts.dreamTold({ proposal, state: "kept", at: 2_000 });
    expect(told).toHaveLength(2);
    expect(told[0]).toMatchObject({
      type: "receipt",
      kind: "dream",
      target: "p1a2b3c4d",
      change: "proposed",
      standing: "current",
      shown: { title: "A page for Priya" },
    });
    expect(store.rows.map((row) => row.change)).toEqual(["proposed", "kept"]);
    expect(await receipts.dreamCards()).toEqual([{ proposal, state: "kept", at: 2_000 }]);
  });

  it("is told again in a sync with the words it was kept with, and a card that does not read back is passed over", async () => {
    const store = memory();
    const receipts = dreamDesk(store, []);
    await receipts.dreamTold({ proposal, state: "proposed", at: 1_000 });
    store.rows.push({ kind: "dream", target: "bad", change: "proposed", at: 1_500, turn: "dream", shown: { title: 4 } });
    const frames = await receipts.syncFrames(RECEIPTS_MINOR);
    expect(frames.filter((frame) => frame.kind === "dream" && frame.target === "p1a2b3c4d")).toHaveLength(1);
    expect(await receipts.dreamCards()).toHaveLength(1);
  });
});
