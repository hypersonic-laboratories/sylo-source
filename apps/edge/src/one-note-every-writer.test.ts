// One thing is one note, for every writer, end to end in workerd: a background task that is asked to change a note it
// cannot edit adds the new words next to the live note (it did, in a staging account, while the live note was sensitive); the refusal is made where every note add passes,
// whatever the work, and whatever the live note is (plain, sensitive, sealed).
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { isIntakeCall, readingModel, type ScriptedModel, scriptedModel, splitModel } from "@sylo/loop/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const WAIT_MS = 20_000;
/** Distinct things at the same time, so no two of the crowd's notes say one thing. */
const PLANS = [
  "Lunch with Sam",
  "Yoga with Ana",
  "Piano with Ben",
  "Swimming with Cleo",
  "Chess with Dev",
  "Painting with Eli",
  "Tennis with Fay",
  "Pottery with Gus",
  "Choir with Hana",
  "Climbing with Ivo",
  "Cooking with June",
  "Skating with Kai",
];
const FLOW_MS = 120_000;

afterEach(() => {
  vi.restoreAllMocks();
  model.streamFn = undefined;
});

function serve(backend: TestBackend): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(new Request(input, init)) : real(input, init);
  });
}

/** An account with a device holding its session. */
async function setUp() {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  serve(backend);
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  const device = await connect(person.name);
  const welcome = (await device.open(0, 4)).find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const activationKey = welcome?.type === "welcome" || welcome?.type === "rekey" ? welcome.activationKey : undefined;
  if (activationKey === undefined) {
    throw new Error("no activation key");
  }
  const { id: _, ...session } = person.session(activationKey);
  device.send(session);
  await device.drain();
  return { person, backend, device };
}

const intakeModel = (): ScriptedModel =>
  scriptedModel([], { text: [JSON.stringify({ ack: "", items: [{ words: "x", route: "answer" }] })] }, { answersIntake: true });

function wired(conversation: ScriptedModel, task: ScriptedModel): StreamFn {
  const intake = intakeModel();
  const split = splitModel(conversation, task);
  return (modelArg, context, options) => (isIntakeCall(context.messages) ? intake.streamFn(modelArg, context, options) : split(modelArg, context, options));
}

const presence = (device: Device): string | undefined => device.arrivals.flatMap(({ frame }) => (frame.type === "presence" ? [frame.state] : [])).at(-1);
const idle = (device: Device): Promise<void> => vi.waitFor(() => expect(["idle", "needs-you"]).toContain(presence(device)), { timeout: WAIT_MS });

async function turn(device: Device, ask: string, reply: string): Promise<void> {
  device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: ask });
  // a note the model kept through its own `note add` has code's receipt line under its reply ("Saved note #1."): the reply is the words before it
  await device.until((frame) => frame.type === "message" && frame.from === "sylo" && (frame.text === reply || frame.text.startsWith(`${reply}\n\n`)), WAIT_MS);
  await idle(device);
}

const NEVER = readingModel(() => ({ text: ["unused"] }));

/** The live notes the person's own turn lists, by their lines. */
async function listed(device: Device): Promise<string[]> {
  const seen: string[] = [];
  const reading = readingModel((results, call) => {
    if (call === 1) {
      return { commands: ["sylo note list"] };
    }
    seen.push(...(results.at(-1) ?? "").split("\n").filter((line) => line.trim() !== ""));
    return { text: ["Listed."] };
  });
  model.streamFn = wired(reading, NEVER);
  await turn(device, "What do you have noted?", "Listed.");
  return seen;
}

/** A turn keeps `first`, then a turn starts a task that adds `second`: what the task was told and the notes that are live. */
async function flow(options: {
  readonly sensitive: boolean;
  readonly first: string;
  readonly second: string;
  readonly crowd?: number;
  /** The second words are saved as a replacement of the first note (`--replaces 1`), by a task or by a turn of the person's own. */
  readonly replaces?: "task" | "turn";
}) {
  const { device } = await setUp();
  const mark = options.sensitive ? " --sensitive" : "";
  const plans = Array.from({ length: options.crowd ?? 0 }, (_, at) => `${PLANS[at % PLANS.length]} on Thu Nov 12 at 3 pm`);
  const filler = plans.map((words) => `sylo note add --text "${words}"`);
  const keeping = scriptedModel([{ commands: [...filler, `sylo note add --text "${options.first}"${mark}`] }, { text: ["Noted."] }]);
  model.streamFn = wired(keeping, NEVER);
  // a note is kept only from the person's own words, so the crowd is in what they said
  await turn(device, [...plans, `Make a note: ${options.first}`].join(". "), "Noted.");

  const replacing = options.replaces === undefined ? "" : " --replaces 1";
  if (options.replaces === "turn") {
    const turnModel = scriptedModel([{ commands: [`sylo note add --text "${options.second}"${replacing}`] }, { text: ["Understood."] }]);
    model.streamFn = wired(turnModel, NEVER);
    await turn(device, "Change my dentist note back to 3 pm", "Understood.");
    return { device, live: await listed(device), task: NEVER };
  }
  const starting = scriptedModel([
    { commands: ['sylo task start --title "Dentist note change to 3 pm" --brief "Change the dentist note back to 3 pm."'] },
    { text: ["On it."] },
  ]);
  const task = readingModel((_results, call) =>
    call === 1 ? { commands: [`sylo note add --text "${options.second}"${replacing}`] } : { text: ["Task over."] },
  );
  model.streamFn = wired(starting, task);
  device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: "Change my dentist note back to 3 pm" });
  await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === "Task over.", WAIT_MS);
  await idle(device);
  return { device, live: await listed(device), task };
}

const Plain = "Dentist Thu Nov 12 at 4:30 pm";
const Back = "Dentist Thu Nov 12 at 3 pm";

describe("one thing is one note for a task too", { timeout: FLOW_MS }, () => {
  it("a task that adds the old time next to a live plain note is refused: one live note", async () => {
    const { live } = await flow({ sensitive: false, first: Plain, second: Back });
    expect(live.filter((line) => /dentist/iu.test(line))).toHaveLength(1);
  });

  it("the same when the live note is sensitive", async () => {
    const { live } = await flow({ sensitive: true, first: Plain, second: Back });
    expect(live.filter((line) => /dentist/iu.test(line))).toHaveLength(1);
  });

  it("the same among a crowd of notes that hold the new words too", async () => {
    const { live } = await flow({ sensitive: true, first: Plain, second: Back, crowd: 8 });
    expect(live.filter((line) => /dentist/iu.test(line))).toHaveLength(1);
  });

  // Lab: a model never changes a note that exists, so its --replaces is refused and the person's own ask in the chat is what code acts on.
  it("a task that saves the new time as a replacement is refused, as only code changes a note that exists: the one note stays as it was", async () => {
    const { live } = await flow({ sensitive: false, first: Plain, second: Back, replaces: "task" });
    const dentist = live.filter((line) => /dentist/iu.test(line));
    expect(dentist).toHaveLength(1);
    expect(dentist[0]).toMatch(/4:30 pm/u);
    expect(live.some((line) => /replaced on/u.test(line))).toBe(false);
  });

  it("a turn's model that saves the new time as a replacement is refused the same way: the one note stays as it was", async () => {
    const { live } = await flow({ sensitive: false, first: Plain, second: Back, replaces: "turn" });
    const dentist = live.filter((line) => /dentist/iu.test(line));
    expect(dentist).toHaveLength(1);
    expect(dentist[0]).toMatch(/4:30 pm/u);
    expect(live.some((line) => /replaced on/u.test(line))).toBe(false);
  });

  it.each(["task", "turn"] as const)(
    "a %s's replacement with the note's own words is no change: the one note stays as it was, nothing fades, no second note",
    async (by) => {
      const { live } = await flow({ sensitive: false, first: Back, second: "dentist thu nov 12 at 3 PM.", replaces: by });
      const dentist = live.filter((line) => /dentist/iu.test(line));
      expect(dentist).toHaveLength(1);
      expect(dentist[0]).toMatch(/3 pm$/u);
      expect(live.some((line) => /replaced on/u.test(line))).toBe(false);
    },
  );

  it("the same when the live note is sensitive", async () => {
    const { live } = await flow({ sensitive: true, first: Back, second: "Dentist Thu Nov 12 at 3 pm", replaces: "task" });
    expect(live.filter((line) => /dentist/iu.test(line))).toHaveLength(1);
    expect(live.some((line) => /replaced on/u.test(line))).toBe(false);
  });
});

// Every writer's note add is the desk's checked one, or one of the adds named here, each with the reason it needs no check of its own. A raw call elsewhere in
// the edge's code (a desk handed the store's own `add`, as the dreaming desk and the seed were) fails this, and so does an allowed file gaining a call.
const RAW_ADDS: Readonly<Record<string, { readonly calls: number; readonly why: string }>> = {
  "./notes.ts": {
    calls: 4,
    why: "the desk itself: its in-step add checks first, the Notes screen's add looks for an exact twin first, the checked add is the one every other desk calls, and the told add writes a told note only (never one of the person's facts, so no one-thing check)",
  },
  "./outcome-desk.ts": { calls: 1, why: "writes through the notes handed to its step, which are the desk's in-step add" },
  "./sweep-step.ts": { calls: 1, why: "writes through the notes handed to the sweep, which are the desk's in-step add" },
  "./import-read.ts": { calls: 1, why: "an import's facts are exact-only, as they were, and arrive through the desk's in-step add" },
  "./cli/context.ts": { calls: 1, why: "a command's notes are the turn's or run's, which are the desk's in-step add" },
};

describe("no desk adds a note by any way but the checked one", () => {
  // Vite's glob import: the raw text of every file, read at transform time (the edge's types do not declare it).
  // @ts-expect-error `glob` is Vite's, not in ImportMeta
  const sources: Record<string, string> = import.meta.glob(["./**/*.ts", "!./**/*.test.ts", "!./**/*-contract.ts", "!./**/test-*.ts", "!./**/testing.ts"], {
    query: "?raw",
    import: "default",
    eager: true,
  });

  it("every `notes.add(` in the edge's code is on the list, with a reason, and no more than listed", () => {
    const found = Object.entries(sources)
      .map(([file, text]) => [file, (text.match(/\bnotes\.add\(/gu) ?? []).length] as const)
      .filter(([, calls]) => calls > 0);
    expect(Object.fromEntries(found)).toEqual(Object.fromEntries(Object.entries(RAW_ADDS).map(([file, { calls }]) => [file, calls])));
    for (const { why } of Object.values(RAW_ADDS)) {
      expect(why.length).toBeGreaterThan(20);
    }
  });

  it("the dreaming desk and the seed hold no store add at all: they are given the checked one", () => {
    for (const file of ["./dreaming-desk.ts", "./mepedia-seed.ts"]) {
      expect(sources[file]).toBeDefined();
      expect(sources[file]).toMatch(/\baddNote\(/u);
    }
  });

  it("the object gives both the checked add, and drops the desk's index with the keys", () => {
    const sylo = Object.entries(sources).find(([file]) => file === "./sylo.ts")?.[1] ?? "";
    expect(sylo.match(/addNote: \(text, at, origin(?:, own)?\) => this\.#notes\.addChecked\(text, at, origin(?:, own)?\)/gu)).toHaveLength(2);
    const seal = sylo.slice(sylo.indexOf("  async #seal(reason: SealReason): Promise<void> {"));
    expect(seal.slice(0, seal.indexOf("\n  }\n"))).toContain("this.#notes.forget();");
  });
});
