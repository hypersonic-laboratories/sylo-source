// Your Sylo says who or what a note is about (the commands spec, rules 59 to 63), end to end in workerd on a person's own Durable Object:
// a turn files notes under subjects, reuses the spelling the notes already hold, and finds a note by a subject's name.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { readingModel, type ScriptedModel, textOf } from "@sylo/loop/testing";
import { FRONT_TURN_KEY } from "@sylo/loop/turns";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Your Sylo's turns call scripted models instead of the network.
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
  await vi.waitFor(
    async () => {
      const open = await runInDurableObject(syloStub(env, userId), async (_instance, state) => {
        return (await new PlainStore(state.storage, "local").checkpoints.get(FRONT_TURN_KEY)) !== undefined;
      });
      expect(open).toBe(false);
    },
    { timeout: WAIT_MS },
  );
}

/** What each command of a call's reply answered, from the transcript the following call was sent. */
function resultsAt(scripted: ScriptedModel, call: number): string[] {
  return (scripted.calls[call]?.messages ?? []).filter((message) => message.role === "toolResult").map(textOf);
}

/** What the commands of call `call - 1` alone answered: the results the call before had not yet seen. */
function newAt(scripted: ScriptedModel, call: number): string[] {
  return resultsAt(scripted, call).slice(call > 1 ? resultsAt(scripted, call - 1).length : 0);
}

describe("your Sylo's notes, filed under who or what they are about", () => {
  it("files notes under subjects, reuses a kept spelling, and finds one by a name", {
    timeout: TEST_MS,
  }, async () => {
    const userId = "notes about subjects";
    const lines: string[] = [];
    for (const level of ["log", "info", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" ")));
    }
    const device = await connect(userId);
    await device.open(0, 7);

    const filing = readingModel((_results, call) => {
      switch (call) {
        case 1:
          return { commands: ['sylo note add --text "Has the spare keys" --about "person:Ana Souza"'] };
        case 2:
          return { commands: ["sylo note subjects"] };
        case 3:
          // Another spelling and another kind of the same subject: kept as the notes already hold it.
          return { commands: ['sylo note add --text "Dinner on Friday" --about "place: ana  souza" --about Organisation:Lumen'] };
        case 4:
          return { commands: ["sylo note search --query souza"] };
        default:
          return { text: ["Noted."] };
      }
    });
    model.streamFn = filing.streamFn;
    await turn(device, userId, "Ana Souza has the spare keys, and we have dinner at Lumen with her on Friday", "Noted.");
    // A note's receipt names no number or subject: the person's own page shows them.
    expect(newAt(filing, 1)).toEqual(["Saved."]);
    expect(newAt(filing, 2).join("\n")).toContain("Ana Souza, 1 note");
    expect(newAt(filing, 3)).toEqual(["Saved."]);
    const found = newAt(filing, 4).join("\n");
    expect(found).toContain("#2 Dinner on Friday");
    expect(found).toContain("#1 Has the spare keys");

    const kept = await runInDurableObject(syloStub(env, userId), async (_instance, state) => {
      const store = new PlainStore(state.storage, "local");
      return { notes: await store.notes.list({ limit: 5 }), subjects: await store.notes.subjects() };
    });
    expect(kept.notes.map((note) => [note.id, note.by, note.text, note.about, note.version])).toEqual([
      [
        2,
        "sylo",
        "Dinner on Friday",
        [
          { name: "Ana Souza", kind: "person" },
          { name: "Lumen", kind: "org" },
        ],
        1,
      ],
      [1, "sylo", "Has the spare keys", [{ name: "Ana Souza", kind: "person" }], 1],
    ]);
    expect(kept.subjects).toEqual([
      { name: "Ana Souza", kind: "person", notes: 2 },
      { name: "Lumen", kind: "org", notes: 1 },
    ]);
    // No log line holds a subject's name.
    vi.restoreAllMocks();
    const logged = lines.join("\n");
    for (const name of ["Souza", "Lumen"]) {
      expect(logged, name).not.toContain(name);
    }
  });
});
