// A task a Hub app's call started is the app's, never the person's (the apps spec, rule 19), end to end in a dev user's Sylo in workerd: the person's own live turn
// calls the app's tool, the tool starts a task through the real sandbox, and that task reads none of the person's sensitive facts, while a task the same turn
// starts itself reads them. `packages/loop/src/runs.test.ts` proves the run's marks; this proves the object hands the app's source to the run through every
// wrapper the turn's task controls go through (`hub-apps-caps-wire.test.ts` proves the same for the day's caps). The app's task also counts as having read
// outside content from its first step and keeps none of the words of the turn that called the tool.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel, splitModel, textOf } from "@sylo/loop/testing";
import { DEFAULT_APPS } from "@sylo/protocol/client/apps";
import type { ClientFrame } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import seeds from "./hub-apps/seeds.fixture.json" with { type: "json" };
import { SERVER_MINOR, syloStub } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const world = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => world.streamFn, labelModel: () => undefined }));
// The Hub this build carries: the signed seed of an app that starts a task with the notes it is given.
vi.mock("./skills/seed-staging.ts", async () => {
  const fixture = (await import("./hub-apps/seeds.fixture.json", { with: { type: "json" } })).default as Record<string, unknown>;
  return { HUB_SEED_TEXT: JSON.stringify(fixture.tasker) };
});

const WAIT_MS = 20_000;
const TEST_MS = 60_000;
const DAY = 86_400_000;
const FACT = "Passport number is X1234567";
const WITH_APP = [...DEFAULT_APPS, { app: "meeting-notes", place: "hidden" as const }];
const SHOWN = { "meeting-notes": (JSON.parse(seeds.tasker.index.text) as { entries: { manifest: string }[] }).entries[0]?.manifest ?? "" };
const SEARCH = 'sylo note search --query "passport"';
// The key the object keeps a work's outside mark under (`outside-met.ts`).
const OUTSIDE_MARK = "memory-search.outside:";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(seeds.tasker.issued + DAY);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function device(userId: string): Promise<Device> {
  const current = await connect(userId);
  current.send({ type: "hello", minor: SERVER_MINOR, afterSeq: 0, client: "test/1.0" });
  await current.drain();
  current.send({ type: "apps_set", apps: WITH_APP, shown: SHOWN });
  await current.until((frame) => frame.type === "apps", WAIT_MS);
  current.send({ type: "note_add", opId: "n-1", text: FACT, sensitive: true });
  await current.until((frame) => frame.type === "note_result" && frame.opId === "n-1", WAIT_MS);
  return current;
}

/** A device of a person whose Personal Info can keep a detail (it needs a backend and an unlocked session), with the notes app added. */
async function keeperOf(): Promise<{ current: Device; user: string }> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
  const current = await connect(person.name);
  const frames = await current.open(0, SERVER_MINOR);
  const found = frames.find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const key = found?.type === "welcome" || found?.type === "rekey" ? found.activationKey : undefined;
  if (key === undefined) {
    throw new Error("no activation key");
  }
  const { id: _, ...signed } = person.session(key);
  current.send(signed as ClientFrame);
  await current.drain();
  current.send({ type: "profile", name: "Maple", character: "hedgehog" });
  await current.until((frame) => frame.type === "profile", WAIT_MS);
  current.send({ type: "apps_set", apps: WITH_APP, shown: SHOWN });
  await current.until((frame) => frame.type === "apps", WAIT_MS);
  return { current, user: person.name };
}

/** Asks for `text` and waits for the task it started to end; what the task's model read of its search is what the task could see. */
async function readBy(current: Device, conversation: ReturnType<typeof scriptedModel>, text: string, reply: string): Promise<string> {
  const task = scriptedModel([{ commands: [SEARCH] }, { text: ["Done."] }]);
  world.streamFn = splitModel(conversation, task);
  const ended = endedTasks(current);
  current.send({ type: "send", clientMessageId: crypto.randomUUID(), text });
  await current.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === reply, WAIT_MS);
  await vi.waitFor(() => expect(endedTasks(current)).toBeGreaterThan(ended), { timeout: WAIT_MS });
  return textOf(task.calls[1]?.messages.at(-1));
}

/** How many tasks have ended on the device: `until` finds the first frame that ever matched, so a later task is counted instead. */
function endedTasks(current: Device): number {
  return current.arrivals.filter((arrival) => arrival.frame.type === "run_end").length;
}

describe("a task a Hub app started, in the turn of a person who has a sensitive fact", () => {
  it("reads none of it, where the task their own turn started reads it", { timeout: TEST_MS }, async () => {
    const current = await device(`hub-outside-${crypto.randomUUID()}`);
    const theirs = await readBy(
      current,
      scriptedModel([{ commands: ["sylo task start --title 'Passport' --brief 'Find my passport number'"] }, { text: ["Started mine."] }]),
      "Look up my passport number in a task",
      "Started mine.",
    );
    expect(theirs).toContain("X1234567");
    const apps = await readBy(
      current,
      scriptedModel([{ commands: ['sylo meeting-notes summarize --notes "Find the passport number"'] }, { text: ["Started the app's."] }]),
      "Use my notes app",
      "Started the app's.",
    );
    // It looked (the answer says how the search was read), and the fact is not there for it.
    expect(apps).not.toContain("X1234567");
    expect(apps).toMatch(/hold that/u);
  });

  it("counts as having read outside content from its first step, before it has run a command", { timeout: TEST_MS }, async () => {
    const { current, user } = await keeperOf();
    const ask = scriptedModel([{ commands: ['sylo task ask --question "Which page do you mean?"'] }, { text: ["Waiting."] }]);
    world.streamFn = splitModel(
      scriptedModel([{ commands: ['sylo meeting-notes summarize --notes "Look at the page"'] }, { text: ["Started the app's."] }]),
      ask,
    );
    current.send({ type: "send", clientMessageId: crypto.randomUUID(), text: "Use my notes app" });
    await current.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === "Started the app's.", WAIT_MS);
    await vi.waitFor(() => expect(ask.calls.length).toBeGreaterThan(0), { timeout: WAIT_MS });
    const started = current.arrivals.map((arrival) => arrival.frame).find((frame) => frame.type === "run_start");
    // The mark the object keeps for the task, read from its storage while the task waits for its answer: the turn that called the tool had read nothing when the task started.
    const marked = await runInDurableObject(syloStub(env, user), (_instance, state) =>
      started?.type === "run_start" ? typeof state.storage.kv.get(`${OUTSIDE_MARK}${started.runId}`) === "number" : undefined,
    );
    expect(marked).toBe(true);
  });
});
