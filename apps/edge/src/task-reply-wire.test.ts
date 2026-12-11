// A delegated reply is one reply (commands spec, rule 82; client protocol, rule 172), end to end in workerd on a dev user's own Durable Object with scripted
// models: the task's own reply ends the reply that started it. It is written once, under a fixed id, naming the turn that started the task and the task, on
// the live socket, in a sync and on a page, for a device that says reply_tasks and with no turn for one that does not; and nothing wakes the conversation
// for a second turn.
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel, splitModel } from "@sylo/loop/testing";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connect, type Device, drainTasks } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Your Sylo's turns and runs call scripted models instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

afterEach(() => {
  vi.restoreAllMocks();
});

const WAIT_MS = 20_000;
const TEST_MS = 60_000;
const ANSWER = "Lisbon has direct flights on the 14th at 9:05 and 17:40.";

type SyloMessage = Extract<Extract<ServerFrame, { type: "message" }>, { from: "sylo" }>;

const framesOf = (device: Device): ServerFrame[] => device.arrivals.map(({ frame }) => frame);
const syloMessages = (frames: readonly ServerFrame[]): SyloMessage[] =>
  frames.flatMap((frame) => (frame.type === "message" && frame.from === "sylo" ? [frame] : []));

async function hello(user: string, caps: readonly string[] | undefined): Promise<{ device: Device; sync: ServerFrame[] }> {
  const device = await connect(user);
  device.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "test/1.0", ...(caps === undefined ? {} : { caps: [...caps] }) } as never);
  return { device, sync: await device.drain() };
}

describe("a delegated reply is one reply", () => {
  it("is the task's own reply, naming the turn that started it and the task, written once and never woken into a second turn", {
    timeout: TEST_MS,
  }, async () => {
    const user = "task-reply-wire";
    const conversation = scriptedModel([
      { commands: ['sylo task start --title "Finding flights" --brief "Direct flights from London to Lisbon on 14 November."'] },
      { text: ["On it."] },
    ]);
    const task = scriptedModel([{ text: [ANSWER] }]);
    model.streamFn = splitModel(conversation, task);
    const { device } = await hello(user, ["reply_tasks", "page_turns"]);
    const { device: plain } = await hello(user, undefined);
    device.send({ type: "send", clientMessageId: "ask", text: "Find me flights to Lisbon" });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === ANSWER, WAIT_MS);
    await device.until((frame) => frame.type === "run_end", WAIT_MS);
    const frames = framesOf(device);
    const started = frames.find((frame) => frame.type === "run_start");
    expect(started?.type).toBe("run_start");
    const runId = started?.type === "run_start" ? started.runId : "";
    const turn = started?.type === "run_start" ? started.turn : undefined;
    expect(turn).toEqual(expect.any(String));
    // The turn that started the task wrote its opener under the same turn, and the task's reply is the next, under its fixed id.
    const opener = syloMessages(frames).find((message) => message.text === "On it.");
    expect(opener?.turn).toBe(turn);
    const replies = syloMessages(frames).filter((message) => message.text === ANSWER);
    expect(replies).toHaveLength(1);
    expect(replies[0]).toMatchObject({ messageId: `reply-${runId}`, runId, turn });
    // Nothing wakes the conversation: it was called for the person's message and its one follow-up, and for no report.
    await device.drain();
    expect(conversation.calls).toHaveLength(2);
    expect(task.calls).toHaveLength(1);
    // A device that does not say reply_tasks reads the same reply with no turn on the run or on its message.
    await plain.until((frame) => frame.type === "run_end", WAIT_MS);
    const legacy = framesOf(plain);
    const legacyStart = legacy.find((frame) => frame.type === "run_start");
    expect(legacyStart !== undefined && "turn" in legacyStart).toBe(false);
    const legacyReply = syloMessages(legacy).find((message) => message.text === ANSWER);
    expect(legacyReply).toMatchObject({ messageId: `reply-${runId}`, runId });
    expect(legacyReply !== undefined && "turn" in legacyReply).toBe(false);
    // A device that connects later reads the same one reply, still naming the turn, in the sync and on a page.
    const later = await hello(user, ["reply_tasks", "page_turns"]);
    const synced = syloMessages(later.sync).filter((message) => message.text === ANSWER);
    expect(synced).toHaveLength(1);
    expect(synced[0]).toMatchObject({ messageId: `reply-${runId}`, runId, turn });
    later.device.send({ type: "messages_around", requestId: "page-1", seq: replies[0]?.seq ?? 0, before: 5, after: 5 });
    const page = (await later.device.drain()).find((frame) => frame.type === "messages_page");
    const paged = page?.type === "messages_page" ? page.messages.filter((message) => message.from === "sylo" && message.text === ANSWER) : [];
    expect(paged).toHaveLength(1);
    expect(paged[0]).toMatchObject({ runId, turn });
    await drainTasks(user);
  });
});
