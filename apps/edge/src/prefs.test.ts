// The person's display preferences (client protocol, rule 1000): the desk by itself, then on the wire in workerd on a dev user's own Durable Object, and
// two devices of one account through the shared client session: what one sets, a device that opens afterwards reads with nothing else said.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { decodeServerFrame } from "@sylo/protocol/client/codec";
import type { PrefsFrame, PrefsSetFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { PREFS_CHROMES_MINOR, PREFS_MINOR, TASKS_AT_ONCE_DEFAULT, TASKS_AT_ONCE_MAX } from "@sylo/protocol/client/prefs";
import { type ChatEvent, ChatSession, type Step } from "@sylo/protocol/client/session";
import { describe, expect, it, vi } from "vitest";
import { PREFS_KEY, PrefsDesk } from "./prefs.ts";
import { syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const WAIT_MS = 20_000;
// A ping the runtime doesn't answer by itself: it goes through the object's queue, so its pong comes after everything sent before it.
const QUEUED_PING = '{ "v": 1, "type": "ping" }';
const PING = /"type":\s*"ping"/;
const PONG = /"type":\s*"pong"/;

describe("the desk", () => {
  function desk(stored: Map<string, unknown> = new Map()) {
    const told: PrefsFrame[] = [];
    const answered: PrefsFrame[] = [];
    let clock = 1000;
    const prefs = new PrefsDesk({
      kept: { get: (key) => stored.get(key), put: (key, value) => void stored.set(key, value) },
      now: () => {
        clock += 1;
        return clock;
      },
      broadcast: (frame) => told.push(frame),
      log: () => undefined,
    });
    const set = (frame: PrefsSetFrame) => prefs.set(frame, (record) => answered.push(record));
    return { prefs, set, told, answered, stored };
  }

  it("holds nothing, and tells nothing in a sync, until a device sets a preference", () => {
    const { prefs } = desk();
    expect(prefs.record()).toBeUndefined();
    expect(prefs.syncFrame(PREFS_MINOR, PREFS_MINOR)).toBeUndefined();
  });

  it("keeps the last view it was given and tells the whole record each time, a change that changed nothing too", () => {
    const { prefs, set, told, stored } = desk();
    set({ type: "prefs_set", mepediaGraph: "facts" });
    set({ type: "prefs_set", mepediaGraph: "facts" });
    set({ type: "prefs_set", mepediaGraph: "pages" });
    expect(told).toEqual([
      { type: "prefs", mepediaGraph: "facts", at: 1001 },
      { type: "prefs", mepediaGraph: "facts", at: 1002 },
      { type: "prefs", mepediaGraph: "pages", at: 1003 },
    ]);
    expect(stored.get(PREFS_KEY)).toEqual({ v: 1, mepediaGraph: "pages", at: 1003 });
    expect(prefs.syncFrame(PREFS_MINOR, PREFS_MINOR)).toEqual({ type: "prefs", mepediaGraph: "pages", at: 1003 });
  });

  it("keeps the Drive's view beside the other preferences and tells it with the record, and a bad view is no record", () => {
    const { prefs, set, told, stored } = desk();
    set({ type: "prefs_set", driveView: "list" });
    set({ type: "prefs_set", mepediaGraph: "facts" });
    expect(told).toEqual([
      { type: "prefs", driveView: "list", at: 1001 },
      { type: "prefs", mepediaGraph: "facts", driveView: "list", at: 1002 },
    ]);
    expect(prefs.syncFrame(PREFS_MINOR, PREFS_MINOR)).toEqual({ type: "prefs", mepediaGraph: "facts", driveView: "list", at: 1002 });
    stored.set(PREFS_KEY, { v: 1, driveView: "tiles", at: 5 });
    expect(prefs.record()).toBeUndefined();
  });

  it("reads the Remote journal switch as unknown until a device sets it, then as it was set, beside the other preferences, and tells it with the record", () => {
    const { prefs, set, told, stored } = desk();
    expect(prefs.remoteJournal()).toBeUndefined();
    set({ type: "prefs_set", mepediaGraph: "facts" });
    expect(prefs.remoteJournal()).toBeUndefined();
    set({ type: "prefs_set", remoteJournal: true });
    expect(prefs.remoteJournal()).toBe(true);
    expect(told.at(-1)).toEqual({ type: "prefs", mepediaGraph: "facts", remoteJournal: true, at: 1002 });
    set({ type: "prefs_set", remoteJournal: false });
    set({ type: "prefs_set", mepediaGraph: "pages" });
    expect(prefs.remoteJournal()).toBe(false);
    expect(stored.get(PREFS_KEY)).toEqual({ v: 1, mepediaGraph: "pages", remoteJournal: false, at: 1004 });
  });

  it("reads the person's own number of tasks at once, the default until a device sets one, whatever else it holds, and keeps it beside the other preferences", () => {
    const { prefs, set, told, stored } = desk();
    expect(prefs.tasksAtOnce()).toBe(TASKS_AT_ONCE_DEFAULT);
    set({ type: "prefs_set", mepediaGraph: "facts" });
    expect(prefs.tasksAtOnce()).toBe(TASKS_AT_ONCE_DEFAULT);
    set({ type: "prefs_set", tasksAtOnce: 20 });
    expect(prefs.tasksAtOnce()).toBe(20);
    expect(told.at(-1)).toEqual({ type: "prefs", mepediaGraph: "facts", tasksAtOnce: 20, at: 1002 });
    // another preference changing later leaves it where it was, and it can go down as well as up
    set({ type: "prefs_set", mepediaGraph: "pages" });
    expect(prefs.tasksAtOnce()).toBe(20);
    set({ type: "prefs_set", tasksAtOnce: 1 });
    expect(prefs.tasksAtOnce()).toBe(1);
    expect(stored.get(PREFS_KEY)).toEqual({ v: 1, mepediaGraph: "pages", tasksAtOnce: 1, at: 1004 });
  });

  it("reads one bad member of the stored record as the build's own, never losing the record: a number out of range is brought into it, and the view beside it stays", () => {
    const { prefs, stored, set } = desk();
    // a later build lowered the most, or a rollback followed a raise: a number past the range, or under it, is the nearest the build allows
    stored.set(PREFS_KEY, { v: 1, mepediaGraph: "facts", tasksAtOnce: 500, at: 5 });
    expect(prefs.tasksAtOnce()).toBe(TASKS_AT_ONCE_MAX);
    expect(prefs.record()).toEqual({ v: 1, mepediaGraph: "facts", tasksAtOnce: TASKS_AT_ONCE_MAX, at: 5 });
    stored.set(PREFS_KEY, { v: 1, mepediaGraph: "facts", tasksAtOnce: -3, at: 5 });
    expect(prefs.tasksAtOnce()).toBe(1);
    stored.set(PREFS_KEY, { v: 1, mepediaGraph: "facts", tasksAtOnce: 12.6, at: 5 });
    expect(prefs.tasksAtOnce()).toBe(13);
    // a member that is no number is none: the default stands, and the view is kept
    for (const tasksAtOnce of ["many", null, Number.NaN, {}]) {
      stored.set(PREFS_KEY, { v: 1, mepediaGraph: "facts", tasksAtOnce, at: 5 });
      expect(prefs.tasksAtOnce()).toBe(TASKS_AT_ONCE_DEFAULT);
      expect(prefs.record()).toEqual({ v: 1, mepediaGraph: "facts", at: 5 });
    }
    // set after a record that held a bad number, the next change writes it in range
    stored.set(PREFS_KEY, { v: 1, mepediaGraph: "facts", tasksAtOnce: 500, at: 5 });
    set({ type: "prefs_set", mepediaGraph: "pages" });
    expect(stored.get(PREFS_KEY)).toEqual({ v: 1, mepediaGraph: "pages", tasksAtOnce: TASKS_AT_ONCE_MAX, at: 1001 });
  });

  it("tells a sync to no connection below the minor", () => {
    const { prefs, set } = desk();
    set({ type: "prefs_set", mepediaGraph: "facts" });
    expect(prefs.syncFrame(PREFS_MINOR - 1, PREFS_MINOR)).toBeUndefined();
  });

  it("reads past the retired switch: a frame that holds only it changes nothing, not even the time, is answered to its sender alone, and a stored record that holds it is read and rewritten without it", () => {
    const { prefs, set, told, answered, stored } = desk();
    set({ type: "prefs_set", chromesOnly: true });
    expect(prefs.record()).toBeUndefined();
    expect(stored.has(PREFS_KEY)).toBe(false);
    expect(told).toEqual([]);
    expect(answered).toEqual([{ type: "prefs", at: 0 }]);
    stored.set(PREFS_KEY, { v: 1, mepediaGraph: "facts", chromesOnly: true, at: 500 });
    expect(prefs.record()).toEqual({ v: 1, mepediaGraph: "facts", at: 500 });
    expect(prefs.syncFrame(PREFS_CHROMES_MINOR, PREFS_MINOR)).toEqual({ type: "prefs", mepediaGraph: "facts", at: 500 });
    set({ type: "prefs_set", chromesOnly: false });
    expect(stored.get(PREFS_KEY)).toEqual({ v: 1, mepediaGraph: "facts", chromesOnly: true, at: 500 });
    expect(told).toEqual([]);
    expect(answered.at(-1)).toEqual({ type: "prefs", mepediaGraph: "facts", at: 500 });
    set({ type: "prefs_set", mepediaGraph: "pages", chromesOnly: true });
    expect(stored.get(PREFS_KEY)).toEqual({ v: 1, mepediaGraph: "pages", at: 1001 });
    expect(told).toEqual([{ type: "prefs", mepediaGraph: "pages", at: 1001 }]);
    expect(answered).toHaveLength(2);
  });

  it("does not read a record that holds a key it does not know", () => {
    expect(desk(new Map([[PREFS_KEY, { v: 1, at: 5, mepediaGraph: "facts", other: 1 }]])).prefs.record()).toBeUndefined();
    expect(desk(new Map([[PREFS_KEY, { v: 1, at: 5, chromesOnly: "yes" }]])).prefs.record()).toBeUndefined();
  });

  it("always tells a sync to a connection of the minor that added the sync's record, an empty one before any is set", () => {
    const { prefs, set } = desk();
    expect(prefs.syncFrame(PREFS_CHROMES_MINOR, PREFS_MINOR)).toEqual({ type: "prefs", at: 0 });
    expect(prefs.syncFrame(PREFS_CHROMES_MINOR - 1, PREFS_MINOR)).toBeUndefined();
    set({ type: "prefs_set", mepediaGraph: "facts" });
    expect(prefs.syncFrame(PREFS_CHROMES_MINOR, PREFS_MINOR)).toEqual({ type: "prefs", mepediaGraph: "facts", at: 1001 });
  });

  it("reads a stored record it can't make sense of as none, never as a view", () => {
    for (const bad of [{ v: 1, mepediaGraph: "timeline", at: 5 }, { v: 2, at: 5 }, "facts", { v: 1, mepediaGraph: "facts" }]) {
      expect(desk(new Map([[PREFS_KEY, bad]])).prefs.record()).toBeUndefined();
    }
  });
});

async function joined(userId: string, minor = PREFS_MINOR): Promise<{ readonly device: Device; readonly sync: ServerFrame[] }> {
  const device = await connect(userId);
  device.send({ type: "hello", minor, afterSeq: 0, client: "test/1.0" });
  return { device, sync: await device.drain() };
}

const prefsOf = (frames: readonly ServerFrame[]) => frames.filter((frame) => frame.type === "prefs");

describe("on the wire", () => {
  it("sends nothing in the sync until a device sets a preference", async () => {
    const { sync } = await joined(`prefs-none-${crypto.randomUUID()}`);
    expect(prefsOf(sync)).toEqual([]);
  });

  it("tells every connection of minor 158 or more the record, the sender's included, and a later connection in its sync", async () => {
    const userId = `prefs-${crypto.randomUUID()}`;
    const { device: phone } = await joined(userId);
    const { device: web } = await joined(userId);
    phone.send({ type: "prefs_set", mepediaGraph: "facts" });
    const mine = await phone.until((frame) => frame.type === "prefs");
    const theirs = await web.until((frame) => frame.type === "prefs");
    expect(mine.frame).toMatchObject({ type: "prefs", mepediaGraph: "facts" });
    expect(theirs.frame).toEqual(mine.frame);
    const { sync } = await joined(userId);
    expect(prefsOf(sync)).toEqual([mine.frame]);
  });

  it("always holds a record in the sync of a connection of minor 185 or more, empty before any device sets one, and none in an older one's", async () => {
    const userId = `prefs-heard-${crypto.randomUUID()}`;
    const { sync } = await joined(userId, PREFS_CHROMES_MINOR);
    expect(prefsOf(sync)).toEqual([{ type: "prefs", at: 0 }]);
    expect(prefsOf((await joined(userId, PREFS_CHROMES_MINOR - 1)).sync)).toEqual([]);
  });

  it("takes the retired switch from a device that still sends it, from a full device and a companion alike, changes nothing and never tells it back", async () => {
    const userId = `prefs-chromes-${crypto.randomUUID()}`;
    const { device: phone } = await joined(userId, PREFS_CHROMES_MINOR);
    const { device: mac } = await joined(userId, PREFS_CHROMES_MINOR);
    phone.send({ type: "prefs_set", mepediaGraph: "facts", chromesOnly: true });
    for (const device of [phone, mac]) {
      const told = await device.until((frame) => frame.type === "prefs" && frame.at > 0);
      expect(told.frame).toMatchObject({ type: "prefs", mepediaGraph: "facts" });
      expect(told.frame).not.toHaveProperty("chromesOnly");
    }
    phone.send({ type: "prefs_set", chromesOnly: true });
    await vi.waitFor(() => expect(prefsOf(phone.arrivals.map((arrival) => arrival.frame))).toHaveLength(2), { timeout: WAIT_MS });
    for (const frame of prefsOf(phone.arrivals.map((arrival) => arrival.frame))) {
      expect(frame).not.toHaveProperty("chromesOnly");
    }
    // answered to the sender alone: the account's other device has nothing new to learn (its sync record and the real change, no more)
    expect(prefsOf(mac.arrivals.map((arrival) => arrival.frame))).toHaveLength(2);
    const { sync } = await joined(userId, PREFS_CHROMES_MINOR);
    expect(prefsOf(sync)).toHaveLength(1);
    expect(prefsOf(sync)[0]).not.toHaveProperty("chromesOnly");
  });

  it("still refuses the retired switch from a connection below the minor that carried it", async () => {
    const userId = `prefs-chromes-old-${crypto.randomUUID()}`;
    const { device } = await joined(userId, PREFS_MINOR);
    device.send({ type: "prefs_set", chromesOnly: true });
    await device.until((frame) => frame.type === "error");
    expect(prefsOf((await joined(userId, PREFS_CHROMES_MINOR)).sync)).toEqual([{ type: "prefs", at: 0 }]);
  });

  it("keeps the last change that came", async () => {
    const userId = `prefs-last-${crypto.randomUUID()}`;
    const { device } = await joined(userId);
    device.send({ type: "prefs_set", mepediaGraph: "facts" }, { type: "prefs_set", mepediaGraph: "pages" }, { type: "prefs_set", mepediaGraph: "facts" });
    await vi.waitFor(() => expect(prefsOf(device.arrivals.map((arrival) => arrival.frame))).toHaveLength(3), { timeout: WAIT_MS });
    expect(prefsOf((await joined(userId)).sync)).toMatchObject([{ mepediaGraph: "facts" }]);
  });

  it("survives the object's storage being read again, as after a restart", async () => {
    const userId = `prefs-restart-${crypto.randomUUID()}`;
    const { device } = await joined(userId);
    device.send({ type: "prefs_set", mepediaGraph: "facts" });
    await device.until((frame) => frame.type === "prefs");
    await runInDurableObject(syloStub(env, userId), (_instance, state) => {
      expect(state.storage.kv.get(PREFS_KEY)).toMatchObject({ v: 1, mepediaGraph: "facts" });
    });
  });

  it("is told to no connection below the minor, whose own prefs_set is refused as an unknown frame and changes nothing", async () => {
    const userId = `prefs-old-${crypto.randomUUID()}`;
    const { device: old } = await joined(userId, PREFS_MINOR - 1);
    const { device: current } = await joined(userId);
    current.send({ type: "prefs_set", mepediaGraph: "facts" });
    await current.until((frame) => frame.type === "prefs");
    old.sendText(JSON.stringify({ v: 1, type: "prefs_set", mepediaGraph: "pages" }));
    const refused = await old.until((frame) => frame.type === "error");
    expect(refused.frame).toMatchObject({ type: "error", code: "unknown_frame" });
    expect(prefsOf(await old.drain())).toEqual([]);
    expect(old.arrivals.map((arrival) => arrival.frame.type)).not.toContain("prefs");
    expect(prefsOf((await joined(userId)).sync)).toMatchObject([{ mepediaGraph: "facts" }]);
  });

  it("refuses a view that is neither, and the record stays as it was", async () => {
    const userId = `prefs-bad-${crypto.randomUUID()}`;
    const { device } = await joined(userId);
    device.send({ type: "prefs_set", mepediaGraph: "facts" });
    await device.until((frame) => frame.type === "prefs");
    device.sendText(JSON.stringify({ v: 1, type: "prefs_set", mepediaGraph: "timeline" }));
    device.sendText(JSON.stringify({ v: 1, type: "prefs_set" }));
    const refused = await device.until((frame) => frame.type === "error");
    expect(refused.frame).toMatchObject({ type: "error", code: "invalid_frame" });
    expect(device.arrivals.filter((arrival) => arrival.frame.type === "prefs")).toHaveLength(1);
    expect(prefsOf((await joined(userId)).sync)).toMatchObject([{ mepediaGraph: "facts" }]);
  });

  it("logs the number of members alone", async () => {
    const logged = vi.spyOn(console, "log");
    const { device } = await joined(`prefs-log-${crypto.randomUUID()}`);
    device.send({ type: "prefs_set", mepediaGraph: "facts" });
    await device.until((frame) => frame.type === "prefs");
    const mine = logged.mock.calls.map((call) => String(call[0])).filter((line) => line.includes('"prefs.'));
    expect(mine).toEqual(['{"event":"prefs.set","members":1}']);
    logged.mockRestore();
  });
});

/** A device that speaks through the shared session, as the app and the terminal client do. */
class Client {
  readonly device: Device;
  readonly session: ChatSession;
  readonly events: ChatEvent[] = [];
  #taken = 0;
  #sent = 0;
  #pings = 0;

  constructor(device: Device) {
    this.device = device;
    let next = 0;
    this.session = new ChatSession({
      afterSeq: 0,
      client: "test/1.0",
      newId: () => {
        next += 1;
        return `id-${next}`;
      },
    });
    this.apply(this.session.connected());
  }

  apply(step: Step): void {
    for (const wire of step.frames) {
      this.device.sendText(wire);
      this.#sent += 1;
      this.#pings += PING.test(wire) ? 1 : 0;
    }
    this.events.push(...step.events);
  }

  /** Gives the session everything your Sylo sent, in order, and sends what it answers, until it answers nothing more. */
  async settle(): Promise<void> {
    for (;;) {
      const sent = this.#sent;
      this.device.sendText(QUEUED_PING);
      this.#pings += 1;
      await vi.waitFor(
        () => {
          if (this.device.texts.filter((text) => PONG.test(text)).length < this.#pings) {
            throw new Error("pings not answered yet");
          }
        },
        { timeout: WAIT_MS },
      );
      for (; this.#taken < this.device.texts.length; this.#taken++) {
        const text = this.device.texts[this.#taken] ?? "";
        if (decodeServerFrame(text).ok) {
          this.apply(this.session.received(text));
        }
      }
      if (this.#sent === sent) {
        return;
      }
    }
  }
}

async function client(userId: string): Promise<Client> {
  const opened = new Client(await connect(userId));
  await opened.settle();
  return opened;
}

describe("two devices of one account, through the shared session", () => {
  it("shows a view one set to a device that opens afterwards, and a view it sets back to the first", async () => {
    const userId = `prefs-two-${crypto.randomUUID()}`;
    const a = await client(userId);
    // the sync of a connection of the switch's minor always holds a record, empty before any device sets one
    expect(a.session.prefsView).toEqual({});
    a.apply(a.session.setPrefs({ mepediaGraph: "facts" }));
    await a.settle();
    expect(a.session.prefsView).toEqual({ mepediaGraph: "facts" });
    expect(a.session.prefsRecord).toMatchObject({ mepediaGraph: "facts" });

    // a new device: told nothing but the hello
    const b = await client(userId);
    expect(b.session.prefsView).toEqual({ mepediaGraph: "facts" });
    expect(b.events).toContainEqual({ kind: "prefs", prefs: expect.objectContaining({ mepediaGraph: "facts" }) });

    b.apply(b.session.setPrefs({ mepediaGraph: "pages" }));
    await b.settle();
    await a.settle();
    expect(a.session.prefsView).toEqual({ mepediaGraph: "pages" });
    expect(b.session.prefsView).toEqual({ mepediaGraph: "pages" });
    expect((await client(userId)).session.prefsView).toEqual({ mepediaGraph: "pages" });
  });

  it("holds a connection below the minor out of it: nothing is sent and nothing breaks", async () => {
    const userId = `prefs-old-session-${crypto.randomUUID()}`;
    const current = await client(userId);
    current.apply(current.session.setPrefs({ mepediaGraph: "facts" }));
    await current.settle();
    const device = await connect(userId);
    device.send({ type: "hello", minor: PREFS_MINOR - 1, afterSeq: 0, client: "test/1.0" });
    const sync = await device.drain();
    expect(sync.map((frame) => frame.type)).toContain("welcome");
    expect(prefsOf(sync)).toEqual([]);
    expect(current.session.prefsView).toEqual({ mepediaGraph: "facts" });
  });

  it("takes no refused value: another device still reads the view that was kept", async () => {
    const userId = `prefs-away-${crypto.randomUUID()}`;
    const a = await client(userId);
    a.apply(a.session.setPrefs({ mepediaGraph: "facts" }));
    await a.settle();
    const refused = await connect(userId);
    refused.send({ type: "hello", minor: PREFS_MINOR, afterSeq: 0, client: "test/1.0" });
    await refused.drain();
    refused.sendText(JSON.stringify({ v: 1, type: "prefs_set", mepediaGraph: "timeline" }));
    await refused.until((frame) => frame.type === "error");
    expect((await client(userId)).session.prefsView).toEqual({ mepediaGraph: "facts" });
  });
});
