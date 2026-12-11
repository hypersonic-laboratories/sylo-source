// A plan that starts a task stores its first line when the task starts and the task's result names it as its opener (rule 172, lab's taskAck), end to end in workerd on a lab
// account's Sylo with scripted models. Two asks come close together, the second while the first's turn runs; each starts its own task, the second task ends first,
// and each ask's stored first line is the opener of its task's result: on the live socket, in a sync at 0 and on a page, and for a device that says no capability.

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
const FLIGHTS = "Lisbon has direct flights on the 14th at 9:05.";
const README = "The README now lists the install steps.";

type SyloMessage = Extract<Extract<ServerFrame, { type: "message" }>, { from: "sylo" }>;

const framesOf = (device: Device): ServerFrame[] => device.arrivals.map(({ frame }) => frame);
const syloMessages = (frames: readonly ServerFrame[]): SyloMessage[] =>
  frames.flatMap((frame) => (frame.type === "message" && frame.from === "sylo" ? [frame] : []));

function plan(ack: string, title: string, brief: string): readonly string[] {
  const json = JSON.stringify({ ack, items: [{ words: brief, wants: "done", route: "new", title, brief }] });
  const cut = Math.floor(json.length / 3);
  return [json.slice(0, cut), json.slice(cut, cut * 2), json.slice(cut * 2)];
}

async function hello(user: string, caps: readonly string[] | undefined): Promise<{ device: Device; sync: ServerFrame[] }> {
  const device = await connect(user, modes);
  device.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "test/1.0", ...(caps === undefined ? {} : { caps: [...caps] }) } as never);
  return { device, sync: await device.drain() };
}

describe("a started task names its stored first line as the opener", () => {
  it("has each ask's first line as its result's opener, also when the asks overlap and the later task ends first, live, in a sync and on a page", {
    timeout: TEST_MS,
  }, async () => {
    const user = "dev-opener-wire";
    const firstEnds = Promise.withResolvers<void>();
    const secondEnds = Promise.withResolvers<void>();
    const turnHeld = Promise.withResolvers<void>();
    const intake = scriptedModel(
      [{ text: plan("Looking up flights.", "Flights", "Find flights to Lisbon.") }, { text: plan("Updating the README.", "README", "Update the README.") }],
      undefined,
      { answersIntake: true },
    );
    const conversation = scriptedModel([{ text: [], hold: turnHeld.promise }], { text: [] });
    const flights = scriptedModel([{ text: [FLIGHTS], hold: firstEnds.promise }]);
    const readme = scriptedModel([{ text: [README], hold: secondEnds.promise }]);
    model.streamFn = (modelArg, context, options) => {
      if (isIntakeCall(context.messages)) {
        return intake.streamFn(modelArg, context, options);
      }
      const asked = firstAsked(context.messages);
      if (asked.startsWith("Your task:")) {
        return (asked.startsWith("Your task: Flights") ? flights : readme).streamFn(modelArg, context, options);
      }
      return conversation.streamFn(modelArg, context, options);
    };
    const { device } = await hello(user, ["reply_tasks", "page_turns", "reply_opener"]);
    const { device: plain } = await hello(user, ["reply_tasks", "page_turns"]);
    device.send({ type: "send", clientMessageId: "ask-1", text: "Find me flights to Lisbon" });
    await vi.waitFor(() => expect(framesOf(device).filter((frame) => frame.type === "run_start")).toHaveLength(1), { timeout: WAIT_MS });
    // The second ask comes while the first's turn is still running.
    device.send({ type: "send", clientMessageId: "ask-2", text: "And update the README" });
    await vi.waitFor(() => expect(framesOf(device).filter((frame) => frame.type === "run_start")).toHaveLength(2), { timeout: WAIT_MS });
    turnHeld.resolve();
    // The second task ends first.
    secondEnds.resolve();
    await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === README, WAIT_MS);
    firstEnds.resolve();
    await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === FLIGHTS, WAIT_MS);

    const live = framesOf(device);
    // The plan's first line is stored the moment its task starts (lab's taskAck): each ask has that line, then its task's result, which names the line as its opener.
    const textsOf = (frames: readonly ServerFrame[]): string[] => syloMessages(frames).map((message) => message.text);
    expect(textsOf(live)).toEqual(expect.arrayContaining(["Looking up flights.", "Updating the README.", README, FLIGHTS]));
    const idOf = (frames: readonly ServerFrame[], text: string): string | undefined => syloMessages(frames).find((message) => message.text === text)?.messageId;
    const openerOfReply = (frames: readonly ServerFrame[], text: string): string | undefined => {
      const reply = syloMessages(frames).find((message) => message.text === text);
      return reply !== undefined && "opener" in reply ? reply.opener : undefined;
    };
    expect(idOf(live, "Looking up flights.")).toBeDefined();
    expect(openerOfReply(live, FLIGHTS)).toBe(idOf(live, "Looking up flights."));
    expect(openerOfReply(live, README)).toBe(idOf(live, "Updating the README."));
    const starts = live.flatMap((frame) => (frame.type === "run_start" ? [frame] : []));
    expect(starts).toHaveLength(2);
    expect(starts.map((start) => start.opener).sort()).toEqual([idOf(live, "Looking up flights."), idOf(live, "Updating the README.")].sort());

    // A device that connects later reads the same in its sync and on a page.
    const later = await hello(user, ["reply_tasks", "page_turns", "reply_opener"]);
    expect(textsOf(later.sync)).toEqual(expect.arrayContaining(["Looking up flights.", README, FLIGHTS]));
    expect(openerOfReply(later.sync, FLIGHTS)).toBe(idOf(live, "Looking up flights."));
    expect(openerOfReply(later.sync, README)).toBe(idOf(live, "Updating the README."));
    const readmeSeq = syloMessages(later.sync).find((message) => message.text === README)?.seq ?? 0;
    later.device.send({ type: "messages_around", requestId: "page-1", seq: readmeSeq, before: 20, after: 20 });
    const page = (await later.device.drain()).find((frame) => frame.type === "messages_page");
    const paged = page?.type === "messages_page" ? page.messages : [];
    expect(paged.find((message) => message.from === "sylo" && message.text === README && message.opener === idOf(live, "Updating the README."))).toBeDefined();

    // A device that does not say reply_opener reads no opener, on the run, on the message, in a sync or on a page.
    await plain.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === FLIGHTS, WAIT_MS);
    const without = [...framesOf(plain), ...later.sync];
    const bare = await hello(user, ["reply_tasks", "page_turns"]);
    bare.device.send({ type: "messages_around", requestId: "page-2", seq: readmeSeq, before: 20, after: 20 });
    const barePage = await bare.device.drain();
    for (const frame of [...framesOf(plain), ...bare.sync, ...barePage]) {
      expect(JSON.stringify(frame)).not.toContain('"opener"');
    }
    expect(without.length).toBeGreaterThan(0);
    await drainTasks(user);
  });
});
