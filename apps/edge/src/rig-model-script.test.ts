// The real-edge rig's scripted model against the loop it stands in for (apps/extension/test/real-edge/stack/model-script.mjs). The rig runs only on a Hyperfleet worker, so
// a loop edit that moves what the script keys on shows there only as "the run the message started: not within 90000 ms", a quarter of an hour into a run. This runs in CI:
// a real chat turn through the edge's own Sylo and the loop (the person's words go in as the phone sends them, the request that reaches the model is the one the loop
// builds), the script answers it as the stub would, and the answer must be the `sylo task start` the rig's cases wait for. A browser run's request is built from the
// loop's own prompt for one. A request the script cannot answer is a `{ miss }`, which the stub records and the rig fails on as "stub did not match".
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { systemPrompt } from "@sylo/loop/prompt";
import { afterEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error: the rig's own module, plain JavaScript that the stub loads under Node
import * as script from "../../extension/test/real-edge/stack/model-script.mjs";
import { STORAGE_START_KEY } from "./approvals.ts";
import type { ModelEnv } from "./model/config.ts";
import { syloStub } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

vi.mock("./turn-host.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./turn-host.ts")>();
  const model = { OPENROUTER_API_KEY: "test-model-key", MODEL_BASE_URL: "https://openrouter.example.com/api/v1" };
  return { turnModel: (modelEnv: ModelEnv) => actual.turnModel({ ...modelEnv, ...model }), labelModel: () => undefined };
});

afterEach(() => {
  vi.restoreAllMocks();
});

type Answer = { toolCalls: { name: string; arguments: { command: string } }[] } | { text: string } | { miss: string } | undefined;
const respond = (script as { respond: (body: unknown) => Answer }).respond;

const MODEL_URL = "https://openrouter.example.com/api/v1/chat/completions";
const PAGE = "https://page.example.test/a";
/** A page of its own for each test: a task an earlier test started goes on in its own object and asks the model that is mocked now, so a test keeps only the requests that carry its page. */
let at = 0;
const pageOf = (): string => {
  at += 1;
  return `https://page${at}.example.test/p`;
};

interface ModelRequest {
  readonly messages: readonly { readonly role: string; readonly content: unknown }[];
  readonly tools?: readonly { readonly function: { readonly name: string } }[];
}

const USAGE = { prompt_tokens: 2000, completion_tokens: 8, cost: 0.0001, prompt_tokens_details: { cached_tokens: 0 } };

function chunk(delta: Record<string, unknown>, finish: string | null, usage?: unknown): string {
  const body = { id: "gen-1", provider: "ExampleHost", model: "deepseek/deepseek-v4.1-flash", choices: [{ index: 0, delta, finish_reason: finish }] };
  return `data: ${JSON.stringify(usage === undefined ? body : { ...body, usage })}\n\n`;
}

function stream(answer: Answer, call: number): Response {
  const calls = answer !== undefined && "toolCalls" in answer ? answer.toolCalls : [];
  const text = answer !== undefined && "text" in answer ? answer.text : "Stub reply.";
  const head =
    calls.length > 0
      ? chunk(
          {
            role: "assistant",
            content: null,
            tool_calls: calls.map((each, index) => ({
              index,
              id: `call_${call}_${index}`,
              type: "function",
              function: { name: each.name, arguments: JSON.stringify(each.arguments) },
            })),
          },
          null,
        )
      : chunk({ role: "assistant", content: text }, null);
  return new Response(`${head}${chunk({}, calls.length > 0 ? "tool_calls" : "stop", USAGE)}data: [DONE]\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
}

/** The model behind the edge is the rig's script, as the stub runs it: every request goes through `respond`, and what it answered to each turn with tools is kept beside it. */
function scriptedModel(person: TestPerson, page: string): { readonly requests: ModelRequest[]; readonly answers: Answer[] } {
  const requests: ModelRequest[] = [];
  const answers: Answer[] = [];
  const backend = new TestBackend(person);
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    if (request.url.startsWith(`${TEST_BACKEND_URL}/`)) {
      return backend.handle(request);
    }
    if (request.url !== MODEL_URL) {
      throw new Error(`no network in the tests: ${request.url}`);
    }
    const body: ModelRequest = await request.json();
    const answer = respond(body);
    // The turns that carry the command tool are the conversation's; a title or a note written beside them (no tools) takes the stub's default reply, as it does there.
    if (body.tools !== undefined && body.tools.length > 0 && JSON.stringify(body).includes(page)) {
      requests.push(body);
      answers.push(answer);
    }
    return stream(answer, requests.length);
  });
  return { requests, answers };
}

async function setUp(person: TestPerson): Promise<Device> {
  const device = await connect(person.name);
  const opened = await device.open(0, 3);
  const welcome = opened.find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const activationKey = welcome?.type === "welcome" || welcome?.type === "rekey" ? welcome.activationKey : undefined;
  if (activationKey === undefined) {
    throw new Error("no activation key");
  }
  await runInDurableObject(syloStub(env, person.name), (_instance, state) => {
    state.storage.kv.put(STORAGE_START_KEY, Date.now() - 10 * 60_000);
  });
  const { id: _, ...session } = person.session(activationKey);
  device.send(session);
  await device.drain();
  return device;
}

/** The command a `sylo` call of the script's answer runs, or what else it answered. */
function commandOf(answer: Answer): string {
  return answer !== undefined && "toolCalls" in answer ? (answer.toolCalls[0]?.arguments.command ?? "") : JSON.stringify(answer);
}

const FLOW_MS = 30_000;

describe("the rig's scripted model answers the chat turn the loop builds", { timeout: FLOW_MS }, () => {
  const sayings: readonly (readonly [string, (page: string, other: string) => string, (page: string, other: string) => RegExp])[] = [
    ["a waiting task", (page) => `RIG open ${page}`, (page) => new RegExp(`^sylo task start --open --in chrome --title "Waiting" --url "${page}"$`)],
    ["a driven task", (page) => `RIG drive ${page}`, (page) => new RegExp(`^sylo task start --browser --in chrome .*--brief "RIGTASK ${page}"$`)],
    ["a driven task that ends by itself", (page) => `RIG driveend ${page}`, (page) => new RegExp(`--brief "RIGEND ${page}"$`)],
    ["a driven task with two tabs", (page, other) => `RIG drivetabs ${page} ${other}`, (page, other) => new RegExp(`--brief "RIGTABS ${page} ${other}"$`)],
    ["a sign-in task", (page) => `RIG signin ${page}`, (page) => new RegExp(`--brief "RIGSIGNIN ${page}"$`)],
    ["a driven task in a slow open", (page, other) => `RIG driveslow ${page} ${other}`, (page, other) => new RegExp(`--brief "RIGSLOW ${page} ${other}"$`)],
  ];

  it.each(sayings)("%s: the first request is answered with the command that starts it, the next with its end", async (_what, said, started) => {
    const person = new TestPerson();
    const page = pageOf();
    const other = `${pageOf()}2`;
    const model = scriptedModel(person, page);
    const device = await setUp(person);
    device.send({ type: "send", clientMessageId: "rig", text: said(page, other) });
    await vi.waitFor(() => expect(model.requests.length).toBeGreaterThanOrEqual(1), { timeout: 15_000 });

    // The failure that matters, said in the words the rig would have used: nothing here is the default reply or a miss.
    expect(commandOf(model.answers[0]), "stub did not match the chat turn the loop builds").toMatch(started(page, other));
    expect(model.requests[0]?.tools?.map((tool) => tool.function.name)).toContain("sylo");
    await vi.waitFor(() => expect(model.requests.length).toBeGreaterThanOrEqual(2), { timeout: 15_000 });
    expect(model.answers[1], "stub did not match the turn's tool result").toEqual({ text: "Done." });
    expect(model.answers.filter((answer) => answer !== undefined && "miss" in answer)).toEqual([]);
  });

  it("a person's later words after the task's start get the default reply, not the task again", async () => {
    const person = new TestPerson();
    const page = pageOf();
    const model = scriptedModel(person, page);
    const device = await setUp(person);
    device.send({ type: "send", clientMessageId: "rig1", text: `RIG open ${page}` });
    await vi.waitFor(() => expect(model.requests.length).toBeGreaterThanOrEqual(1), { timeout: 15_000 });
    expect(commandOf(model.answers[0]), "stub did not match the chat turn the loop builds").toMatch(/^sylo task start --open/);
    await vi.waitFor(() => expect(model.requests.length).toBeGreaterThanOrEqual(2), { timeout: 15_000 });
    const before = model.requests.length;
    device.send({ type: "send", clientMessageId: "rig2", text: "thanks" });
    await vi.waitFor(() => expect(model.requests.length).toBeGreaterThan(before), { timeout: 15_000 });
    const later = model.answers.slice(before).filter((answer) => answer !== undefined);
    expect(later.some((answer) => "toolCalls" in answer)).toBe(false);
    expect(later.some((answer) => "miss" in answer)).toBe(false);
  });
});

describe("the rig's scripted model answers a browser run by its brief, not by its prompt", () => {
  const tool = {
    type: "function",
    function: {
      name: "sylo",
      description: "runs a command",
      parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
    },
  };
  const body = (system: string, brief: string, ...more: object[]) => ({
    tools: [tool],
    messages: [{ role: "system", content: system }, { role: "user", content: brief }, ...more],
  });
  const prompt = systemPrompt({ place: "browser", index: "sylo help", now: Date.UTC(2026, 10, 5, 12) });

  it("the loop's own browser prompt and a brief the rig wrote: the page is opened, then the waits start", () => {
    expect(commandOf(respond(body(prompt, `RIGTASK ${PAGE}`)))).toBe(`sylo browser open --url "${PAGE}" --new --in chrome`);
    const opened = { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "sylo", arguments: "{}" } }] };
    const result = { role: "tool", tool_call_id: "c1", content: "Page: opened" };
    expect(commandOf(respond(body(prompt, `RIGTASK ${PAGE}`, opened, result)))).toBe("sylo browser wait --seconds 30");
  });

  it("a prompt worded some other way is no matter: the brief's word says it is a browser run", () => {
    expect(commandOf(respond(body("You work in a browser for them.", `Open this for me: RIGTASK ${PAGE}`)))).toBe(
      `sylo browser open --url "${PAGE}" --new --in chrome`,
    );
  });
});

describe("a request the script cannot answer is a miss the rig fails on, never the default reply", () => {
  const tool = { type: "function", function: { name: "sylo", parameters: { type: "object", properties: { command: { type: "string" } } } } };
  const ask = (...messages: { role: string; content: string }[]) =>
    respond({ tools: [tool], messages: [{ role: "system", content: "You are Sylo." }, ...messages] });

  it("the person's RIG words wrapped in something the script does not read", () => {
    expect(ask({ role: "user", content: `[Ana, 12:00] RIG open ${PAGE}` })).toMatchObject({ miss: expect.stringContaining("does not open it") });
  });

  it("a RIG verb the script has no branch for, and a browser brief with none of its words", () => {
    expect(ask({ role: "user", content: `RIG levitate ${PAGE}` })).toMatchObject({ miss: expect.stringContaining("no script for") });
    expect(
      respond({
        tools: [tool],
        messages: [
          { role: "system", content: "You're working on one task in a browser, in the background." },
          { role: "user", content: "Find me a table" },
        ],
      }),
    ).toMatchObject({
      miss: expect.stringContaining("brief"),
    });
  });

  it("a request with no command tool, and a turn with no RIG words, are not the script's to answer", () => {
    expect(respond({ messages: [{ role: "user", content: `RIG open ${PAGE}` }] })).toBeUndefined();
    expect(ask({ role: "user", content: "What is the weather?" })).toBeUndefined();
  });
});
