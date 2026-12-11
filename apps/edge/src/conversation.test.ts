import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { type ClientFrame, DIAGNOSTICS_MINOR, type MessageFrame, type ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { PlainStore } from "./plain-store.ts";
import { answeringCloseCode } from "./sockets.ts";
import { SERVER_MINOR, SERVER_VERSION, syloStub } from "./sylo.ts";
import { connect } from "./test-device.ts";

function sends(count: number, from = 1): ClientFrame[] {
  return Array.from({ length: count }, (_, index) => ({ type: "send", clientMessageId: `msg-${from + index}`, text: `Message ${from + index}` }));
}

function seqs(frames: readonly ServerFrame[], type: "ack" | "message"): number[] {
  return frames.flatMap((frame) => (frame.type === type ? [frame.seq] : []));
}

function stored(userId: string): Promise<{ latestSeq: number; pending: number[] }> {
  return runInDurableObject(syloStub(env, userId), async (_instance, state) => {
    const { transcript, queue } = new PlainStore(state.storage, "local");
    return { latestSeq: await transcript.latestSeq(), pending: (await queue.pending()).map((message) => message.seq) };
  });
}

describe("connecting", () => {
  it("answers hello with welcome, then the sync: an empty transcript and idle presence", async () => {
    const device = await connect("hana");
    const [welcome, presence, ...rest] = await device.open();
    expect(welcome).toEqual({ type: "welcome", minor: 0, latestSeq: 0 });
    expect(presence).toMatchObject({ type: "presence", state: "idle" });
    expect(rest).toEqual([]);
  });

  it("speaks the lower of the client's minor and its own", async () => {
    const device = await connect("ines");
    device.send({ type: "hello", minor: SERVER_MINOR + 1, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: SERVER_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("tells a device of the minor that reads it the highest minor it speaks, above the connection's own, and an older device nothing of it", async () => {
    // one minor behind this Sylo: the connection speaks the device's minor, and the welcome says how far the Sylo goes (rule 10)
    const behind = await connect("ines");
    behind.send({ type: "hello", minor: SERVER_MINOR - 1, afterSeq: 0 });
    expect(SERVER_MINOR - 1).toBeGreaterThanOrEqual(DIAGNOSTICS_MINOR);
    expect(await behind.take(1)).toEqual([{ type: "welcome", minor: SERVER_MINOR - 1, latestSeq: 0, serverMinor: SERVER_MINOR }]);
    const older = await connect("ines");
    older.send({ type: "hello", minor: DIAGNOSTICS_MINOR - 1, afterSeq: 0 });
    expect(await older.take(1)).toEqual([{ type: "welcome", minor: DIAGNOSTICS_MINOR - 1, latestSeq: 0 }]);
  });

  it("refuses what minor 1 added on a connection of minor 0", async () => {
    const device = await connect("ivo");
    device.send({ type: "hello", minor: 0, afterSeq: 0 });
    expect((await device.drain())[0]).toEqual({ type: "welcome", minor: 0, latestSeq: 0 });
    device.send({ type: "pause_host", hostId: "mac-1" }, { type: "forget_host", hostId: "mac-1" });
    expect(await device.drain()).toEqual([
      { type: "error", code: "unknown_frame", version: SERVER_VERSION },
      { type: "error", code: "unknown_frame", version: SERVER_VERSION },
    ]);
  });

  it("refuses what a later minor added on a connection of an earlier one", async () => {
    const device = await connect("iona");
    await device.open();
    device.send({ type: "pause_host", hostId: "mac-1" }, { type: "thread_set", thread: "side-1", pinned: true });
    const older = await connect("iona");
    await older.open(0, 1);
    older.send({ type: "thread_set", thread: "side-1", pinned: true });
    expect(await device.drain()).toEqual([
      { type: "error", code: "unknown_frame", version: SERVER_VERSION },
      { type: "error", code: "unknown_frame", version: SERVER_VERSION },
    ]);
    expect(await older.drain()).toEqual([{ type: "error", code: "unknown_frame", version: SERVER_VERSION }]);
    // Routines came in 1.4: a connection of minor 3 can't pause one.
    const third = await connect("iona");
    await third.open(0, 3);
    third.send({ type: "routine_pause", routine: "morningBriefOnWeekdays", paused: true });
    expect(await third.drain()).toEqual([{ type: "error", code: "unknown_frame", version: SERVER_VERSION }]);
  });

  it("lists no hosts to a client of minor 1 while none is linked, and drops a pause or an unlink naming a host that isn't linked", async () => {
    const device = await connect("ivy");
    expect(await device.open(0, 1)).toEqual([
      { type: "welcome", minor: 1, latestSeq: 0 },
      expect.objectContaining({ type: "presence", state: "idle" }),
      { type: "hosts", hosts: [] },
    ]);
    device.send({ type: "pause_host", hostId: "mac-1" }, { type: "forget_host", hostId: "mac-1" });
    expect(await device.drain()).toEqual([]);
  });

  it("refuses anything but hello and ping before hello, and closes with 1002", async () => {
    const device = await connect("jude");
    device.send({ type: "send", clientMessageId: "msg-1", text: "Hi" });
    expect(await device.take(1)).toEqual([{ type: "error", code: "hello_required", version: SERVER_VERSION, clientMessageId: "msg-1" }]);
    expect((await device.closed).code).toBe(1002);
    expect((await stored("jude")).latestSeq).toBe(0);
  });

  it("answers pings in either phase, the exact keepalive without waking the object", async () => {
    const device = await connect("kate");
    device.sendText('{"v":1,"type":"ping"}');
    expect(await device.take(1)).toEqual([{ type: "pong" }]);
    expect(await device.drain()).toEqual([]);
    const [welcome] = await device.open();
    expect(welcome?.type).toBe("welcome");
    device.sendText('{"v":1,"type":"ping"}');
    expect(await device.take(1)).toEqual([{ type: "pong" }]);
  });
});

describe("the person's messages", () => {
  it("acknowledges a burst of 20 once each, in order, and commits them in that order", async () => {
    const device = await connect("liam");
    await device.open();
    device.send(...sends(20));
    const frames = await device.drain();
    expect(frames).toHaveLength(40);
    const expected = Array.from({ length: 20 }, (_, index) => index + 1);
    expect(seqs(frames, "ack")).toEqual(expected);
    expect(seqs(frames, "message")).toEqual(expected);
    for (const [index, frame] of frames.entries()) {
      const seq = Math.floor(index / 2) + 1;
      // Each message's ack reaches its sender before the message itself.
      expect(frame).toMatchObject(
        index % 2 === 0 ? { type: "ack", clientMessageId: `msg-${seq}` } : { type: "message", from: "person", text: `Message ${seq}` },
      );
    }
    expect(await stored("liam")).toEqual({ latestSeq: 20, pending: expected });
  });

  it("acknowledges a repeated clientMessageId again with the stored seq and at, and stores it once", async () => {
    const device = await connect("mona");
    const other = await connect("mona");
    await device.open();
    await other.open();
    device.send({ type: "send", clientMessageId: "msg-1", text: "Book the dentist" });
    const [ack, message] = await device.take(2);
    device.send({ type: "send", clientMessageId: "msg-1", text: "Something else entirely" });
    expect(await device.drain()).toEqual([ack]);
    expect(message).toMatchObject({ type: "message", seq: 1, text: "Book the dentist" });
    expect(await other.drain()).toEqual([message]);
    expect((await stored("mona")).latestSeq).toBe(1);
  });

  it("sends every committed message to every open connection, the sender's after its ack", async () => {
    const phone = await connect("nils");
    const laptop = await connect("nils");
    const unopened = await connect("nils");
    await phone.open();
    await laptop.open();
    phone.send({ type: "send", clientMessageId: "from-phone", text: "On my way" });
    laptop.send({ type: "steer", clientMessageId: "from-laptop", runId: "run-1", text: "Only Saturdays" });
    const fromPhone: MessageFrame = { type: "message", seq: 1, at: expect.any(Number), from: "person", text: "On my way", clientMessageId: "from-phone" };
    const fromLaptop: MessageFrame = {
      type: "message",
      seq: 2,
      at: expect.any(Number),
      from: "person",
      text: "Only Saturdays",
      clientMessageId: "from-laptop",
      runId: "run-1",
    };
    expect(await phone.drain()).toEqual([{ type: "ack", clientMessageId: "from-phone", seq: 1, at: expect.any(Number) }, fromPhone, fromLaptop]);
    expect(await laptop.drain()).toEqual([fromPhone, { type: "ack", clientMessageId: "from-laptop", seq: 2, at: expect.any(Number) }, fromLaptop]);
    // A connection gets nothing until its own hello, then the whole thread in its sync.
    expect(await unopened.drain()).toEqual([]);
    const [, ...sync] = await unopened.open();
    expect(sync.slice(0, 2)).toEqual([fromPhone, fromLaptop]);
  });

  it("refuses an answer to a card it never sent, without storing it or closing", async () => {
    const device = await connect("olga");
    await device.open();
    device.send({ type: "card_answer", clientMessageId: "answer-1", cardId: "card-1", chosen: ["sat"] });
    expect(await device.drain()).toEqual([{ type: "error", code: "invalid_frame", version: SERVER_VERSION, clientMessageId: "answer-1" }]);
    expect((await stored("olga")).latestSeq).toBe(0);
  });

  it("takes stop, typing and session without answering, since nothing runs and nothing is sealed yet", async () => {
    const device = await connect("pia");
    await device.open();
    device.send({ type: "typing" }, { type: "stop" }, { type: "stop", runId: "run-1" }, { type: "session", intent: "AQID", sealedKeys: "BAUG" });
    expect(await device.drain()).toEqual([]);
  });
});

describe("refusals on an open connection", () => {
  it("answers unknown frames and repeated hellos with an error and stays open", async () => {
    const device = await connect("quin");
    await device.open();
    device.sendText('{"v":1,"type":"dance","clientMessageId":"msg-9"}');
    device.sendText('{"v":1,"type":"welcome","minor":0,"latestSeq":0}');
    device.send({ type: "hello", minor: 0, afterSeq: 0 });
    device.sendText('{"v":1,"type":"send","clientMessageId":"msg-1"}');
    expect(await device.drain()).toEqual([
      { type: "error", code: "unknown_frame", version: SERVER_VERSION, clientMessageId: "msg-9" },
      { type: "error", code: "unknown_frame", version: SERVER_VERSION },
      { type: "error", code: "hello_repeated", version: SERVER_VERSION },
      { type: "error", code: "invalid_frame", version: SERVER_VERSION, clientMessageId: "msg-1" },
    ]);
    device.send(...sends(1));
    expect(seqs(await device.drain(), "ack")).toEqual([1]);
  });

  it("closes with 1002 after another major version", async () => {
    const device = await connect("rosa");
    await device.open();
    device.sendText('{"v":2,"type":"send","clientMessageId":"msg-1","text":"From the future"}');
    expect(await device.take(1)).toEqual([{ type: "error", code: "unsupported_version", version: SERVER_VERSION, clientMessageId: "msg-1" }]);
    expect((await device.closed).code).toBe(1002);
  });
});

describe("resume and replay", () => {
  it("replays only the messages after the client's afterSeq", async () => {
    const first = await connect("sami");
    await first.open();
    first.send(...sends(5));
    await first.drain();
    first.close(1000);
    const again = await connect("sami");
    const [welcome, ...sync] = await again.open(3);
    expect(welcome).toEqual({ type: "welcome", minor: 0, latestSeq: 5 });
    expect(seqs(sync, "message")).toEqual([4, 5]);
    expect(sync.at(-1)).toMatchObject({ type: "presence", state: "idle" });
    const upToDate = await connect("sami");
    expect((await upToDate.open(5)).map((frame) => frame.type)).toEqual(["welcome", "presence"]);
  });

  it("replays from the start to a client holding more than the server", async () => {
    const first = await connect("tove");
    await first.open();
    first.send(...sends(2));
    await first.drain();
    const ahead = await connect("tove");
    const [welcome, ...sync] = await ahead.open(9);
    expect(welcome).toEqual({ type: "welcome", minor: 0, latestSeq: 2 });
    expect(seqs(sync, "message")).toEqual([1, 2]);
  });

  it("replays at most the latest 200", async () => {
    await runInDurableObject(syloStub(env, "ulla"), async (_instance, state) => {
      const { transcript } = new PlainStore(state.storage, "local");
      for (let seq = 1; seq <= 205; seq++) {
        await transcript.admit({ from: "person", text: `Message ${seq}`, clientMessageId: `msg-${seq}` }, seq);
      }
    });
    const device = await connect("ulla");
    const [welcome, ...sync] = await device.open();
    expect(welcome).toEqual({ type: "welcome", minor: 0, latestSeq: 205 });
    const replayed = seqs(sync, "message");
    expect(replayed).toHaveLength(200);
    expect(replayed[0]).toBe(6);
    expect(replayed.at(-1)).toBe(205);
  });
});

describe("hibernation", () => {
  it("keeps a connection's phase, the transcript and presence's since across an eviction", async () => {
    const stub = syloStub(env, "vera");
    const device = await connect("vera");
    const [, before] = await device.open();
    device.send(...sends(1));
    await device.drain();
    await evictDurableObject(stub);
    device.send(...sends(1, 2));
    const frames = await device.drain();
    expect(seqs(frames, "ack")).toEqual([2]);
    expect(seqs(frames, "message")).toEqual([2]);
    const later = await connect("vera");
    const [, ...sync] = await later.open();
    expect(sync.at(-1)).toEqual(before);
  });
});

describe("closing", () => {
  it("answers a close without a code with 1000", async () => {
    const device = await connect("wren");
    await device.open();
    device.close();
    expect((await device.closed).code).toBe(1000);
  });

  it("answers with the client's own code when it can be sent", async () => {
    const device = await connect("xena");
    await device.open();
    device.close(4000);
    expect((await device.closed).code).toBe(4000);
  });

  it("maps codes that can't be sent to 1000", () => {
    for (const code of [1004, 1005, 1006, 1015, 999, 5000]) {
      expect(answeringCloseCode(code)).toBe(1000);
    }
    for (const code of [1000, 1001, 1002, 1008, 3000, 4999]) {
      expect(answeringCloseCode(code)).toBe(code);
    }
  });
});
