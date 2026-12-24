// What your Sylo learned, on the wire: the lines a device asks for, and the forgets, each answered on its own connection. First with the wire alone, then
// end to end in workerd on a dev user's own Durable Object.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { KnowHowStore } from "@sylo/loop/know-how";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { KNOW_HOW_MINOR, type KnowHowFrame, type KnowHowRecord, newKnowHow } from "@sylo/protocol/client/know-how";
import { describe, expect, it } from "vitest";
import { KnowHowWire, type KnowHowWireHost, type ToldLine } from "./know-how-wire.ts";
import { Allowance } from "./notes.ts";
import { PlainStore } from "./plain-store.ts";
import { SealedStoreLocked } from "./sealed-store.ts";
import { syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const T1 = "2026-10-20T08:00:00.000Z";
const T2 = "2026-10-21T08:00:00.000Z";

function recordOf(): KnowHowRecord {
  return {
    ...newKnowHow(),
    next: 4,
    reflected: T2,
    cursor: 30,
    lines: [
      { id: 1, kind: "way", text: "Keep replies short.", at: T1, last: T1, seen: 2 },
      { id: 3, kind: "tool", text: "Use the work calendar.", at: T2, last: T2, seen: 1 },
      { id: 2, kind: "way", text: "Give the answer first.", at: T1, last: T1, seen: 1 },
    ],
  };
}

describe("the wire alone", () => {
  function world(limit = 30) {
    const sent: ServerFrame[] = [];
    const live = {
      ready: true as boolean,
      locked: false as boolean,
      rekeys: 0,
      changed: 0,
      failed: [] as unknown[],
      record: recordOf() as KnowHowRecord | undefined,
      told: (() => Promise.resolve(undefined)) as KnowHowWireHost["told"],
    };
    const store: KnowHowStore = {
      get: () => (live.locked ? Promise.reject(new SealedStoreLocked()) : Promise.resolve(live.record)),
      update: async (apply) => {
        if (live.locked) {
          throw new SealedStoreLocked();
        }
        const made = apply(live.record ?? newKnowHow());
        if (made !== undefined) {
          live.record = made;
        }
        return live.record ?? newKnowHow();
      },
    };
    const host: KnowHowWireHost = {
      knowHow: store,
      told: () => live.told(),
      ready: () => live.ready,
      allowance: new Allowance(limit),
      now: () => 1000,
      serialize: (task) => task(),
      sendTo: (_socket, frame) => sent.push(frame),
      changed: () => {
        live.changed += 1;
      },
      rekey: () => {
        live.rekeys += 1;
      },
      failed: (error) => {
        live.failed.push(error);
      },
      log: () => undefined,
    };
    return { wire: new KnowHowWire(host), sent, live };
  }

  it("answers a read with the lines newest first, what a screen draws and nothing of the record", async () => {
    const { wire, sent } = world();
    await wire.get({} as WebSocket, { type: "know_how_get", opId: "k-1" });
    expect(sent).toEqual([
      {
        type: "know_how",
        opId: "k-1",
        reflected: T2,
        lines: [
          { id: 3, kind: "tool", text: "Use the work calendar.", at: T2 },
          { id: 2, kind: "way", text: "Give the answer first.", at: T1 },
          { id: 1, kind: "way", text: "Keep replies short.", at: T1 },
        ],
      },
    ]);
    expect(JSON.stringify(sent)).not.toContain("cursor");
    expect(JSON.stringify(sent)).not.toContain("seen");
  });

  it("answers a read before anything was learned with no lines", async () => {
    const { wire, sent, live } = world();
    live.record = undefined;
    await wire.get({} as WebSocket, { type: "know_how_get", opId: "k-1" });
    expect(sent).toEqual([{ type: "know_how", opId: "k-1", lines: [] }]);
  });

  it("forgets one line and answers with the lines left, and tells the prompt to be made again", async () => {
    const { wire, sent, live } = world();
    await wire.forget({} as WebSocket, { type: "know_how_forget", opId: "f-1", id: 1 });
    expect((sent[0] as KnowHowFrame).lines.map((line) => line.id)).toEqual([3, 2]);
    expect(live.record?.lines.map((line) => line.id)).toEqual([3, 2]);
    expect(live.record?.forgot).toHaveLength(1);
    expect(live.changed).toBe(1);
  });

  it("forgets all of them, and answers not_found for a line that is none, changing nothing", async () => {
    const { wire, sent, live } = world();
    await wire.forget({} as WebSocket, { type: "know_how_forget", opId: "f-1", id: 99 });
    expect(sent[0]).toEqual({ type: "know_how", opId: "f-1", lines: [], code: "not_found" });
    expect(live.record?.lines).toHaveLength(3);
    await wire.forget({} as WebSocket, { type: "know_how_forget", opId: "f-2", all: true });
    expect(sent[1]).toMatchObject({ type: "know_how", opId: "f-2", lines: [] });
    expect(live.record?.lines).toEqual([]);
    expect(live.record?.forgot).toHaveLength(3);
  });

  it("answers without keys with the code alone and asks for a session, touching nothing", async () => {
    const { wire, sent, live } = world();
    live.ready = false;
    await wire.get({} as WebSocket, { type: "know_how_get", opId: "k-1" });
    await wire.forget({} as WebSocket, { type: "know_how_forget", opId: "f-1", all: true });
    expect(sent).toEqual([
      { type: "know_how", opId: "k-1", lines: [], code: "no_keys" },
      { type: "know_how", opId: "f-1", lines: [], code: "no_keys" },
    ]);
    expect(live.rekeys).toBe(2);
    expect(live.record?.lines).toHaveLength(3);
  });

  it("answers a store that wants keys with no_keys, and any other failure with unavailable and a report", async () => {
    const { wire, sent, live } = world();
    live.locked = true;
    await wire.get({} as WebSocket, { type: "know_how_get", opId: "k-1" });
    expect(sent[0]).toMatchObject({ code: "no_keys" });
    expect(live.failed).toEqual([]);
    live.locked = false;
    live.record = { ...recordOf(), lines: [{ id: 1, kind: "way", text: "x".repeat(300), at: T1, last: T1, seen: 1 }] };
    await wire.get({} as WebSocket, { type: "know_how_get", opId: "k-2" });
    expect(sent[1]).toEqual({ type: "know_how", opId: "k-2", lines: [], code: "unavailable" });
    live.record = undefined;
    live.locked = true;
    live.failed = [];
  });

  it("answers with the standing instructions newest first, on a read and on a forget, which touches none of them", async () => {
    const { wire, sent, live } = world();
    const told: readonly ToldLine[] = [
      { id: 2, text: "Never book before 9am.", at: Date.parse(T1) },
      { id: 5, text: "Send receipts to https://example.com/r.", at: Date.parse(T2) },
    ];
    live.told = async () => told;
    await wire.get({} as WebSocket, { type: "know_how_get", opId: "k-1" });
    await wire.forget({} as WebSocket, { type: "know_how_forget", opId: "f-1", all: true });
    const shown = [
      { id: 5, text: "Send receipts to https://example.com/r.", at: T2 },
      { id: 2, text: "Never book before 9am.", at: T1 },
    ];
    expect(sent).toMatchObject([
      { opId: "k-1", lines: [{ id: 3 }, { id: 2 }, { id: 1 }], told: shown },
      { opId: "f-1", lines: [], told: shown },
    ]);
  });

  it("answers the notes with no word of the instructions when those can't be read, and says none when there are none", async () => {
    const { wire, sent, live } = world();
    await wire.get({} as WebSocket, { type: "know_how_get", opId: "k-1" });
    live.told = () => Promise.reject(new Error("the store failed"));
    await wire.get({} as WebSocket, { type: "know_how_get", opId: "k-2" });
    live.told = async () => [];
    await wire.get({} as WebSocket, { type: "know_how_get", opId: "k-3" });
    expect(sent.map((frame) => (frame as KnowHowFrame).lines.length)).toEqual([3, 3, 3]);
    expect(sent.map((frame) => (frame as KnowHowFrame).told)).toEqual([undefined, undefined, []]);
    expect(live.failed).toHaveLength(1);
  });

  it("answers busy past the minute's allowance", async () => {
    const { wire, sent } = world(2);
    for (const n of [1, 2, 3]) {
      await wire.get({} as WebSocket, { type: "know_how_get", opId: `k-${n}` });
    }
    expect(sent.map((frame) => (frame as KnowHowFrame).code)).toEqual([undefined, undefined, "busy"]);
  });
});

describe("on the wire", () => {
  async function joined(userId: string, minor = KNOW_HOW_MINOR): Promise<{ readonly device: Device; readonly sync: ServerFrame[] }> {
    const device = await connect(userId);
    device.send({ type: "hello", minor, afterSeq: 0, client: "test/1.0" });
    return { device, sync: await device.drain() };
  }

  async function keep(userId: string, record: KnowHowRecord): Promise<void> {
    await runInDurableObject(syloStub(env, userId), async (_instance, state) => {
      await new PlainStore(state.storage, "local").knowHow.update(() => record);
    });
  }

  it("lists what was learned and forgets a line, then the rest, answering each on the asking connection", async () => {
    const userId = `know-how-${crypto.randomUUID()}`;
    await joined(userId);
    await keep(userId, recordOf());
    const { device } = await joined(userId);
    device.send({ type: "know_how_get", opId: "k-1" });
    const [list] = (await device.take(1)) as [KnowHowFrame];
    expect(list.lines.map((line) => line.id)).toEqual([3, 2, 1]);
    device.send({ type: "know_how_forget", opId: "f-1", id: 2 });
    const [left] = (await device.take(1)) as [KnowHowFrame];
    expect(left).toMatchObject({ opId: "f-1", lines: [{ id: 3 }, { id: 1 }] });
    device.send({ type: "know_how_forget", opId: "f-2", all: true });
    expect(await device.take(1)).toMatchObject([{ type: "know_how", opId: "f-2", lines: [] }]);
    device.send({ type: "know_how_get", opId: "k-2" });
    expect(await device.take(1)).toEqual([{ type: "know_how", opId: "k-2", lines: [], reflected: T2 }]);
  });

  it("carries the person's standing instructions to a connection that speaks them, and to no other", async () => {
    const userId = `know-how-told-${crypto.randomUUID()}`;
    await joined(userId);
    await runInDurableObject(syloStub(env, userId), async (_instance, state) => {
      const { brief } = new PlainStore(state.storage, "local");
      await brief.add("instruction", "Never book before 9am.", "you", Date.parse(T1));
      await brief.add("instruction", "A line your Sylo wrote.", "sylo", Date.parse(T1));
      await brief.add("identity", "Lives in Porto.", "you", Date.parse(T1));
    });
    const speaking = await connect(userId);
    speaking.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "test/1.0", caps: ["know_how_told"] });
    await speaking.drain();
    speaking.send({ type: "know_how_get", opId: "k-1" });
    const answered = await speaking.until((frame) => frame.type === "know_how");
    expect(answered.frame).toEqual({ type: "know_how", opId: "k-1", lines: [], told: [{ id: expect.any(Number), text: "Never book before 9am.", at: T1 }] });
    const { device } = await joined(userId);
    device.send({ type: "know_how_get", opId: "k-2" });
    expect((await device.until((frame) => frame.type === "know_how")).frame).toEqual({ type: "know_how", opId: "k-2", lines: [] });
  });

  it("is not for a device of an earlier minor: its know-how frames are refused", async () => {
    const userId = `know-how-old-${crypto.randomUUID()}`;
    const { device } = await joined(userId, KNOW_HOW_MINOR - 1);
    device.sendText(JSON.stringify({ type: "know_how_get", opId: "k-1" }));
    const refused = await device.until((frame) => frame.type === "error");
    expect(refused.frame).toMatchObject({ type: "error" });
  });
});
