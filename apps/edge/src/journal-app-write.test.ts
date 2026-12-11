// A line a Hub app writes to the journal (the apps spec, rule 18), in workerd over a plaintext store: kept as the app gave it, cut and floored to the item's plain words,
// attributed to the app by the source the host made, never rewritten by a day's pass, one item with a count for the same line on the same day, and no model asked.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { APP_DAY_ITEMS, APP_DAY_ITEMS_EACH } from "@sylo/loop/journal-items";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { MAX_DAY_ITEMS } from "@sylo/protocol/client/journal-items";
import type { WorkSource } from "@sylo/protocol/client/work-source";
import { describe, expect, it, vi } from "vitest";
import { appWritesOf, workThread } from "./app-writes.ts";
import { InOrder } from "./in-order.ts";
import { localDay } from "./journal.ts";
import { JournalItemsDesk } from "./journal-items-desk.ts";
import type { ItemsHost } from "./journal-items-host.ts";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";

vi.mock("./turn-host.ts", () => ({ turnModel: () => undefined, labelModel: () => undefined }));

const AT = Date.UTC(2026, 9, 15, 9, 0, 0);
const DAY = "2026-10-15";
const APP: WorkSource = { app: "a-meeting-notes", by: "app", action: "summarize" };

async function withDesk<T>(
  name: string,
  run: (rig: {
    desk: JournalItemsDesk;
    store: PlainStore;
    frames: ServerFrame[];
    indexed: number[][];
    clock: { at: number };
    flags: { ready: boolean };
    modelAsked: number[];
  }) => Promise<T>,
): Promise<T> {
  return runInDurableObject(syloStub(env, name), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local");
    const frames: ServerFrame[] = [];
    const indexed: number[][] = [];
    const clock = { at: AT };
    const flags = { ready: true };
    const modelAsked: number[] = [];
    // The object's own order, as it is on a Sylo: tasks one at a time, in the order they were queued.
    const order = new InOrder();
    const host: ItemsHost = {
      items: store.journalItems,
      transcript: store.transcript,
      runs: { get: async () => undefined, ended: async () => [], unfinished: async () => [] } as never,
      threadTitle: async () => undefined,
      kv: state.storage.kv,
      now: () => clock.at,
      dayOf: async (at) => localDay(at, undefined),
      when: async () => "2026-10-15 09:00",
      ready: () => flags.ready,
      outsideOf: () => true,
      serialize: (task) => order.run(task),
      model: () => {
        modelAsked.push(1);
        return undefined;
      },
      broadcast: (frame) => frames.push(frame),
      wakeAt: () => undefined,
      changed: () => undefined,
      indexed: (seqs) => indexed.push([...seqs]),
      failed: (error) => {
        throw error;
      },
    };
    return run({ desk: new JournalItemsDesk(host), store, frames, indexed, clock, flags, modelAsked });
  });
}

describe("a line a Hub app wrote to the journal", () => {
  it("is one item that says the app, kept so a day's pass never rewrites it, written with no model and told to the devices and the index", async () => {
    await withDesk("japp-one", async (rig) => {
      expect(await rig.desk.writeApp(APP, { ask: "Read your meeting notes", done: "Found three next steps" })).toBe("written");
      const { items } = await rig.store.journalItems.forDay(DAY);
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({
        ask: "Read your meeting notes",
        done: "Found three next steps",
        state: "done",
        n: 1,
        source: { app: "a-meeting-notes", by: "app", action: "summarize" },
        keep: true,
      });
      expect(rig.modelAsked).toEqual([]);
      expect(rig.frames).toContainEqual({ type: "journal_changed", days: [DAY], periods: expect.any(Array) });
      expect(rig.indexed).toEqual([[1]]);
      // It counts in the day by the app, as an app's work does.
      expect(await rig.store.journalItems.counts(DAY, DAY)).toMatchObject([{ day: DAY, count: 1, groups: { app: 1 }, apps: { "a-meeting-notes": 1 } }]);
    });
  });

  it("holds to the item's plain words: one line, the ask to 80 and the result to 140, a secret replaced and the line kept", async () => {
    await withDesk("japp-words", async (rig) => {
      await rig.desk.writeApp(APP, { ask: `${"Read a very long set of notes ".repeat(10)}\nsecond line`, done: "x".repeat(400) });
      await rig.desk.writeApp(APP, { ask: "Paid the deposit with card 4111 1111 1111 1111", done: "Used account IBAN DE89 3704 0044 0532 0130 00 for it" });
      const { items } = await rig.store.journalItems.forDay(DAY);
      expect([...(items[0]?.ask ?? "")].length).toBeLessThanOrEqual(80);
      expect(items[0]?.ask).not.toContain("\n");
      expect([...(items[0]?.done ?? "")].length).toBeLessThanOrEqual(140);
      expect(items[1]?.ask).toBe("A private errand");
      expect(JSON.stringify(items[1])).not.toContain("4111");
      expect(JSON.stringify(items[1])).not.toContain("DE89");
    });
  });

  it("is one item with a count when the same app says the same line again on the day, and a new item for another line or another app", async () => {
    await withDesk("japp-repeat", async (rig) => {
      for (const done of ["first", "second", "third"]) {
        await rig.desk.writeApp(APP, { ask: "Summarized a meeting", done });
      }
      await rig.desk.writeApp(APP, { ask: "Summarized another meeting", done: "x" });
      await rig.desk.writeApp({ ...APP, app: "a-other" }, { ask: "Summarized a meeting", done: "y" });
      const { items } = await rig.store.journalItems.forDay(DAY);
      expect(items.map((each) => [each.ask, each.n, each.done, each.source?.app])).toEqual([
        ["Summarized a meeting", 3, "third", "a-meeting-notes"],
        ["Summarized another meeting", 1, "x", "a-meeting-notes"],
        ["Summarized a meeting", 1, "y", "a-other"],
      ]);
      // The next day is its own: the same line starts again at one.
      rig.clock.at = AT + 24 * 3_600_000;
      await rig.desk.writeApp(APP, { ask: "Summarized a meeting", done: "later" });
      expect((await rig.store.journalItems.forDay("2026-10-16")).items.map((each) => each.n)).toEqual([1]);
    });
  });

  it("carries the side chat the work was in, so erasing that chat takes the line with it", async () => {
    await withDesk("japp-thread", async (rig) => {
      await rig.desk.writeApp({ ...APP, thread: "t-side" }, { ask: "Summarized a meeting", done: "in a side chat" });
      await rig.desk.writeApp(APP, { ask: "Summarized another", done: "in the main chat" });
      expect((await rig.store.journalItems.forDay(DAY)).items).toHaveLength(2);
      await rig.store.transcript.erase("t-side", rig.clock.at);
      expect((await rig.store.journalItems.forDay(DAY)).items.map((each) => each.ask)).toEqual(["Summarized another"]);
    });
  });

  it("is written into the side chat the work is in as the host hands it over, so erasing that chat takes the line, and a line from the main chat stays", async () => {
    await withDesk("japp-wire", async (rig) => {
      let thread: string | undefined = "t-side";
      const writes = appWritesOf({
        journal: () => rig.desk,
        dreaming: () => ({ proposeApp: async () => "done" }),
        work: () => ({ thread }),
      });
      const signal = new AbortController().signal;
      expect(await writes.journal({ ask: "Summarized a meeting", done: "in a side chat" }, APP, signal)).toBe("done");
      thread = undefined;
      expect(await writes.journal({ ask: "Summarized another", done: "in the main chat" }, APP, signal)).toBe("done");
      expect((await rig.store.journalItems.forDay(DAY)).items).toHaveLength(2);
      await rig.store.transcript.erase("t-side", rig.clock.at);
      expect((await rig.store.journalItems.forDay(DAY)).items.map((each) => each.ask)).toEqual(["Summarized another"]);
    });
  });

  it("makes one item with a count of two lines of the same words written at once, never two items or a lost count", async () => {
    await withDesk("japp-race", async (rig) => {
      const results = await Promise.all([
        rig.desk.writeApp(APP, { ask: "Summarized a meeting", done: "first" }),
        rig.desk.writeApp(APP, { ask: "Summarized a meeting", done: "second" }),
        rig.desk.writeApp(APP, { ask: "Summarized a meeting", done: "third" }),
      ]);
      expect(results).toEqual(["written", "written", "written"]);
      const { items } = await rig.store.journalItems.forDay(DAY);
      expect(items.map((each) => [each.ask, each.n])).toEqual([["Summarized a meeting", 3]]);
    });
  });

  it("gives each app a part of the day's third that apps share, so a busy app cannot fill the day, and a repeat of a line it has is never refused for room", async () => {
    expect(APP_DAY_ITEMS * 3).toBeLessThanOrEqual(MAX_DAY_ITEMS);
    expect(APP_DAY_ITEMS_EACH).toBeLessThan(APP_DAY_ITEMS);
    await withDesk("japp-share", async (rig) => {
      for (let at = 0; at < APP_DAY_ITEMS_EACH; at += 1) {
        expect(await rig.desk.writeApp(APP, { ask: `Line ${at}`, done: "ok" })).toBe("written");
      }
      expect(await rig.desk.writeApp(APP, { ask: "One too many", done: "ok" })).toBe("full");
      // A line the app already has is a count on it.
      expect(await rig.desk.writeApp(APP, { ask: "Line 0", done: "again" })).toBe("written");
      // The others have what is left of the share, each up to its own part, and no more.
      const second: WorkSource = { ...APP, app: "a-second" };
      const third: WorkSource = { ...APP, app: "a-third" };
      for (let at = 0; at < APP_DAY_ITEMS_EACH; at += 1) {
        expect(await rig.desk.writeApp(second, { ask: `Second ${at}`, done: "ok" })).toBe("written");
      }
      expect(await rig.desk.writeApp(second, { ask: "Second too many", done: "ok" })).toBe("full");
      for (let at = 0; at < APP_DAY_ITEMS - 2 * APP_DAY_ITEMS_EACH; at += 1) {
        expect(await rig.desk.writeApp(third, { ask: `Third ${at}`, done: "ok" })).toBe("written");
      }
      expect(await rig.desk.writeApp(third, { ask: "Third too many", done: "ok" })).toBe("full");
      const { items } = await rig.store.journalItems.forDay(DAY);
      expect(items.filter((each) => each.source?.by === "app")).toHaveLength(APP_DAY_ITEMS);
    });
  });

  it("is a new item in a side chat for the same words as a line in the main chat, so erasing the side chat takes only what was written in it, in either order", async () => {
    await withDesk("japp-repeat-thread", async (rig) => {
      await rig.desk.writeApp(APP, { ask: "Summarized a meeting", done: "main words" });
      await rig.desk.writeApp({ ...APP, thread: "t-side" }, { ask: "Summarized a meeting", done: "SECRET side words" });
      expect((await rig.store.journalItems.forDay(DAY)).items.map((each) => [each.n, each.source?.thread])).toEqual([
        [1, undefined],
        [1, "t-side"],
      ]);
      await rig.store.transcript.erase("t-side", rig.clock.at);
      const { items } = await rig.store.journalItems.forDay(DAY);
      expect(items.map((each) => [each.ask, each.done, each.n])).toEqual([["Summarized a meeting", "main words", 1]]);
      expect(JSON.stringify(items)).not.toContain("SECRET");
    });
    await withDesk("japp-repeat-thread-2", async (rig) => {
      await rig.desk.writeApp({ ...APP, thread: "t-side" }, { ask: "Summarized a meeting", done: "SECRET side words" });
      await rig.desk.writeApp(APP, { ask: "Summarized a meeting", done: "main words" });
      await rig.desk.writeApp(APP, { ask: "Summarized a meeting", done: "main again" });
      await rig.store.transcript.erase("t-side", rig.clock.at);
      const { items } = await rig.store.journalItems.forDay(DAY);
      expect(items.map((each) => [each.done, each.n])).toEqual([["main again", 2]]);
    });
  });

  it("counts only the lines Hub apps wrote against the apps' share of the day, never a Remote session's items or a task an app started", async () => {
    await withDesk("japp-share-kinds", async (rig) => {
      const remote: WorkSource = { app: "remote", by: "app", computer: "mac", session: "s1" };
      const task: WorkSource = { app: "a-meeting-notes", by: "app", action: "summarize", run: "r1" };
      for (let at = 0; at < APP_DAY_ITEMS; at += 1) {
        await rig.store.journalItems.add({
          unit: `remote:mac:s${at}`,
          day: DAY,
          at: AT,
          ask: `Remote ${at}`,
          state: "done",
          n: 1,
          source: { ...remote, session: `s${at}` },
          keep: true,
          scope: "own",
        });
      }
      for (let at = 0; at < APP_DAY_ITEMS_EACH; at += 1) {
        await rig.store.journalItems.add({
          unit: `run:r${at}`,
          day: DAY,
          at: AT,
          ask: `Task ${at}`,
          state: "done",
          n: 1,
          source: { ...task, run: `r${at}` },
          scope: "unit",
        });
      }
      for (let at = 0; at < APP_DAY_ITEMS_EACH; at += 1) {
        expect(await rig.desk.writeApp(APP, { ask: `Line ${at}`, done: "ok" })).toBe("written");
      }
      expect(await rig.desk.writeApp(APP, { ask: "One too many", done: "ok" })).toBe("full");
    });
  });
});

describe("the place of the work a Hub app's call belongs to", () => {
  const live: { runId: string; thread?: string }[] = [{ runId: "r1", thread: "t-one" }, { runId: "r2" }, { runId: "r3", thread: "t-three" }];
  const from = (current: string | undefined, thread: string | undefined) => ({
    chat: { current: () => current, thread: () => thread },
    runs: { live: () => live },
  });

  it("is the side chat of the turn running here, and none for the main chat", () => {
    expect(workThread("turn", "turn-1", from("turn-1", "t-side"))).toEqual({ thread: "t-side" });
    expect(workThread("turn", "turn-1", from("turn-1", undefined))).toEqual({ thread: undefined });
  });

  it("is nothing for a turn that is no longer the one running, never the next turn's chat", () => {
    expect(workThread("turn", "turn-1", from("turn-2", "t-next"))).toBeUndefined();
    expect(workThread("turn", "turn-1", from(undefined, undefined))).toBeUndefined();
  });

  it("is the side chat of that task, never another task's, and nothing for a task that is not live", () => {
    expect(workThread("run", "r1", from(undefined, "t-current"))).toEqual({ thread: "t-one" });
    expect(workThread("run", "r3", from(undefined, "t-current"))).toEqual({ thread: "t-three" });
    expect(workThread("run", "r2", from(undefined, "t-current"))).toEqual({ thread: undefined });
    expect(workThread("run", "r9", from(undefined, "t-current"))).toBeUndefined();
  });

  it("gives a proposed fact the side chat the work is in, and proposes nothing for work that is not running", async () => {
    const proposed: WorkSource[] = [];
    let place: { thread?: string } | undefined = { thread: "t-side" };
    const writes = appWritesOf({
      journal: () => ({ writeApp: async () => "written" }),
      dreaming: () => ({
        proposeApp: async (_fact, _from, source) => {
          proposed.push(source);
          return "done";
        },
      }),
      work: () => place,
    });
    const signal = new AbortController().signal;
    expect(await writes.propose("Likes tea", "Meeting notes", APP, signal)).toBe("done");
    place = {};
    expect(await writes.propose("Likes coffee", "Meeting notes", APP, signal)).toBe("done");
    place = undefined;
    expect(await writes.propose("Likes cake", "Meeting notes", APP, signal)).toBe("unavailable");
    expect(proposed).toEqual([{ ...APP, thread: "t-side" }, APP]);
  });

  it("refuses the write of work that is not running, and files none", async () => {
    await withDesk("japp-gone", async (rig) => {
      const writes = appWritesOf({ journal: () => rig.desk, dreaming: () => ({ proposeApp: async () => "done" }), work: () => undefined });
      expect(await writes.journal({ ask: "Summarized a meeting", done: "late" }, APP, new AbortController().signal)).toBe("unavailable");
      expect((await rig.store.journalItems.forDay(DAY)).items).toEqual([]);
    });
  });
});

describe("a line a Hub app wrote to the journal, when it cannot be written", () => {
  it("writes nothing without the keys, or when nothing is left to say", async () => {
    await withDesk("japp-refused", async (rig) => {
      rig.flags.ready = false;
      expect(await rig.desk.writeApp(APP, { ask: "Read notes", done: "ok" })).toBe("unavailable");
      rig.flags.ready = true;
      expect(await rig.desk.writeApp(APP, { ask: "   ", done: "ok" })).toBe("unavailable");
      expect((await rig.store.journalItems.forDay(DAY)).items).toEqual([]);
    });
  });
});
