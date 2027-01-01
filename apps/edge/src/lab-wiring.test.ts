// biome-ignore-all lint/security/noSecrets: the strings are fragments of the edge's source text, which only look random.
// Lab's no gates is read per work: a task the person's own turn started, and a task it starts, have the main thread's desks with no ask carried; a task started from a turn that read
// Slack's words, or by such a task, keeps every gate the default mode has, whatever the account's mode. A Slack turn cannot start a task through a command (`task start` is class
// "never" for it), so the Slack side is held by the run's own record (`runs.test.ts`) and by the one place the edge reads it (below).
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { isIntakeCall, readingModel, type ScriptedModel, scriptedModel } from "@sylo/loop/testing";
import { LOOK_MINOR } from "@sylo/protocol/client/watch";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import source from "./sylo.ts?raw";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { holdClock, releaseClock } from "./test-clock.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
const WAIT_MS = 30_000;

// The Hub's skills are read from the seed, whose head lives 30 days: the clock is held at its signing, not at the day the tests run.
beforeEach(() => holdClock());
afterEach(() => {
  releaseClock();
  vi.restoreAllMocks();
  model.streamFn = undefined;
});

interface Rig {
  readonly device: Device;
  readonly name: string;
}

/** A lab account with a device holding its session. */
async function setUp(): Promise<Rig> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(new Request(input, init)) : real(input, init);
  });
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  const device = await connect(person.name, modes);
  const welcome = (await device.open(0, LOOK_MINOR)).find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const activationKey = welcome?.type === "welcome" || welcome?.type === "rekey" ? welcome.activationKey : undefined;
  if (activationKey === undefined) {
    throw new Error("no activation key");
  }
  const { id: _, ...session } = person.session(activationKey);
  device.send(session);
  await device.drain();
  return { device, name: person.name };
}

/** The intake call's plan: the person's words start the task `dentist`, by code, as an ask for work does; every other call is the scripted model's. */
const planned = (scripted: ScriptedModel): StreamFn => {
  const item = { words: "x", wants: "done", route: "new", title: "dentist", brief: "Sort out the dentist." };
  const intake = scriptedModel([], { text: [JSON.stringify({ ack: "", items: [item] })] }, { answersIntake: true });
  return (modelArg, context, options) =>
    isIntakeCall(context.messages) ? intake.streamFn(modelArg, context, options) : scripted.streamFn(modelArg, context, options);
};

const presence = (device: Device): string | undefined => device.arrivals.flatMap(({ frame }) => (frame.type === "presence" ? [frame.state] : [])).at(-1);

const SECOND = "sylo task start --title 'second' --brief 'Look up the clinic.'";
const SKILLS = 'sylo skill search --query "book a flight"';

/** What each task answered to its commands, by the task's title: every result it saw. */
type Seen = Record<string, readonly string[]>;

/** Wires the turn model to start `dentist` with `START`, and each task, by its title, to run its `steps` one command a call. */
function wire(tasks: Readonly<Record<string, readonly string[]>>): { readonly seen: Seen; readonly done: () => Promise<void> } {
  const seen: Seen = {};
  const models = Object.entries(tasks).map(([title, commands]) => ({
    title,
    model: readingModel((results, call) => {
      seen[title] = results;
      return call <= commands.length ? { commands: [commands[call - 1] ?? ""] } : { text: ["Task over."] };
    }),
  }));
  const turn = scriptedModel([{ text: ["On it."] }]);
  const rest = planned(turn);
  model.streamFn = (modelArg, context, options) => {
    const text = JSON.stringify(context.messages);
    const task = models.find((each) => text.includes(`Your task: ${each.title}`));
    return !isIntakeCall(context.messages) && task !== undefined ? task.model.streamFn(modelArg, context, options) : rest(modelArg, context, options);
  };
  return {
    seen,
    done: async () => {
      for (const { title, model: each } of models) {
        await vi.waitFor(() => expect(each.calls.length, title).toBeGreaterThan(0), { timeout: WAIT_MS });
        await vi.waitFor(() => expect(seen[title]?.length ?? 0, title).toBeGreaterThanOrEqual(tasks[title]?.length ?? 1), { timeout: WAIT_MS });
      }
    },
  };
}

/** The person's own message on a device. */
async function ownTurn(rig: Rig, tasks: Readonly<Record<string, readonly string[]>>): Promise<Seen> {
  const { seen, done } = wire(tasks);
  rig.device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: "치과 얘기 좀 정리해줘, 내일 아침이면 좋겠고 잊지 않게" });
  await done();
  await vi.waitFor(() => expect(["idle", "needs-you"]).toContain(presence(rig.device)), { timeout: WAIT_MS });
  return seen;
}

const SECOND_SKILLS = "sylo skill search --query flights";
const NOT_THEIRS = /Skills are for work the person started/u;

describe("lab: a task is free of the gates by what started it", { timeout: 150_000 }, () => {
  it("a task the person's own turn started, and the task it starts, read the skills with no ask carried", async () => {
    const rig = await setUp();
    const seen = await ownTurn(rig, { dentist: [SKILLS, SECOND], second: [SECOND_SKILLS] });
    expect(seen.dentist?.[0]).toContain("The Hub holds");
    expect(seen.dentist?.[0]).not.toMatch(NOT_THEIRS);
    expect(seen.second?.[0]).toContain("The Hub holds");
  });
});

describe("lab: no desk reads where the words came from", () => {
  it("no desk reads a Slack flag for the gates: the door settles the origin", () => {
    expect(source).not.toContain("overSlack: () =>");
  });

  it("no lab-only closing flag survives", () => {
    expect(source).not.toContain("#defersWatch");
    expect(source).not.toContain("carriesAsk");
  });
});
