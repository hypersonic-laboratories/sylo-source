// A pull to refresh while the person's own work is going, on a dev user's own Durable Object in workerd: the day's choice from the shared pool is one short
// call, so a turn (or a task such as a browser task, which is driven in the same alarm) that runs for a long time never holds it back. The alarm drives
// that work for its whole slice before its passes run, so the choice goes beside it.
import { env, runDurableObjectAlarm } from "cloudflare:test";
import type { StreamFn } from "@sylo/loop/agent-run";
import type { PoolCandidate } from "@sylo/loop/feed-choose";
import { scriptedModel } from "@sylo/loop/testing";

import { afterEach, describe, expect, it, vi } from "vitest";
import type { AssistantMessage } from "./model/contract.ts";
import { SweepDesk } from "./sweep-desk.ts";
import { SERVER_MINOR, syloStub } from "./sylo.ts";
import { connect } from "./test-device.ts";
import type { ToolModel } from "./turn-host.ts";

const wire = vi.hoisted(() => ({ tool: undefined as ToolModel | undefined, turn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => wire.turn, labelModel: () => undefined, toolModel: () => wire.tool }));

const pool = vi.hoisted(() => ({ stories: [] as unknown[], fresh: true }));
vi.mock("./news-pool.ts", async (original) => ({
  ...(await original<typeof import("./news-pool.ts")>()),
  poolReader: () => ({ count: async () => (pool.fresh ? pool.stories.length : 0), candidates: async () => [...pool.stories] }),
}));

afterEach(() => {
  vi.restoreAllMocks();
  wire.tool = undefined;
  wire.turn = undefined;
  pool.stories = [];
  pool.fresh = true;
});

function story(id: number): PoolCandidate {
  const title = `Story number ${id} from the day's news`;
  return {
    cluster: String(id),
    title,
    description: `${title}. The outlet says more in two sentences about what happened and why it matters to readers.`,
    source: `Outlet ${id}`,
    url: `https://news${id}.example.net/story-${id}`,
    publishedAt: Date.now() - 3_600_000,
    topic: "general",
    tags: ["world"],
    publishers: 1,
    importance: 1.2,
    confidence: 0.3,
    links: [{ url: `https://news${id}.example.net/story-${id}`, title, source: `Outlet ${id}` }],
  };
}

const CHOICE = JSON.stringify({ picks: [{ id: "s1" }, { id: "s2" }, { id: "s3" }] });

function reply(text: string): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: "test",
    provider: "test",
    model: "test",
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "stop",
    timestamp: 0,
  };
}

describe("a pull while the person's own work is going", () => {
  it("finishes from the pool while a turn is still running, with the one call of the choice", { timeout: 40_000 }, async () => {
    const user = `feed-beside-${crypto.randomUUID()}`;
    pool.stories = Array.from({ length: 12 }, (_, at) => story(at + 1));
    const asked: number[] = [];
    wire.tool = async () => {
      asked.push(Date.now());
      return reply(CHOICE);
    };
    // A turn that does not end until the test lets it: the alarm drives it, and holds its passes behind it for the slice.
    const held = Promise.withResolvers<void>();
    wire.turn = scriptedModel([{ text: ["Still on it."], hold: held.promise }]).streamFn;
    const device = await connect(user);
    await device.open(0, SERVER_MINOR);
    device.send({ type: "send", clientMessageId: "m-1", text: "Look into this for me" });
    // The turn is going: the alarm is driving it.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    device.send({ type: "feed_refresh", opId: "f-1", trigger: "pull" });
    const answered = await device.until((frame) => frame.type === "feed_result" && frame.opId === "f-1");
    expect(answered.frame).toMatchObject({ outcome: "done", started: true });
    // Posts arrive while the turn is still held.
    await device.until((frame) => frame.type === "feed_post", 15_000);
    expect(asked).toHaveLength(1);
    held.resolve();
  });
});

describe("an open while a background pass is going", () => {
  it("finishes from the pool while a long pass is still running, and does not wait for it", { timeout: 40_000 }, async () => {
    const user = `feed-pass-${crypto.randomUUID()}`;
    pool.stories = Array.from({ length: 12 }, (_, at) => story(at + 1));
    wire.tool = async () => reply(CHOICE);
    // A pass (a night's merge of the pages is one long model call) that does not end until the test lets it.
    const held = Promise.withResolvers<void>();
    const sweep = vi.spyOn(SweepDesk.prototype, "alarm").mockImplementation(() => held.promise);
    const device = await connect(user);
    await device.open(0, SERVER_MINOR);
    const alarm = runDurableObjectAlarm(syloStub(env, user));
    // The pass is going: the alarm is in its passes, which no longer have the feed behind the held one.
    await vi.waitFor(() => expect(sweep).toHaveBeenCalled(), { timeout: 10_000 });
    device.send({ type: "feed_refresh", opId: "f-1", trigger: "open" });
    const answered = await device.until((frame) => frame.type === "feed_result" && frame.opId === "f-1");
    expect(answered.frame).toMatchObject({ outcome: "done", started: true });
    // Posts arrive while the pass is still held.
    await device.until((frame) => frame.type === "feed_post", 15_000);
    held.resolve();
    await alarm;
  });
});
