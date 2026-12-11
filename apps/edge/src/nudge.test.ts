// Turns on the Worker's own model module, end to end in workerd: a reply that promises and runs no command is nudged, and the nudged step is
// a normal model call, with the tool in force and the turn's history intact, logged like every other; a card's outcome reaches the model as
// a command's result, never as the person's words. The model is a fake OpenRouter
// which, as OpenRouter does, reads a request that ends on an assistant message as a prefill and continues that message with text.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { isIntakeCall } from "@sylo/loop/testing";
import type { ApprovalCardFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { STORAGE_START_KEY } from "./approvals.ts";
import type { ModelEnv } from "./model/config.ts";
import { syloStub } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

// The real model module, given a key and an endpoint no network has; the fake below answers its calls.
/** What opens a turn's state block, the user message after the history that carries the clock and where things stand: not part of the conversation these tests read. */
const STATE_MARK = "[Where things stand now";

function conversation<T extends { readonly role: string; readonly content?: unknown }>(messages: readonly T[] | undefined): T[] {
  return (messages ?? []).filter((message) => !(message.role === "user" && String(message.content).startsWith(STATE_MARK)));
}

vi.mock("./turn-host.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./turn-host.ts")>();
  const model = { OPENROUTER_API_KEY: "test-model-key", MODEL_BASE_URL: "https://openrouter.example.com/api/v1" };
  return { turnModel: (modelEnv: ModelEnv) => actual.turnModel({ ...modelEnv, ...model }), labelModel: () => undefined };
});

afterEach(() => {
  vi.restoreAllMocks();
});

const MODEL_URL = "https://openrouter.example.com/api/v1/chat/completions";
const SEND = "sylo test send --to ana@example.com --text 'Test message from your Sylo.'";

interface WireMessage {
  readonly role: string;
  readonly content: unknown;
  readonly tool_calls?: unknown[];
}

interface ModelRequest {
  readonly messages: readonly WireMessage[];
  readonly tools?: readonly { readonly function: { readonly name: string } }[];
  readonly tool_choice?: string;
}

/** What the fake model writes for one call: text, or `sylo` commands. */
type Answer = { readonly text: string } | { readonly commands: readonly string[] };

const USAGE = { prompt_tokens: 2000, completion_tokens: 8, cost: 0.0001, prompt_tokens_details: { cached_tokens: 0 } };

function chunk(delta: Record<string, unknown>, finish: string | null, usage?: unknown): string {
  const body = { id: "gen-1", provider: "ExampleHost", model: "deepseek/deepseek-v4.1-flash", choices: [{ index: 0, delta, finish_reason: finish }] };
  return `data: ${JSON.stringify(usage === undefined ? body : { ...body, usage })}\n\n`;
}

function stream(answer: Answer, call: number): Response {
  const head =
    "text" in answer
      ? chunk({ role: "assistant", content: answer.text }, null)
      : chunk(
          {
            role: "assistant",
            content: null,
            tool_calls: answer.commands.map((command, index) => ({
              index,
              id: `call_${call}_${index}`,
              type: "function",
              function: { name: "sylo", arguments: JSON.stringify({ command }) },
            })),
          },
          null,
        );
  const finish = chunk({}, "text" in answer ? "stop" : "tool_calls", USAGE);
  return new Response(`${head}${finish}data: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
}

/**
 * A model behind OpenRouter. A request that ends on one of its own replies is a prefill: the call carries that reply on, in text, as the
 * staging model did after a nudge. Any other request gets the next answer of `script`.
 */
function fakeModel(person: TestPerson, script: readonly Answer[], prefill: string): { readonly requests: ModelRequest[]; readonly intakes: ModelRequest[] } {
  const requests: ModelRequest[] = [];
  const intakes: ModelRequest[] = [];
  let next = 0;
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
    // The intake call that opens a turn reads the person's words and is no step of the conversation: it answers nothing and takes no scripted reply.
    if (isIntakeCall(body.messages as never)) {
      intakes.push(body);
      return stream({ text: "" }, intakes.length);
    }
    requests.push(body);
    if (body.messages.at(-1)?.role === "assistant") {
      return stream({ text: prefill }, requests.length);
    }
    const answer = script[next] ?? { text: "Done." };
    next += 1;
    return stream(answer, requests.length);
  });
  return { requests, intakes };
}

/** A person whose Sylo began its storage long enough ago, and a device of minor 3 holding a session for it. */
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

/** The lines the Worker logs from here on, kept instead of printed. */
function captureLog(): string[] {
  const lines: string[] = [];
  vi.spyOn(console, "log").mockImplementation((line: unknown) => {
    lines.push(String(line));
  });
  return lines;
}

/** Every content-free event in `lines`. */
function logged(lines: readonly string[]): Record<string, unknown>[] {
  return lines.flatMap((line) => {
    try {
      const event: unknown = JSON.parse(line);
      return typeof event === "object" && event !== null ? [{ ...event }] : [];
    } catch {
      return [];
    }
  });
}

function named(lines: readonly string[], event: string): Record<string, unknown>[] {
  return logged(lines).filter((each) => each.event === event);
}

function replies(device: Device): string[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.from === "sylo" ? [frame.text] : []));
}

function cards(device: Device): ApprovalCardFrame[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "card" && frame.kind === "approval" ? [frame] : []));
}

const FLOW_MS = 20_000;

describe("a card's outcome", { timeout: FLOW_MS }, () => {
  it("reaches the model as the result of a sylo call made in its place: the request ends on it, and nothing in it is the person's or names the card", async () => {
    const person = new TestPerson();
    const log = captureLog();
    const script: Answer[] = [{ commands: ["sylo help test send"] }, { commands: [SEND] }, { text: "It's waiting for your tap." }, { text: "Done." }];
    const model = fakeModel(person, script, SEND);
    const device = await setUp(person);
    device.send({ type: "send", clientMessageId: "ask", text: "Send me a test message" });
    await vi.waitFor(() => expect(named(log, "turn.end")).toHaveLength(1), { timeout: 10_000 });
    const [card] = cards(device);
    if (card === undefined) {
      throw new Error("no card opened");
    }
    device.send({ type: "approve", cardId: card.cardId, approval: person.approval(card.action) });
    await vi.waitFor(() => expect(named(log, "turn.end")).toHaveLength(2), { timeout: 10_000 });

    const outcome = model.requests[3];
    const wire = conversation(outcome?.messages).slice(1);
    // The turn before it is replayed with its commands' results; the outcome is the last pair, a sylo call and its result.
    expect(wire.slice(-2).map((message) => message.role)).toEqual(["assistant", "tool"]);
    // The person's message is replayed with the lines it was sent with (Personal Info), so only its first paragraph is the person's.
    expect(wire.filter((message) => message.role === "user").map((message) => String(message.content).split("\n\n")[0])).toEqual(["Send me a test message"]);
    expect(wire.at(-2)).toMatchObject({ role: "assistant", content: null, tool_calls: [{ type: "function", function: { name: "sylo" } }] });
    expect(String(wire.at(-1)?.content)).toMatch(/^approved: The person approved sylo test send on their device\. Result:\nNothing was sent: /);
    expect(JSON.stringify(outcome)).not.toContain(card.cardId);
    expect(outcome?.tools?.map((tool) => tool.function.name)).toEqual(["sylo"]);
    expect(replies(device)).toEqual(["It's waiting for your tap.", "Done."]);
    expect(named(log, "turn.end")[1]).toMatchObject({ steps: 1, tool_calls: 0, answered: true });
  });
});
