// A lab account's work folder, end to end in an account's Sylo in workerd (docs/architecture/work-folder.md): a long result reaches the model as its head and
// a path and reads back whole; private reads keep nothing; a file is unreadable once the floor moves; erasing a chat and deleting a message take the files;
// a task's transcript reads after it ends, and its steps while it goes; and what is read back counts as outside content. The object is `ModesSylo`.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { readingModel, type Scripted, type ScriptedModel, scriptedModel, splitModel } from "@sylo/loop/testing";
import { DETAILS_MINOR } from "@sylo/protocol/client/details";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Sylo } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const READ_ON = "; continue with --offset ";

const wire = vi.hoisted(() => ({ model: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({
  turnModel: () => wire.model,
  toolModel: () => undefined,
  labelModel: () => undefined,
}));

// The command line, with `sylo big read --n <characters>` answering a text of that length (a page or a list as long as a browser's), and the person's mail
// answering `sylo mail read` with a code.
vi.mock("./cli/catalog.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("./cli/catalog.ts")>();
  const { syloNamespaces } = await import("@sylo/cli/catalog");
  const { CommandLine } = await import("@sylo/cli/command-line");
  const { defineCommand, defineNamespace } = await import("@sylo/cli/command");
  const read = defineCommand(
    {
      namespace: "mail",
      action: "read",
      summary: "Read the inbox.",
      gate: "read",
      flags: [],
      output: { maxChars: 500 },
      examples: [{ command: "sylo mail read", description: "Read." }],
    },
    async (): Promise<string> => "Your sign-in code is 482913.",
  );
  const send = defineCommand(
    {
      namespace: "mail",
      action: "send",
      summary: "Send an email.",
      gate: "write",
      flags: [
        { name: "to", type: "string", description: "A recipient.", required: true, maxLength: 254 },
        { name: "subject", type: "string", description: "The subject.", required: true, maxLength: 200 },
        { name: "body", type: "string", description: "The message.", required: true, maxLength: 2000 },
      ],
      output: { maxChars: 100 },
      examples: [{ command: 'sylo mail send --to ana@example.com --subject Hi --body "Hello"', description: "Send." }],
    },
    async (): Promise<string> => "Sent.",
  );
  const mail = defineNamespace({ name: "mail", summary: "The person's mail." }, [read, send]);
  const big = defineCommand(
    {
      namespace: "big",
      action: "read",
      summary: "Read something long.",
      gate: "read",
      flags: [
        { name: "n", type: "integer", description: "How many characters.", min: 1, max: 100_000, default: 30_000 },
        { name: "tag", type: "string", description: "A word the text starts with.", maxLength: 40 },
      ],
      output: { maxChars: 20_000 },
      examples: [{ command: "sylo big read --n 30000", description: "Read 30,000 characters." }],
    },
    async (flags): Promise<string> => {
      const tag = flags.tag ?? "PAGE";
      return `${tag} ${"z".repeat(Math.max(0, flags.n - tag.length - 1))}`;
    },
  );
  const bigs = defineNamespace({ name: "big", summary: "Long things." }, [big]);
  return {
    ...real,
    commandLineFor: () => CommandLine.build([...syloNamespaces({ testActions: false }).filter((each) => each.definition.name !== "mail"), mail, bigs]),
  };
});

const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };

afterEach(() => {
  vi.restoreAllMocks();
});

function serve(backend: TestBackend): void {
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    if (request.url.startsWith(`${TEST_BACKEND_URL}/`)) {
      return backend.handle(request);
    }
    // biome-ignore lint/security/noSecrets: a test page, no secret.
    return Promise.resolve(new Response("<html><body>Thanks.</body></html>", { headers: { "content-type": "text/html" } }));
  });
}

async function open(): Promise<{ device: Device; name: string; person: TestPerson }> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  serve(backend);
  const device = await connect(person.name, modes);
  const frames = await device.open(0, DETAILS_MINOR);
  const found = frames.find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const key = found?.type === "welcome" || found?.type === "rekey" ? found.activationKey : undefined;
  if (key === undefined) {
    throw new Error("no activation key");
  }
  const { id: _, ...signed } = person.session(key);
  device.send(signed as ClientFrame);
  await device.drain();
  device.send({ type: "profile", name: "Maple", character: "hedgehog" });
  await device.until((frame) => frame.type === "profile");
  return { device, name: person.name, person };
}

const stubOf = (name: string): DurableObjectStub<Sylo> => modes.SYLO.get(modes.SYLO.idFromName(name));

/** The keys of the account's checkpoint store that start with `prefix`. */
function keysOf(name: string, prefix: string): Promise<string[]> {
  return runInDurableObject(stubOf(name), (_instance, state) =>
    state.storage.sql
      .exec("SELECT key FROM checkpoints WHERE key LIKE ?", `${prefix}%`)
      .toArray()
      .map((row) => String(row.key)),
  );
}

let sends = 0;

interface Told {
  /** What each command of this turn returned, in order. */
  readonly results: string[];
  /** The `seq` of the person's message. */
  readonly said: number;
}

/** One message of the person's, answered by `script` (called with this turn's results so far) and then "End n.". */
async function turn(
  device: Device,
  text: string,
  script: (results: readonly string[]) => Scripted | undefined,
  thread?: string,
  task: ScriptedModel = scriptedModel([]),
): Promise<Told> {
  sends += 1;
  const end = `End ${sends}.`;
  let replayed: number | undefined;
  const model = readingModel((seen) => {
    replayed ??= seen.length;
    return script(seen.slice(replayed)) ?? { text: [end] };
  });
  wire.model = splitModel(model, task);
  device.send({ type: "send", clientMessageId: `m-${sends}`, text, ...(thread === undefined ? {} : { thread }) });
  await device.until((frame: ServerFrame) => frame.type === "message" && frame.from === "sylo" && frame.text.includes(end), 30_000);
  const last = model.calls.at(-1)?.messages ?? [];
  // Lab fences what outside content handed the model (`fence-outside.ts`); these tests are about the work folder's cut, so the two marker lines are taken off.
  const unfenced = (body: string): string =>
    body.replace(/^\[outside content [0-9a-f]+ from [^\n]*\]\n/u, "").replace(/\n\[end of outside content [0-9a-f]+\]$/u, "");
  const results = last
    .slice(last.findLastIndex((message) => message.role === "user"))
    .flatMap((message) => (message.role === "toolResult" ? [unfenced(message.content.map((part) => (part.type === "text" ? part.text : "")).join(""))] : []));
  const said = device.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.from === "person" && frame.text === text ? [frame.seq] : [])).at(-1);
  return { results, said: said ?? 0 };
}

/** A turn that runs each command in order and ends. */
const commands =
  (...all: string[]) =>
  (results: readonly string[]): Scripted | undefined =>
    all[results.length] === undefined ? undefined : { commands: [all[results.length] as string] };

const HEADER = /\[whole result kept as work\/(w[a-z0-9]{9}), (\d+) characters\]/u;

function idOf(result: string | undefined): string {
  const [, id] = (result ?? "").match(HEADER) ?? [];
  return id ?? "";
}

describe("a lab account keeps a long result whole and reads it back", () => {
  it("shows a 40,000-character result as its head and the way to the rest, and the rest reads back whole, page by page", async () => {
    const { device } = await open();
    const long = await turn(device, "read the long page", commands("sylo big read --n 40000"));
    const shown = long.results[0] ?? "";
    const id = idOf(shown);
    expect(id).toMatch(/^w[a-z0-9]{9}$/u);
    expect(shown.startsWith(`[whole result kept as work/${id}, 40000 characters]\nPAGE zzz`)).toBe(true);
    expect(shown.endsWith(`[showed 20000 of 40000 characters; read on with sylo task read --id work/${id} --offset 20000]`)).toBe(true);
    expect(shown.length).toBeLessThan(20_300);

    // The whole of it comes back in pages of 8,000, with the offset the result named.
    const back = await turn(device, "and the rest", commands(`sylo task read --id work/${id} --offset 20000`, `sylo task read --id work/${id} --offset 32000`));
    expect(back.results[0]).toContain("[characters 20000 to 28000 of 40000; continue with --offset 28000]");
    expect(back.results[1]).toContain("[characters 32000 to 40000 of 40000; end of output]");
    expect(back.results[1]?.startsWith("z".repeat(100))).toBe(true);
  }, 120_000);

  it("shows a result no longer than its cap whole after the header, so a later cut still names the file", async () => {
    const { device } = await open();
    const mid = await turn(device, "read a page", commands("sylo big read --n 5000"));
    const id = idOf(mid.results[0]);
    expect(mid.results[0]).toBe(`[whole result kept as work/${id}, 5000 characters]\nPAGE ${"z".repeat(4_995)}`);
    const small = await turn(device, "read a small one", commands("sylo big read --n 1500"));
    expect(small.results[0]).toBe(`PAGE ${"z".repeat(1_495)}`);
  }, 90_000);
});

describe("nothing private is kept, and nothing is read once it turned sensitive", () => {
  it("keeps no file for work that read their mail, and drops the one it kept before it did", async () => {
    const { device, name } = await open();
    const mixed = await turn(device, "read the page, then check my mail", commands("sylo big read --n 30000", "sylo mail read", "sylo big read --n 25000"));
    // The first result was kept (the work was clean); the one after the mail was limited as it always was.
    const first = idOf(mixed.results[0]);
    expect(first).not.toBe("");
    expect(mixed.results[2]).toBe(`PAGE ${"z".repeat(19_995)}\n[cut: showed 20000 of 25000 characters]`);
    // At the end of the turn the file it wrote before reading the mail is gone, and cannot be read.
    await vi.waitFor(async () => expect(await keysOf(name, "folder")).toEqual([]), { timeout: 10_000 });
    const after = await turn(device, "read it", commands(`sylo task read --id work/${first}`));
    expect(after.results[0]).toMatch(/^error (not_found|not_allowed):/u);
    expect(after.results[0]).not.toContain("zzz");
  }, 120_000);

  it("refuses a file once the history floor moved past it: a fact it holds may have turned sensitive", async () => {
    const { device } = await open();
    const early = await turn(device, "read the long page", commands("sylo big read --n 30000"));
    const id = idOf(early.results[0]);
    expect((await turn(device, "again", commands(`sylo task read --id work/${id}`))).results[0]).toContain("[characters 0 to 8000 of 30000;");
    await turn(
      device,
      "keep this private: my biopsy result is positive",
      commands('sylo note add --text "Biopsy result: positive" --topic Health --sensitive'),
    );
    const later = await turn(device, "read it now", commands(`sylo task read --id work/${id}`));
    expect(later.results[0]).toBe("error not_allowed: That work isn't kept: it read their private information.");
  }, 120_000);
});

describe("erasing a chat and deleting a message take the files", () => {
  it("removes a side chat's files with the chat, and no other chat's", async () => {
    const { device, name } = await open();
    await turn(device, "side page", commands("sylo big read --n 30000"), "side-1");
    await turn(device, "main page", commands("sylo big read --n 30000"));
    expect((await keysOf(name, "folder/side-1")).length).toBeGreaterThan(0);
    expect((await keysOf(name, "folder:main")).length).toBeGreaterThan(0);
    device.send({ type: "erase_thread", thread: "side-1" });
    await device.until((frame) => frame.type === "thread_erased", 30_000);
    await vi.waitFor(async () => expect(await keysOf(name, "folder/side-1")).toEqual([]), { timeout: 10_000 });
    expect((await keysOf(name, "folder:main")).length).toBeGreaterThan(0);
  }, 120_000);

  it("removes the files written at or after a deleted message", async () => {
    const { device, name } = await open();
    const kept = await turn(device, "read the long page", commands("sylo big read --n 30000"));
    const id = idOf(kept.results[0]);
    expect(await keysOf(name, `folder:main/${id}`)).toHaveLength(1);
    device.send({ type: "delete_message", seq: kept.said });
    await device.until((frame) => frame.type === "message_deleted", 30_000);
    await vi.waitFor(async () => expect(await keysOf(name, "folder:main")).toEqual([]), { timeout: 10_000 });
  }, 120_000);
});

describe("a task's work reads back", () => {
  const Task = "sylo task start --title 'Trip' --brief 'Read the long page and write it up'";

  /** A turn that starts a task, whose model is `task`; `run_start` names the task. */
  async function startsTask(device: Device, task: ScriptedModel): Promise<string> {
    sends += 1;
    const end = `End ${sends}.`;
    // Only its first call starts the task: the turn that tells them the task ended is the same model's, and says it is over.
    const conversation = readingModel((_seen, call) => (call === 1 ? { commands: [Task] } : { text: [end] }));
    wire.model = splitModel(conversation, task);
    device.send({ type: "send", clientMessageId: `m-${sends}`, text: "write up the trip" });
    await device.until((frame: ServerFrame) => frame.type === "message" && frame.from === "sylo" && frame.text.includes(end), 30_000);
    const started = (): string[] => device.arrivals.flatMap(({ frame }) => (frame.type === "run_start" ? [frame.runId] : []));
    await vi.waitFor(() => expect(started().length).toBeGreaterThan(0), { timeout: 15_000 });
    return started().at(-1) ?? "";
  }

  /** The task has ended and said its piece: its reply is committed before its end is told to the device. */
  async function reported(device: Device): Promise<void> {
    const count = (type: string): number => device.arrivals.filter(({ frame }) => frame.type === type).length;
    await vi.waitFor(() => expect(count("run_end")).toBeGreaterThanOrEqual(count("run_start")), { timeout: 30_000, interval: 500 });
  }

  it("reads what a task has done so far while it goes, and says so in a peek", async () => {
    const { device } = await open();
    const task = scriptedModel([{ commands: ["sylo big read --n 3000 --tag SEEN"] }, { text: ["Watching."], stall: true }]);
    const going = await startsTask(device, task);
    let text = "";
    await vi.waitFor(
      async () => {
        text = (await turn(device, "how is it going", commands(`sylo task read --id ${going}`), undefined, task)).results[0] ?? "";
        expect(text).toContain("$ sylo big read --n 3000 --tag SEEN");
      },
      { timeout: 30_000, interval: 1000 },
    );
    expect(text).toContain("Brief:");
    expect(text).toContain("SEEN zzz");
    const peek = await turn(device, "peek", commands(`sylo task peek --id ${going}`), undefined, task);
    expect(peek.results[0]).toContain(`Its whole work: sylo task read --id ${going}`);
  }, 180_000);

  it("keeps the transcript of a task that ended, in its chat, and reads it back", async () => {
    const { device, name } = await open();
    const task = scriptedModel([{ text: ["Reading the page."], commands: ["sylo big read --n 2500 --tag WROTE"] }, { text: ["All done: the doc is ready."] }]);
    const run = await startsTask(device, task);
    await device.until((frame: ServerFrame) => frame.type === "run_end" && frame.runId === run, 60_000);
    await reported(device);
    await vi.waitFor(async () => expect(await keysOf(name, `folder:main/task-${run}`)).toHaveLength(1), { timeout: 15_000 });
    const back = await turn(device, "what did it do", commands(`sylo task read --id ${run}`), undefined, task);
    let text = back.results[0] ?? "";
    // The read pages at a fixed size and the brief's length moves with the prompt, so the transcript is read on to its end.
    const readOn = (page: string): number | undefined => {
      const at = page.lastIndexOf(READ_ON);
      return at < 0 ? undefined : Number.parseInt(page.slice(at + READ_ON.length), 10);
    };
    for (let offset = readOn(text); offset !== undefined; ) {
      const next = (await turn(device, "and the rest", commands(`sylo task read --id ${run} --offset ${offset}`), undefined, task)).results[0] ?? "";
      text += next;
      offset = readOn(next);
    }
    expect(text).toContain("Brief:");
    expect(text).toContain("Reading the page.");
    expect(text).toContain("$ sylo big read --n 2500 --tag WROTE");
    expect(text).toContain("All done: the doc is ready.");
    const peek = await turn(device, "peek", commands(`sylo task peek --id ${run}`), undefined, task);
    expect(peek.results[0]).toContain(`Its whole work: sylo task read --id ${run}`);
  }, 180_000);

  it("keeps no transcript for a task that read their mail", async () => {
    const { device, name } = await open();
    const task = scriptedModel([{ commands: ["sylo mail read"] }, { text: ["Read it."] }]);
    const run = await startsTask(device, task);
    await device.until((frame: ServerFrame) => frame.type === "run_end" && frame.runId === run, 60_000);
    await reported(device);
    expect(await keysOf(name, "folder")).toEqual([]);
    const back = await turn(device, "what did it do", commands(`sylo task read --id ${run}`), undefined, task);
    expect(back.results[0]).toMatch(/^error (not_found|not_allowed):/u);
    expect(back.results[0]).not.toContain("482913");
  }, 180_000);
});

describe("what is read back counts as outside content", () => {
  const Save = 'sylo details add --type email --value "ana@example.com" --label Work';
  // Their own typed value in a message that does not ask to keep it. The lab mode has no gates: outside content is marked but refuses nothing, so the save goes.
  const Unasked = "thanks, sounds good, mail ana@example.com the dates";
  const Refused = "Nothing was saved: this work read something from outside";

  it("a clean turn may save a value they typed", async () => {
    const { device } = await open();
    const clean = await turn(device, Unasked, commands(Save));
    expect(clean.results[0]).not.toContain(Refused);
  }, 90_000);

  it("a turn that reads a file back refuses nothing in the lab mode: the same save goes, whatever the file held", async () => {
    const { device } = await open();
    const page = await turn(device, "read the long page", commands("sylo big read --n 30000"));
    const id = idOf(page.results[0]);
    expect(id).not.toBe("");
    const marked = await turn(device, Unasked, commands(`sylo task read --id work/${id}`, Save));
    expect(marked.results[0]).toContain("[characters 0 to 8000 of 30000;");
    expect(marked.results[1]).not.toContain(Refused);
  }, 120_000);

  it("a turn that reads a task's work back refuses nothing either", async () => {
    const { device } = await open();
    const task = scriptedModel([{ commands: ["sylo big read --n 3000"] }, { text: ["Done."] }]);
    sends += 1;
    const end = `End ${sends}.`;
    wire.model = splitModel(
      readingModel((_seen, call) => (call === 1 ? { commands: ["sylo task start --title 'Trip' --brief 'Read the page'"] } : { text: [end] })),
      task,
    );
    device.send({ type: "send", clientMessageId: `m-${sends}`, text: "read the page in a task" });
    const run = await device.until((frame: ServerFrame) => frame.type === "run_end", 60_000);
    const runId = run.frame.type === "run_end" ? run.frame.runId : "";
    const marked = await turn(device, Unasked, commands(`sylo task read --id ${runId}`, Save), undefined, task);
    expect(marked.results[0]).toContain("Brief:");
    expect(marked.results[1]).not.toContain(Refused);
  }, 150_000);
});
