// The documents your Sylo writes, in a person's own Sylo end to end in workerd (client protocol, rules 427 to 446): a turn writes one with
// `sylo doc write`, the message after it carries the card, a device reads the body and keeps or deletes it, it all survives an eviction, an older
// connection hears nothing of it, and what is logged says that a document was written, never what it held.
import { abortAllDurableObjects } from "cloudflare:test";
import type { StreamFn } from "@sylo/loop/agent-run";
import type { ArtifactRef } from "@sylo/loop/artifact-store";
import { scriptedModel } from "@sylo/loop/testing";
import { ARTIFACTS_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({
  turnModel: () => model.streamFn,
  labelModel: () => undefined,
}));

const WAIT_MS = 20_000;
const TEST_MS = 60_000;
const CANARY = "zanzibar";

afterEach(() => {
  vi.restoreAllMocks();
});

function hear(lines: string[]): void {
  for (const level of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" ")));
  }
}

async function open(userId: string, minor = ARTIFACTS_MINOR): Promise<{ readonly device: Device; readonly sync: ServerFrame[] }> {
  const device = await connect(userId);
  device.send({ type: "hello", minor, afterSeq: 0, client: "test/1.0" });
  return { device, sync: await device.drain() };
}

async function say(device: Device, text: string, reply: string): Promise<void> {
  device.send({ type: "send", clientMessageId: crypto.randomUUID(), text });
  await vi.waitFor(() => expect(device.arrivals.some(({ frame }) => frame.type === "message" && frame.from === "sylo" && frame.text === reply)).toBe(true), {
    timeout: WAIT_MS,
  });
  await device.until((frame) => frame.type === "presence" && frame.state === "idle", WAIT_MS);
}

async function answer<T extends ServerFrame["type"]>(
  device: Device,
  type: T,
  key: "requestId" | "opId",
  id: string,
): Promise<Extract<ServerFrame, { type: T }>> {
  const { frame } = await device.until(
    (candidate) => candidate.type === type && key in candidate && (candidate as Record<string, unknown>)[key] === id,
    WAIT_MS,
  );
  return frame as Extract<ServerFrame, { type: T }>;
}

function cardsOn(frame: ServerFrame | undefined): readonly ArtifactRef[] {
  return frame?.type === "message" && frame.from === "sylo" ? (frame.artifacts ?? []) : [];
}

function cards(frames: readonly ServerFrame[]): string[] {
  return frames.flatMap((frame) => cardsOn(frame).map((ref) => ref.id));
}

describe("the documents your Sylo writes", () => {
  it("writes one in a turn, hangs it on the next message, reads it back, keeps and deletes it, across an eviction", { timeout: TEST_MS }, async () => {
    const userId = "documents turn";
    const lines: string[] = [];
    hear(lines);
    const { device } = await open(userId);
    model.streamFn = scriptedModel([
      { commands: [`sylo doc write --title "Weekly report" --text "# Week ${CANARY}\nSix things happened."`] },
      { text: ["Here is the report."] },
    ]).streamFn;
    await say(device, "Write me the weekly report", "Here is the report.");

    const message = device.arrivals
      .map(({ frame }) => frame)
      .find((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === "Here is the report.");
    expect(message).toMatchObject({
      type: "message",
      artifacts: [{ kind: "document", title: "Weekly report", version: 1, state: "ready", kept: false, seq: expect.any(Number) }],
    });
    const ref = cardsOn(message)[0];
    const id = ref?.id ?? "";
    // The card came after the document's own frame, which every connection hears when it is written.
    expect(device.arrivals.some(({ frame }) => frame.type === "artifact" && frame.artifact.id === id)).toBe(true);

    device.send({ type: "artifact_get", requestId: "get-1", id });
    expect(await answer(device, "artifact_body", "requestId", "get-1")).toMatchObject({
      id,
      version: 1,
      format: "md",
      text: `# Week ${CANARY}\nSix things happened.`,
    });
    device.send({ type: "artifact_get", requestId: "get-2", id, have: 1 });
    expect(await answer(device, "artifact_body", "requestId", "get-2")).toMatchObject({ id, version: 1, unchanged: true });

    device.send({ type: "artifact_keep", opId: "keep-1", id, kept: true });
    const kept = await answer(device, "artifact_result", "opId", "keep-1");
    expect(kept).toMatchObject({ outcome: "done", artifact: { id, kept: true } });

    // After an eviction the library, the body and the card on the message replay all come back.
    await abortAllDurableObjects();
    const again = await open(userId);
    expect(cards(again.sync)).toEqual([id]);
    again.device.send({ type: "artifacts_list", requestId: "list-1" });
    const page = await answer(again.device, "artifacts_page", "requestId", "list-1");
    expect(page.artifacts.map((each) => each.id)).toEqual([id]);
    expect(page.artifacts[0]?.kept).toBe(true);
    again.device.send({ type: "artifact_get", requestId: "get-3", id });
    expect(await answer(again.device, "artifact_body", "requestId", "get-3")).toMatchObject({ text: `# Week ${CANARY}\nSix things happened.` });

    again.device.send({ type: "artifact_get", requestId: "get-4", id: "A".repeat(22) });
    expect(await answer(again.device, "artifact_body", "requestId", "get-4")).toMatchObject({ code: "not_found" });

    again.device.send({ type: "artifact_delete", opId: "del-1", id });
    expect(await answer(again.device, "artifact_result", "opId", "del-1")).toMatchObject({ outcome: "done" });
    await again.device.until((frame) => frame.type === "artifact_gone" && frame.id === id, WAIT_MS);
    again.device.send({ type: "artifacts_list", requestId: "list-2" });
    expect((await answer(again.device, "artifacts_page", "requestId", "list-2")).artifacts).toEqual([]);
    again.device.send({ type: "artifact_delete", opId: "del-2", id });
    expect(await answer(again.device, "artifact_result", "opId", "del-2")).toMatchObject({ outcome: "refused", code: "not_found" });

    // What was logged says a document was written and read, and nothing of what it held.
    vi.restoreAllMocks();
    const logged = lines.join("\n");
    expect(logged).toContain("artifact.");
    for (const word of [CANARY, "Weekly report", "Six things", id]) {
      expect(logged, word).not.toContain(word);
    }
  });

  it("tells a connection of an older minor nothing of it, and refuses its reads", { timeout: TEST_MS }, async () => {
    const userId = "documents older minor";
    const old = await open(userId, ARTIFACTS_MINOR - 1);
    const current = await open(userId);
    model.streamFn = scriptedModel([{ commands: ['sylo doc write --title "Notes" --text "A line."'] }, { text: ["Done."] }]).streamFn;
    await say(current.device, "Write notes", "Done.");
    old.device.send({ type: "ping" });
    await old.device.drain();
    const heard = old.device.arrivals.map(({ frame }) => frame);
    expect(heard.some((frame) => frame.type.startsWith("artifact"))).toBe(false);
    expect(cards(heard)).toEqual([]);
    old.device.send({ type: "artifacts_list", requestId: "list-old" });
    expect((await old.device.until((frame) => frame.type === "error", WAIT_MS)).frame).toMatchObject({ type: "error", code: "unknown_frame" });
  });

  it("takes a side thread's documents with it when the thread is erased, and tells every connection", { timeout: TEST_MS }, async () => {
    const userId = "documents erase thread";
    const { device } = await open(userId);
    const other = await open(userId);
    model.streamFn = scriptedModel([{ commands: ['sylo doc write --title "Surprise party" --text "Saturday at 8."'] }, { text: ["Planned."] }]).streamFn;
    device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: "Plan the party", thread: "side-1" });
    const written = await device.until((frame) => frame.type === "artifact" && frame.artifact.thread === "side-1", WAIT_MS);
    const id = written.frame.type === "artifact" ? written.frame.artifact.id : "";
    await device.until((frame) => frame.type === "presence" && frame.state === "idle", WAIT_MS);

    device.send({ type: "erase_thread", thread: "side-1" });
    await device.until((frame) => frame.type === "artifact_gone" && frame.id === id, WAIT_MS);
    await other.device.until((frame) => frame.type === "artifact_gone" && frame.id === id, WAIT_MS);
    device.send({ type: "artifacts_list", requestId: "list-1" });
    expect((await answer(device, "artifacts_page", "requestId", "list-1")).artifacts).toEqual([]);
  });
});
