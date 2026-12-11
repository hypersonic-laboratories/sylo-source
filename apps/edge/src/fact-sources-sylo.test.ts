// What a fact your Sylo keeps cites, end to end in workerd: a task's facts cite a conversation of that task alone (rule 362), and a long-lived fact a turn notes
// again, word for word, after a message that says nothing of it cites where it was first learned, not that message.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { firstAsked, readingModel, scriptedModel, splitModel, textOf } from "@sylo/loop/testing";
import { type ServerFrame, SOURCES_MINOR } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";
import { syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Your Sylo's turns and runs call scripted models instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const WAIT_MS = 20_000;
const TEST_MS = 60_000;

/** One turn: the person's message and the seq it was given, with the turn over once its last word came. */
async function say(device: Device, text: string, reply: string): Promise<number> {
  device.send({ type: "send", clientMessageId: crypto.randomUUID(), text });
  const sent = await device.until((frame) => frame.type === "message" && frame.from === "person" && frame.text === text, WAIT_MS);
  await vi.waitFor(() => expect(device.arrivals.some(({ frame }) => frame.type === "message" && frame.from === "sylo" && frame.text === reply)).toBe(true), {
    timeout: WAIT_MS,
  });
  await device.until((frame) => frame.type === "presence" && frame.state === "idle", WAIT_MS);
  return sent.frame.type === "message" ? sent.frame.seq : 0;
}

/** Each kept fact's words, with the kind of the source its first citation points at, the seq it is anchored at, and its id and title. */
async function citations(
  device: Device,
): Promise<Record<string, { kind: string | undefined; seq: number | undefined; at?: number; source?: string; title?: string }>> {
  device.send({ type: "notes_list", requestId: "n-1" });
  device.send({ type: "sources_list", requestId: "s-1" });
  const frames: ServerFrame[] = await device.drain();
  const notes = frames.flatMap((frame) => (frame.type === "notes_page" ? frame.notes : []));
  const sources = new Map(frames.flatMap((frame) => (frame.type === "sources_page" ? frame.sources : [])).map((source) => [source.source, source]));
  return Object.fromEntries(
    notes.map((note) => {
      const source = sources.get(note.sources?.[0]?.source ?? "");
      const anchor = source?.anchor;
      return [
        note.text,
        {
          kind: source?.kind,
          seq: anchor !== undefined && "seq" in anchor ? anchor.seq : undefined,
          ...(source === undefined ? {} : { source: source.source, at: source.at }),
          ...(source?.title === undefined ? {} : { title: source.title }),
        },
      ];
    }),
  );
}

describe("what a fact your Sylo keeps cites", () => {
  it("cites a conversation of the task alone, anchored to the message that started it and called by its title, for the facts a task keeps", {
    timeout: TEST_MS,
  }, async () => {
    const device = await connect("fact sources task");
    device.send({ type: "hello", minor: SOURCES_MINOR, afterSeq: 0, client: "test/1.0" });
    await device.drain();
    const conversation = readingModel((_results, call) =>
      call === 1 ? { commands: ['sylo task start --title "Packing" --brief "A packing list for Dallas"'] } : { text: ["On it."] },
    );
    const task = scriptedModel([{ commands: ['sylo note add --text "You only ever travel with a carry-on bag."'] }, { text: ["Packed."] }]);
    model.streamFn = splitModel(conversation, task);
    const started = await say(device, "Start a task: a packing list for Dallas, and keep in mind I only ever travel with a carry-on bag.", "On it.");
    await device.until((frame) => frame.type === "run_end" && frame.outcome === "done", WAIT_MS);
    // The task's own reply tells them; the test ends after it.
    await device.until((frame) => frame.type === "message" && frame.text === "Packed.", WAIT_MS);
    // The source is dated by the message that started the task, not by the fact the task kept after it (rule 359).
    const startedAt = device.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.seq === started ? [frame.at] : []))[0];
    expect(startedAt).toBeDefined();
    const told = (task.calls.at(-1)?.messages ?? []).filter((message) => message.role === "toolResult").map((message) => textOf(message));
    expect(await citations(device), JSON.stringify(told).slice(0, 420)).toEqual({
      "You only ever travel with a carry-on bag.": { kind: "conversation", seq: started, source: expect.any(String), title: "Packing", at: startedAt },
    });
  });

  it("gives the facts of two tasks two sources, each anchored to its own message, not one shared by both", { timeout: TEST_MS }, async () => {
    const device = await connect("fact sources two tasks");
    device.send({ type: "hello", minor: SOURCES_MINOR, afterSeq: 0, client: "test/1.0" });
    await device.drain();
    const steps = [
      { commands: ['sylo task start --title "Packing" --brief "A packing list for Dallas"'] },
      { text: ["On it."] },
      { commands: ['sylo task start --title "Wallet" --brief "Set the wallet shortcut"'] },
      { text: ["Started."] },
    ];
    const conversation = readingModel((_results, call) => steps[call - 1] ?? { text: ["Done."] });
    const packing = scriptedModel([
      { commands: ['sylo note add --text "You only ever travel with a carry-on bag."'] },
      { text: ["The packing list is ready."] },
    ]);
    const wallet = scriptedModel([
      { commands: ['sylo note add --text "Your phone opens the wallet on a double press of the power button."'] },
      { text: ["The wallet shortcut is set."] },
    ]);
    // A task is told apart by its brief: its first message reads "Your task:" and the brief.
    const byBrief: StreamFn = (m, context, options) => {
      const first = JSON.stringify(firstAsked(context.messages));
      return (first.includes("wallet shortcut") ? wallet : packing).streamFn(m, context, options);
    };
    model.streamFn = splitModel(conversation, { streamFn: byBrief } as ReturnType<typeof scriptedModel>);
    const first = await say(device, "Start a task: a packing list for Dallas.", "On it.");
    await device.until((frame) => frame.type === "run_end" && frame.outcome === "done", WAIT_MS);
    await device.until((frame) => frame.type === "message" && frame.text === "The packing list is ready.", WAIT_MS);
    const second = await say(device, "Start another: set the wallet shortcut on my phone.", "Started.");
    await device.until((frame) => frame.type === "message" && frame.text === "The wallet shortcut is set.", WAIT_MS);
    await vi.waitFor(async () => expect(Object.keys(await citations(device))).toHaveLength(2), { timeout: WAIT_MS });
    const cited = await citations(device);
    const bag = cited["You only ever travel with a carry-on bag."];
    const power = cited["Your phone opens the wallet on a double press of the power button."];
    expect(bag).toMatchObject({ kind: "conversation", seq: first, title: "Packing" });
    expect(power).toMatchObject({ kind: "conversation", seq: second, title: "Wallet" });
    expect(new Set(Object.values(cited).map((each) => each.source)).size).toBe(2);
  });

  it("keeps one note for a fact a later turn notes again in other words after a message with nothing of its own to say, and it still cites where the fact was first learned", {
    timeout: TEST_MS,
  }, async () => {
    const device = await connect("fact sources renoted");
    device.send({ type: "hello", minor: SOURCES_MINOR, afterSeq: 0, client: "test/1.0" });
    await device.drain();
    model.streamFn = scriptedModel([
      { commands: ['sylo note add --text "You\'re flying to Dallas on a work trip and always prefer an aisle seat."'] },
      { text: ["Noted."] },
    ]).streamFn;
    const first = await say(device, "I'll fly to Dallas on a work trip, I always take the aisle seat.", "Noted.");
    // The model's commands cannot mark a fact long-lived (it becomes so when the person confirms it); the first fact is marked so here.
    await runInDurableObject(syloStub(env, "fact sources renoted"), (_instance, state) => {
      state.storage.sql.exec("UPDATE notes SET note_horizon = 'long'");
    });
    model.streamFn = scriptedModel([
      {
        commands: ['sylo note add --text "you’re flying to Dallas on a work trip and always prefer an aisle seat"'],
      },
      { text: ["Got it."] },
    ]).streamFn;
    const second = await say(device, "yes please do", "Got it.");
    expect(second).toBeGreaterThan(first);
    // A message's source is dated by when the message was sent.
    const firstAt = device.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.seq === first ? [frame.at] : []))[0];
    expect(await citations(device)).toEqual({
      "You're flying to Dallas on a work trip and always prefer an aisle seat.": { kind: "message", seq: first, source: expect.any(String), at: firstAt },
    });
  });
});
