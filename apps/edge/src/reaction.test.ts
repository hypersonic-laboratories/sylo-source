// Reactions end to end, in a dev user's Sylo. The person's: every connection hears of each one, a later sync holds them after the replay, and
// they go with their thread's erasure; a reaction takes no seq and gets no ack. Your Sylo's own: set from inside the object only, sent to
// connections of minor 5 or more and to no older one, which get exactly the texts they got before.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PlainStore } from "./plain-store.ts";
import { type OwnReaction, SERVER_VERSION, syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Without a model, the person's messages wait in the queue: nothing but what the tests send reaches the connections.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

/** A connection with `count` of the person's messages committed, the last `inSide` of them in the side thread `side-1`. */
async function withMessages(userId: string, count: number, inSide = 0): Promise<Device> {
  const device = await connect(userId);
  await device.open();
  for (let n = 1; n <= count; n++) {
    device.send({ type: "send", clientMessageId: `msg-${n}`, text: `Message ${n}`, ...(n > count - inSide ? { thread: "side-1" } : {}) });
  }
  await device.until((frame) => frame.type === "message" && frame.seq === count);
  await device.drain();
  return device;
}

function reactions(frames: readonly ServerFrame[]): ServerFrame[] {
  return frames.filter((frame) => frame.type === "reaction");
}

describe("the person's reactions", () => {
  it("are told to every connection, the sender's too, and held in a later sync after the replay", async () => {
    const device = await withMessages("react-everywhere", 2);
    const other = await connect("react-everywhere");
    await other.open(2);

    device.send({ type: "reaction", seq: 1, emoji: "👍" });
    const told = { type: "reaction", seq: 1, at: expect.any(Number), emoji: "👍" };
    expect(await device.drain()).toEqual([told]);
    expect(await other.drain()).toEqual([told]);

    const later = await connect("react-everywhere");
    const synced = await later.open();
    expect(synced.map((frame) => frame.type)).toEqual(["welcome", "message", "message", "reaction", "presence"]);
    expect(synced[0]).toMatchObject({ latestSeq: 2 });
    expect(synced[3]).toEqual(told);
    const caughtUp = await connect("react-everywhere");
    expect(reactions(await caughtUp.open(2))).toEqual([told]);
  });

  it("are taken back for every connection and every later sync, and told again when repeated", async () => {
    const device = await withMessages("react-taken-back", 1);
    device.send({ type: "reaction", seq: 1, emoji: "😂" }, { type: "reaction", seq: 1, emoji: "😂" });
    expect(await device.drain()).toEqual([
      { type: "reaction", seq: 1, at: expect.any(Number), emoji: "😂" },
      { type: "reaction", seq: 1, at: expect.any(Number), emoji: "😂" },
    ]);
    device.send({ type: "reaction", seq: 1 });
    expect(await device.drain()).toEqual([{ type: "reaction", seq: 1, at: expect.any(Number) }]);
    const later = await connect("react-taken-back");
    expect(reactions(await later.open(1))).toEqual([{ type: "reaction", seq: 1, at: expect.any(Number) }]);
  });

  it("drops a reaction on a seq that holds no message, answering nothing, and takes no seq", async () => {
    const device = await withMessages("react-nowhere", 1);
    device.send({ type: "reaction", seq: 99, emoji: "👍" }, { type: "send", clientMessageId: "after", text: "Still here" });
    expect(await device.drain()).toEqual([
      { type: "ack", clientMessageId: "after", seq: 2, at: expect.any(Number) },
      expect.objectContaining({ type: "message", seq: 2, text: "Still here" }),
    ]);
  });

  it("go with their thread's erasure, and one sent on an erased message is dropped", async () => {
    const device = await withMessages("react-erased", 3, 2);
    device.send({ type: "reaction", seq: 1, emoji: "👍" }, { type: "reaction", seq: 3, emoji: "❤️" });
    expect(reactions(await device.drain())).toHaveLength(2);
    device.send({ type: "erase_thread", thread: "side-1" });
    await device.until((frame) => frame.type === "thread_erased");
    await device.drain();
    device.send({ type: "reaction", seq: 3, emoji: "🎉" });
    expect(await device.drain()).toEqual([]);

    const later = await connect("react-erased");
    const synced = await later.open();
    expect(synced.map((frame) => frame.type)).toEqual(["welcome", "message", "thread_erased", "reaction", "presence"]);
    expect(reactions(synced)).toEqual([{ type: "reaction", seq: 1, at: expect.any(Number), emoji: "👍" }]);
  });
});

/** Your Sylo reacts to message `seq`, or without `emoji` takes its reaction back, as a turn would: from inside its object. */
function reactAsSylo(userId: string, seq: number, emoji?: string): Promise<OwnReaction> {
  return runInDurableObject(syloStub(env, userId), (instance) => instance.reactAsSylo(seq, emoji));
}

/** Commits a message of your Sylo's, as a turn's reply would be, and returns its seq. */
function reply(userId: string, text: string, thread?: string): Promise<number> {
  return runInDurableObject(syloStub(env, userId), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local");
    const stored = await store.transcript.commit(
      { from: "sylo", text, messageId: crypto.randomUUID(), ...(thread === undefined ? {} : { thread }) },
      Date.now(),
    );
    return stored.message.seq;
  });
}

async function opened(userId: string, afterSeq: number, minor: number): Promise<Device> {
  const device = await connect(userId);
  await device.open(afterSeq, minor);
  return device;
}

describe("your Sylo's own reactions", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("go to every connection of minor 5, and a later sync holds them after the person's on the same message", async () => {
    const device = await withMessages("own-everywhere", 2);
    const now = await opened("own-everywhere", 2, 5);
    device.send({ type: "reaction", seq: 2, emoji: "👍" });
    const persons = { type: "reaction", seq: 2, at: expect.any(Number), emoji: "👍" };
    expect(await device.drain()).toEqual([persons]);
    expect(await now.drain()).toEqual([persons]);

    expect(await reactAsSylo("own-everywhere", 2, "❤️")).toBe("kept");
    expect(await reactAsSylo("own-everywhere", 1, "🎉")).toBe("kept");
    const onTwo = { type: "reaction", seq: 2, at: expect.any(Number), emoji: "❤️", from: "sylo" };
    const onOne = { type: "reaction", seq: 1, at: expect.any(Number), emoji: "🎉", from: "sylo" };
    expect(await now.drain()).toEqual([onTwo, onOne]);

    const later = await connect("own-everywhere");
    const synced = await later.open(0, 5);
    expect(synced.map((frame) => frame.type)).toEqual(["welcome", "message", "message", "reaction", "reaction", "reaction", "presence", "hosts"]);
    expect(reactions(synced)).toEqual([onOne, persons, onTwo]);
    // The person's carries no word of whose it is, on this minor as on any.
    expect(reactions(synced)[1]).not.toHaveProperty("from");
    expect(
      await opened("own-everywhere", 2, 5).then((caughtUp) => caughtUp.arrivals.map(({ frame }) => frame).filter((frame) => frame.type === "reaction")),
    ).toEqual([onOne, persons, onTwo]);
  });

  it("are replaced by a new one and taken back, each told again, and never replace the person's", async () => {
    const device = await withMessages("own-replaced", 1);
    const now = await opened("own-replaced", 1, 5);
    device.send({ type: "reaction", seq: 1, emoji: "👍" });
    await device.drain();
    await now.drain();
    for (const emoji of ["❤️", "❤️", "🎉", undefined]) {
      expect(await reactAsSylo("own-replaced", 1, emoji)).toBe("kept");
    }
    const own = (emoji?: string) => ({ type: "reaction", seq: 1, at: expect.any(Number), ...(emoji === undefined ? {} : { emoji }), from: "sylo" });
    expect(await now.drain()).toEqual([own("❤️"), own("❤️"), own("🎉"), own()]);
    const later = await connect("own-replaced");
    expect(reactions(await later.open(1, 5))).toEqual([{ type: "reaction", seq: 1, at: expect.any(Number), emoji: "👍" }, own()]);
    // And the person's own, taken back, leaves your Sylo's as it was.
    expect(await reactAsSylo("own-replaced", 1, "🙏")).toBe("kept");
    device.send({ type: "reaction", seq: 1 });
    await device.drain();
    const last = await connect("own-replaced");
    expect(reactions(await last.open(1, 5))).toEqual([{ type: "reaction", seq: 1, at: expect.any(Number) }, own("🙏")]);
  });

  it("reach no connection of minor 0 to 4, which get text for text what they get without them, live and in a later sync", async () => {
    const minors = [0, 1, 2, 3, 4, 5];
    // Times are the only thing two runs of one conversation differ in.
    const timeless = (text: string): string => text.replace(/"(at|since)":\d+/g, '"$1":0');
    const heard = async (userId: string, withOwn: boolean): Promise<Map<number, string[]>> => {
      const device = await withMessages(userId, 4, 1);
      const live = new Map<number, Device>();
      for (const minor of minors) {
        live.set(minor, await opened(userId, 4, minor));
      }
      device.send({ type: "reaction", seq: 1, emoji: "👍" });
      await device.drain();
      if (withOwn) {
        expect(await reactAsSylo(userId, 2, "❤️")).toBe("kept");
        expect(await reactAsSylo(userId, 1, "👍")).toBe("kept");
        expect(await reactAsSylo(userId, 2)).toBe("kept");
        // On a message the person never reacts to, and on one in a side thread erased below.
        expect(await reactAsSylo(userId, 3, "🎉")).toBe("kept");
        expect(await reactAsSylo(userId, 4, "❤️")).toBe("kept");
      }
      device.send({ type: "reaction", seq: 2, emoji: "🎉" }, { type: "reaction", seq: 4, emoji: "👍" });
      await device.drain();
      device.send({ type: "erase_thread", thread: "side-1" });
      await device.until((frame) => frame.type === "thread_erased");
      await device.drain();
      const texts = new Map<number, string[]>();
      for (const [minor, connection] of live) {
        await connection.drain();
        const later = await opened(userId, 0, minor);
        texts.set(minor, [...connection.texts, ...later.texts].map(timeless));
      }
      return texts;
    };
    const withThem = await heard("own-with", true);
    const without = await heard("own-without", false);
    for (const minor of [0, 1, 2, 3, 4]) {
      expect(withThem.get(minor)).toEqual(without.get(minor));
      expect(withThem.get(minor)?.join("\n")).not.toContain("sylo");
    }
    // The very texts an older connection gets for the person's reactions, as they were before your Sylo had any: live, then in the sync.
    expect(withThem.get(4)?.filter((text) => text.includes('"reaction"'))).toEqual([
      '{"v":1,"type":"reaction","seq":1,"at":0,"emoji":"👍"}',
      '{"v":1,"type":"reaction","seq":2,"at":0,"emoji":"🎉"}',
      '{"v":1,"type":"reaction","seq":4,"at":0,"emoji":"👍"}',
      '{"v":1,"type":"reaction","seq":1,"at":0,"emoji":"👍"}',
      '{"v":1,"type":"reaction","seq":2,"at":0,"emoji":"🎉"}',
    ]);
    expect(withThem.get(4)?.filter((text) => text.includes('"thread_erased"'))).toHaveLength(2);
    // A connection of minor 5 hears them all, so the conversations above did hold your Sylo's.
    const own = (withThem.get(5) ?? []).filter((text) => text.includes('"from":"sylo"'));
    expect(own).toEqual([
      '{"v":1,"type":"reaction","seq":2,"at":0,"emoji":"❤️","from":"sylo"}',
      '{"v":1,"type":"reaction","seq":1,"at":0,"emoji":"👍","from":"sylo"}',
      '{"v":1,"type":"reaction","seq":2,"at":0,"from":"sylo"}',
      '{"v":1,"type":"reaction","seq":3,"at":0,"emoji":"🎉","from":"sylo"}',
      '{"v":1,"type":"reaction","seq":4,"at":0,"emoji":"❤️","from":"sylo"}',
      '{"v":1,"type":"reaction","seq":1,"at":0,"emoji":"👍","from":"sylo"}',
      '{"v":1,"type":"reaction","seq":2,"at":0,"from":"sylo"}',
      '{"v":1,"type":"reaction","seq":3,"at":0,"emoji":"🎉","from":"sylo"}',
    ]);
    expect((withThem.get(5) ?? []).filter((text) => !text.includes('"from":"sylo"'))).toEqual(without.get(5));
  });

  it("can't be set, changed or taken back by a client: a reaction that says whose it is is refused, on any minor", async () => {
    const device = await withMessages("own-not-yours", 1);
    expect(await reactAsSylo("own-not-yours", 1, "❤️")).toBe("kept");
    for (const minor of [0, 4, 5]) {
      const connection = await opened("own-not-yours", 1, minor);
      const refused = { type: "error", code: "invalid_frame", version: SERVER_VERSION };
      connection.sendText('{"v":1,"type":"reaction","seq":1,"emoji":"👍","from":"sylo"}');
      connection.sendText('{"v":1,"type":"reaction","seq":1,"from":"sylo"}');
      connection.sendText('{"v":1,"type":"reaction","seq":1,"emoji":"👍","from":"person"}');
      expect(await connection.drain()).toEqual([refused, refused, refused]);
    }
    // Refused, nothing was kept or sent; the person's own reaction, set and taken back, never touches your Sylo's.
    expect(await device.drain()).toEqual([]);
    device.send({ type: "reaction", seq: 1, emoji: "❤️" }, { type: "reaction", seq: 1 });
    await device.drain();
    const later = await connect("own-not-yours");
    expect(reactions(await later.open(1, 5))).toEqual([
      { type: "reaction", seq: 1, at: expect.any(Number) },
      { type: "reaction", seq: 1, at: expect.any(Number), emoji: "❤️", from: "sylo" },
    ]);
  });

  it("are set through a field of the object, never a method of its class: a call through a stub is refused, and keeps and sends nothing", async () => {
    await withMessages("own-inside", 1);
    const now = await opened("own-inside", 1, 5);
    const stub = syloStub(env, "own-inside");
    const shape = await runInDurableObject(stub, (instance) => ({
      own: Object.hasOwn(instance, "reactAsSylo"),
      inherited: "reactAsSylo" in Object.getPrototypeOf(instance),
    }));
    expect(shape).toEqual({ own: true, inherited: false });
    // As the Worker, or anything else that holds a stub, would have to call it: by name, over RPC, which gives only what the class declares.
    const overRpc = async (...args: unknown[]): Promise<unknown> => {
      const call: unknown = Reflect.get(stub, "reactAsSylo");
      return typeof call === "function" ? Reflect.apply(call, stub, args) : call;
    };
    await expect(overRpc(1, "❤️")).rejects.toThrow(TypeError);
    // A method of the class does answer over the same stub, so the refusals above are this one's alone.
    expect(await stub.clearForDev("someone-else")).toBe("refused");
    expect(await runInDurableObject(stub, (_instance, state) => state.storage.sql.exec("SELECT count(*) AS kept FROM sylo_reactions").one().kept)).toBe(0);
    expect(await now.drain()).toEqual([]);
    // From inside, the same call is kept and sent.
    expect(await reactAsSylo("own-inside", 1, "❤️")).toBe("kept");
    expect(await now.drain()).toEqual([{ type: "reaction", seq: 1, at: expect.any(Number), emoji: "❤️", from: "sylo" }]);
  });

  it("are kept on the person's messages only: not on your Sylo's own, a seq that holds none, or with what no reaction frame carries", async () => {
    const device = await withMessages("own-nowhere", 2);
    const now = await opened("own-nowhere", 2, 5);
    const own = await reply("own-nowhere", "Here you go.");
    expect(own).toBe(3);
    for (const seq of [3, 4, 99]) {
      expect(await reactAsSylo("own-nowhere", seq, "👍")).toBe("no_message");
      expect(await reactAsSylo("own-nowhere", seq)).toBe("no_message");
    }
    for (const emoji of ["", "two words", "👍\u0007", "\ud83d", "🎉".repeat(17)]) {
      expect(await reactAsSylo("own-nowhere", 1, emoji)).toBe("invalid");
    }
    for (const seq of [0, -1, 1.5]) {
      expect(await reactAsSylo("own-nowhere", seq, "👍")).toBe("invalid");
    }
    expect(await now.drain()).toEqual([]);
    expect(await device.drain()).toEqual([]);
    // The person still reacts to your Sylo's message, which takes no seq either way.
    device.send({ type: "reaction", seq: 3, emoji: "👍" }, { type: "send", clientMessageId: "after", text: "Still here" });
    await device.drain();
    expect(await now.drain()).toEqual([
      { type: "reaction", seq: 3, at: expect.any(Number), emoji: "👍" },
      expect.objectContaining({ type: "message", seq: 4, text: "Still here" }),
    ]);
  });

  it("go with their thread's erasure, the person's beside them, and none is kept on an erased message", async () => {
    const device = await withMessages("own-erased", 3, 2);
    device.send({ type: "reaction", seq: 3, emoji: "👍" });
    await device.drain();
    for (const seq of [1, 2, 3]) {
      expect(await reactAsSylo("own-erased", seq, "❤️")).toBe("kept");
    }
    device.send({ type: "erase_thread", thread: "side-1" });
    await device.until((frame) => frame.type === "thread_erased");
    await device.drain();
    expect(await reactAsSylo("own-erased", 3, "🎉")).toBe("no_message");
    expect(await reactAsSylo("own-erased", 3)).toBe("no_message");
    const later = await connect("own-erased");
    const synced = await later.open(0, 5);
    expect(synced.map((frame) => frame.type)).toEqual(["welcome", "message", "thread_erased", "reaction", "presence", "hosts"]);
    expect(reactions(synced)).toEqual([{ type: "reaction", seq: 1, at: expect.any(Number), emoji: "❤️", from: "sylo" }]);
    const kept = await runInDurableObject(syloStub(env, "own-erased"), (_instance, state) =>
      ["reactions", "sylo_reactions"].map((table) =>
        state.storage.sql
          .exec(`SELECT seq FROM ${table} ORDER BY seq`)
          .toArray()
          .map((row) => row.seq),
      ),
    );
    expect(kept).toEqual([[], [1]]);
  });

  it("put nothing of an emoji in any log line, the person's or your Sylo's, kept or dropped", async () => {
    const [persons, own] = ["cq-58e1", "cz-0b7d"];
    const logged: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...lines: unknown[]) => void logged.push(lines.map(String).join(" ")));
    const device = await withMessages("own-unlogged", 1);
    const now = await opened("own-unlogged", 1, 5);
    device.send({ type: "reaction", seq: 1, emoji: persons }, { type: "reaction", seq: 9, emoji: persons });
    await device.drain();
    expect(await reactAsSylo("own-unlogged", 1, own)).toBe("kept");
    expect(await reactAsSylo("own-unlogged", 9, own)).toBe("no_message");
    expect(await reactAsSylo("own-unlogged", 1, `${own} ${own}`)).toBe("invalid");
    device.sendText(`{"v":1,"type":"reaction","seq":1,"emoji":"${own}","from":"sylo"}`);
    await device.drain();
    // Both did travel, so the lines below could have held them.
    expect(reactions(await now.drain())).toEqual([
      { type: "reaction", seq: 1, at: expect.any(Number), emoji: persons },
      { type: "reaction", seq: 1, at: expect.any(Number), emoji: own, from: "sylo" },
    ]);
    const everything = logged.join("\n");
    expect(everything).not.toContain(persons);
    expect(everything).not.toContain(own);
    expect(logged.filter((line) => line.includes("reaction"))).toEqual([
      '{"event":"reaction.dropped","from":"person"}',
      '{"event":"reaction.dropped","from":"sylo"}',
    ]);
  });
});
