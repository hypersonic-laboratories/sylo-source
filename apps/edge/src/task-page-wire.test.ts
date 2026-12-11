// A page job's card shows from the task's start (rule 172 as amended, R7), end to end in workerd on a lab account's Sylo with scripted models: one ask for a page goes
// through the intake (wants made, so `sylo task start --page`); the run_start frame names the page, its card comes as an artifact frame while the page is still writing and
// before any message of Sylo's, and the ask's one stored message is the task's result, which carries the card with its own seq. A device that does not say run_page reads
// the run without the page.

import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { firstAsked, isIntakeCall, scriptedModel } from "@sylo/loop/testing";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connect, type Device, drainTasks } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };

afterEach(() => {
  vi.restoreAllMocks();
  model.streamFn = undefined;
});

const WAIT_MS = 20_000;
const TEST_MS = 60_000;
const DONE = "Your Lisbon plan is written.";

const framesOf = (device: Device): ServerFrame[] => device.arrivals.map(({ frame }) => frame);
const syloMessages = (frames: readonly ServerFrame[]): Extract<ServerFrame, { type: "message"; from: "sylo" }>[] =>
  frames.flatMap((frame) => (frame.type === "message" && frame.from === "sylo" ? [frame] : []));

function plan(): readonly string[] {
  const brief = "Write a plan for a week in Lisbon.";
  const json = JSON.stringify({ ack: "Writing it.", items: [{ words: brief, wants: "made", route: "new", title: "Lisbon plan", brief }] });
  const cut = Math.floor(json.length / 3);
  return [json.slice(0, cut), json.slice(cut, cut * 2), json.slice(cut * 2)];
}

async function hello(user: string, caps: readonly string[]): Promise<{ device: Device; sync: ServerFrame[] }> {
  const device = await connect(user, modes);
  device.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "test/1.0", caps: [...caps] } as never);
  return { device, sync: await device.drain() };
}

describe("a page job's card shows from the task's start", () => {
  it("names the page on run_start, makes its card at the first write with words, and stores only the task's result with the card on it", {
    timeout: TEST_MS,
  }, async () => {
    const user = "dev-page-wire";
    const taskHeld = Promise.withResolvers<void>();
    const intake = scriptedModel([{ text: plan() }], undefined, { answersIntake: true });
    const conversation = scriptedModel([{ text: [] }], { text: [] });
    const task = scriptedModel([
      { commands: ['sylo doc write --title "Lisbon plan" --text "# Lisbon\nDay one: the old town."'], hold: taskHeld.promise },
      { text: [DONE] },
    ]);
    model.streamFn = (modelArg, context, options) => {
      if (isIntakeCall(context.messages)) {
        return intake.streamFn(modelArg, context, options);
      }
      return firstAsked(context.messages).startsWith("Your task:")
        ? task.streamFn(modelArg, context, options)
        : conversation.streamFn(modelArg, context, options);
    };
    const caps = ["reply_tasks", "page_turns", "run_page"];
    const { device } = await hello(user, caps);
    const { device: plain } = await hello(user, ["reply_tasks", "page_turns"]);
    device.send({ type: "send", clientMessageId: "ask-1", text: "Write me a plan for a week in Lisbon" });
    const { frame: start } = await device.until((frame) => frame.type === "run_start", WAIT_MS);
    const page = start.type === "run_start" ? start.page : undefined;
    expect(page).toMatch(/^[A-Za-z0-9_-]{22}$/u);
    // The brief is the person's to read: it holds no command line.
    expect(start.type === "run_start" ? start.brief : "").not.toContain("sylo doc write");
    // The page's id is named on run_start, but its card is made by the job's first write with words, so no card exists while the job waits.
    await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === "Writing it.", WAIT_MS);
    const before = framesOf(device);
    expect(before.some((frame) => frame.type === "artifact" && frame.artifact.id === page)).toBe(false);
    expect(syloMessages(before).map((message) => message.text)).toEqual(["Writing it."]);

    // A device that syncs while the page is going is told the run's start but no card for a page not yet written.
    const midway = await hello(user, caps);
    const synced = midway.sync.flatMap((frame) => (frame.type === "run_start" || frame.type === "artifact" ? [frame] : []));
    expect(synced.map((frame) => (frame.type === "run_start" ? ["run_start", frame.page] : ["artifact", frame.artifact.id]))).toEqual([["run_start", page]]);

    taskHeld.resolve();
    const { frame: result } = await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === DONE, WAIT_MS);
    // The ask's stored messages of Sylo's are the plan's first line and the task's result, and the result carries the card.
    const stored = syloMessages(framesOf(device));
    expect(stored.map((message) => message.text)).toEqual(["Writing it.", DONE]);
    const carried = result.type === "message" && result.from === "sylo" ? (result.artifacts ?? []) : [];
    expect(carried.map((ref) => ref.id)).toEqual([page]);
    // The card is placed on the message that opened the task (the plan's first line), where the result's own card repeats it.
    expect(carried[0]?.seq).toBe(stored.find((message) => message.text === "Writing it.")?.seq);
    expect(carried[0]?.state).toBe("ready");

    // A device that does not say run_page reads the run without a page.
    await plain.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === DONE, WAIT_MS);
    const bare = framesOf(plain).flatMap((frame) => (frame.type === "run_start" ? [frame] : []));
    expect(bare.length).toBeGreaterThan(0);
    expect(bare.every((frame) => frame.page === undefined)).toBe(true);
    // Once the task ended, a sync has the page on the result alone.
    const after = await hello(user, caps);
    expect(after.sync.some((frame) => frame.type === "artifact")).toBe(false);
    expect(syloMessages(after.sync).flatMap((message) => (message.artifacts ?? []).map((ref) => ref.id))).toEqual([page]);
    await drainTasks(user);
  });
});
