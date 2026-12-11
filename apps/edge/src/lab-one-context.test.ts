// Lab: a task is built by the main thread's context builder. It starts a task (and that task another), asks with a card, reacts to the message that started it, keeps the feed's brief
// and reads attachments as the main thread does, and its command line is the main thread's with `sylo browser` besides, the same for a plain task, one holding a browser and one a task started.
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { isIntakeCall, readingModel, type ScriptedModel, scriptedModel } from "@sylo/loop/testing";
import { LOOK_MINOR } from "@sylo/protocol/client/watch";
import { afterEach, describe, expect, it, vi } from "vitest";
import source from "./sylo.ts?raw";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
const WAIT_MS = 20_000;

afterEach(() => {
  vi.restoreAllMocks();
  model.streamFn = undefined;
});

/** A lab account with a device holding its session. */
async function setUp(): Promise<Device> {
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
  return device;
}

/** The intake call's answer: what the plan holds for the message (an answer with no act when none is given). */
const planned = (scripted: ScriptedModel, item: Readonly<Record<string, unknown>> = { words: "x", route: "answer" }): StreamFn => {
  const intake = scriptedModel([], { text: [JSON.stringify({ ack: "", items: [item] })] }, { answersIntake: true });
  return (modelArg, context, options) =>
    isIntakeCall(context.messages) ? intake.streamFn(modelArg, context, options) : scripted.streamFn(modelArg, context, options);
};

const presence = (device: Device): string | undefined => device.arrivals.flatMap(({ frame }) => (frame.type === "presence" ? [frame.state] : [])).at(-1);

const OBLIQUE = "치과 얘기 좀 정리해줘, 내일 아침이면 좋겠고 잊지 않게";
const START = "sylo task start --title 'dentist' --brief 'Sort out the dentist.'";
const REFUSALS = /not_allowed|not_asked|never a task|cannot start|unknown_namespace|is read only in a turn|answers the person|Only a turn/iu;

/** What each task answered to its commands, by the task's title, as the last results it saw. */
type Seen = Record<string, readonly string[]>;

/**
 * Sends `OBLIQUE`, whose turn model starts the task `dentist` with `start`; each task, by its title, runs its `steps` (one command per call), and the turn itself runs `turnSteps` first.
 * Resolves with what each task's commands answered once the work is over.
 */
async function run(device: Device, start: string, tasks: Readonly<Record<string, readonly string[]>>): Promise<Seen> {
  const seen: Seen = {};
  const models = Object.entries(tasks).map(([title, commands]) => ({
    title,
    model: readingModel((results, call) => {
      seen[title] = results;
      return call <= commands.length ? { commands: [commands[call - 1] ?? ""] } : { text: ["Task over."] };
    }),
  }));
  const turn = scriptedModel([{ commands: [start] }, { text: ["On it."] }]);
  const rest = planned(turn);
  model.streamFn = (modelArg, context, options) => {
    const text = JSON.stringify(context.messages);
    const task = models.find((each) => text.includes(`Your task: ${each.title}`));
    return !isIntakeCall(context.messages) && task !== undefined ? task.model.streamFn(modelArg, context, options) : rest(modelArg, context, options);
  };
  device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: OBLIQUE });
  for (const { title, model: each } of models) {
    await vi.waitFor(() => expect(each.calls.length, title).toBeGreaterThan(0), { timeout: WAIT_MS });
    await vi.waitFor(() => expect(seen[title]?.length ?? 0, title).toBeGreaterThanOrEqual(1), { timeout: WAIT_MS });
  }
  await vi.waitFor(() => expect(["idle", "needs-you"]).toContain(presence(device)), { timeout: WAIT_MS });
  return seen;
}

const cards = (device: Device) => device.arrivals.flatMap(({ frame }) => (frame.type === "card" && frame.kind === "choice" ? [frame] : []));

describe("lab: a task is built by the main thread's builder", { timeout: 120_000 }, () => {
  it("starts a task, and that task starts one more", async () => {
    const device = await setUp();
    const seen = await run(device, START, {
      dentist: ["sylo task start --title 'second' --brief 'Look up the clinic.'"],
      second: ["sylo todo list"],
    });
    expect(seen.dentist?.[0]).not.toMatch(REFUSALS);
    expect(seen.dentist?.[0]).toMatch(/^Started/u);
    expect(seen.second).toHaveLength(1);
  });

  it("asks with a card in its thread, reacts to the message that started it once, keeps the feed's brief and reads no attachment of a name it does not have", async () => {
    const device = await setUp();
    const seen = await run(device, START, {
      dentist: [
        "sylo chat ask --question 'Which day suits you?' --option Friday --option Saturday",
        "sylo chat react --emoji 👍",
        "sylo chat react --emoji 👍",
        'sylo feed brief-set --text "Only dentists"',
        "sylo chat file --attachment nothing-here",
      ],
    });
    const out = seen.dentist ?? [];
    expect(out[0]).not.toMatch(REFUSALS);
    expect(cards(device)).toMatchObject([{ title: "Which day suits you?", state: "open" }]);
    expect(out[1]).toContain("Reacted");
    expect(device.arrivals.flatMap(({ frame }) => (frame.type === "reaction" ? [frame.emoji] : []))).toContain("👍");
    expect(out[2]).toMatch(/already reacted/iu);
    expect(out[3]).not.toMatch(REFUSALS);
    expect(out[4]).not.toMatch(/answers the person|never a task/iu);
  });

  it("has the main thread's command line and `sylo browser` besides, the same for a plain task, one holding a browser and one a task started", async () => {
    const device = await setUp();
    const plain = await run(device, START, { dentist: ["sylo help", "sylo task start --title 'second' --brief 'Again.'"], second: ["sylo help"] });
    const held = await run(device, "sylo task start --browser --url 'https://shop.example.com/' --title 'dentist' --brief 'Sort out the dentist.'", {
      dentist: ["sylo help"],
    });
    expect(plain.dentist?.[0]).toBe(plain.second?.[0]);
    expect(plain.dentist?.[0]).toBe(held.dentist?.[0]);
    expect(plain.dentist?.[0]).toMatch(/\bbrowser\b/u);
    expect(plain.dentist?.[0]).toMatch(/\btask\b/u);
  });
});

describe("lab: the context builder is one literal for every run", () => {
  const builder = source.slice(source.indexOf("  #contextFor("), source.indexOf("  #turnRun("));

  it("asks the run's identity who runs, never the turns, the task's work, a raw owner fact or a refusing constant", () => {
    expect(builder.length).toBeGreaterThan(1000);
    for (const forbidden of ["this.#turns", "work.browser", "briefIsPersons", "ownersTurn(", "NO_CARDS", "NO_CHAT"]) {
      expect(builder, forbidden).not.toContain(forbidden);
    }
  });

  it("builds a lab task on the builder, with the default mode's own literal kept below the lab branch", () => {
    expect(source).toContain("this.#labTaskContext(work, runs, source, skills, searching, kept, spend)");
    expect(source).not.toContain("TASK_IN_BROWSER");
  });
});
