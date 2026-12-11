// Which model answered a call, as the person's own record keeps it (client protocol, rules 166 and 170): every call here is streamed by the real client from a
// scripted provider, logged as a turn's or a background call is, written by the real recorder and read back as the frame carries it.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { withCutFinished } from "@sylo/loop/agent-run";
import { MAX_ENTRY_FIELDS } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import type { LogEvent, LogFields } from "./log.ts";
import { emptyUsage } from "./model/assembler.ts";
import { ModelConfig, type ModelSource, readModelConfig } from "./model/config.ts";
import type { AssistantMessage, ModelStreamOptions, Transcript } from "./model/contract.ts";
import { ModelEventStream } from "./model/event-stream.ts";
import { ERROR_AFTER_CONTENT, OUT_OF_CREDIT, TEXT_REPLY } from "./model/openrouter-fixtures.ts";
import type { FetchFn } from "./model/request.ts";
import { createModelStreamFn, type ModelCallReport, type ModelLimits } from "./model/stream-fn.ts";
import { Recorder } from "./recorder.ts";
import { syloStub } from "./sylo.ts";
import { logModelCall } from "./turn-host.ts";

const AT = Date.UTC(2026, 9, 26, 9, 0, 0);
const FAST: Partial<ModelLimits> = {
  connectMs: 300,
  firstTokenMs: 300,
  totalMs: 3_000,
  maxRetries: 0,
  retryBaseMs: 1,
  retryMaxDelayMs: 5,
  retryWindowMs: 0,
  turnWaitsMs: [],
};

const tool = {
  name: "sylo",
  description: "Run a sylo command",
  parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
};

const transcript: Transcript = {
  messages: [
    { role: "system", content: "You are the person's Sylo.", toolsAdded: [tool], timestamp: 0 },
    { role: "user", content: "When is the dentist?", timestamp: 1 },
  ],
};

// As staging names them.
const SYLO: ModelSource = {
  MODEL_ID: "deepseek/deepseek-v4.1-flash-1017",
  BACKGROUND_MODEL_ID: "deepseek/deepseek-v4.1-flash-1017",
  BACKGROUND_FALLBACK_MODEL_ID: "openai/gpt-oss-120b",
  TURN_FALLBACK_MODEL_ID: "openai/gpt-oss-120b",
  MODEL_BASE_URL: "https://openrouter.example.com/api/v1",
  OPENROUTER_API_KEY: "sylo-test-key",
};

const own = (over: Partial<NonNullable<ModelSource["own"]>> = {}): ModelSource => ({
  ...SYLO,
  own: { provider: "openrouter", model: "vendor/model-one", apiKey: "own-test-key", fallback: true, ...over },
});

const FIXTURE_MODEL = '"model":"deepseek/deepseek-v4.1-flash"';
/** A whole reply whose provider names `model` as the one that wrote it, or names none. */
const reply = (model: string | undefined) => (): Response =>
  new Response(TEXT_REPLY.replaceAll(`${FIXTURE_MODEL},`, model === undefined ? "" : `"model":${JSON.stringify(model)},`), {
    headers: { "content-type": "text/event-stream" },
  });
const refused = (): Response => new Response(OUT_OF_CREDIT, { status: 402, headers: { "content-type": "application/json" } });
const down = (): Response => new Response("{}", { status: 503, headers: { "content-type": "application/json" } });

/** A reply of these words from `model` (or a reply that names none), each a chunk of its own; with no `reason` the stream breaks off after them. */
function saying(model: string | undefined, words: string, reason?: "stop" | "length"): () => Response {
  return () => chunks([[model, words, null], ...(reason === undefined ? [] : [[model, "", reason] as const])], reason !== undefined);
}

function chunks(parts: readonly (readonly [model: string | undefined, words: string, reason: string | null])[], whole = true): Response {
  const body = parts.map(([model, words, reason]) =>
    JSON.stringify({
      id: "gen-say",
      provider: "ExampleHost",
      model,
      choices: [{ index: 0, delta: { role: "assistant", content: words }, finish_reason: reason }],
    }),
  );
  return new Response([...body, ...(whole ? ["[DONE]"] : [])].map((data) => `data: ${data}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}

interface Ended {
  readonly report: ModelCallReport;
  readonly message: AssistantMessage;
  readonly sent: readonly string[];
}

async function made(
  config: ModelConfig,
  replies: readonly (() => Response)[],
  limits: Partial<ModelLimits> = FAST,
  options: ModelStreamOptions = {},
  onSent: (requests: number) => void = () => undefined,
): Promise<Ended> {
  const reports: ModelCallReport[] = [];
  const sent: string[] = [];
  const send: FetchFn = (_url, init) => {
    const next = replies[sent.length];
    sent.push((JSON.parse(String(init.body)) as { readonly model: string }).model);
    onSent(sent.length);
    return next === undefined ? Promise.reject(new Error("unexpected request")) : Promise.resolve(next());
  };
  const stream = createModelStreamFn({ config, newStream: () => new ModelEventStream(), fetch: send, limits, onCallEnd: (report) => reports.push(report) });
  const message = await stream(undefined, transcript, { maxTokens: 200, ...options }).result();
  const [ended] = reports;
  if (ended === undefined) {
    throw new Error("the call ended with no report");
  }
  return { report: ended, message, sent };
}

async function call(config: ModelConfig, replies: readonly (() => Response)[], limits?: Partial<ModelLimits>): Promise<ModelCallReport> {
  return (await made(config, replies, limits)).report;
}

/** What the record keeps of one call's `model.call`, as the frame carries it. */
function kept(name: string, report: ModelCallReport): Promise<Record<string, unknown>> {
  return runInDurableObject(syloStub(env, name), (_instance, state) => {
    const recorder = new Recorder(state.storage, () => AT);
    const before = recorder.page().entries[0]?.n ?? 0;
    logModelCall(report, (event: LogEvent, fields: LogFields) => recorder.record(event, fields));
    const entries = recorder.page().entries.filter((entry) => entry.n > before && entry.event === "model.call");
    expect(entries).toHaveLength(1);
    return { ...entries[0]?.fields };
  });
}

let people = 0;
/** The mark the record keeps of a call made on `config` and answered by `replies`, in order. */
async function mark(config: ModelConfig, replies: readonly (() => Response)[], limits?: Partial<ModelLimits>): Promise<unknown> {
  people += 1;
  return (await kept(`answered-by-${people}`, await call(config, replies, limits))).answered_by;
}

const turn = (source: ModelSource = SYLO): ModelConfig => readModelConfig(source, "turn", false, true);
const background = (source: ModelSource = SYLO): ModelConfig => readModelConfig(source, "background");

describe("a turn's call in the record", () => {
  it("says the model asked answered", async () => {
    expect(await mark(turn(), [reply("deepseek/deepseek-v4.1-flash-1017")])).toBe("primary");
  });

  it("says the fallback answered when the first route was refused", async () => {
    expect(await mark(turn(), [refused, reply("openai/gpt-oss-120b")])).toBe("fallback");
  });

  // Breaks if the mark is read from the route's history rather than the reply: both routes fail, and after a wait the first answers.
  it("says the model asked answered when both routes failed and the first answered after a wait", async () => {
    expect(await mark(turn(), [refused, refused, reply("deepseek/deepseek-v4.1-flash-1017")], { ...FAST, turnWaitsMs: [1] })).toBe("primary");
  });

  it("says nothing answered a call every route refused, and that it can't tell when the reply names no model", async () => {
    expect(await mark(turn(), [refused, refused])).toBe("none");
    expect(await mark(turn(), [reply(undefined)])).toBe("unknown");
  });

  // Breaks if a reply with no name is counted as no reply: words that broke off are somebody's.
  it("can't tell whose words a reply that broke off was, named by no model", async () => {
    expect(await mark(turn(), [saying(undefined, "Thursday")])).toBe("unknown");
  });

  it("says whose words a reply that broke off were", async () => {
    const broken = (): Response => new Response(ERROR_AFTER_CONTENT, { headers: { "content-type": "text/event-stream" } });
    expect(await kept("answered-by-broken", await call(turn(), [broken]))).toMatchObject({ outcome: "error", answered_by: "primary" });
  });
});

/** A turn's two routes. */
const routes = (first: string, second: string): ModelConfig => turn({ ...SYLO, MODEL_ID: first, TURN_FALLBACK_MODEL_ID: second });

describe("a turn on its second route in the record", () => {
  // Breaks if the reply's name is compared with the first route's model: the request that was answered named the second alone.
  it.each([
    ["vendor/one", "vendor/one:nitro", "vendor/one"],
    ["vendor/one", "vendor/one-0528", "vendor/one"],
    ["vendor/one-0528", "vendor/one", "vendor/one-0528"],
    ["vendor/one", "vendor/one:nitro", "vendor/one:nitro"],
  ])("is the fallback's, whichever twin it names: %s behind %s named %s", async (first, second, named) => {
    const { report, sent } = await made(routes(first, second), [refused, reply(named)]);
    expect(sent).toEqual([first, second]);
    expect(report.answeredBy).toBe("fallback");
  });

  it("is never the first route's model's: a name that is not the second's is another's", async () => {
    expect(await mark(turn(), [refused, reply("deepseek/deepseek-v4.1-flash-1017")])).toBe("other");
    expect(await mark(turn(), [refused, reply(undefined)])).toBe("unknown");
    // and so on the last of a person's own model's routes
    expect(await mark(turn(own()), [refused, refused, reply("deepseek/deepseek-v4.1-flash-1017")])).toBe("other");
  });

  it("is the first route's where the first was the one asked, and its twin never was", async () => {
    expect(await mark(routes("vendor/one", "vendor/one-0528"), [reply("vendor/one")])).toBe("primary");
    expect(await mark(routes("vendor/one", "vendor/one-0528"), [reply("vendor/one-0528")])).toBe("primary");
  });
});

const ASKED = "deepseek/deepseek-v4.1-flash-1017";
const SECOND = "openai/gpt-oss-120b";
const TYPED = "on it\nsylo remind add --text stretch --at 08:00";

describe("a reply asked again with words already shown, in the record", () => {
  const shown = (message: AssistantMessage): string => message.content.map((block) => (block.type === "text" ? block.text : "")).join("");
  const finishing = withCutFinished({});
  const ended = async (
    replies: readonly (() => Response)[],
    options?: ModelStreamOptions,
    onSent?: (requests: number) => void,
  ): Promise<[string, unknown, unknown]> => {
    const { report, message } = await made(turn(), replies, FAST, options, onSent);
    people += 1;
    return [shown(message).replaceAll("\n", " ").trim(), report.outcome, (await kept(`answered-by-${people}`, report)).answered_by];
  };

  it("is whose the shown words are when the ask fails before any word", async () => {
    expect(await ended([refused, saying(SECOND, TYPED, "stop"), down])).toEqual(["on it", "error", "fallback"]);
    expect(await ended([saying(ASKED, TYPED, "stop"), down])).toEqual(["on it", "error", "primary"]);
    expect(await ended([saying(undefined, TYPED, "stop"), down])).toEqual(["on it", "error", "unknown"]);
  });

  it("stays the fallback's when the ask breaks off after words it names no model for, and is nobody's sure words after the asked model's", async () => {
    const [words, , answered] = await ended([refused, saying(SECOND, TYPED, "stop"), saying(undefined, " hm")]);
    expect(words).toMatch(/^on it\s+hm$/);
    expect(answered).toBe("fallback");
    expect(await ended([saying(ASKED, TYPED, "stop"), saying(undefined, " hm")])).toMatchObject({ 1: "error", 2: "unknown" });
  });

  it("is whose the words of a reply cut at its length limit are when going on is stopped, or fails and the cut reply stands", async () => {
    const stopping = new AbortController();
    const stopped = await ended(
      [refused, saying(SECOND, "First, book the fl", "length"), () => saying(undefined, "", "stop")()],
      { ...finishing, signal: stopping.signal },
      (requests) => {
        if (requests === 3) {
          stopping.abort();
        }
      },
    );
    expect(stopped).toEqual(["First, book the fl", "aborted", "fallback"]);
    expect(await ended([refused, saying(SECOND, "First, book the fl", "length"), down], finishing)).toEqual(["First, book the fl", "done", "fallback"]);
    expect(await ended([saying(ASKED, "First, book the fl", "length"), down], finishing)).toEqual(["First, book the fl", "done", "primary"]);
    expect(await ended([saying(ASKED, "First, book the fl", "length"), saying(undefined, "ights")], finishing)).toEqual([
      "First, book the flights",
      "done",
      "unknown",
    ]);
  });

  it("is unknown when the second reply came whole and named no model", async () => {
    expect(await ended([saying(ASKED, TYPED, "stop"), saying(undefined, "Done.", "stop")])).toMatchObject({ 1: "done", 2: "unknown" });
    expect(await ended([refused, saying(SECOND, TYPED, "stop"), saying(undefined, "Done.", "stop")])).toMatchObject({ 1: "done", 2: "unknown" });
  });

  it("is never the asked model's alone when the words came of two models: the fallback's where any are its, else unknown", async () => {
    expect(await ended([saying(SECOND, TYPED, "stop"), saying(ASKED, "Done.", "stop")])).toMatchObject({ 2: "fallback" });
    expect(await ended([saying(ASKED, TYPED, "stop"), saying(SECOND, "Done.", "stop")])).toMatchObject({ 2: "fallback" });
    expect(await ended([saying("vendor/another", TYPED, "stop"), saying(ASKED, "Done.", "stop")])).toMatchObject({ 2: "unknown" });
    expect(await ended([saying(undefined, TYPED, "stop"), saying(ASKED, "Done.", "stop")])).toMatchObject({ 2: "unknown" });
    expect(await ended([saying(ASKED, TYPED, "stop"), saying(ASKED, "Done.", "stop")])).toMatchObject({ 2: "primary" });
  });

  it("is the second reply's alone when nothing of the first was shown", async () => {
    const config = background();
    expect((await made(config, [saying(SECOND, TYPED, "stop"), saying(ASKED, "Done.", "stop")])).report.answeredBy).toBe("primary");
    expect((await made(config, [saying(ASKED, TYPED, "stop"), saying(SECOND, "Done.", "stop")])).report.answeredBy).toBe("fallback");
  });
});

/** A background request's two listed models. */
const twins = (first: string, second: string): ModelConfig => background({ ...SYLO, BACKGROUND_MODEL_ID: first, BACKGROUND_FALLBACK_MODEL_ID: second });

describe("a stream that names two models, in the record", () => {
  it.each([[[ASKED, SECOND, ASKED]], [[SECOND, ASKED, ASKED]], [[undefined, ASKED, SECOND]], [[ASKED, SECOND, undefined]]])(
    "can't be told: %s",
    async (names) => {
      const two = (): Response => chunks(names.map((name, at) => [name, "Thursday ", at === names.length - 1 ? "stop" : null] as const));
      expect(await mark(background(), [two])).toBe("unknown");
      expect(await mark(turn(), [two])).toBe("unknown");
    },
  );
});

describe("a background call in the record", () => {
  it("says which of the two models its request listed answered", async () => {
    expect(await mark(background(), [reply("deepseek/deepseek-v4.1-flash-1017")])).toBe("primary");
    expect(await mark(background(), [reply("openai/gpt-oss-120b")])).toBe("fallback");
  });

  it("says it can't tell when the reply names no model, or names one by nothing at all", async () => {
    expect(await mark(background(), [reply(undefined)])).toBe("unknown");
    expect(await mark(background(), [reply("")])).toBe("unknown");
  });

  // Breaks if anything but the two models is counted as the model asked: a neighbour by name, another snapshot, words.
  it.each([
    "vendor/another-model",
    "deepseek/deepseek-v4.1-flash-lite",
    "deepseek/deepseek-v4.1",
    "another/deepseek-v4.1-flash-1017",
    "deepseek/deepseek-v4.1-flash-0528",
    "openai/gpt-oss-20b",
  ])("says another model answered, never the one asked: %s", async (model) => {
    expect(await mark(background(), [reply(model)])).toBe("other");
  });

  it.each([
    ["deepseek/deepseek-v4.1-flash", "primary"],
    ["deepseek/deepseek-v4.1-flash-1017:free", "primary"],
    ["DeepSeek/DeepSeek-V4.1-Flash-1017", "primary"],
    ["deepseek/deepseek-v4.1-flash-20261017", "primary"],
    ["deepseek/deepseek-v4.1-flash-2026-10-17", "primary"],
    ["openai/gpt-oss-120b:free", "fallback"],
    ["openai/gpt-oss-120b-0805", "fallback"],
    ["openai/gpt-oss-120b-2025-08-05", "fallback"],
  ])("reads the same model by its dated or suffixed name: %s is the %s", async (model, expected) => {
    expect(await mark(background(), [reply(model)])).toBe(expected);
  });

  // Breaks if an exact name settles it: the other model answering by its bare or dated name gives the same string.
  it.each([
    ["vendor/one", "vendor/one-0528", "vendor/one"],
    ["vendor/one", "vendor/one-0528", "vendor/one-0528"],
    ["vendor/one", "vendor/one-0528", "vendor/one-0528:free"],
    ["vendor/one", "vendor/one:nitro", "vendor/one"],
    ["vendor/one", "vendor/one:nitro", "vendor/one:nitro"],
    ["vendor/one-0528", "vendor/one", "vendor/one-0528"],
    ["vendor/one", "Vendor/One", "vendor/one"],
  ])("says it can't tell %s from %s by the name %s", async (first, second, named) => {
    expect(await mark(twins(first, second), [reply(named)])).toBe("unknown");
  });

  it("tells two snapshots apart by the date, and has no fallback where both models are one", async () => {
    expect(await mark(twins("vendor/one-1017", "vendor/one-0528"), [reply("vendor/one-1017")])).toBe("primary");
    expect(await mark(twins("vendor/one-1017", "vendor/one-0528"), [reply("vendor/one-0528:free")])).toBe("fallback");
    expect(await mark(twins("vendor/one-1017", "vendor/one-0528"), [reply("vendor/one")])).toBe("unknown");
    expect(await mark(twins("vendor/one", "vendor/one"), [reply("vendor/one-0528")])).toBe("primary");
  });

  it("keeps no word of what the provider called its model", async () => {
    const fields = await kept("answered-by-words", await call(background(), [reply("Dentist Thursday")]));
    expect(fields.answered_by).toBe("other");
    expect(JSON.stringify(fields)).not.toMatch(/dentist/iu);
  });
});

describe("a call on the person's own model in the record", () => {
  it("says their model answered", async () => {
    expect(await mark(turn(own()), [reply("vendor/model-one")])).toBe("own");
    expect(await mark(readModelConfig(own(), "background"), [reply("vendor/model-one-2026-09-29")])).toBe("own");
  });

  it("says the fallback answered when Sylo's model did in its place, whichever of Sylo's it was", async () => {
    const fields = await kept("answered-by-own-fell", await call(turn(own()), [refused, reply("deepseek/deepseek-v4.1-flash-1017")]));
    expect(fields).toMatchObject({ answered_by: "fallback", own_provider: "openrouter", own_fell_back: true });
    expect(await mark(turn(own()), [refused, refused, reply("openai/gpt-oss-120b")])).toBe("fallback");
    // Their model has the name of Sylo's: the route says whose answered.
    expect(await mark(turn(own({ model: "deepseek/deepseek-v4.1-flash-1017" })), [refused, reply("deepseek/deepseek-v4.1-flash-1017")])).toBe("fallback");
  });

  it("is never counted as theirs or as Sylo's when the model named is neither, or none is", async () => {
    expect(await mark(turn(own()), [reply("deepseek/deepseek-v4.1-flash-1017")])).toBe("other");
    expect(await mark(turn(own({ model: "llama3.1:8b" })), [reply("llama3.1:70b")])).toBe("other");
    expect(await mark(turn(own()), [reply(undefined)])).toBe("unknown");
    expect(await mark(turn(own()), [refused, reply(undefined)])).toBe("unknown");
    expect(await mark(turn(own({ fallback: false })), [refused])).toBe("none");
  });
});

describe("a call through a home's gateway in the record", () => {
  // The home names a role and the gateway picks the model: the reply's model can't be compared with one asked.
  it("says it can't tell", async () => {
    const home = new ModelConfig({
      model: "home/turn",
      baseUrl: "https://gateway.home.invalid/api/v1",
      apiKey: "home-gateway",
      gateway: { call: () => Promise.reject(new Error("the test's own fetch answers")) } as unknown as NonNullable<ModelConfig["gateway"]>,
    });
    expect(await mark(home, [reply("openai/gpt-oss-120b")])).toBe("unknown");
    expect(await mark(home, [reply("home/turn")])).toBe("unknown");
  });
});

describe("the mark among the record's 16 fields", () => {
  const full = (over: Partial<ModelCallReport>): ModelCallReport => {
    const usage = emptyUsage();
    return {
      purpose: "turn",
      outcome: "done",
      stopReason: "stop",
      errorCode: undefined,
      status: 200,
      attempts: 2,
      durationMs: 1234,
      responseId: "gen-1",
      upstream: "Example Provider",
      toolsOffered: 1,
      toolCalls: 2,
      typedCommands: 0,
      markup: "lost",
      markupAsked: true,
      wentOn: true,
      firstDeltaMs: 400,
      firstDelta: "text",
      schemaDropped: true,
      usage: { ...usage, input: 1200, output: 9, cacheRead: 1024, reasoning: 12, cost: { ...usage.cost, total: 0.000367 } },
      cache: { hit: 40, changed: "first" },
      answeredBy: "fallback",
      fellBack: true,
      model: "openai/gpt-oss-120b",
      creditRefused: true,
      ...over,
    };
  };

  it("is kept for every call with every field logged, answered or not, the person's own model included, at any cost", async () => {
    const usage = emptyUsage();
    expect(await kept("mark-full", full({}))).toMatchObject({ answered_by: "fallback", tools_offered: 1, tool_calls: 2, cost_micro_usd: 367 });
    const fell = { provider: "openrouter", problem: "down", fellBack: true, ok: false } as const;
    const stopped = { outcome: "aborted", stopReason: "aborted", errorCode: "aborted" } as const;
    const broken = { outcome: "error", stopReason: "error", errorCode: "bad_stream" } as const;
    for (const over of [{}, { usage: { ...usage, reasoning: 12 } }, stopped, broken]) {
      const fields = await kept("mark-full-own", full({ ...over, own: fell }));
      expect(fields).toMatchObject({ answered_by: "fallback", own_provider: "openrouter", own_problem: "down", own_fell_back: true });
      expect(Object.keys(fields)).toHaveLength(MAX_ENTRY_FIELDS);
    }
  });

  it("takes the place of nothing a plain answered call kept but its count of typed commands, which are an event of their own", async () => {
    const plain = full({ markup: undefined, markupAsked: undefined, wentOn: undefined, schemaDropped: undefined, cache: undefined, answeredBy: "primary" });
    expect(Object.keys(await kept("mark-plain", plain))).toEqual([
      "purpose",
      "outcome",
      "stop_reason",
      "status",
      "attempts",
      "duration_ms",
      "upstream",
      "input_tokens",
      "output_tokens",
      "cache_read_tokens",
      "cost_micro_usd",
      "answered_by",
      "reasoning_tokens",
      "tools_offered",
      "tool_calls",
      "first_delta_ms",
    ]);
  });
});
