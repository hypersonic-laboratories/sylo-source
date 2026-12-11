// Where a Hub app's writes land, end to end in a dev user's Sylo in workerd: the app's tool writes a journal line and proposes a fact through the real sandbox, and
// each carries the side chat the work is in, so erasing that chat takes both. A turn in a side chat, a task that turn started and a turn in the main chat are each
// asked: the wiring of `workThread` in the object is proved here, as `journal-app-write.test.ts` proves the desk and the function themselves.
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel, splitModel } from "@sylo/loop/testing";
import { DEFAULT_APPS } from "@sylo/protocol/client/apps";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import seeds from "./hub-apps/seeds.fixture.json" with { type: "json" };
import { SERVER_MINOR } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const world = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => world.streamFn, labelModel: () => undefined }));
// The Hub this build carries: the signed seed of an app that writes a journal line and proposes a fact with the notes it is given.
vi.mock("./skills/seed-staging.ts", async () => {
  const fixture = (await import("./hub-apps/seeds.fixture.json", { with: { type: "json" } })).default as Record<string, unknown>;
  return { HUB_SEED_TEXT: JSON.stringify(fixture.writer) };
});

const WAIT_MS = 20_000;
const TEST_MS = 60_000;
const DAY = 86_400_000;
const WITH_APP = [...DEFAULT_APPS, { app: "meeting-notes", place: "hidden" as const }];
const SHOWN = { "meeting-notes": (JSON.parse(seeds.writer.index.text) as { entries: { manifest: string }[] }).entries[0]?.manifest ?? "" };
const TOOL = (notes: string) => `sylo meeting-notes summarize --notes "${notes}"`;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(seeds.writer.issued + DAY);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function device(userId: string): Promise<Device> {
  const current = await connect(userId);
  current.send({ type: "hello", minor: SERVER_MINOR, afterSeq: 0, client: "test/1.0" });
  await current.drain();
  current.send({ type: "apps_set", apps: WITH_APP, shown: SHOWN });
  await current.until((frame) => frame.type === "apps", WAIT_MS);
  return current;
}

const said = (current: Device, text: string): Promise<unknown> =>
  current.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === text, WAIT_MS);

let asks = 0;
/** The asks of the lines in today's journal, as the device reads them. */
async function lines(current: Device): Promise<string[]> {
  asks += 1;
  const opId = `j-${asks}`;
  current.send({ type: "journal_items_get", opId, day: new Date(Date.now()).toISOString().slice(0, 10) });
  const { frame } = await current.until((each) => each.type === "journal_items" && each.opId === opId, WAIT_MS);
  return frame.type === "journal_items" ? frame.items.map((item) => item.ask) : [];
}

/** The cards of the nightly tidy a device that joins is told of, by the words they suggest. */
async function cards(userId: string): Promise<string[]> {
  const joined = await connect(userId);
  const told: ServerFrame[] = await joined.open(0, SERVER_MINOR);
  return told.flatMap((frame) =>
    frame.type === "receipt" && frame.kind === "dream" ? [String((frame.shown as { text?: string } | undefined)?.text ?? "")] : [],
  );
}

/** The cards of the nightly tidy a device that joins is told of, as `id:state` (the newest state of each). */
async function states(userId: string): Promise<string[]> {
  const joined = await connect(userId);
  const told: ServerFrame[] = await joined.open(0, SERVER_MINOR);
  const latest = new Map<string, string>();
  for (const frame of told) {
    if (frame.type === "receipt" && frame.kind === "dream") {
      latest.set(frame.target, frame.change);
    }
  }
  return [...latest].map(([target, change]) => `${target}:${change}`);
}

/** Everything a device that joins is told of the nightly tidy's cards, as one text: what it would show of them. */
async function toldOf(userId: string): Promise<string> {
  const joined = await connect(userId);
  const frames: ServerFrame[] = await joined.open(0, SERVER_MINOR);
  return JSON.stringify(frames.filter((frame) => frame.type === "receipt" && frame.kind === "dream"));
}

async function erased(current: Device, thread: string): Promise<void> {
  current.send({ type: "erase_thread", thread });
  await current.until((frame) => frame.type === "thread_erased" && frame.thread === thread, WAIT_MS);
}

describe("what a Hub app writes, in the side chat its work is in", () => {
  it("is taken with a side chat that a turn of the app's tool was in, and not with another chat", { timeout: TEST_MS }, async () => {
    const userId = `hub-writes-turn-${crypto.randomUUID()}`;
    const current = await device(userId);
    world.streamFn = scriptedModel([{ commands: [TOOL("zebra")] }, { text: ["Side done."] }, { commands: [TOOL("otter")] }, { text: ["Main done."] }]).streamFn;
    current.send({ type: "send", clientMessageId: "side", text: "Summarize in a side chat", thread: "side-w" });
    await said(current, "Side done.");
    current.send({ type: "send", clientMessageId: "main", text: "Summarize in the main chat" });
    await said(current, "Main done.");
    expect((await lines(current)).sort()).toEqual(["Summarized otter", "Summarized zebra"]);
    expect((await cards(userId)).sort()).toEqual(["Likes otter", "Likes zebra"]);
    await erased(current, "side-w");
    expect(await lines(current)).toEqual(["Summarized otter"]);
    expect(await cards(userId)).toEqual(["Likes otter"]);
  });

  it("is taken with the side chat a task was in that called the app's tool, which the task's own place says", { timeout: TEST_MS }, async () => {
    const userId = `hub-writes-task-${crypto.randomUUID()}`;
    const current = await device(userId);
    world.streamFn = splitModel(
      scriptedModel([{ commands: ["sylo task start --title 'Notes' --brief 'Summarize zebra'"] }, { text: ["Started."] }]),
      scriptedModel([{ commands: [TOOL("zebra")] }, { text: ["Task done."] }]),
    );
    current.send({ type: "send", clientMessageId: "task", text: "Summarize zebra with the notes app", thread: "side-t" });
    await said(current, "Started.");
    await current.until((frame) => frame.type === "run_end", WAIT_MS);
    expect(await lines(current)).toEqual(["Summarized zebra"]);
    expect(await cards(userId)).toEqual(["Likes zebra"]);
    await erased(current, "side-t");
    expect(await lines(current)).toEqual([]);
    expect(await cards(userId)).toEqual([]);
  });

  it("keeps what the person answered of a card the app proposed from a side chat when that chat is erased, so the app cannot propose the same fact again, and leaves only a marker without its words", {
    timeout: TEST_MS,
  }, async () => {
    const userId = `hub-writes-answered-${crypto.randomUUID()}`;
    const current = await device(userId);
    world.streamFn = scriptedModel([{ commands: [TOOL("zebra")] }, { text: ["Side done."] }, { commands: [TOOL("zebra")] }, { text: ["Main done."] }]).streamFn;
    current.send({ type: "send", clientMessageId: "side", text: "Summarize in a side chat", thread: "side-k" });
    await said(current, "Side done.");
    const open = await states(userId);
    expect(open).toHaveLength(1);
    const [target = ""] = (open[0] ?? "").split(":");
    expect(open[0]).toBe(`${target}:proposed`);
    current.send({ type: "dream_answer", opId: "answer-1", proposal: target, keep: false });
    await current.until((frame) => frame.type === "dream_answer_result" && frame.outcome === "dropped", WAIT_MS);
    await erased(current, "side-k");
    // the open card went with the chat; the person's answer to it did not
    expect(await states(userId)).toEqual([`${target}:dropped`]);
    // what it kept of the dropped card is a marker: the words the person turned down, and the chat they were in, are gone
    const after = await toldOf(userId);
    expect(after).not.toContain("Likes zebra");
    expect(after).not.toContain("Suggested by");
    expect(after).not.toContain("side-k");
    // the app asks again, with the same notes, from the main chat: the dropped fact is not proposed anew
    current.send({ type: "send", clientMessageId: "main", text: "Summarize in the main chat" });
    await said(current, "Main done.");
    expect(await states(userId)).toEqual([`${target}:dropped`]);
  });
});
