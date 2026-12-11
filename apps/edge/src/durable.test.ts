import { abortAllDurableObjects, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { Turns } from "@sylo/loop/chats";
import { DEFAULT_INBOX } from "@sylo/loop/inbox";
import { type ScriptedModel, scriptedModel, textOf } from "@sylo/loop/testing";
import { FRONT_TURN_KEY } from "@sylo/loop/turns";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { encodeClientFrame } from "@sylo/protocol/client/codec";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";
import { BoxLife } from "./box/life.ts";
import { BACKGROUND_FLOOR_MS } from "./object-limits.ts";
import { ArticlesDesk } from "./page-articles.ts";
import { PlainStore } from "./plain-store.ts";
import { SweepDesk } from "./sweep-desk.ts";
import { PASS_RETRY_MS, syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";
import { PAST_HOLD } from "./test-replied.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Your Sylo's turns call a scripted model instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

// These tests restart objects and wait on alarms, so they get room under load: a test cut short leaves its object calling the next one's model.
const WAIT_MS = 20_000;
const TEST_MS = 40_000;

function use(scripted: ScriptedModel | undefined): ScriptedModel | undefined {
  model.streamFn = scripted?.streamFn;
  return scripted;
}

function isReply(frame: ServerFrame, text: string): boolean {
  return frame.type === "message" && frame.from === "sylo" && frame.text === text;
}

/** Waits until the latest presence a device got is `idle` after it was `thinking`: the turn has ended. */
function turnEnded(device: Device): Promise<void> {
  return vi.waitFor(
    () => {
      const states = device.arrivals.flatMap(({ frame }) => (frame.type === "presence" ? [frame.state] : []));
      if (states.at(-1) !== "idle" || !states.includes("thinking")) {
        throw new Error("the turn hasn't ended");
      }
    },
    { timeout: WAIT_MS },
  );
}

interface Stored {
  readonly notes: number;
  readonly said: string[];
  readonly pending: number;
  readonly checkpoint: boolean;
  readonly alarm: number | null;
}

function stored(userId: string): Promise<Stored> {
  return runInDurableObject(syloStub(env, userId), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local");
    const transcript = await store.transcript.latest(0, 100);
    return {
      notes: (await store.notes.list({ limit: 50, offset: 0 })).length,
      said: transcript.flatMap((message) => (message.from === "sylo" ? [message.text] : [])),
      pending: (await store.queue.pending()).length,
      checkpoint: (await store.checkpoints.get(FRONT_TURN_KEY)) !== undefined,
      alarm: await state.storage.getAlarm(),
    };
  });
}

describe("your Sylo's turns, driven by alarms", () => {
  it("restarted mid-reply, carries the turn on from its checkpoint, and doesn't run its command again", {
    timeout: TEST_MS,
  }, async () => {
    use(
      scriptedModel([
        { text: ["Saved it."], commands: ['sylo note add --text "Dentist on Friday"'] },
        { text: [`${PAST_HOLD}Next, your`], stall: true },
      ]),
    );
    const device = await connect("restarted");
    // A reply streams as it is written but its commit waits for the claim check, so only a connection that can take a reply back (`delta_replace`) is sent its words.
    await device.open(0, CAPS_MINOR, "test/1.0", ["delta_replace"]);
    device.send({ type: "send", clientMessageId: "ask", text: "Remember the dentist, then plan my week" });
    // ("Saved it." beside the command is a step, not a message)
    await device.until((frame) => frame.type === "delta" && frame.text.startsWith(PAST_HOLD));
    expect(await stored("restarted")).toMatchObject({ notes: 1, said: [], checkpoint: true });

    // A deploy: the object restarts, and what it held in memory is gone with its connections. The model answers differently this time.
    const after = use(scriptedModel([{ text: ["Next, your week looks clear."] }]));
    await abortAllDurableObjects();
    const again = await connect("restarted");
    const sync = await again.open(1, CAPS_MINOR, "test/1.0", ["delta_replace"]);
    // The restarted object carries the turn on itself, with no device and no alarm (`restart-drive.test.ts`), so the device finds the rest of the reply in
    // its sync or as a live frame right after it, according to when it connected; nothing of the first words is a message (they were progress), and the turn's end follows the reply.
    expect(sync.flatMap((frame) => (frame.type === "message" ? [frame.text] : [])).filter((text) => text !== "Next, your week looks clear.")).toEqual([]);
    await again.until((frame) => isReply(frame, "Next, your week looks clear."), WAIT_MS);
    await vi.waitFor(
      () => {
        const frames = again.arrivals.map(({ frame }) => frame);
        const replyAt = frames.findIndex((frame) => isReply(frame, "Next, your week looks clear."));
        expect(frames.findLastIndex((frame) => frame.type === "presence" && frame.state === "idle")).toBeGreaterThan(replyAt);
        expect(frames.filter((frame) => frame.type === "presence").at(-1)).toMatchObject({ state: "idle" });
      },
      { timeout: WAIT_MS },
    );
    await vi.waitFor(async () => expect(await stored("restarted")).toMatchObject({ pending: 0, checkpoint: false }), { timeout: WAIT_MS });

    expect(await stored("restarted")).toMatchObject({ notes: 1, said: ["Next, your week looks clear."], pending: 0, checkpoint: false });
    expect(after?.calls).toHaveLength(1);
    const resumedCall = after?.calls[0]?.messages ?? [];
    expect(resumedCall.filter((message) => message.role === "toolResult").map(textOf)).toEqual(["Saved."]);
    expect(JSON.stringify(resumedCall)).toContain("Saved.");
  });

  it("is safe to retry an alarm: a retry joins the drive in progress, and one after the turn finds nothing to do", { timeout: TEST_MS }, async () => {
    const holding = Promise.withResolvers<void>();
    const scripted = use(scriptedModel([{ commands: ['sylo note add --text "Call Ana"'] }, { text: ["Noted."], hold: holding.promise }]));
    const device = await connect("retried");
    await device.open();
    device.send({ type: "send", clientMessageId: "ask", text: "Remind me to call Ana" });
    await vi.waitFor(() => expect(scripted?.calls).toHaveLength(2), { timeout: WAIT_MS });
    const stub = syloStub(env, "retried");
    const retry = runInDurableObject(stub, (instance) => instance.alarm({ isRetry: true, retryCount: 1, scheduledTime: Date.now() }));
    holding.resolve();
    await retry;
    await turnEnded(device);
    await runInDurableObject(stub, (instance) => instance.alarm({ isRetry: true, retryCount: 2, scheduledTime: Date.now() }));
    await device.drain();
    expect(scripted?.calls).toHaveLength(2);
    expect(await stored("retried")).toMatchObject({ notes: 1, said: ["Noted."], pending: 0, checkpoint: false });
  });

  it("runs the background passes when a drive fails, then fails the alarm so the runtime retries it", { timeout: TEST_MS }, async () => {
    use(scriptedModel([]));
    const device = await connect("drive-failed");
    await device.open();
    const failed = vi.spyOn(Turns.prototype, "drive").mockRejectedValueOnce(new Error("the drive failed"));
    const swept = vi.spyOn(SweepDesk.prototype, "alarm");
    const written = vi.spyOn(ArticlesDesk.prototype, "alarm");
    const alarm = runInDurableObject(syloStub(env, "drive-failed"), (instance) => instance.alarm({ isRetry: false, retryCount: 0, scheduledTime: Date.now() }));
    await expect(alarm).rejects.toThrow("the drive failed");
    expect(failed).toHaveBeenCalled();
    expect(swept).toHaveBeenCalledTimes(1);
    expect(written).toHaveBeenCalledTimes(1);
    for (const spy of [failed, swept, written]) {
      spy.mockRestore();
    }
    await device.drain();
  });

  it("throws the drive's own failure when a pass fails after it, and runs the passes after that one", { timeout: TEST_MS }, async () => {
    use(scriptedModel([]));
    const device = await connect("drive-and-pass-failed");
    await device.open();
    const failed = vi.spyOn(Turns.prototype, "drive").mockRejectedValueOnce(new Error("the drive failed"));
    const swept = vi.spyOn(SweepDesk.prototype, "alarm").mockRejectedValueOnce(new Error("the sweep failed"));
    const written = vi.spyOn(ArticlesDesk.prototype, "alarm");
    const alarm = runInDurableObject(syloStub(env, "drive-and-pass-failed"), (instance) =>
      instance.alarm({ isRetry: false, retryCount: 0, scheduledTime: Date.now() }),
    );
    await expect(alarm).rejects.toThrow("the drive failed");
    expect(swept).toHaveBeenCalledTimes(1);
    expect(written).toHaveBeenCalledTimes(1);
    for (const spy of [failed, swept, written]) {
      spy.mockRestore();
    }
    await device.drain();
  });

  it("doesn't fail the alarm for a pass that failed alone, so the runtime's retries don't count it, and asks for the passes again, at the background floor", {
    timeout: TEST_MS,
  }, async () => {
    use(scriptedModel([]));
    const device = await connect("pass-failed");
    await device.open();
    const swept = vi.spyOn(SweepDesk.prototype, "alarm").mockRejectedValueOnce(new Error("the sweep failed"));
    const written = vi.spyOn(ArticlesDesk.prototype, "alarm");
    const { alarm, before } = await runInDurableObject(syloStub(env, "pass-failed"), async (instance, state) => {
      await state.storage.deleteAlarm();
      const started = Date.now();
      await instance.alarm({ isRetry: false, retryCount: 0, scheduledTime: started });
      return { alarm: await state.storage.getAlarm(), before: started };
    });
    expect(swept).toHaveBeenCalledTimes(1);
    expect(written).toHaveBeenCalledTimes(1);
    expect(alarm).not.toBeNull();
    // a failing pass is background work: its retry waits for the floor, however short the ladder's first step
    expect(alarm ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(Date.now() + Math.max(PASS_RETRY_MS[0] ?? 0, BACKGROUND_FLOOR_MS));
    expect(alarm ?? 0).toBeGreaterThanOrEqual(before + BACKGROUND_FLOOR_MS);
    for (const spy of [swept, written]) {
      spy.mockRestore();
    }
    await device.drain();
  });

  it("starts a message's turn inside an alarm that still waits on the browser box, instead of after it", { timeout: TEST_MS }, async () => {
    use(scriptedModel([{ text: ["Right here."] }]));
    const device = await connect("box-waits");
    await device.open();
    const box = Promise.withResolvers<void>();
    const held = vi.spyOn(BoxLife.prototype, "alarm").mockReturnValue(box.promise);
    const stub = syloStub(env, "box-waits");
    // No other alarm may come due meanwhile: the turn can start only inside the one running.
    await runInDurableObject(stub, (_instance, state) => {
      Object.defineProperty(state.storage, "setAlarm", { configurable: true, value: () => Promise.resolve() });
    });
    const alarm = runInDurableObject(stub, (instance) => instance.alarm({ isRetry: false, retryCount: 0, scheduledTime: Date.now() }));
    await vi.waitFor(() => expect(held).toHaveBeenCalled());
    device.send({ type: "send", clientMessageId: "while", text: "Are you there?" });
    await device.until((frame) => isReply(frame, "Right here."), WAIT_MS);
    box.resolve();
    await alarm;
    held.mockRestore();
    await runInDurableObject(stub, (_instance, state) => {
      Reflect.deleteProperty(state.storage, "setAlarm");
    });
  });

  it("acknowledges a message and sets the alarm for when its batch closes, without calling the model in the frame's handler", async () => {
    const scripted = use(scriptedModel([{ text: ["Hello."] }]));
    const device = await connect("admitted");
    await device.open();
    // The frame is handled and the alarm read in one invocation of the object, so the alarm can't have fired in between.
    const seen = await runInDurableObject(syloStub(env, "admitted"), async (instance, state) => {
      const [socket] = state.getWebSockets();
      if (socket === undefined) {
        throw new Error("no connection");
      }
      await instance.webSocketMessage(socket, encodeClientFrame({ type: "send", clientMessageId: "hi", text: "Hi" }));
      const calls = scripted?.calls.length;
      const alarm = await vi.waitFor(async () => {
        const set = await state.storage.getAlarm();
        if (set === null) {
          throw new Error("no alarm yet");
        }
        return set;
      });
      return { calls, alarm };
    });
    const { frame } = await device.until((arrived) => arrived.type === "ack");
    expect(seen.calls).toBe(0);
    expect(frame.type === "ack" && seen.alarm === frame.at + DEFAULT_INBOX.quietMs).toBe(true);
    await device.until((arrived) => isReply(arrived, "Hello."), WAIT_MS);
  });

  it("sets the alarm on the next message when setting it failed before", async () => {
    use(undefined);
    const device = await connect("unset");
    await device.open();
    const alarm = await runInDurableObject(syloStub(env, "unset"), async (instance, state) => {
      const [socket] = state.getWebSockets();
      if (socket === undefined) {
        throw new Error("no connection");
      }
      const setAlarm = state.storage.setAlarm.bind(state.storage);
      let failures = 1;
      Object.defineProperty(state.storage, "setAlarm", {
        configurable: true,
        value: (at: number) => (failures-- > 0 ? Promise.reject(new Error("storage unavailable")) : setAlarm(at)),
      });
      await instance.webSocketMessage(socket, encodeClientFrame({ type: "send", clientMessageId: "first", text: "Hi" }));
      await vi.waitFor(() => expect(failures).toBe(0));
      await instance.webSocketMessage(socket, encodeClientFrame({ type: "send", clientMessageId: "second", text: "Still there?" }));
      return vi.waitFor(async () => {
        const set = await state.storage.getAlarm();
        if (set === null) {
          throw new Error("no alarm yet");
        }
        return set;
      });
    });
    expect(alarm).toBeTypeOf("number");
  });

  it("finds the person's messages waiting when it starts, and sets an alarm to answer them", async () => {
    use(undefined);
    const stub = syloStub(env, "waiting");
    await runInDurableObject(stub, async (_instance, state) => {
      await new PlainStore(state.storage, "local").transcript.admit({ from: "person", text: "Still there?", clientMessageId: "ask" }, Date.now());
      await state.storage.deleteAlarm();
    });
    await abortAllDurableObjects();
    expect((await stored("waiting")).alarm).not.toBeNull();
  });
});
