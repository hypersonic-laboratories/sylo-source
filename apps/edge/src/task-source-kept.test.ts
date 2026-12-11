// A task's notes and cards keep the source the task started with, end to end in a dev user's Sylo in workerd: a Hub app's tool starts a task, and what the
// task raises after the run has left the live set (a command still going when it ends) still says the app, not the person's chat. The run's source is taken
// once, when the task's tools are built, while the run is live (`sourceOf` reads the live set alone).
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { Runs } from "@sylo/loop/runs";
import { scriptedModel, splitModel, textOf } from "@sylo/loop/testing";
import { DEFAULT_APPS } from "@sylo/protocol/client/apps";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import seeds from "./hub-apps/seeds.fixture.json" with { type: "json" };
import { PlainStore } from "./plain-store.ts";
import { SERVER_MINOR, syloStub } from "./sylo.ts";
import { connect } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({
  turnModel: () => model.streamFn,
  labelModel: () => async () => ({ text: '{"decisions":[],"steps":[],"questions":[]}', usage: undefined, reason: "stop" }),
}));
// The Hub this build carries: the signed seed of the app as published to the one tool that starts a task.
vi.mock("./skills/seed-staging.ts", async () => {
  const fixture = (await import("./hub-apps/seeds.fixture.json", { with: { type: "json" } })).default as Record<string, unknown>;
  return { HUB_SEED_TEXT: JSON.stringify(fixture.tasker) };
});

const WAIT_MS = 20_000;
const TEST_MS = 60_000;
const DAY = 86_400_000;
const WITH_APP = [...DEFAULT_APPS, { app: "meeting-notes", place: "hidden" as const }];
const MANIFEST = (JSON.parse(seeds.tasker.index.text) as { entries: { manifest: string }[] }).entries[0]?.manifest ?? "";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(seeds.tasker.issued + DAY);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("a Hub app's task", () => {
  it("keeps a note with the app's source when the run has left the live set by the time the note is written", { timeout: TEST_MS }, async () => {
    const task = scriptedModel([{ commands: ['sylo note add --text "The notes app wrote this"'] }, { text: ["Done."] }]);
    model.streamFn = splitModel(scriptedModel([{ commands: ['sylo meeting-notes summarize --notes "write it up"'] }, { text: ["Started it."] }]), task);
    // From the task's first model call on, the run reads as gone from the live set, as it does once it has ended: only a source taken before then is still the app's.
    const sourceOf = Runs.prototype.sourceOf;
    vi.spyOn(Runs.prototype, "sourceOf").mockImplementation(function (this: Runs<unknown>, runId: string) {
      return task.calls.length > 0 ? undefined : sourceOf.call(this, runId);
    });
    const userId = `task-source-kept-${crypto.randomUUID()}`;
    const current = await connect(userId);
    current.send({ type: "hello", minor: SERVER_MINOR, afterSeq: 0, client: "test/1.0" });
    await current.drain();
    current.send({ type: "apps_set", apps: WITH_APP, shown: { "meeting-notes": MANIFEST } });
    await current.until((frame) => frame.type === "apps" && frame.hub?.["meeting-notes"]?.state === "running", WAIT_MS);
    current.send({ type: "send", clientMessageId: "one", text: "Use my notes app" });
    const { frame: start } = await current.until((frame) => frame.type === "run_start", WAIT_MS);
    await current.until((frame) => frame.type === "run_end", WAIT_MS);
    const ran = start.type === "run_start" ? start.runId : "";
    const [note] = await runInDurableObject(syloStub(env, userId), (_instance, state) => new PlainStore(state.storage, "local").notes.list({ limit: 5 }));
    const told = (task.calls.at(-1)?.messages ?? []).filter((message) => message.role === "toolResult").map((message) => textOf(message));
    expect(note, JSON.stringify(told).slice(0, 420)).toMatchObject({
      text: "The notes app wrote this",
      source: { app: "a-meeting-notes", by: "app", action: "summarize", run: ran },
    });
  });
});
