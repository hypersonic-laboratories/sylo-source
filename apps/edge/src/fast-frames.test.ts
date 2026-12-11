import type { StreamFn } from "@sylo/loop/agent-run";
import { isIntakeCall, type ScriptedModel, scriptedModel } from "@sylo/loop/testing";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mayBeStop } from "./fast-frames.ts";
import { MessagesAroundDesk } from "./messages-around.ts";
import { connect } from "./test-device.ts";
import { PAST_HOLD } from "./test-replied.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Your Sylo's turns call a scripted model instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

function use(scripted: ScriptedModel): ScriptedModel {
  model.streamFn = scripted.streamFn;
  return scripted;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("which frames are read ahead of the queue", () => {
  it("takes the stop of a turn and the stop of a run", () => {
    expect(mayBeStop('{"v":1,"type":"stop"}')).toBe(true);
    expect(mayBeStop('{"v":1,"type":"stop","runId":"run-1"}')).toBe(true);
    expect(mayBeStop(`{"v":1,"type":"stop","runId":"${"r".repeat(64)}"}`)).toBe(true);
  });

  it("looks at nothing else, whatever its words, or too long to be one", () => {
    expect(mayBeStop('{"v":1,"type":"ping"}')).toBe(false);
    expect(mayBeStop('{"v":1,"type":"typing"}')).toBe(false);
    expect(mayBeStop(`{"v":1,"type":"send","clientMessageId":"m1","text":"${"stop ".repeat(60)}"}`)).toBe(false);
    expect(mayBeStop(new TextEncoder().encode('{"v":1,"type":"stop"}').buffer as ArrayBuffer)).toBe(false);
    // short enough to be looked at: the decoder, not the look, says it is no stop, and it then queues like any frame
    expect(mayBeStop('{"v":1,"type":"send","clientMessageId":"m1","text":"stop"}')).toBe(true);
  });
});

describe("a stop does not wait for the frames before it", () => {
  it("cancels the model's stream at once while an earlier frame still holds the queue", { timeout: 25_000 }, async () => {
    const scripted = scriptedModel([{ text: [`${PAST_HOLD}Here is a very long`], stall: true }]);
    const seen = { streams: 0, aborted: false };
    model.streamFn = (...args) => {
      // The plan of the message's first words is a call of its own before the turn's: the stream here is the turn's.
      if (!isIntakeCall(args[1].messages)) {
        seen.streams += 1;
        args[2]?.signal?.addEventListener("abort", () => {
          seen.aborted = true;
        });
      }
      return scripted.streamFn(...args);
    };
    const device = await connect("stop-lane");
    await device.open(0, 40);
    device.send({ type: "send", clientMessageId: "ask", text: "Tell me everything" });
    // (a turn holds a reply's words until it ends, so the model's stream is seen to have begun, not its words)
    await vi.waitFor(() => expect(seen.streams).toBe(1), { timeout: 15_000 });
    expect(seen).toEqual({ streams: 1, aborted: false });

    // A read of older messages that waits for as long as the test says holds the queue (as a slow read would).
    const release = Promise.withResolvers<void>();
    const real = MessagesAroundDesk.prototype.read;
    const around = vi.spyOn(MessagesAroundDesk.prototype, "read").mockImplementation(async function (
      this: MessagesAroundDesk,
      ...args: Parameters<typeof real>
    ) {
      await release.promise;
      return real.apply(this, args);
    });
    device.send({ type: "messages_around", requestId: "slow", seq: 1, before: 1, after: 1 });
    await vi.waitFor(() => expect(around).toHaveBeenCalled());

    device.send({ type: "stop" });
    // The stream is cancelled while the frame ahead of the stop has not ended: the stop never waited for the queue.
    await vi.waitFor(() => expect(seen.aborted).toBe(true), { timeout: 1000 });
    expect(device.arrivals.some(({ frame }) => frame.type === "messages_page")).toBe(false);

    release.resolve();
    await device.until((frame) => frame.type === "messages_page");
  });
});

describe("a connection's hello does not wait behind a frame that holds the queue", () => {
  it("opens a new connection within about a second while an earlier frame waits on a stalled upstream", async () => {
    use(scriptedModel([]));
    const first = await connect("hello-lane");
    await first.open(0, 40);
    // A read of older messages that waits until the test lets it go holds the queue, as a frame waiting on an upstream that never answers would.
    const release = Promise.withResolvers<void>();
    const real = MessagesAroundDesk.prototype.read;
    const around = vi.spyOn(MessagesAroundDesk.prototype, "read").mockImplementation(async function (
      this: MessagesAroundDesk,
      ...args: Parameters<typeof real>
    ) {
      await release.promise;
      return real.apply(this, args);
    });
    first.send({ type: "messages_around", requestId: "slow", seq: 1, before: 1, after: 1 });
    await vi.waitFor(() => expect(around).toHaveBeenCalled());

    const started = Date.now();
    const second = await connect("hello-lane");
    expect(Date.now() - started).toBeLessThan(1000);
    second.send({ type: "hello", minor: 40, afterSeq: 0, client: "test/1.0" });
    await second.until((frame) => frame.type === "welcome", 3000);
    // The hello waited for the queue's holder only as long as it takes to tell a slow frame (a second), never for the frame to end.
    expect(Date.now() - started).toBeLessThan(2500);
    expect(first.arrivals.some(({ frame }) => frame.type === "messages_page")).toBe(false);

    release.resolve();
    await first.until((frame) => frame.type === "messages_page");
    // The new connection is open: its frames are answered in order like any other's.
    second.send({ type: "messages_around", requestId: "after", seq: 1, before: 1, after: 1 });
    await second.until((frame) => frame.type === "messages_page");
  });

  it("lets another connection's frames go once a frame has held the queue ten seconds, and keeps the holder's connection in order", {
    timeout: 25_000,
  }, async () => {
    use(scriptedModel([]));
    const first = await connect("held-lane");
    await first.open(0, 40);
    const release = Promise.withResolvers<void>();
    const real = MessagesAroundDesk.prototype.read;
    vi.spyOn(MessagesAroundDesk.prototype, "read").mockImplementation(async function (this: MessagesAroundDesk, ...args: Parameters<typeof real>) {
      if (args[1].requestId === "stalled") {
        await release.promise;
      }
      return real.apply(this, args);
    });
    first.send({ type: "messages_around", requestId: "stalled", seq: 1, before: 1, after: 1 });
    first.send({ type: "messages_around", requestId: "next", seq: 1, before: 1, after: 1 });
    const second = await connect("held-lane");
    second.send({ type: "hello", minor: 40, afterSeq: 0, client: "test/1.0" });
    await second.until((frame) => frame.type === "welcome", 3000);
    const started = Date.now();
    second.send({ type: "messages_around", requestId: "other", seq: 1, before: 1, after: 1 });
    const page = (requestId: string) => (frame: ServerFrame) => frame.type === "messages_page" && frame.requestId === requestId;
    await second.until(page("other"), 15_000);
    expect(Date.now() - started).toBeLessThan(12_000);
    // The holder's own connection is still in order: its next frame waits for the one that holds the queue.
    expect(first.arrivals.some(({ frame }) => frame.type === "messages_page")).toBe(false);

    release.resolve();
    const stalled = await first.until(page("stalled"));
    const next = await first.until(page("next"));
    expect(first.arrivals.indexOf(stalled)).toBeLessThan(first.arrivals.indexOf(next));
  });

  it("lets the person's next message go within a second behind a held frame of its own connection, while their other frames keep their order", {
    timeout: 25_000,
  }, async () => {
    use(scriptedModel([{ text: ["Hi."] }]));
    const device = await connect("held-send-lane");
    await device.open(0, 40);
    const release = Promise.withResolvers<void>();
    const real = MessagesAroundDesk.prototype.read;
    vi.spyOn(MessagesAroundDesk.prototype, "read").mockImplementation(async function (this: MessagesAroundDesk, ...args: Parameters<typeof real>) {
      if (args[1].requestId === "stalled") {
        await release.promise;
      }
      return real.apply(this, args);
    });
    device.send({ type: "messages_around", requestId: "stalled", seq: 1, before: 1, after: 1 });
    device.send({ type: "messages_around", requestId: "after", seq: 1, before: 1, after: 1 });
    const sentAt = Date.now();
    device.send({ type: "send", clientMessageId: "next", text: "Hello" });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo", 8_000);
    expect(Date.now() - sentAt).toBeLessThan(6_000);
    // Their other frame, sent before the message, still waits for the frame ahead of it.
    expect(device.arrivals.some(({ frame }) => frame.type === "messages_page")).toBe(false);
    release.resolve();
    await device.until((frame) => frame.type === "messages_page" && frame.requestId === "after");
  });

  it("keeps a hello in its turn behind a frame that is only briefly ahead", async () => {
    use(scriptedModel([]));
    const first = await connect("hello-in-turn");
    await first.open(0, 40);
    const release = Promise.withResolvers<void>();
    const real = MessagesAroundDesk.prototype.read;
    const around = vi.spyOn(MessagesAroundDesk.prototype, "read").mockImplementation(async function (
      this: MessagesAroundDesk,
      ...args: Parameters<typeof real>
    ) {
      await release.promise;
      return real.apply(this, args);
    });
    first.send({ type: "messages_around", requestId: "brief", seq: 1, before: 1, after: 1 });
    await vi.waitFor(() => expect(around).toHaveBeenCalled());
    const second = await connect("hello-in-turn");
    second.send({ type: "hello", minor: 40, afterSeq: 0, client: "test/1.0" });
    await scheduler.wait(200);
    release.resolve();
    const page = await first.until((frame) => frame.type === "messages_page");
    const welcome = await second.until((frame) => frame.type === "welcome");
    // Under the second a hello waits for: answered after the frame ahead of it, in order.
    expect(welcome.at).toBeGreaterThanOrEqual(page.at);
  });
});
