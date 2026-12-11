// Whose money a desk's model calls are, end to end in an account's Sylo in workerd (the task record, docs/architecture/sparks-usage.md): the Ideas desk books
// under the feed and not under Tasks; and what a desk books lands in the week's breakdown under that category and in no task's row (`run_detail` carries none of it).
// The object is `ModesSylo` (vitest.main.ts).
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel, splitModel, textOf } from "@sylo/loop/testing";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { type ServerFrame, SPARKS_BREAKDOWN_MINOR } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SpendGuard } from "./model/spend.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const wire = vi.hoisted(() => ({
  guards: [] as { readonly purpose: string | undefined; readonly guard: SpendGuard | undefined }[],
  model: undefined as StreamFn | undefined,
  booked: new Set<string>(),
}));
vi.mock("./turn-host.ts", () => ({
  // A task's model is made with its own guard (`runId`): booked through, once, in the object's own context as the task's model call would be.
  turnModel: (_source: unknown, _log: unknown, _purpose: unknown, guard: (SpendGuard & { readonly runId?: string }) | undefined) => {
    if (guard?.runId !== undefined && !wire.booked.has(guard.runId)) {
      wire.booked.add(guard.runId);
      guard.record(0.02, 1);
      guard.record(0.03, 1);
    }
    return wire.model;
  },
  labelModel: () => undefined,
  // The Ideas desk asks for the background model with its desk's guard: a model that never answers keeps its round from writing anything, and keeps the guard to book through.
  toolModel: (_source: unknown, _log: unknown, purpose: string | undefined, guard: SpendGuard | undefined) => {
    wire.guards.push({ purpose, guard });
    // Booked here, in the object's own context, as the desk's model call would be.
    guard?.record(0.01, 1);
    return () => new Promise(() => undefined);
  },
}));

const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
const WAIT_MS = 30_000;

afterEach(() => {
  wire.guards = [];
  wire.booked.clear();
  vi.restoreAllMocks();
});

async function open(): Promise<Device> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
  const device = await connect(person.name, modes);
  device.send({ type: "hello", minor: Math.max(CAPS_MINOR, SPARKS_BREAKDOWN_MINOR), afterSeq: 0, client: "test/1.0", caps: ["task_record"] });
  const frames = await device.drain();
  const found = frames.find((frame: ServerFrame) => frame.type === "welcome" || frame.type === "rekey");
  const key = found?.type === "welcome" || found?.type === "rekey" ? found.activationKey : undefined;
  if (key === undefined) {
    throw new Error("no activation key");
  }
  const { id: _, ...signed } = person.session(key);
  device.send(signed as Parameters<Device["send"]>[0]);
  await device.drain();
  return device;
}

/**
 * Asks for the Ideas tab, which has the desk ask for its model with its guard (booked through in the mock above, as the desk's model call would). The guard of this
 * test's own object: the newest, since the ask just made is the last the desk's round pushed.
 */
async function ideasBook(device: Device): Promise<SpendGuard | undefined> {
  device.send({ type: "ideas_list", requestId: "i-1" });
  await device.until((frame: ServerFrame) => frame.type === "ideas", WAIT_MS);
  return wire.guards.findLast((each) => each.purpose === "background")?.guard;
}

async function breakdown(device: Device): Promise<Record<string, number>> {
  device.send({ type: "sparks_get", requestId: `s-${crypto.randomUUID()}`, breakdown: true });
  const { frame } = await device.until((each: ServerFrame) => each.type === "sparks" && each.breakdown !== undefined, WAIT_MS);
  return frame.type === "sparks" ? Object.fromEntries((frame.breakdown ?? []).map((row) => [row.category, row.sparks])) : {};
}

describe("a desk's model calls are not a task's", () => {
  it("books the Ideas desk under the feed in the lab, never under Tasks or Browser", { timeout: WAIT_MS * 2 }, async () => {
    const device = await open();
    const guard = await ideasBook(device);
    expect(guard?.category).toBe("feed");
    const rows = await breakdown(device);
    expect(Object.keys(rows)).toEqual(["feed"]);
    expect(rows.feed).toBeGreaterThan(0);
  });

  it("tells a lab task's cost as one number, its record's, the same in the end, the detail and the week's Tasks", { timeout: WAIT_MS * 2 }, async () => {
    const device = await open();
    const conversation = scriptedModel([{ commands: ['sylo task start --title "October chart" --brief "Chart October spending."'] }], { text: ["On it."] });
    const task = scriptedModel([{ text: ["Chart made."] }]);
    wire.model = splitModel(conversation, task);
    device.send({ type: "send", clientMessageId: `m-${crypto.randomUUID()}`, text: "chart my October spending" });
    const ended = (await device.until((frame: ServerFrame) => frame.type === "run_end", WAIT_MS)).frame;
    if (ended.type !== "run_end") {
      throw new Error("no run_end");
    }
    device.send({ type: "run_detail_get", opId: "d-1", runId: ended.runId });
    const detail = (await device.until((frame: ServerFrame) => frame.type === "run_detail" && frame.runId === ended.runId, WAIT_MS)).frame;
    if (detail.type !== "run_detail") {
      throw new Error("no run_detail");
    }
    const rows = await breakdown(device);
    expect(detail.record?.sparks).toBeGreaterThan(0);
    expect(ended.sparks).toBe(detail.record?.sparks);
    expect(detail.sparks).toBe(detail.record?.sparks);
    expect(rows.tasks).toBe(detail.record?.sparks);
  });

  // A helper the person's own message started may add to their Tasks (with no count), and a command shut to it is not tried
  // again and again: the third refusal in a row closes it for the rest of the task.
  const adds = (from: number, n: number): string[] => Array.from({ length: n }, (_, index) => `sylo todo add --title "Step ${from + index}"`);
  async function plan(replies: readonly { readonly commands: string[] }[]): Promise<{ readonly device: Device; readonly results: string[] }> {
    const device = await open();
    const conversation = scriptedModel([{ commands: ['sylo task start --title "Week plan" --brief "Plan my week and add each step to my to-do list."'] }], {
      text: ["On it."],
    });
    const task = scriptedModel([...replies, { text: ["Planned."] }]);
    wire.model = splitModel(conversation, task);
    device.send({ type: "send", clientMessageId: `m-${crypto.randomUUID()}`, text: "plan my week and put each step on my to-do list" });
    await device.until((frame: ServerFrame) => frame.type === "run_end", WAIT_MS);
    const results = task.calls.flatMap((call) => call.messages.filter((message) => message.role === "toolResult").map(textOf));
    return { device, results };
  }
  const listed = (device: Device): number => {
    const todos = device.arrivals
      .map(({ frame }) => frame)
      .filter((frame) => frame.type === "todos")
      .at(-1);
    return todos?.type === "todos" ? todos.items.filter((item) => item.title?.startsWith("Step ") === true).length : 0;
  };

  it("lets a lab task the person started add as many to their Tasks as it likes: lab has no gates, so no count turns one away", {
    timeout: WAIT_MS * 2,
  }, async () => {
    const { device, results } = await plan([{ commands: adds(1, 6) }, { commands: adds(7, 6) }]);
    expect(listed(device)).toBe(12);
    expect(results.filter((each) => /unavailable/u.test(each))).toHaveLength(0);
    expect(results.filter((each) => /limit/u.test(each))).toHaveLength(0);
  });
});
