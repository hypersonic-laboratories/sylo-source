// biome-ignore-all lint/security/noSecrets: blocks and copy written out, which only look random.
// The import as a task, end to end in workerd (client protocol, rules 297 to 303): a device whose guided start asks for the import sends its
// lines as a task, every device is told the run, the server files the notes on its own at the total, and the conversation says where to follow
// it and when it is done, with no model reading what was pasted. A connection of minor 24 cannot send the task members.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { IMPORT_TASK_MINOR, ONBOARDING_MINOR, PROTOCOL_MINOR, type ServerFrame, WORK_SOURCE_MINOR } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";
import type { LabelAnswer, LabelModel } from "./note-labels.ts";
import { syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";
import { apart } from "./test-label.ts";

const wire = vi.hoisted(() => ({ turn: undefined as StreamFn | undefined, label: undefined as LabelModel | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => wire.turn, labelModel: () => apart(wire.label) }));

void env;

/** A model that files each line naming a person under that person. */
const people: LabelModel = async ({ user }): Promise<LabelAnswer> => {
  const lines = JSON.parse(user.match(/<lines>\n(.*)\n<\/lines>$/su)?.[1] ?? "[]") as string[];
  const proposals = lines.flatMap((line, at) => (line.includes("Sara") ? [{ n: at + 1, about: [{ name: "Sara", kind: "person" }] }] : []));
  return { text: JSON.stringify({ lines: proposals }), costUsd: 0.0004 };
};

async function setUp(userId: string, minor = IMPORT_TASK_MINOR): Promise<Device> {
  const device = await connect(userId);
  await device.open(0, minor);
  device.send({ type: "profile", name: "Maple", character: "hedgehog" });
  await device.until((frame) => frame.type === "profile");
  return device;
}

/** A device whose guided start has asked the import step: the opening said, the email skipped. */
async function atImportCard(userId: string, minor = IMPORT_TASK_MINOR): Promise<Device> {
  const device = await setUp(userId, minor);
  device.send({ type: "greet", opId: "greet-1" });
  await device.until((frame) => frame.type === "greeting_result");
  await device.until((frame) => frame.type === "message" && frame.text.includes("Connect("));
  device.send({ type: "onboarding_answer", opId: "skip-1", step: "email", answer: "skip" });
  await device.until((frame) => frame.type === "message" && frame.text.includes("Import()"));
  return device;
}

function messages(device: Device): string[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.from === "sylo" ? [frame.text] : []));
}

function runFrames(device: Device): ServerFrame[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type.startsWith("run_") ? [frame] : []));
}

const LINES = ["Their wife is Sara", "They skate", "They like tea"];

describe("an import sent as a task", () => {
  it("says the run came from an import, to a connection of the minor that has it and not to one below", async () => {
    wire.label = people;
    wire.turn = undefined;
    const device = await atImportCard("import-wire-source", PROTOCOL_MINOR);
    const below = await connect("import-wire-source");
    await below.open(0, WORK_SOURCE_MINOR - 1);
    device.send({ type: "notes_import", opId: "imp-1", batch: "b-1", from: "chatgpt", lines: LINES, task: true, total: 3 });
    await device.until((frame) => frame.type === "run_end");
    expect(runFrames(device)[0]).toMatchObject({ type: "run_start", runId: "import-b-1", kind: "import", source: { app: "import", by: "person" } });
    await below.until((frame) => frame.type === "run_end");
    expect(runFrames(below)[0]).toMatchObject({ type: "run_start", runId: "import-b-1" });
    expect(runFrames(below)[0]).not.toHaveProperty("source");
  });

  it("opens a run every device sees, files on its own at the total, ends done, and the conversation follows it without a model", async () => {
    wire.label = people;
    wire.turn = undefined;
    const device = await atImportCard("import-wire-whole");
    device.send({ type: "notes_import", opId: "imp-1", batch: "b-1", from: "chatgpt", lines: LINES, task: true, total: 3 });
    await device.until((frame) => frame.type === "run_end");
    const result = (await device.until((frame) => frame.type === "note_result" && frame.opId === "imp-1")).frame;
    expect(result).toMatchObject({ outcome: "done" });

    const frames = runFrames(device);
    // An external run (this import, as a phone call is) is never listed as a clean task: a later task that reads its note is marked as outside content.
    const clean = await runInDurableObject(syloStub(env, "import-wire-whole"), (_instance, state) => state.storage.kv.get("memory-search.clean-runs"));
    expect(Array.isArray(clean) ? clean : []).not.toContain("import-b-1");
    expect(frames[0]).toMatchObject({ type: "run_start", runId: "import-b-1", title: "Adding memories from ChatGPT", kind: "import", progress: 0 });
    expect(frames.at(-1)).toMatchObject({ type: "run_end", runId: "import-b-1", outcome: "done" });
    const labels = frames.flatMap((frame) => (frame.type === "run_step" ? [`${frame.state} ${frame.label}`] : []));
    expect(labels).toContain("done Bringing them in");
    expect(labels).toContain("done Brought in 3 memories");
    expect(labels).toContain("done Filing them");
    expect(labels.at(-1)).toBe("done Filed under 1 subject");
    const progress = frames.flatMap((frame) => (frame.type === "run_update" && frame.progress !== undefined ? [frame.progress] : []));
    expect(progress).toEqual([...progress].sort((a, b) => a - b));
    expect(progress.at(-1)).toBe(100);

    // Beat 8 says where to follow it, beat 9 says it is done, with the names it filed under; the pasted words are in neither.
    await device.until((frame) => frame.type === "message" && frame.text.startsWith("All done"));
    const said = messages(device);
    const [follow, done] = said.slice(-2);
    expect(follow).toContain("Great, I'm adding these to your Mepedia now. You can follow along in Tasks.");
    expect(follow).toContain('@Open("thing:import-b-1")');
    expect(done).toBe("All done! Your memories are in your Mepedia. I filed them under Sara. What's first on your plate?");
    expect(said.join("\n")).not.toMatch(/skate|tea/u);
    expect(device.arrivals.filter(({ frame }) => frame.type === "onboarding").at(-1)?.frame).toMatchObject({ import: "imported" });
    // The import earns its own sticker, not the one for a task done.
    expect(device.arrivals.some(({ frame }) => frame.type === "stickers" && frame.earned.some((sticker) => sticker.id === "day-done"))).toBe(false);

    // A device that connects afterwards holds the same conversation and no run that is going.
    const other = await connect("import-wire-whole");
    const synced = await other.open(0, IMPORT_TASK_MINOR);
    expect(synced.some((frame) => frame.type === "run_start")).toBe(false);
    expect(
      synced
        .filter((frame) => frame.type === "message" && frame.from === "sylo")
        .map((frame) => (frame.type === "message" ? frame.text : ""))
        .slice(-1)[0],
    ).toBe(done);
  });

  it("says so when everything it read was kept already, leaves the card open to try again, and never says it brought anything in", async () => {
    wire.label = people;
    wire.turn = undefined;
    const device = await atImportCard("import-wire-same");
    // The same lines came in once already, as a plain import that is no task of the start.
    device.send({ type: "notes_import", opId: "pre-1", batch: "b-pre", from: "chatgpt", lines: LINES });
    await device.until((frame) => frame.type === "note_result" && frame.opId === "pre-1");
    device.send({ type: "notes_import", opId: "imp-1", batch: "b-same", from: "chatgpt", lines: LINES, task: true, total: 3 });
    await device.until((frame) => frame.type === "message" && frame.text.startsWith("Everything in that was in your Mepedia already"));
    const said = messages(device).slice(-1)[0] ?? "";
    expect(said).toBe("Everything in that was in your Mepedia already, so there was nothing new to add. What's first on your plate?");
    expect(said).not.toMatch(/Done|All done/);
    // the step is open again: the card in the thread works, and the person can still skip it
    expect(device.arrivals.filter(({ frame }) => frame.type === "onboarding").at(-1)?.frame).toMatchObject({ import: "asked" });
    device.send({ type: "onboarding_answer", opId: "skip-2", step: "import", answer: "skip" });
    const result = (await device.until((frame) => frame.type === "onboarding_result" && frame.opId === "skip-2")).frame;
    expect(result).toMatchObject({ outcome: "done" });
  });

  it("is a run in the sync of a device that connects while it goes", async () => {
    wire.label = people;
    wire.turn = undefined;
    const device = await atImportCard("import-wire-sync");
    // Two of the three lines: the run is open and waits for the rest.
    device.send({ type: "notes_import", opId: "imp-1", batch: "b-2", from: "chatgpt", lines: LINES.slice(0, 2), task: true, total: 3 });
    await device.until((frame) => frame.type === "note_result" && frame.opId === "imp-1");
    const other = await connect("import-wire-sync");
    const synced = await other.open(0, IMPORT_TASK_MINOR);
    expect(synced.find((frame) => frame.type === "run_start")).toMatchObject({ runId: "import-b-2", kind: "import", progress: 33 });
    // The device that connected earlier learns the last line the same way, and the run ends.
    device.send({ type: "notes_import", opId: "imp-2", batch: "b-2", from: "chatgpt", lines: LINES.slice(2), task: true, total: 3 });
    await device.until((frame) => frame.type === "run_end");
  });

  it("is refused by a connection of minor 24, which knows no task, and is a plain import for one that sends none", async () => {
    wire.label = people;
    const old = await setUp("import-wire-old", ONBOARDING_MINOR);
    old.send({ type: "notes_import", opId: "imp-1", batch: "b-3", from: "chatgpt", lines: LINES, task: true, total: 3 });
    expect(await old.drain()).toContainEqual(expect.objectContaining({ type: "error", code: "invalid_frame" }));

    const plain = await setUp("import-wire-plain");
    plain.send({ type: "notes_import", opId: "imp-1", batch: "b-4", from: "chatgpt", lines: LINES });
    await plain.until((frame) => frame.type === "note_result" && frame.opId === "imp-1");
    expect(runFrames(plain)).toEqual([]);
  });
});
