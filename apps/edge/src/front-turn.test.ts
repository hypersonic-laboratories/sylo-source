import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { DEFAULT_INBOX } from "@sylo/loop/inbox";
import { withoutKept } from "@sylo/loop/on-file";
import { type ScriptedModel, scriptedModel, textOf } from "@sylo/loop/testing";
import { NOTICES } from "@sylo/loop/turns";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { syloStub } from "./sylo.ts";
import { type Arrival, connect, type Device } from "./test-device.ts";
import { PAST_HOLD } from "./test-replied.ts";

afterEach(() => {
  vi.useRealTimers();
});

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Your Sylo's turns call a scripted model instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

function use(scripted: ScriptedModel): ScriptedModel {
  model.streamFn = scripted.streamFn;
  return scripted;
}

function isReply(frame: ServerFrame): boolean {
  return frame.type === "message" && frame.from === "sylo";
}

function replies(device: Device): string[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.from === "sylo" ? [frame.text] : []));
}

function presences(device: Device): string[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "presence" ? [frame.state] : []));
}

/** Waits until presence has gone from `thinking` back to `idle` `turns` times, and returns the last of those arrivals. */
function turnsEnded(device: Device, turns: number): Promise<Arrival> {
  return vi.waitFor(
    () => {
      const states = device.arrivals.filter(({ frame }) => frame.type === "presence");
      const ends = states.filter((arrival, index) => isState(arrival.frame, "idle") && isState(states[index - 1]?.frame, "thinking"));
      const end = ends[turns - 1];
      if (end === undefined) {
        throw new Error(`${ends.length} of ${turns} turns ended`);
      }
      return end;
    },
    { timeout: 5000 },
  );
}

function isState(frame: ServerFrame | undefined, state: string): boolean {
  return frame?.type === "presence" && frame.state === state;
}

function personTexts(scripted: ScriptedModel, call: number): string[] {
  // What the turn adds after the person's last message (the memory brief, the time) comes after a blank line; these tests are about the one line they typed.
  return (scripted.calls[call]?.messages ?? [])
    .filter((message) => message.role === "user")
    .map((message) => withoutKept(textOf(message)).split("\n\n")[0] ?? "");
}

/** When the object has asked to be woken next. */
function alarmAt(userId: string): Promise<number | null> {
  return runInDurableObject(syloStub(env, userId), (_instance, state) => state.storage.getAlarm());
}

/** The object's alarm runs now, as the runtime would at the time the batch was due, and returns once every turn it started has ended. */
function alarm(userId: string): Promise<void> {
  return runInDurableObject(syloStub(env, userId), async (instance) => {
    await instance.alarm();
  });
}

describe("your Sylo's front turn", () => {
  it("acknowledges every message at once while a turn is mid-reply, and answers them together in the next turn", async () => {
    const holding = Promise.withResolvers<void>();
    const scripted = use(scriptedModel([{ text: [`${PAST_HOLD}Let me think about your week.`], hold: holding.promise }], { text: ["Noted, all five."] }));
    const device = await connect("ack-while-busy");
    await device.open();
    device.send({ type: "send", clientMessageId: "ask", text: "Plan my week" });
    // (a turn holds a reply's words until it ends, so the model's call is seen to have begun, not its words)
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(1), { timeout: 5000 });
    for (let index = 1; index <= 5; index++) {
      device.send({ type: "send", clientMessageId: `more-${index}`, text: `And thing ${index}` });
      // The object handles frames one at a time, so the pong of the ping sent next comes once this message's handling is done. An ack that
      // waited for slower work (a batch closing, an alarm, the turn) would come after it, and one that waited on the held turn never: so the
      // check is that the ack is part of the frame's own handling, however busy the machine running the test is.
      const handled = await device.drain();
      expect(handled).toContainEqual(expect.objectContaining({ type: "ack", clientMessageId: `more-${index}` }));
    }
    // The model is still holding its reply: every ack came while the turn was blocked.
    expect(replies(device)).toEqual([]);
    expect(presences(device).at(-1)).toBe("thinking");
    holding.resolve();
    await turnsEnded(device, 2);
    expect(replies(device)).toEqual([`${PAST_HOLD}Let me think about your week.`, "Noted, all five."]);
    expect(personTexts(scripted, 1).slice(-5)).toEqual(["And thing 1", "And thing 2", "And thing 3", "And thing 4", "And thing 5"]);
    expect(scripted.calls).toHaveLength(2);
  });

  it("turns a burst of three messages while idle into one turn, and presence follows it", async () => {
    const scripted = use(scriptedModel([{ text: ["All three, noted."] }]));
    const device = await connect("burst");
    await device.open();
    device.send(
      { type: "send", clientMessageId: "one", text: "Dinner Friday?" },
      { type: "send", clientMessageId: "two", text: "For four" },
      { type: "send", clientMessageId: "three", text: "Near the office" },
    );
    await turnsEnded(device, 1);
    expect(scripted.calls).toHaveLength(1);
    expect(personTexts(scripted, 0)).toEqual(["Dinner Friday?", "For four", "Near the office"]);
    expect(presences(device)).toEqual(["idle", "thinking", "idle"]);
    // The reply is committed before presence leaves thinking, which is what a client waiting for the reply looks for.
    const reply = device.arrivals.findIndex(({ frame }) => isReply(frame));
    const idle = device.arrivals.findLastIndex(({ frame }) => frame.type === "presence" && frame.state === "idle");
    expect(reply).toBeGreaterThan(-1);
    expect(reply).toBeLessThan(idle);
  });

  it("holds a batch while the person is typing", async () => {
    // The batch's clock is the object's `Date.now`, so the test moves it by hand: how long the machine takes between steps changes nothing.
    // (Real pauses did: typing is held at most `typingMaxMs` after the message, so a busy machine closed the batch before the second message.)
    const scripted = use(scriptedModel([{ text: ["Got both."] }]));
    const device = await connect("typing");
    await device.open();
    const start = Date.now();
    vi.setSystemTime(start);
    device.send({ type: "send", clientMessageId: "one", text: "Can you find" });
    await device.drain();
    vi.setSystemTime(start + 300);
    device.send({ type: "typing" });
    await device.drain();
    // The quiet that closes a batch is over at 400 ms, but they typed at 300: the object asks to be woken for the batch once their typing has
    // gone quiet (and a wake of its own may move that later, never earlier). A hold that did not work would have the alarm set for 400 ms,
    // overdue now, and start the turn on it.
    vi.setSystemTime(start + 700);
    await vi.waitFor(async () => expect((await alarmAt("typing")) ?? 0).toBeGreaterThanOrEqual(start + 300 + DEFAULT_INBOX.typingMs), { timeout: 3000 });
    expect(scripted.calls).toHaveLength(0);
    expect(presences(device)).toEqual(["idle"]);
    device.send({ type: "send", clientMessageId: "two", text: "a dentist near me" });
    await device.drain();
    // Then they stop: the quiet after the last message closes the batch, and both go in one turn.
    vi.setSystemTime(start + 700 + DEFAULT_INBOX.quietMs);
    await alarm("typing");
    vi.useRealTimers();
    await turnsEnded(device, 1);
    expect(scripted.calls).toHaveLength(1);
    expect(personTexts(scripted, 0)).toEqual(["Can you find", "a dentist near me"]);
  });

  it("stops a reply mid-stream promptly, and the next message starts a fresh turn", async () => {
    const scripted = use(scriptedModel([{ text: [`${PAST_HOLD}Here is a very long`], stall: true }], { text: ["The short version."] }));
    const device = await connect("stopping");
    await device.open();
    device.send({ type: "send", clientMessageId: "ask", text: "Tell me everything" });
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(1), { timeout: 5000 });
    const stoppedAt = performance.now();
    device.send({ type: "stop" });
    const idle = await turnsEnded(device, 1);
    expect(idle.at - stoppedAt).toBeLessThan(1000);
    expect(replies(device)).toEqual([`${PAST_HOLD}Here is a very long`]);
    device.send({ type: "send", clientMessageId: "again", text: "Just the short version" });
    await turnsEnded(device, 2);
    expect(replies(device)).toEqual([`${PAST_HOLD}Here is a very long`, "The short version."]);
    expect(personTexts(scripted, 1)).toEqual(["Tell me everything", "Just the short version"]);
  });

  it("ends a failed turn with one message in your Sylo's voice", async () => {
    // Tried once more before the person hears anything.
    use(scriptedModel([{ fail: true }, { fail: true }]));
    const device = await connect("failing");
    await device.open();
    device.send({ type: "send", clientMessageId: "ask", text: "What's on tomorrow?" });
    await turnsEnded(device, 1);
    expect(replies(device)).toEqual([NOTICES.unanswered]);
  });

  it("sends a reply written in paragraphs as one message, blank lines kept", async () => {
    use(scriptedModel([{ text: ["Found two.\n\nThe first is at 7.", "\n\nWant me to book it?"] }]));
    const device = await connect("paragraphs");
    await device.open();
    device.send({ type: "send", clientMessageId: "ask", text: "Any tables tonight?" });
    await turnsEnded(device, 1);
    expect(replies(device)).toEqual(["Found two.\n\nThe first is at 7.\n\nWant me to book it?"]);
    const seqs = device.arrivals.flatMap(({ frame }) => (frame.type === "message" ? [frame.seq] : []));
    expect(seqs).toEqual([1, 2]);
  });

  it("answers in the side thread of the message it takes, streaming there too, and back in the main thread for the next", async () => {
    const scripted = use(scriptedModel([{ text: ["Two of them do."] }, { text: ["Sure."] }, { text: ["One of them."] }]));
    const device = await connect(`threads-${crypto.randomUUID()}`);
    await device.open();
    device.send({ type: "send", clientMessageId: "side", text: "Which take my insurance?", thread: "side-dentist" });
    await turnsEnded(device, 1);
    device.send({ type: "send", clientMessageId: "main", text: "Thanks" });
    await turnsEnded(device, 2);
    const placed = device.arrivals.flatMap(({ frame }) => {
      if (frame.type === "message") {
        return [[frame.from, frame.text, frame.thread]];
      }
      return frame.type === "delta" ? [["delta", frame.text, frame.thread]] : [];
    });
    expect(placed).toEqual([
      ["person", "Which take my insurance?", "side-dentist"],
      ["delta", "Two of them do.", "side-dentist"],
      ["sylo", "Two of them do.", "side-dentist"],
      ["person", "Thanks", undefined],
      ["delta", "Sure.", undefined],
      ["sylo", "Sure.", undefined],
    ]);
    // each turn reads its own thread: the main thread's turn sees none of the side thread's exchange
    expect(personTexts(scripted, 1)).toEqual(["Thanks"]);
    device.send({ type: "send", clientMessageId: "side-again", text: "And on Saturdays?", thread: "side-dentist" });
    await turnsEnded(device, 3);
    // and the side thread's next turn reads its own exchange back from the store, the main thread's left out
    expect(personTexts(scripted, 2)).toEqual(["Which take my insurance?", "And on Saturdays?"]);
  });
});
