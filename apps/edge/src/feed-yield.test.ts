// What the feed gives way to, on a dev user's own Durable Object in workerd with a fake model: the person's own work (a turn, a run, a
// routine) cuts an edition off, so the conversation never waits on it; the passes that wait for the feed themselves, such as the person's
// ideas asked for as the Ideas tab shows, never do, or the edition the person is waiting for would end with a post or none.
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel } from "@sylo/loop/testing";

import { afterEach, describe, expect, it, vi } from "vitest";
import type { AssistantMessage, Message } from "./model/contract.ts";
import { SERVER_MINOR } from "./sylo.ts";
import { connect } from "./test-device.ts";
import type { ToolModel } from "./turn-host.ts";

const wire = vi.hoisted(() => ({ tool: undefined as ToolModel | undefined, turn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => wire.turn, labelModel: () => undefined, toolModel: () => wire.tool }));

afterEach(() => {
  wire.tool = undefined;
  wire.turn = undefined;
});

/** The planners' replies: an edition with no topics, and a round with no ideas. */
const NO_TOPICS = ["```json", '{"items":[]}', "```"].join("\n");
const NO_IDEAS = ["```json", '{"ideas":[]}', "```"].join("\n");

/** Longer than the feed's look for the person's work waiting (2 s), with room for a busy machine. */
const WATCHED_MS = 3_500;

function reply(text: string, stopReason: AssistantMessage["stopReason"] = "stop"): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: "test",
    provider: "test",
    model: "test",
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason,
    timestamp: 0,
  };
}

function systemOf(messages: readonly Message[]): string {
  const first = messages[0];
  return first?.role === "system" && typeof first.content === "string" ? first.content : "";
}

/** The feed's planner, held until `release`, and whether its call was cut off; any other call is answered with nothing to do. */
function heldPlanner(): { readonly model: ToolModel; planning(): Promise<void>; release(): void; readonly cut: { value: boolean } } {
  // Flags the test polls, never a promise the object settles: a test that went on in the object's context could not use its own socket.
  const asked = { value: false };
  const released = Promise.withResolvers<void>();
  const cut = { value: false };
  const model: ToolModel = async (messages, options) => {
    if (!systemOf(messages).startsWith("You plan one edition")) {
      return reply(NO_IDEAS);
    }
    asked.value = true;
    const aborted = new Promise<void>((resolve) => options.signal?.addEventListener("abort", () => resolve(), { once: true }));
    await Promise.race([released.promise, aborted]);
    if (options.signal?.aborted === true) {
      cut.value = true;
      return reply("", "aborted");
    }
    return reply(NO_TOPICS);
  };
  return {
    model,
    planning: () => vi.waitFor(() => expect(asked.value).toBe(true), { timeout: 10_000 }),
    release: () => released.resolve(),
    cut,
  };
}

describe("the feed's edition", () => {
  it("is not cut off by the Ideas tab asking for ideas while it is being written", { timeout: 30_000 }, async () => {
    const user = `feed-yield-${crypto.randomUUID()}`;
    const planner = heldPlanner();
    wire.tool = planner.model;
    const device = await connect(user);
    await device.open(0, SERVER_MINOR);
    device.send({ type: "feed_refresh", opId: "f-1", trigger: "open" });
    const answered = await device.until((frame) => frame.type === "feed_result" && frame.opId === "f-1");
    expect(answered.frame).toMatchObject({ outcome: "done", started: true });
    // The runtime's alarm drives the edition, as it does on Cloudflare: an alarm set while it runs waits for it to end.
    await planner.planning();
    // The person opens the Ideas tab while the edition is planned.
    device.send({ type: "ideas_list", requestId: "i-1" });
    await device.until((frame) => frame.type === "ideas" && frame.requestId === "i-1");
    await new Promise((resolve) => setTimeout(resolve, WATCHED_MS));
    expect(planner.cut.value).toBe(false);
    planner.release();
    await device.until((frame) => frame.type === "feed" && frame.generating === false && frame.lastAt !== undefined);
  });

  it("gives way to a message of the person's, which is answered at once", { timeout: 30_000 }, async () => {
    const user = `feed-yield-${crypto.randomUUID()}`;
    const planner = heldPlanner();
    wire.tool = planner.model;
    wire.turn = scriptedModel([{ text: ["Here."] }]).streamFn;
    const device = await connect(user);
    await device.open(0, SERVER_MINOR);
    device.send({ type: "feed_refresh", opId: "f-1", trigger: "open" });
    await planner.planning();
    device.send({ type: "send", clientMessageId: "m-1", text: "Are you there?" });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo", 10_000);
    // The reply does not wait for the edition to stop: the pass is left to stop on its own at its next look, a moment later.
    await vi.waitFor(() => expect(planner.cut.value).toBe(true), { timeout: 5000 });
    planner.release();
  });
});
