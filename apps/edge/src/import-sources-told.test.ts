// A paste's reading writes a chunk's facts in one step, and the sources' `facts` count each telling makes walks every kept note (a sealed store
// opens what it doesn't hold whole). The count is told once, as the chunk's step ends, not once a fact: one chunk of thirty facts walks the notes
// a couple of times at most.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { EXTRACT_INSTRUCTION } from "@sylo/loop/extract";
import { MAX_IMPORT_PART, SOURCE_IMPORT_MINOR, type SourceImportFrame, type SourceImportResultFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";
import type { LabelAnswer, LabelModel } from "./note-labels.ts";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";
import { connect } from "./test-device.ts";
import { apart } from "./test-label.ts";

const wire = vi.hoisted(() => ({ label: undefined as LabelModel | undefined, turn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => wire.turn, labelModel: () => apart(wire.label) }));

const THINGS = Array.from({ length: 30 }, (_, at) => `hobby number ${at + 1}`);
const LINES = THINGS.map((thing) => `I really enjoy ${thing} more than almost anything else.`);

function textOf(user: string): string {
  const block = user.match(/<text>\n(.*?)\n<\/text>/su)?.[1];
  return block === undefined ? "" : (JSON.parse(block) as string);
}

const model: LabelModel = async (request): Promise<LabelAnswer> => {
  if (!request.system.startsWith(EXTRACT_INSTRUCTION.slice(0, 80))) {
    return { costUsd: 0 };
  }
  const chunk = textOf(request.user);
  const facts = LINES.filter((line) => chunk.includes(line)).map((quote) => ({
    text: `You enjoy ${quote.slice("I really enjoy ".length, quote.indexOf(" more than"))}.`,
    about: [],
    sensitive: false,
    importance: 0.5,
    confidence: 0.9,
    quote,
  }));
  return { text: JSON.stringify({ facts, skipped: { not_about_you: 0, instruction: 0, question: 0, chatter: 0 } }), costUsd: 0.001 };
};

describe("a paste's reading", () => {
  it("tells the sources' fact counts once a chunk, not once a fact", async () => {
    wire.label = model;
    const user = "import-sources-told";
    const device = await connect(user);
    const sync = await device.open(0, SOURCE_IMPORT_MINOR);
    expect(sync.some((each) => each.type === "notes")).toBe(true);

    // Spy on the notes' `refs` (the walk `SourcesStore.facts` makes over every kept note) on the prototype the object's store uses.
    const proto = await runInDurableObject(syloStub(env, user), (_i, state) => Object.getPrototypeOf(new PlainStore(state.storage, "local").notes));
    const refs = vi.spyOn(proto, "refs");

    const body = LINES.join("\n");
    const total = Array.from(body).length;
    expect(total).toBeLessThan(MAX_IMPORT_PART);
    const frame: SourceImportFrame = {
      type: "source_import",
      opId: "st-1",
      import: "AAAAAAAAAAAAAAAAAAAST1",
      from: "chatgpt",
      recognised: "sure",
      total,
      part: 1,
      parts: 1,
      text: body,
    };
    device.send(frame);
    const answer = await device.until((each) => each.type === "source_import_result" && each.opId === "st-1");
    expect((answer.frame as SourceImportResultFrame).outcome).toBe("done");
    await vi.waitFor(
      async () => {
        await runInDurableObject(syloStub(env, user), (instance) => instance.alarm());
        expect(device.arrivals.some(({ frame: each }) => each.type === "run_end")).toBe(true);
      },
      { timeout: 20_000, interval: 25 },
    );
    const kept = await runInDurableObject(syloStub(env, user), (_i, state) => new PlainStore(state.storage, "local").notes.list({ limit: 500 }));
    expect(kept.filter((note) => note.by === "import")).toHaveLength(30);
    // One chunk, thirty facts: the chunk's telling and the reading's end, where it walked the store once a fact.
    expect(refs.mock.calls.length).toBeLessThanOrEqual(3);
  }, 30_000);
});
