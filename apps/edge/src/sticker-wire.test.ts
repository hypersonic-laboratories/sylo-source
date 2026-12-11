// The person's sticker book on the wire (client protocol, rules 238 to 249): the frame and the ops' own logic, then end to end in workerd on
// a dev user's own Durable Object. A device of minor 19 gets `stickers` in its sync and after each change; it says what it celebrated and
// claims the one sticker only it witnesses, each answered on its own connection; a device of minor 18 gets none of it; a book that can't be
// read is never sent and refuses both ops; and the zone a `hello` reports is kept with the book, or ignored.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { MAX_STICKERS_EARNED, type ServerFrame, STICKERS_MINOR, type StickersFrame } from "@sylo/protocol/client/frames";
import { CLAIMABLE_STICKERS, RETIRED_STICKERS, STICKERS } from "@sylo/protocol/client/stickers";
import { describe, expect, it, vi } from "vitest";
import { Allowance, NOTE_OPS_A_MINUTE } from "./notes.ts";
import { PlainStore } from "./plain-store.ts";
import { SealedStoreLocked } from "./sealed-store.ts";
import { emptyBook, MAX_EARNED, type StickerBook } from "./sticker-book.ts";
import { isKnownZone, StickerWire, type StickerWireHost, seenIn, stickersFrame } from "./sticker-wire.ts";
import { offeredStickers, stickerSources } from "./stickers.ts";
import { SERVER_VERSION, syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const AT = Date.UTC(2026, 10, 1, 12, 0, 0);

function bookOf(entries: Record<string, StickerBook["earned"] extends ReadonlyMap<string, infer Entry> ? Entry : never>, introduced = false): StickerBook {
  return { ...emptyBook(), earned: new Map(Object.entries(entries)), introduced };
}

function stickersIn(frames: readonly ServerFrame[]): StickersFrame[] {
  return frames.flatMap((frame) => (frame.type === "stickers" ? [frame] : []));
}

function resultOf(frames: readonly ServerFrame[], opId: string): ServerFrame | undefined {
  return frames.find((frame) => frame.type === "sticker_result" && frame.opId === opId);
}

describe("the frame and the ops' logic", () => {
  it("says every sticker in the order earned, with its look whole or not at all, what is offered, and whether the book was met", () => {
    const book = bookOf(
      {
        // A retired sticker earned before the catalog was cut is told as earned, as before.
        "beat-week": { at: AT, seen: true, species: "hedgehog" },
        "future-sticker": { at: AT + 1, seen: false, quiet: true },
        "day-sent": { at: AT + 2, seen: false, species: "fox", bot: "bolt", rest: { glitter: 1 } },
        "mem-noted": { at: AT + 3, seen: false, bot: "bolt" },
      },
      true,
    );
    expect(stickersFrame(book, ["hello-kept-words"])).toEqual({
      type: "stickers",
      earned: [
        { id: "beat-week", at: AT, seen: true, species: "hedgehog" },
        { id: "future-sticker", at: AT + 1, seen: false, quiet: true },
        { id: "day-sent", at: AT + 2, seen: false, species: "fox", bot: "bolt" },
        { id: "mem-noted", at: AT + 3, seen: false },
      ],
      offered: ["hello-kept-words"],
      introduced: true,
    });
  });

  it("holds as many stickers as a book does", () => {
    expect(MAX_STICKERS_EARNED).toBe(MAX_EARNED);
  });

  it("marks only stickers earned, sets introduced once, and changes nothing done again", () => {
    const book = bookOf({ "hello-kept-words": { at: AT, seen: false }, "tog-pinned": { at: AT, seen: false }, "day-sent": { at: AT, seen: true } });
    const seen = seenIn(book, ["hello-kept-words", "tog-pinned", "day-sent", "never-earned"], false);
    expect(seen?.earned.get("hello-kept-words")?.seen).toBe(true);
    // A retired sticker earned before is celebrated by a device like any other.
    expect(seen?.earned.get("tog-pinned")?.seen).toBe(true);
    expect(seen?.earned.has("never-earned")).toBe(false);
    expect(seen?.introduced).toBe(false);
    expect(seenIn(seen ?? book, ["hello-kept-words"], false)).toBeUndefined();
    expect(seenIn(seen ?? book, ["never-earned"], true)?.introduced).toBe(true);
    expect(seenIn({ ...book, introduced: true }, ["day-sent"], true)).toBeUndefined();
  });

  it("keeps a zone only by an IANA name Intl knows", () => {
    for (const zone of ["Europe/London", "America/Argentina/Buenos_Aires", "UTC", "Etc/GMT+5"]) {
      expect(isKnownZone(zone)).toBe(true);
    }
    for (const zone of ["", "Mars/Olympus", "Europe/London ", "not a zone!", "Z".repeat(65)]) {
      expect(isKnownZone(zone)).toBe(false);
    }
  });

  it("tells every connection a change once, and nothing of a change they wouldn't read", () => {
    const told: ServerFrame[] = [];
    const host: StickerWireHost = {
      stickers: {
        get: () => Promise.reject(new Error("unused")),
        update: () => Promise.reject(new Error("unused")),
        counts: () => Promise.reject(new Error("unused")),
      },
      offered: ["hello-kept-words"],
      now: () => AT,
      ready: () => true,
      look: () => undefined,
      ops: new Allowance(NOTE_OPS_A_MINUTE),
      serialize: (task) => task(),
      broadcast: (frame) => told.push(frame),
      sendTo: () => undefined,
      rekey: () => undefined,
      changed: () => undefined,
      failed: (error) => {
        throw error;
      },
      log: () => undefined,
    };
    const wire = new StickerWire(host);
    const book = bookOf({ "hello-kept-words": { at: AT, seen: false } });
    wire.told(book);
    wire.told({ ...book, days: [20_000], zone: "Europe/London" });
    wire.told({ ...book, introduced: true });
    expect(told.map((frame) => frame.type === "stickers" && frame.introduced)).toEqual([false, true]);
  });
});

describe("the ops, said nowhere", () => {
  it("puts no sticker id or zone in a log line, an answer or a failure, whatever an op comes to", async () => {
    const lines: string[] = [];
    const answers: ServerFrame[] = [];
    const failures: unknown[] = [];
    let book = emptyBook();
    let store: "kept" | "unreadable" | "locked" | "broken" = "kept";
    let ready = true;
    let now = AT;
    const ids = STICKERS.map((sticker) => sticker.id);
    const retired = RETIRED_STICKERS.map((sticker) => sticker.id);
    const host: StickerWireHost = {
      stickers: {
        get: () => Promise.resolve({ state: "set", book }),
        update: (apply) => {
          switch (store) {
            case "unreadable":
              return Promise.resolve({ outcome: "unavailable", version: 1 });
            case "locked":
              return Promise.reject(new SealedStoreLocked());
            case "broken":
              return Promise.reject(new TypeError("expected a blob column"));
            case "kept": {
              const after = apply(book);
              book = after ?? book;
              return Promise.resolve({ outcome: "done", book, changed: after !== undefined });
            }
          }
        },
        counts: () => Promise.reject(new Error("unused")),
      },
      offered: ids,
      now: () => now,
      ready: () => ready,
      look: () => ({ species: "hedgehog" }),
      ops: new Allowance(NOTE_OPS_A_MINUTE),
      serialize: (task) => task(),
      broadcast: () => undefined,
      sendTo: (_socket, frame) => answers.push(frame),
      rekey: () => undefined,
      changed: () => undefined,
      failed: (error) => failures.push(error),
      log: (event, fields) => lines.push(JSON.stringify({ event, ...fields })),
    };
    const wire = new StickerWire(host);
    const socket = {} as WebSocket;
    const claimable = CLAIMABLE_STICKERS[0] ?? "";
    // Done, done again, off the list, and seen, ids not earned among them.
    await wire.claim(socket, { type: "sticker_claim", opId: "op-1", id: claimable });
    await wire.claim(socket, { type: "sticker_claim", opId: "op-2", id: claimable });
    await wire.claim(socket, { type: "sticker_claim", opId: "op-3", id: "day-sent" });
    await wire.claim(socket, { type: "sticker_claim", opId: "op-3b", id: "beat-three" });
    await wire.seen(socket, { type: "stickers_seen", opId: "op-4", ids: ids.slice(0, 50), introduced: true });
    // A book that can't be read, keys that went as it was read, and a store that fails.
    for (const state of ["unreadable", "locked", "broken"] as const) {
      store = state;
      await wire.claim(socket, { type: "sticker_claim", opId: `op-${state}-claim`, id: claimable });
      await wire.seen(socket, { type: "stickers_seen", opId: `op-${state}-seen`, ids: [claimable] });
    }
    // No keys at all, and the minute's ops spent.
    store = "kept";
    ready = false;
    await wire.seen(socket, { type: "stickers_seen", opId: "op-no-keys", ids: [claimable] });
    ready = true;
    now += 1;
    for (let index = 0; index <= NOTE_OPS_A_MINUTE; index += 1) {
      await wire.seen(socket, { type: "stickers_seen", opId: `op-busy-${index}`, ids: [claimable] });
    }
    wire.reported("Europe/London");
    await Promise.resolve();
    expect(book.zone).toBe("Europe/London");
    const codes = new Set(answers.flatMap((frame) => (frame.type === "sticker_result" && frame.code !== undefined ? [frame.code] : [])));
    expect([...codes].sort()).toEqual(["busy", "no_keys", "not_claimable", "refused", "unavailable"]);
    expect(failures).toHaveLength(2);
    const said = [
      ...lines,
      ...answers.map((frame) => JSON.stringify(frame)),
      ...failures.flatMap((error) => [String(error), (error as Error).stack ?? "", JSON.stringify(error)]),
    ];
    expect(lines.filter((line) => line.includes('"event":"stickers.op"')).length).toBeGreaterThan(NOTE_OPS_A_MINUTE);
    for (const line of said) {
      expect(line).not.toContain("Europe/London");
      for (const id of [...ids, ...retired]) {
        expect(line).not.toContain(id);
      }
    }
  });
});

describe("on the wire", () => {
  /** A device of `minor`, connected and synced, with what its sync held. */
  async function joined(userId: string, minor = STICKERS_MINOR, zone?: string): Promise<{ readonly device: Device; readonly sync: ServerFrame[] }> {
    const device = await connect(userId);
    device.send({ type: "hello", minor, afterSeq: 0, client: "test/1.0", ...(zone === undefined ? {} : { zone }) });
    return { device, sync: await device.drain() };
  }

  async function bookIn(userId: string): Promise<StickerBook | undefined> {
    return runInDurableObject(syloStub(env, userId), async (_instance, state) => {
      const read = await new PlainStore(state.storage, "local").stickers.get();
      return read.state === "set" ? read.book : undefined;
    });
  }

  it("syncs the book to a device of minor 19, an empty one before anything is earned, and none to a device of 18", async () => {
    const userId = `stickers-sync-${crypto.randomUUID()}`;
    const { sync } = await joined(userId);
    const [book] = stickersIn(sync);
    expect(book).toMatchObject({ type: "stickers", earned: [], introduced: false });
    expect(book?.offered).toContain("hello-kept-words");
    expect(book?.offered).toContain("hello-connected");
    // Dormant: no purchase command, no calendar command yet.
    expect(book?.offered).not.toContain("day-bagged");
    expect(book?.offered).not.toContain("day-penciled");
    // Never a retired sticker, though a book may hold one.
    expect(book?.offered?.filter((id) => RETIRED_STICKERS.some((sticker) => sticker.id === id))).toEqual([]);
    expect(book?.offered).toEqual(offeredStickers(stickerSources("local")));
    // After the autonomy level, as rule 39 orders the sync.
    const types = sync.map((frame) => frame.type);
    expect(types.indexOf("stickers")).toBeGreaterThan(types.indexOf("autonomy"));
    const older = await joined(userId, STICKERS_MINOR - 1);
    expect(stickersIn(older.sync)).toEqual([]);
  });

  it("awards a claim of the recovery words once, tells every device of minor 19 before answering, and refuses a claim off the list", async () => {
    const userId = `stickers-claim-${crypto.randomUUID()}`;
    const { device } = await joined(userId);
    const other = await joined(userId);
    const older = await joined(userId, STICKERS_MINOR - 1);
    device.send({ type: "sticker_claim", opId: "op-1", id: "hello-kept-words" });
    const claimed = await device.drain();
    expect(claimed.map((frame) => frame.type)).toEqual(["stickers", "sticker_result"]);
    expect(stickersIn(claimed)[0]?.earned).toEqual([{ id: "hello-kept-words", at: expect.any(Number), seen: false }]);
    expect(resultOf(claimed, "op-1")).toEqual({ type: "sticker_result", opId: "op-1", outcome: "done" });
    expect(stickersIn(await other.device.drain())).toHaveLength(1);
    expect(await older.device.drain()).toEqual([]);
    // Again: never twice, nothing told, and answered as the first.
    device.send({ type: "sticker_claim", opId: "op-2", id: "hello-kept-words" });
    expect(await device.drain()).toEqual([{ type: "sticker_result", opId: "op-2", outcome: "done" }]);
    device.send({ type: "sticker_claim", opId: "op-3", id: "day-sent" });
    expect(await device.drain()).toEqual([{ type: "sticker_result", opId: "op-3", outcome: "refused", code: "not_claimable" }]);
    // A retired sticker is no more claimable than one your Sylo awards itself, though a device that still offers it may ask.
    for (const [index, id] of ["beat-three", "hello-named", "sec-full-set", "tog-pinned"].entries()) {
      device.send({ type: "sticker_claim", opId: `retired-${index}`, id });
      expect(await device.drain()).toEqual([{ type: "sticker_result", opId: `retired-${index}`, outcome: "refused", code: "not_claimable" }]);
    }
    expect([...((await bookIn(userId))?.earned.keys() ?? [])]).toEqual(["hello-kept-words"]);
  });

  it("tells a book that holds retired stickers as it did, lets a device mark them seen, and leaves them as earned beside a later award", async () => {
    const userId = `stickers-retired-${crypto.randomUUID()}`;
    await joined(userId);
    await runInDurableObject(syloStub(env, userId), async (_instance, state) => {
      await new PlainStore(state.storage, "local").stickers.update((book) => ({
        ...book,
        introduced: true,
        earned: new Map([
          ["beat-week", { at: AT, seen: true, species: "fox" }],
          ["sec-night-owl", { at: AT + 1, seen: false, quiet: true }],
          ["tog-pinned", { at: AT + 2, seen: false }],
        ]),
      }));
    });
    const { device, sync } = await joined(userId);
    const retired = [
      { id: "beat-week", at: AT, seen: true, species: "fox" },
      { id: "sec-night-owl", at: AT + 1, seen: false, quiet: true },
      { id: "tog-pinned", at: AT + 2, seen: false },
    ];
    expect(stickersIn(sync)[0]).toMatchObject({ earned: retired, introduced: true });
    device.send({ type: "stickers_seen", opId: "op-1", ids: ["tog-pinned"] });
    const seen = await device.drain();
    expect(stickersIn(seen)[0]?.earned).toEqual([retired[0], retired[1], { ...retired[2], seen: true }]);
    device.send({ type: "sticker_claim", opId: "op-2", id: "hello-kept-words" });
    const claimed = await device.drain();
    expect(stickersIn(claimed)[0]?.earned).toEqual([
      retired[0],
      retired[1],
      { ...retired[2], seen: true },
      { id: "hello-kept-words", at: expect.any(Number), seen: false },
    ]);
    expect(resultOf(claimed, "op-2")).toEqual({ type: "sticker_result", opId: "op-2", outcome: "done" });
  });

  it("marks stickers seen and the book introduced, once however often it is said, ignoring ids not earned", async () => {
    const userId = `stickers-seen-${crypto.randomUUID()}`;
    const { device } = await joined(userId);
    device.send({ type: "sticker_claim", opId: "op-1", id: "hello-kept-words" });
    await device.drain();
    device.send({ type: "stickers_seen", opId: "op-2", ids: ["hello-kept-words", "never-earned"], introduced: true });
    const seen = await device.drain();
    expect(stickersIn(seen)[0]).toMatchObject({ earned: [{ id: "hello-kept-words", seen: true }], introduced: true });
    expect(resultOf(seen, "op-2")).toEqual({ type: "sticker_result", opId: "op-2", outcome: "done" });
    device.send({ type: "stickers_seen", opId: "op-2", ids: ["hello-kept-words"], introduced: true });
    expect(await device.drain()).toEqual([{ type: "sticker_result", opId: "op-2", outcome: "done" }]);
    const book = await bookIn(userId);
    expect(book?.introduced).toBe(true);
    expect(book?.earned.get("hello-kept-words")?.seen).toBe(true);
    expect(book?.earned.has("never-earned")).toBe(false);
  });

  it("refuses both ops from a device of minor 18 as unknown frames", async () => {
    const { device } = await joined(`stickers-older-${crypto.randomUUID()}`, STICKERS_MINOR - 1);
    device.send({ type: "stickers_seen", opId: "op-1", ids: ["hello-kept-words"] }, { type: "sticker_claim", opId: "op-2", id: "hello-kept-words" });
    expect(await device.drain()).toEqual([
      { type: "error", code: "unknown_frame", version: SERVER_VERSION },
      { type: "error", code: "unknown_frame", version: SERVER_VERSION },
    ]);
  });

  it("counts both ops against the minute's ops", async () => {
    const { device } = await joined(`stickers-busy-${crypto.randomUUID()}`);
    for (let index = 0; index < NOTE_OPS_A_MINUTE; index += 1) {
      device.send({ type: "stickers_seen", opId: `op-${index}`, ids: ["hello-kept-words"] });
    }
    device.send({ type: "sticker_claim", opId: "op-last", id: "hello-kept-words" });
    const answers = await device.drain();
    expect(answers.filter((frame) => frame.type === "sticker_result" && frame.outcome === "done")).toHaveLength(NOTE_OPS_A_MINUTE);
    expect(resultOf(answers, "op-last")).toEqual({ type: "sticker_result", opId: "op-last", outcome: "refused", code: "busy" });
  });

  it("keeps the zone the first hello reports and the one the person acts from, and ignores one Intl doesn't know or one on a connection of minor 18", async () => {
    const userId = `stickers-zone-${crypto.randomUUID()}`;
    await joined(userId, STICKERS_MINOR, "America/Toronto");
    await vi.waitFor(async () => expect((await bookIn(userId))?.zone).toBe("America/Toronto"));
    await joined(userId, STICKERS_MINOR, "Mars/Olympus Mons");
    await joined(userId, STICKERS_MINOR - 1, "Asia/Tokyo");
    const { device } = await joined(userId, STICKERS_MINOR);
    await device.drain();
    expect((await bookIn(userId))?.zone).toBe("America/Toronto");
    // The zone is no change a device reads: nothing is told of it.
    const watcher = await joined(userId);
    // another device's hello is not the person having moved: the book keeps the zone it has
    const { device: paris } = await joined(userId, STICKERS_MINOR, "Europe/Paris");
    await paris.drain();
    expect((await bookIn(userId))?.zone).toBe("America/Toronto");
    // what the person does from that device is: the zone moves with them
    paris.send({ type: "confirm_answer", cardId: "nothing-open", yes: true });
    await vi.waitFor(async () => expect((await bookIn(userId))?.zone).toBe("Europe/Paris"));
    expect(stickersIn(await watcher.device.drain())).toEqual([]);
  });

  it("sends no book it can't read, and refuses both ops as unavailable, writing nothing over it", async () => {
    const userId = `stickers-unread-${crypto.randomUUID()}`;
    await joined(userId);
    const logged: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(" ")));
    await runInDurableObject(syloStub(env, userId), (_instance, state) => {
      state.storage.sql.exec("INSERT OR REPLACE INTO stickers (id, version, payload) VALUES (1, 3, ?)", JSON.stringify({ v: 9, rev: 3 }));
    });
    const { device, sync } = await joined(userId);
    expect(stickersIn(sync)).toEqual([]);
    device.send({ type: "sticker_claim", opId: "op-1", id: "hello-kept-words" }, { type: "stickers_seen", opId: "op-2", ids: ["hello-kept-words"] });
    expect(await device.drain()).toEqual([
      { type: "sticker_result", opId: "op-1", outcome: "refused", code: "unavailable" },
      { type: "sticker_result", opId: "op-2", outcome: "refused", code: "unavailable" },
    ]);
    await runInDurableObject(syloStub(env, userId), (_instance, state) => {
      const row = state.storage.sql.exec("SELECT version, payload FROM stickers WHERE id = 1").one();
      expect(row).toEqual({ version: 3, payload: JSON.stringify({ v: 9, rev: 3 }) });
    });
    log.mockRestore();
    // No id in any line logged.
    expect(logged.some((line) => line.includes("hello-kept-words"))).toBe(false);
    expect(logged.filter((line) => line.includes('"event":"stickers.op"'))).toHaveLength(2);
  });
});
