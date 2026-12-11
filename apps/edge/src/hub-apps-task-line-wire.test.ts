// A task is told which Hub apps the person has in its first message, as a turn is after the person's message (the apps spec, rule 19; the hub spec, rule 28),
// end to end in a dev user's Sylo in workerd: one reading of their Hub record (`#hubAppStates`) behind both. An account with no Hub app is told nothing, and the
// line is the Hub's record, never the brief's words.
import type { StreamFn } from "@sylo/loop/agent-run";
import { type ScriptedModel, scriptedModel, splitModel, textOf } from "@sylo/loop/testing";
import { DEFAULT_APPS } from "@sylo/protocol/client/apps";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import seeds from "./hub-apps/seeds.fixture.json" with { type: "json" };
import { SERVER_MINOR } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const world = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => world.streamFn, labelModel: () => undefined }));
// The Hub this build carries: the signed seed of the Meeting notes app as published.
vi.mock("./skills/seed-staging.ts", async () => {
  const fixture = (await import("./hub-apps/seeds.fixture.json", { with: { type: "json" } })).default as Record<string, unknown>;
  return { HUB_SEED_TEXT: JSON.stringify(fixture.published) };
});

const WAIT_MS = 20_000;
const TEST_MS = 60_000;
const DAY = 86_400_000;
const WITH_APP = [...DEFAULT_APPS, { app: "meeting-notes", place: "hidden" as const }];
const SHOWN = { "meeting-notes": (JSON.parse(seeds.published.index.text) as { entries: { manifest: string }[] }).entries[0]?.manifest ?? "" };
const ADDED = '"Meeting notes" (meeting-notes, added)';
const REMOVED = '"Meeting notes" (meeting-notes, removed)';
const BRIEF = "Use the Meeting notes app on these notes: we said friday";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(seeds.published.issued + DAY);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  world.streamFn = undefined;
});

/** Opens a device, and adds the Meeting notes app on it when `add` is set. */
async function open(userId: string, add = false): Promise<Device> {
  const current = await connect(userId);
  current.send({ type: "hello", minor: SERVER_MINOR, afterSeq: 0, client: "test/1.0" });
  await current.drain();
  if (add) {
    await setApps(current, WITH_APP, SHOWN);
  }
  return current;
}

async function setApps(current: Device, apps: typeof WITH_APP | typeof DEFAULT_APPS, shown: Record<string, string>): Promise<void> {
  current.send({ type: "apps_set", apps: [...apps], shown });
  await current.until((frame) => frame.type === "apps", WAIT_MS);
}

/** The first message of the task `brief` starts on the next message `device` sends: returned once the task has said it is done. */
async function taskFirstMessage(device: Device, brief = BRIEF): Promise<string> {
  const conversation = scriptedModel([{ commands: [`sylo task start --title "Meeting notes" --brief "${brief}"`] }, { text: ["On it."] }], {
    text: ["UNSCRIPTED"],
  });
  const task: ScriptedModel = scriptedModel([{ text: ["Task finished."] }]);
  world.streamFn = splitModel(conversation, task);
  device.send({ type: "send", clientMessageId: `m-${crypto.randomUUID()}`, text: "Use the Meeting notes app on these notes" });
  await device.until((frame) => frame.type === "run_end", WAIT_MS);
  await device.until((frame) => frame.type === "message" && frame.text === "Task finished.", WAIT_MS);
  const users = (task.calls[0]?.messages ?? []).filter((message) => message.role === "user");
  return users.map((message) => textOf(message)).join("\n");
}

describe("a task's first message", () => {
  it("names the Hub app the person added, after the brief", { timeout: TEST_MS }, async () => {
    const device = await open(`task-hub-added-${crypto.randomUUID()}`, true);
    const first = await taskFirstMessage(device);
    expect(first).toContain(BRIEF);
    expect(first).toContain(ADDED);
    expect(first.indexOf(ADDED)).toBeGreaterThan(first.indexOf(BRIEF));
  });

  it("names the Hub app they took out as removed, not as added", { timeout: TEST_MS }, async () => {
    const device = await open(`task-hub-removed-${crypto.randomUUID()}`, true);
    await setApps(device, DEFAULT_APPS, {});
    const first = await taskFirstMessage(device);
    expect(first).toContain(REMOVED);
    expect(first).not.toContain("(meeting-notes, added)");
  });

  it("holds no Hub line for a person with no Hub app", { timeout: TEST_MS }, async () => {
    const device = await open(`task-hub-none-${crypto.randomUUID()}`);
    const first = await taskFirstMessage(device);
    expect(first).toContain(BRIEF);
    expect(first).not.toContain("Hub apps:");
  });
});
