import type { StreamFn } from "@sylo/loop/agent-run";
import { type ScriptedModel, scriptedModel } from "@sylo/loop/testing";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import type { PresenceFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connect, type Device } from "./test-device.ts";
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

const SIDE = "side-1";

function repliesIn(device: Device, thread: string | undefined): string[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.from === "sylo" && frame.thread === thread ? [frame.text] : []));
}

function presences(device: Device): PresenceFrame[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "presence" ? [frame] : []));
}

function isSideReply(frame: ServerFrame): boolean {
  return frame.type === "message" && frame.from === "sylo" && frame.thread === SIDE;
}

/** The device opened as a client that speaks `chat_turns`, or as one that does not; both watch a reply as it is written (`delta_replace`), which streams to no other. */
async function opened(userId: string, speaks: boolean): Promise<Device> {
  const device = await connect(userId);
  await device.open(0, CAPS_MINOR, "test/1.0", speaks ? ["chat_turns", "delta_replace"] : ["delta_replace"]);
  return device;
}

describe("each chat runs its own turn", () => {
  it("answers a side chat while the main chat's turn hangs, with no line about waiting", async () => {
    const hanging = Promise.withResolvers<void>();
    const scripted = use(scriptedModel([{ text: [`${PAST_HOLD}Reading it all.`], hold: hanging.promise }, { text: ["51."] }], { text: ["Done reading."] }));
    const device = await opened("b-while-a-hangs", true);
    device.send({ type: "send", clientMessageId: "long", text: "Compare every site" });
    await device.until((frame) => frame.type === "delta");
    device.send({ type: "send", clientMessageId: "quick", text: "what is 17 times 3", thread: SIDE });
    await device.until(isSideReply);
    // The main chat's model is still holding: the side chat was answered beside it, not after it.
    expect(repliesIn(device, undefined)).toEqual([]);
    expect(repliesIn(device, SIDE)).toEqual(["51."]);
    expect(device.arrivals.some(({ frame }) => frame.type === "message" && frame.from === "sylo" && /another chat/iu.test(frame.text))).toBe(false);
    hanging.resolve();
    await vi.waitFor(() => expect(repliesIn(device, undefined)).toHaveLength(1), { timeout: 5000 });
    expect(scripted.calls).toHaveLength(2);
  });

  it("shows presence thinking while only a side chat runs, names the chats with a turn to a client that speaks chat_turns, and leaves thinking with the last", async () => {
    const hanging = Promise.withResolvers<void>();
    use(scriptedModel([{ text: [`${PAST_HOLD}Slowly.`], hold: hanging.promise }]));
    const capable = await opened("presence-side", true);
    const plain = await connect("presence-side");
    await plain.open(0, CAPS_MINOR);
    capable.send({ type: "send", clientMessageId: "side", text: "hello there", thread: SIDE });
    await capable.until((frame) => frame.type === "presence" && frame.state === "thinking");
    const thinking = presences(capable).findLast((frame) => frame.state === "thinking");
    expect(thinking?.turns).toEqual([{ thread: SIDE }]);
    expect(presences(plain).findLast((frame) => frame.state === "thinking")?.turns).toBeUndefined();
    hanging.resolve();
    await vi.waitFor(() => expect(presences(capable).at(-1)?.state).toBe("idle"), { timeout: 5000 });
    expect(presences(capable).at(-1)?.turns).toBeUndefined();
  });

  it("lists every chat with a turn in the order the turns began, under one since", async () => {
    const hangingMain = Promise.withResolvers<void>();
    const hangingSide = Promise.withResolvers<void>();
    use(scriptedModel([{ text: [`${PAST_HOLD}Main.`], hold: hangingMain.promise }], { text: [`${PAST_HOLD}Side.`], hold: hangingSide.promise }));
    const device = await opened("presence-two", true);
    device.send({ type: "send", clientMessageId: "main", text: "first, in the main chat" });
    await device.until((frame) => frame.type === "delta");
    device.send({ type: "send", clientMessageId: "side", text: "then one in a side chat", thread: SIDE });
    await vi.waitFor(() => expect(presences(device).findLast((frame) => frame.state === "thinking")?.turns).toEqual([{}, { thread: SIDE }]), { timeout: 5000 });
    const states = presences(device).filter((frame) => frame.state === "thinking");
    expect(new Set(states.map((frame) => frame.since)).size).toBe(1);
    hangingMain.resolve();
    await vi.waitFor(() => expect(presences(device).findLast((frame) => frame.state === "thinking")?.turns).toEqual([{ thread: SIDE }]), { timeout: 5000 });
    hangingSide.resolve();
    await vi.waitFor(() => expect(presences(device).at(-1)?.state).toBe("idle"), { timeout: 5000 });
  });

  it("stops one chat's turn when the stop names it, and every chat's when it names none", async () => {
    const hangingMain = Promise.withResolvers<void>();
    const hangingSide = Promise.withResolvers<void>();
    use(scriptedModel([{ text: [`${PAST_HOLD}Main.`], hold: hangingMain.promise }], { text: [`${PAST_HOLD}Side.`], hold: hangingSide.promise }));
    const device = await opened("stop-named", true);
    device.send({ type: "send", clientMessageId: "main", text: "first, in the main chat" });
    await device.until((frame) => frame.type === "delta");
    device.send({ type: "send", clientMessageId: "side", text: "then one in a side chat", thread: SIDE });
    await vi.waitFor(() => expect(presences(device).findLast((frame) => frame.state === "thinking")?.turns).toEqual([{}, { thread: SIDE }]), { timeout: 5000 });
    device.send({ type: "stop", in: { thread: SIDE } });
    // A model call that is held cannot end before its hold does, so it is let go: the stopped turn ends, the main chat's does not.
    hangingSide.resolve();
    await vi.waitFor(() => expect(presences(device).findLast((frame) => frame.state === "thinking")?.turns).toEqual([{}]), { timeout: 8000 });
    expect(repliesIn(device, undefined)).toEqual([]);
    device.send({ type: "stop" });
    hangingMain.resolve();
    await vi.waitFor(() => expect(presences(device).at(-1)?.state).toBe("idle"), { timeout: 8000 });
  }, 30_000);

  it("makes no chat for a stop that names a thread the person does not have", async () => {
    use(scriptedModel([{ text: ["ok"] }]));
    const device = await opened("stop-unknown", true);
    device.send({ type: "stop", in: { thread: "never-was" } });
    await device.drain();
    expect(presences(device).filter((frame) => frame.state === "thinking")).toEqual([]);
  });
});
