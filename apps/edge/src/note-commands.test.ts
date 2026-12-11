// Your Sylo forgets a note when asked (the commands spec, rules 51 to 54), end to end in workerd on a person's own Durable Object:
// a turn of the conversation removes the one note they mean by its number.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { readingModel, type ScriptedModel, scriptedModel, textOf } from "@sylo/loop/testing";
import { FRONT_TURN_KEY } from "@sylo/loop/turns";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Your Sylo's turns and runs call scripted models instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const WAIT_MS = 20_000;
const TEST_MS = 40_000;

function isReply(frame: ServerFrame, text: string): boolean {
  return frame.type === "message" && frame.from === "sylo" && frame.text === text;
}

/** One turn: the person's message, your Sylo's last word `reply`, and the turn over, its checkpoint gone. */
async function turn(device: Device, userId: string, ask: string, reply: string): Promise<void> {
  device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: ask });
  await device.until((frame) => isReply(frame, reply), WAIT_MS);
  await vi.waitFor(async () => expect(await checkpoint(userId)).toBe(false), { timeout: WAIT_MS });
}

function checkpoint(userId: string): Promise<boolean> {
  return runInDurableObject(syloStub(env, userId), async (_instance, state) => {
    return (await new PlainStore(state.storage, "local").checkpoints.get(FRONT_TURN_KEY)) !== undefined;
  });
}

/** The notes the person's store holds, newest first, as `[id, who wrote the words, the words, version]`. */
function kept(userId: string): Promise<(readonly [number, string, string, number])[]> {
  return runInDurableObject(syloStub(env, userId), async (_instance, state) => {
    const notes = await new PlainStore(state.storage, "local").notes.list({ limit: 50 });
    return notes.map((note) => [note.id, note.by, note.text, note.version] as const);
  });
}

/** What the last `count` commands of a call's reply answered, from the transcript the following call was sent: the turns before it replay their commands ahead of them. */
function resultsAt(scripted: ScriptedModel, call: number, count: number): string[] {
  return (scripted.calls[call]?.messages ?? [])
    .filter((message) => message.role === "toolResult")
    .map(textOf)
    .slice(-count);
}

function steps(device: Device): string[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "step" && frame.state === "running" ? [frame.label] : []));
}

describe("your Sylo's notes, changed and removed by its commands", () => {
  it("in a turn of the conversation, forgets a note they name, read from the list first", { timeout: TEST_MS }, async () => {
    const userId = "notes forgotten in a turn";
    const lines: string[] = [];
    for (const level of ["log", "info", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" ")));
    }
    const device = await connect(userId);
    await device.open();
    model.streamFn = scriptedModel([
      { commands: ['sylo note add --text "Dentist on Friday at 10"', 'sylo note add --text "Gate code 4521" --topic Home'] },
      { text: ["Noted."] },
    ]).streamFn;
    await turn(device, userId, "Dentist is Friday at 10, and the gate code is 4521", "Noted.");

    const asked = readingModel((_results, call) => {
      if (call === 1) {
        return { commands: ["sylo note list"] };
      }
      if (call === 2) {
        return { commands: ["sylo note remove --id 2"] };
      }
      return { text: ["Forgotten."] };
    });
    model.streamFn = asked.streamFn;
    await turn(device, userId, "Forget the gate code", "Forgotten.");

    const [list = "", removed = ""] = resultsAt(asked, 2, 2);
    expect(list).toMatch(/#2\b/);
    expect(list).toMatch(/#1\b/);
    expect(removed).toMatch(/^Removed: its words have left your notes/);
    expect(await kept(userId)).toEqual([[1, "sylo", "Dentist on Friday at 10", 1]]);
    // What the person saw of it while the turn worked: steps in plain words, with nothing of a note in them.
    expect(steps(device).slice(-2)).toEqual(["Looking through your facts", "Updating your facts"]);
    // The logs say that turns ran and ended, and nothing of a note: not its words or its topic.
    vi.restoreAllMocks();
    const logged = lines.join("\n");
    expect(logged).toContain("turn");
    // A field's name (the `code` of a skipped filing) is not content: only the values are read for a note's words.
    const values = logged.replace(/"[A-Za-z_.]+":/g, "");
    for (const word of ["Dentist", "Friday", "Gate", "code", "Home"]) {
      expect(values, word).not.toContain(word);
    }
  });

  it("tells the person's devices of each note a turn forgets, with the turn, its thread and the words before; a call that removed nothing tells nothing", {
    timeout: TEST_MS,
  }, async () => {
    const userId = "notes told to devices";
    const device = await connect(userId);
    await device.open(0, 7);
    const older = await connect(userId);
    await older.open(0, 6);
    model.streamFn = scriptedModel([
      { commands: ['sylo note add --text "Dentist on Friday at 10"', 'sylo note add --text "Spare key is with the neighbour" --topic Home'] },
      { text: ["Noted."] },
    ]).streamFn;
    await turn(device, userId, "Dentist is Friday at 10, and the spare key is with the neighbour", "Noted.");

    const asked = readingModel((_results, call) => {
      if (call === 1) {
        return { commands: ["sylo note list"] };
      }
      if (call === 2) {
        return { commands: ["sylo note remove --id 2"] };
      }
      // None of these removes a note: one that is gone, and an id no note has.
      return call === 3 ? { commands: ["sylo note remove --id 2", "sylo note remove --id 9"] } : { text: ["Forgotten, in here."] };
    });
    model.streamFn = asked.streamFn;
    device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: "Forget the spare key", thread: "side-1" });
    await device.until((frame) => isReply(frame, "Forgotten, in here."), WAIT_MS);
    await vi.waitFor(async () => expect(await checkpoint(userId)).toBe(false), { timeout: WAIT_MS });
    await device.drain();

    // What the two calls that removed nothing answered the model: nothing of them reached a device.
    expect(resultsAt(asked, 3, 2)).toEqual([expect.stringMatching(/^error not_found: /), expect.stringMatching(/^error not_found: /)]);
    const frames = device.arrivals.map(({ frame }) => frame);
    const told = frames.filter((frame) => frame.type === "note");
    // One frame for the removal, with the turn, its thread and the words before, and none for the two calls that removed nothing.
    const removals = told.filter((frame) => frame.type === "note" && frame.gone !== undefined);
    expect(removals).toEqual([
      {
        type: "note",
        note: 2,
        version: 2,
        gone: expect.any(Number),
        cause: "turn",
        thread: "side-1",
        was: { text: "Spare key is with the neighbour", topic: "Home" },
      },
    ]);
    expect(told.at(-1)).toEqual(removals[0]);
    // The count of notes after it: one once the spare key went.
    expect(frames.flatMap((frame) => (frame.type === "notes" ? [frame.count] : [])).at(-1)).toBe(1);
    // A connection from before the notes hears the conversation and nothing of them.
    expect((await older.drain()).filter((frame) => frame.type === "note" || frame.type === "notes")).toEqual([]);
    expect(await kept(userId)).toEqual([[1, "sylo", "Dentist on Friday at 10", 1]]);
  });
});
