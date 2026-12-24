import type { WholeResult } from "@sylo/cli/command-line";
import type { CheckpointStore } from "@sylo/loop/store";
import { describe, expect, test } from "vitest";
import { WorkFolderDesk, type WorkFolderHost } from "./work-folder-desk.ts";

function memory(): CheckpointStore {
  const held = new Map<string, Uint8Array>();
  return {
    put: async (key, bytes) => void held.set(key, bytes),
    get: async (key) => held.get(key),
    delete: async (key) => void held.delete(key),
  };
}

function deskWith(over: Partial<WorkFolderHost> = {}): WorkFolderDesk {
  let now = 1_000;
  return new WorkFolderDesk({
    checkpoints: memory(),
    now: () => (now += 10),
    keepsWork: () => true,
    sensitiveWork: () => false,
    historyFloor: () => 0,
    handedBack: () => undefined,
    threadOfRun: async () => ({ thread: undefined }),
    liveRun: () => undefined,
    later: () => undefined,
    ...over,
  });
}

const text = "x".repeat(5_000);
const answer = (namespace: string, action = "list"): WholeResult => ({ namespace, action, flags: {}, text });
const reader = { work: "turn-1", thread: () => undefined };

describe("what the desk keeps", () => {
  test("keeps a long result of a lab account under an id the work can read back", async () => {
    const desk = deskWith();
    const id = await desk.keepFor(reader)(answer("web", "fetch"));
    expect(id).toBeDefined();
    const read = await desk.readFor({ ...reader })(`work/${id}`, new AbortController().signal);
    expect(read.text).toBe(text);
  });

  test.each([["details"], ["vault"], ["skill"]])("never keeps what %s answered", async (namespace) => {
    expect(await deskWith().keepFor(reader)(answer(namespace))).toBeUndefined();
  });

  test("keeps nothing for work that read something private, or in a mode that keeps no work", async () => {
    expect(await deskWith({ sensitiveWork: () => true }).keepFor(reader)(answer("web", "fetch"))).toBeUndefined();
    expect(await deskWith({ keepsWork: () => false }).keepFor(reader)(answer("web", "fetch"))).toBeUndefined();
  });
});
