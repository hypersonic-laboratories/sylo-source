// The gateway end to end in workerd, through the edge Worker's own route and the person's Durable Object as a relay, with the production
// configuration's code paths: a runtime on the person's computer asks for paid calls on its tunnel, and the relay answers only what an open
// channel, a home's release receipt or a one-turn intent pays for, through the same metered layers and ledger as a Sylo in the cloud. The model,
// Composio and a provider's token endpoint are fakes behind the Worker's fetch.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { FAKE_API, FakeComposio, FakeProviderServer } from "@sylo/connectors/testing";
import type { DevDevice, TapeMap } from "@sylo/crypto";
import { INDEX_DIM } from "@sylo/loop/memory-index";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { SparksCategory } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { COMPOSIO_USER_KEY } from "../connectors/composio/accounts.ts";
import worker, { type EdgeEnv } from "../main.ts";
import { EMBED_BATCH } from "../model/embed.ts";
import { ESTIMATE_VIDEO_USD, styledPrompt, VIDEO_MODEL, VIDEO_SECONDS } from "../model/video-make.ts";
import { MAX_PLAN_DAY, PLANS, sparksOf } from "../sparks.ts";
import { syloStub } from "../sylo.ts";
import { TEST_BACKEND_URL, TestBackend } from "../test-backend.ts";
import { connect } from "../test-device.ts";
import { DATA_GATEWAY, dataMessage, HOME_SPEC_MINOR, LEDGER_MINOR, LEDGER_PLAN_MINOR, type ToHomeFrame, type ToRelayFrame } from "./frames.ts";
import { GATEWAY_IN_FLIGHT, GATHER_MS, INTENT_ROLES, RECEIPT_ROLES } from "./gateway.ts";
import { VIDEO_MINOR } from "./gateway-body.ts";
import { IssuedTokens, type TokenKeyEnv } from "./issued.ts";
import { CHANNEL_TAIL_MS, DAY_BYTES, MESSAGES_A_SECOND } from "./relay.ts";
import { HomePerson, openTunnel, type Runtime, seedRelay } from "./test-home.ts";

// The fake connector joins the table under the id the test bindings send through Composio, so its toolkit names a binding and a version.
vi.mock("@sylo/connectors/providers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@sylo/connectors/providers")>();
  const testing = await import("@sylo/connectors/testing");
  const native = Object.freeze({ ...testing.FAKE_PROVIDER, id: "example-composio" });
  const throughComposio = Object.freeze({ ...testing.FAKE_CONNECTOR, id: native.id, native });
  return { ...actual, ...actual.connectorTable([...actual.CONNECTORS.values(), testing.FAKE_CONNECTOR, throughComposio]) };
});

// The shared pool the relay reads, standing in for its real object, whose own tests are its: what it was asked is all a test needs to see. While
// `hold` is set, a count waits for it, as a read that takes no signal does whatever a cancel asks.
const pool = vi.hoisted(() => ({ reads: [] as unknown[][], stories: [] as unknown[], count: 0, hold: undefined as Promise<void> | undefined }));
vi.mock("../news-pool.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../news-pool.ts")>()),
  poolReader: () => ({
    count: async (...args: unknown[]) => {
      pool.reads.push(args);
      await pool.hold;
      return pool.count;
    },
    candidates: async (...args: unknown[]) => {
      pool.reads.push(args);
      return pool.stories;
    },
  }),
}));

// A home's token calls of the hour, lowered so a test reaches the cap in a few calls; the gateway reads the constant as it calls.
vi.mock("./issued.ts", async (importOriginal) => ({ ...(await importOriginal<typeof import("./issued.ts")>()), OAUTH_HOURLY_CAP: 8 }));

// The judges' own cap, lowered so a test reaches it in a few calls; the gateway reads the same constant a cloud Sylo's layers do.
vi.mock("../model/press-judge.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../model/press-judge.ts")>()),
  PRESS_JUDGE_DAILY_CAP: 2,
}));

// The pictures' maker gets a key and the fake model's address, as the chat does below.
vi.mock("../model/picture-make.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../model/picture-make.ts")>();
  return {
    ...actual,
    pictureMakerFromEnv: (...args: Parameters<typeof actual.pictureMakerFromEnv>) =>
      actual.pictureMakerFromEnv({ ...args[0], MODEL_BASE_URL: MODEL_URL, OPENROUTER_API_KEY: "test-model-key" }, args[1], args[2], args[3], args[4]),
  };
});

// The clips' maker gets a key and the fake clip service's address, and asks after a job with no wait.
vi.mock("../model/video-make.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../model/video-make.ts")>();
  return {
    ...actual,
    videoMakerFromEnv: (...args: Parameters<typeof actual.videoMakerFromEnv>) =>
      actual.videoMakerFromEnv({ ...args[0], MODEL_BASE_URL: VIDEO_URL, OPENROUTER_API_KEY: "test-model-key" }, args[1], args[2], args[3], 1),
  };
});

// The embedder gets a key and the fake model's address, as the chat does below.
vi.mock("../model/embed.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../model/embed.ts")>();
  return {
    ...actual,
    embedderFromEnv: (...args: Parameters<typeof actual.embedderFromEnv>) =>
      actual.embedderFromEnv({ ...args[0], MODEL_BASE_URL: MODEL_URL, OPENROUTER_API_KEY: "test-model-key" }, args[1], args[2], args[3]),
  };
});

// The tests' Worker holds no model key: the gateway's chat gets one, and an address the Worker's fetch hands to the fake model below.
vi.mock("../model/gateway-chat.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../model/gateway-chat.ts")>();
  return {
    ...actual,
    // The router row's own cap and the pool's, lowered so a test reaches them in a few calls.
    ROUTER_DAILY_CAP: 2,
    POOL_DAILY_CAP: 3,
    gatewayChatFromEnv: (...args: Parameters<typeof actual.gatewayChatFromEnv>) =>
      actual.gatewayChatFromEnv({ ...args[0], MODEL_BASE_URL: MODEL_URL, OPENROUTER_API_KEY: "test-model-key" }, args[1], args[2], args[3], args[4]),
  };
});

const MODEL_URL = "https://openrouter.test/api/v1";
const VIDEO_URL = "https://video.openrouter.test/api/v1";
/** A clip as the service gives one: an MP4's first box, and what it reports the clip cost. */
const CLIP = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 1, 2, 3, 4]);
const CLIP_USD = 0.4;
/** A WebP's first bytes: the picture a clip starts from, as the gateway reads its type. */
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 4, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20]);
const TOOLKIT = "example_mail";
const RELAY_USER = "relay-composio-user";
const COST_USD = 0.0021;
const MINUTE = 60_000;
const DAY = 86_400_000;

const woken = new Set<string>();

afterEach(async () => {
  for (const name of woken) {
    await runInDurableObject(syloStub(env, name), async (_instance, state) => {
      await state.storage.deleteAlarm();
      state.abort("test over");
    }).catch(() => undefined);
  }
  woken.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

interface World {
  readonly person: HomePerson;
  /** Other home people beside `person`, each a relay of its own, behind the same backend and fakes. */
  readonly others: readonly HomePerson[];
  readonly backend: TestBackend;
  readonly composio: FakeComposio;
  readonly provider: FakeProviderServer;
  /** Each request the fake model took: its body as sent. */
  readonly model: Record<string, unknown>[];
  /** Holds the fake model's next answer until the function it answers is called. */
  readonly holdModel: () => () => void;
  /** What the fake model answers its next call with, in place of the short reply. */
  readonly answerModel: (answer: () => Response) => void;
  /** Each clip the fake clip service was asked for: its body as sent. */
  readonly clips: Record<string, unknown>[];
  /** Holds the fake clip service's next job at its submit until the function it answers is called. */
  readonly holdClip: () => () => void;
  /** Fails the fake clip service's next job at its first look. */
  readonly failClip: () => void;
}

/** OpenRouter's video API, as a fake: a job for each submit, finished at the first look (or failed, as `fails` says), and the clip. */
async function clipService(request: Request, clips: Record<string, unknown>[], holds: Promise<void>[], fails: boolean[]): Promise<Response> {
  if (request.method === "POST") {
    clips.push((await request.json()) as Record<string, unknown>);
    await holds.shift();
    return Response.json({ id: `job-${clips.length}`, status: "pending" });
  }
  if (request.url.includes("/content")) {
    return new Response(CLIP);
  }
  return Response.json(fails.shift() === true ? { status: "failed", error: "the job failed" } : { status: "completed", usage: { cost: CLIP_USD } });
}

/** A home person whose Sylo is a relay holding its own Composio user, and the fakes every paid call reaches; `others` more people beside. */
async function world(others = 0): Promise<World> {
  const person = new HomePerson();
  const more = Array.from({ length: others }, () => new HomePerson());
  const backend = new TestBackend(person, ...more);
  const provider = new FakeProviderServer({ api: () => ({ status: 200, json: { ok: true } }) });
  const composio = new FakeComposio({
    upstream: provider,
    toolkits: [
      { slug: TOOLKIT, api: [FAKE_API], managed: false },
      { slug: "slack", api: ["https://slack.com"], managed: true },
    ],
  });
  composio.authConfig(TOOLKIT, { id: "ac_example_read" });
  composio.authConfig("slack", { id: "ac_slack_read" });
  composio.authConfig("slack", { id: "ac_slack_act" });
  const model: Record<string, unknown>[] = [];
  const holds: Promise<void>[] = [];
  const holdModel = () => {
    let release = () => {};
    holds.push(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    return release;
  };
  const answers: (() => Response)[] = [];
  const clips: Record<string, unknown>[] = [];
  const clipHolds: Promise<void>[] = [];
  const clipFails: boolean[] = [];
  const holdClip = () => {
    let release = () => {};
    clipHolds.push(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    return release;
  };
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    if (request.url.startsWith(`${TEST_BACKEND_URL}/`)) {
      return backend.handle(request);
    }
    if (request.url.startsWith(`${VIDEO_URL}/`)) {
      return clipService(request, clips, clipHolds, clipFails);
    }
    if (request.url.startsWith(`${MODEL_URL}/`)) {
      model.push((await request.json()) as Record<string, unknown>);
      await holds.shift();
      return (answers.shift() ?? modelStream)();
    }
    if (request.url.startsWith("https://backend.composio.dev/")) {
      return handTo(composio, request);
    }
    if (request.url.startsWith("https://auth.example.com/") || request.url.startsWith(`${FAKE_API}/`)) {
      return handTo(provider, request);
    }
    return real(input, init);
  });
  for (const each of [person, ...more]) {
    woken.add(each.name);
    await seedRelay(each);
    await runInDurableObject(syloStub(env, each.name), async (_instance, state) => {
      state.storage.kv.put(COMPOSIO_USER_KEY, RELAY_USER);
    });
  }
  return {
    person,
    others: more,
    backend,
    composio,
    provider,
    model,
    holdModel,
    answerModel: (answer) => answers.push(answer),
    clips,
    holdClip,
    failClip: () => void clipFails.push(true),
  };
}

/** OpenRouter's event stream with one event in each chunk, as a fast provider writes it, and the text of the whole. */
function fastStream(events: number): { readonly answer: () => Response; readonly text: string } {
  const last = { choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 12, completion_tokens: events, cost: COST_USD } };
  const chunks = [
    ...Array.from({ length: events }, (_, at) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: `w${at} ` } }] })}\n\n`),
    `data: ${JSON.stringify(last)}\n\n`,
    "data: [DONE]\n\n",
  ];
  const answer = () => {
    const encoder = new TextEncoder();
    let at = 0;
    const body = new ReadableStream<Uint8Array>({
      pull: (controller) => {
        const chunk = chunks[at++];
        if (chunk === undefined) {
          controller.close();
        } else {
          controller.enqueue(encoder.encode(chunk));
        }
      },
    });
    return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  return { answer, text: chunks.join("") };
}

/** One second held still, half way through, so all a test sends falls in it until the test moves on. */
function holdClock(): { readonly advance: (ms: number) => void } {
  let at = Math.floor(Date.now() / 1000) * 1000 + 500;
  vi.spyOn(Date, "now").mockImplementation(() => at);
  return {
    advance: (ms) => {
      at += ms;
    },
  };
}

/** A device's messages until this second's on the tunnel are all spent (rule 33), each seen by the runtime first. */
async function spendTheSecond(phone: Awaited<ReturnType<typeof connect>>, runtime: Runtime, number: number): Promise<void> {
  const carried = () => runtime.data.filter((each) => each.kind !== DATA_GATEWAY && each.number === number).length;
  for (let sent = carried(); sent < MESSAGES_A_SECOND; sent++) {
    phone.send({ type: "channel_data", data: encodeBase64url(new Uint8Array(8)) });
  }
  await vi.waitFor(() => expect(carried()).toBe(MESSAGES_A_SECOND), { timeout: 20_000 });
}

/** OpenRouter's event stream for a short reply, its usage and cost in the last chunk. */
function modelStream(): Response {
  const events = [
    { choices: [{ index: 0, delta: { role: "assistant", content: "Hi" } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 12, completion_tokens: 1, cost: COST_USD } },
  ];
  const text = `${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")}data: [DONE]\n\n`;
  return new Response(text, { status: 200, headers: { "content-type": "text/event-stream" } });
}

async function handTo(fake: FakeComposio | FakeProviderServer, request: Request): Promise<Response> {
  const headers = Object.fromEntries(request.headers.entries());
  const body = request.method === "GET" || request.method === "HEAD" ? undefined : await request.text();
  const answer = await fake.fetch(request.url, { method: request.method, headers, ...(body === undefined || body === "" ? {} : { body }) });
  return new Response(await answer.text(), { status: answer.status, headers: { "content-type": "application/json" } });
}

/** A tunnel at the gateway's minor, its hello accepted. */
async function tunnel(person: HomePerson): Promise<Runtime> {
  const runtime = await openTunnel(person);
  await runtime.hello(person, { minor: 3 });
  await runtime.next("relay_welcome");
  return runtime;
}

/** A device with a channel open to the runtime: the channel's number on the tunnel, and the device. */
async function openChannel(person: HomePerson, runtime: Runtime): Promise<{ readonly number: number; readonly phone: Awaited<ReturnType<typeof connect>> }> {
  const phone = await connect(person.name);
  phone.send({ type: "hello", minor: 111, afterSeq: 0, client: "test/1.0" });
  await phone.take(1);
  phone.send({ type: "channel_open", handshake: encodeBase64url(new Uint8Array(96).fill(1)) });
  return { number: (await runtime.next("channel_open")).channel, phone };
}

/** A device with a channel open to the runtime: the channel's number on the tunnel. */
async function channel(person: HomePerson, runtime: Runtime): Promise<number> {
  return (await openChannel(person, runtime)).number;
}

type Authority = Extract<ToRelayFrame, { type: "gateway_request" }>["authority"];

/** Sends a gateway request with its body, and reads its answer: the head, the body's text and the end, or the error. */
async function ask(
  runtime: Runtime,
  request: {
    readonly id: number;
    readonly role: string;
    readonly authority: Authority;
    readonly body?: unknown;
    readonly params?: Record<string, unknown>;
    readonly feature?: string;
  },
  category: SparksCategory = "chat",
): Promise<
  | { readonly error: Extract<ToHomeFrame, { type: "gateway_error" }> }
  | { readonly head: Extract<ToHomeFrame, { type: "gateway_head" }>; readonly text: string; readonly end: Extract<ToHomeFrame, { type: "gateway_end" }> }
> {
  const bytes = request.body === undefined ? new Uint8Array() : new TextEncoder().encode(JSON.stringify(request.body));
  runtime.send({
    type: "gateway_request",
    id: request.id,
    role: request.role,
    category,
    feature: request.feature ?? "test",
    authority: request.authority,
    params: request.params ?? {},
    size: bytes.length,
  });
  if (bytes.length > 0) {
    runtime.sendBytes(dataMessage(DATA_GATEWAY, request.id, bytes));
  }
  const settled = await vi.waitFor(
    () => {
      const found = runtime.frames.find((frame) => (frame.type === "gateway_error" || frame.type === "gateway_end") && frame.id === request.id);
      if (found === undefined) {
        throw new Error("no answer yet");
      }
      return found;
    },
    { timeout: 5000 },
  );
  if (settled.type === "gateway_error") {
    return { error: settled };
  }
  const head = await runtime.next("gateway_head");
  const end = await runtime.next("gateway_end");
  const parts = runtime.data.filter((each) => each.kind === DATA_GATEWAY && each.number === request.id).map((each) => each.payload);
  return { head, text: new TextDecoder().decode(concat(parts)), end };
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const MESSAGES = { messages: [{ role: "user", content: "hi" }] };

/** A routine due this minute, by the clock's UTC minute of the day, and the occurrence it names now. */
function dueRoutine(person: HomePerson): { readonly routine: ReturnType<HomePerson["routineIntent"]>; readonly due: number } {
  const due = Math.floor(Date.now() / MINUTE) * MINUTE;
  const schedule: TapeMap = { tz: "UTC", at: [Math.floor((due % DAY) / MINUTE)] };
  return { routine: person.routineIntent({ schedule, scopes: ["conversation"] }, { nbf: due - 2 * DAY }), due };
}

/** A home receipt for `routine`'s occurrence `due`, signed by `by`'s background key (crypto objects rule 280). */
function receipt(
  person: HomePerson,
  routine: Uint8Array,
  due: number,
  options: { readonly by?: DevDevice; readonly at?: number; readonly seq?: number; readonly aud?: Uint8Array } = {},
): string {
  const intent = person.crypto.decodeObject("intent", routine);
  const activation = person.crypto.decodeObject("activation-key", person.runtime.keyObject);
  if (!intent.ok || !activation.ok) {
    throw new Error("not decodable");
  }
  const seq = options.seq ?? 1;
  const members: TapeMap = {
    account: person.account,
    bundle: person.chain.last().head,
    seq,
    ...(seq === 1 ? {} : { prev: new Uint8Array(32).fill(seq - 1) }),
    intent: intent.id,
    aud: options.aud ?? activation.id,
    // The epochs the routine's intent names, as the keeper releases them.
    scopes: intent.object.scopes as TapeMap[],
    due,
    at: options.at ?? Date.now(),
  };
  const signed = (options.by ?? person.device).sign("home-receipt", members, "background");
  if (!signed.ok) {
    throw new Error(signed.code);
  }
  return encodeBase64url(signed.signed);
}

describe("what the home may name", { timeout: 30_000 }, () => {
  it("is what it wants and never a model, an address or a privacy field: each is refused by name, and nothing reaches the model", async () => {
    const { person, model } = await world();
    const runtime = await tunnel(person);
    const open = await channel(person, runtime);
    const tries: readonly { readonly body?: unknown; readonly params?: Record<string, unknown> }[] = [
      { body: { ...MESSAGES, model: "someone/else" } },
      { body: { ...MESSAGES, provider: { zdr: false } } },
      { body: { ...MESSAGES, zdr: false } },
      { body: { ...MESSAGES, data_collection: "allow" } },
      { body: MESSAGES, params: { url: "https://example.com/v1" } },
    ];
    for (const [index, each] of tries.entries()) {
      const answer = await ask(runtime, { id: index + 1, role: "turn", authority: { channel: open }, ...each });
      expect(answer).toMatchObject({ error: { code: "gateway_field" } });
    }
    const composio = await ask(runtime, {
      id: 9,
      role: "composio",
      authority: { channel: open },
      body: { tool: "EXAMPLE_TOOL", account: "ca_1", arguments: {}, user_id: "someone-else" },
    });
    expect(composio).toMatchObject({ error: { code: "gateway_field" } });
    const secret = await ask(runtime, {
      id: 10,
      role: "oauth_token",
      authority: { channel: open },
      params: { provider: "example-mail" },
      body: { grant: "refresh_token", refresh_token: "r", client_secret: "mine" },
    });
    expect(secret).toMatchObject({ error: { code: "gateway_field" } });
    expect(model).toEqual([]);
  });

  it("gets the model, the routing and the privacy fields the deployment chooses, and the call is booked as a cloud Sylo's", async () => {
    const { person, model } = await world();
    const runtime = await tunnel(person);
    const open = await channel(person, runtime);
    const answer = await ask(runtime, { id: 1, role: "turn", authority: { channel: open }, body: MESSAGES });
    if (!("head" in answer)) {
      throw new Error(`refused: ${answer.error.code}`);
    }
    expect(answer.head.status).toBe(200);
    expect(answer.text).toContain('"content":"Hi"');
    expect(answer.end).toEqual({ type: "gateway_end", id: 1, sparks: sparksOf(COST_USD), ok: true });
    expect(model).toHaveLength(1);
    expect(model[0]).toMatchObject({
      model: Reflect.get(env, "MODEL_ID"),
      stream: true,
      provider: { zdr: true, data_collection: "deny" },
      messages: MESSAGES.messages,
    });
    expect(model[0]).not.toHaveProperty("user");
    // The same ledger as a cloud Sylo's: the day's dollars and calls, and the week's Sparks under the category the runtime named.
    const booked = await runInDurableObject(syloStub(env, person.name), async (_instance, state) => ({
      day: state.storage.kv.get<{ usd: number; calls: number }>("account.day"),
      week: state.storage.kv.get<{ usd: number; by?: Record<string, number> }>("sparks.week"),
    }));
    expect(booked.day).toMatchObject({ usd: COST_USD, calls: 1 });
    expect(booked.week?.by?.chat).toBeCloseTo(COST_USD, 9);
  });
});

describe("the plan a relay's gateway goes by", { timeout: 30_000 }, () => {
  it.each([
    ["max", true],
    ["free", false],
  ] as const)("is the backend's, read once the tunnel talks: past Free's week a person on %s is served: %s", async (plan, served) => {
    const { person, backend, model } = await world();
    backend.plan = plan;
    const runtime = await tunnel(person);
    const open = await channel(person, runtime);
    await vi.waitFor(() => expect(backend.planAnswered.at(-1)).toMatchObject({ target: "/v1/plan", status: 200 }));
    await runInDurableObject(syloStub(env, person.name), async (_instance, state) => {
      state.storage.kv.put("sparks.week", { start: Date.now(), usd: 2 });
    });
    const answer = await ask(runtime, { id: 1, role: "turn", authority: { channel: open }, body: MESSAGES });
    if (served) {
      expect(answer).toHaveProperty("head");
      expect(model).toHaveLength(1);
    } else {
      expect(answer).toMatchObject({ error: { code: "no_sparks" } });
      expect(model).toEqual([]);
    }
  });
});

describe("pictures asked for together", { timeout: 30_000 }, () => {
  it("are held against the Sparks left, so a burst on a nearly empty balance does not overshoot", async () => {
    const { person, model, holdModel } = await world();
    const runtime = await tunnel(person);
    const open = await channel(person, runtime);
    // Room for one picture and not for a second at its estimate: the week has used up almost all of its Sparks.
    await runInDurableObject(syloStub(env, person.name), async (_instance, state) => {
      state.storage.kv.put("sparks.week", { start: Date.now(), usd: 0.99 });
    });
    const release = holdModel();
    const body = new TextEncoder().encode(JSON.stringify({ prompt: "A red kite", shape: "square" }));
    for (const id of [1, 2, 3]) {
      runtime.send({
        type: "gateway_request",
        id,
        role: "picture",
        category: "images",
        feature: "test",
        authority: { channel: open },
        params: {},
        size: body.length,
      });
      runtime.sendBytes(dataMessage(DATA_GATEWAY, id, body));
    }
    // The first is on its way (held at the provider); the two behind it are refused before anything is sent.
    await vi.waitFor(() => expect(model).toHaveLength(1));
    const refused = await vi.waitFor(() => {
      const found = runtime.frames.filter((frame) => frame.type === "gateway_error" && [2, 3].includes(frame.id));
      if (found.length < 2) {
        throw new Error("not refused yet");
      }
      return found;
    });
    expect(refused.map((frame) => (frame.type === "gateway_error" ? frame.code : undefined))).toEqual(["no_sparks", "no_sparks"]);
    release();
    expect(model).toHaveLength(1);
  });
});

describe("a call's authority", { timeout: 30_000 }, () => {
  it("for a person's call needs a channel open, or one the relay saw close less than five minutes ago by its own clock", async () => {
    let at = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => at);
    const { person, model } = await world();
    const runtime = await tunnel(person);
    expect(await ask(runtime, { id: 1, role: "turn", authority: { channel: 1 }, body: MESSAGES })).toMatchObject({
      error: { code: "authority_refused", detail: "no_channel" },
    });
    // A person connected pays for background work as for their turn, on the background model, as in the cloud.
    const { number, phone } = await openChannel(person, runtime);
    expect(await ask(runtime, { id: 2, role: "background", authority: { channel: number }, body: MESSAGES })).toMatchObject({ end: { ok: true } });
    phone.send({ type: "channel_close" });
    expect(await runtime.next("channel_close")).toMatchObject({ channel: number, reason: "client_gone" });
    // Inside the tail a turn they started goes on.
    at += CHANNEL_TAIL_MS - MINUTE;
    expect(await ask(runtime, { id: 3, role: "turn", authority: { channel: number }, body: MESSAGES })).toMatchObject({ end: { ok: true } });
    // The runtime saying the channel closed later moves nothing: the relay's own time of the close stands.
    runtime.send({ type: "channel_close", channel: number, reason: "ended" });
    at += 2 * MINUTE;
    expect(await ask(runtime, { id: 4, role: "turn", authority: { channel: number }, body: MESSAGES })).toMatchObject({
      error: { code: "authority_refused", detail: "no_channel" },
    });
    expect(model).toHaveLength(2);
  });

  it("closes the tail with the tunnel: a channel of a tunnel that ended pays for nothing on the next", async () => {
    const { person, model } = await world();
    const first = await tunnel(person);
    const { number, phone } = await openChannel(person, first);
    phone.send({ type: "channel_close" });
    await first.next("channel_close");
    first.close();
    const second = await tunnel(person);
    expect(await ask(second, { id: 1, role: "turn", authority: { channel: number }, body: MESSAGES })).toMatchObject({
      error: { code: "authority_refused", detail: "no_channel" },
    });
    expect(model).toEqual([]);
  });

  it("for a routine needs a valid receipt with its intent: none, another device's, an expired one and an older one are refused", async () => {
    const { person, model } = await world();
    const runtime = await tunnel(person);
    const { routine, due } = dueRoutine(person);
    const routineText = encodeBase64url(routine.bytes);
    const background = (id: number, authority: Authority) => ask(runtime, { id, role: "background", authority, body: MESSAGES }, "tasks");

    // A receipt that isn't one, and a receipt sent without the routine it releases under.
    expect(await background(1, { receipt: encodeBase64url(new Uint8Array(40).fill(7)), routine: routineText })).toMatchObject({
      error: { code: "authority_refused" },
    });
    expect(await background(2, { receipt: receipt(person, routine.bytes, due) })).toMatchObject({
      error: { code: "authority_refused", detail: "invalid_object" },
    });
    // Signed by a device of the account that isn't the home.
    expect(await background(3, { receipt: receipt(person, routine.bytes, due, { by: person.other }), routine: routineText })).toMatchObject({
      error: { code: "authority_refused", detail: "wrong_device" },
    });
    // Yesterday's occurrence: its window ended when today's began.
    expect(await background(4, { receipt: receipt(person, routine.bytes, due - DAY), routine: routineText })).toMatchObject({
      error: { code: "authority_refused", detail: "too_late" },
    });
    // A receipt the gateway took pays for every call of its run; an older one for the same occurrence is refused once a newer was taken.
    const newer = receipt(person, routine.bytes, due, { at: Date.now(), seq: 2 });
    const older = receipt(person, routine.bytes, due, { at: Date.now() - MINUTE });
    expect(await background(5, { receipt: newer, routine: routineText })).toMatchObject({ end: { ok: true } });
    expect(await background(6, { receipt: newer, routine: routineText })).toMatchObject({ end: { ok: true } });
    expect(await background(7, { receipt: older, routine: routineText })).toMatchObject({
      error: { code: "authority_refused", detail: "old_receipt" },
    });
    expect(model).toHaveLength(2);
    // The run's own turn is paid for under its receipt, on the turn's model, as a routine's run in the cloud is.
    expect(await ask(runtime, { id: 9, role: "turn", authority: { receipt: newer, routine: routineText }, body: MESSAGES }, "tasks")).toMatchObject({
      end: { ok: true },
    });
    expect(model).toHaveLength(3);
    // A cancelled routine pays for nothing more, whatever receipt comes with it.
    await syloStub(env, person.name).edgeCancel({ cancel: person.cancel({ routine: routine.routine }) });
    expect(await background(8, { receipt: newer, routine: routineText })).toMatchObject({ error: { code: "authority_refused", detail: "cancelled" } });
  });

  it("refuses a background call with nothing to pay for it, or with a receipt the keeper made for another start of the runtime", async () => {
    // A runtime on its own, with no channel open, no tail and no one-turn intent, gets no paid call for background work; a receipt sealed to an activation
    // that isn't the binding's (an earlier start, or one the runtime made up) pays for nothing either. The model is never reached.
    const { person, model } = await world();
    const runtime = await tunnel(person);
    const { routine, due } = dueRoutine(person);
    const routineText = encodeBase64url(routine.bytes);
    const background = (id: number, authority: Authority) => ask(runtime, { id, role: "background", authority, body: MESSAGES }, "tasks");
    expect(await background(1, { channel: 1 })).toMatchObject({ error: { code: "authority_refused", detail: "no_channel" } });
    const elsewhere = person.crypto.decodeObject("activation-key", person.crypto.createActivation().keyObject);
    if (!elsewhere.ok) {
      throw new Error(elsewhere.code);
    }
    expect(await background(2, { receipt: receipt(person, routine.bytes, due, { aud: elsewhere.id }), routine: routineText })).toMatchObject({
      error: { code: "authority_refused", detail: "wrong_audience" },
    });
    expect(model).toEqual([]);
  });
});

/** A one-turn intent for `activation` (crypto objects rule 277), as a device signs one beside a message the computer couldn't take. */
function oneTurn(person: HomePerson, activation: Uint8Array): string {
  const now = Date.now();
  const members: TapeMap = {
    kind: "session",
    account: person.account,
    bundle: person.chain.last().head,
    scopes: [{ scope: "conversation", epoch: 1 }],
    nbf: now - 1000,
    exp: now + 6 * 60 * MINUTE,
    reads: 100,
    aud: activation,
    ext: { "!one-turn": true },
  };
  const signed = person.device.sign("intent", members, "background");
  if (!signed.ok) {
    throw new Error(signed.code);
  }
  return encodeBase64url(signed.signed);
}

describe("a one-turn intent", { timeout: 30_000 }, () => {
  it("pays for its turn for 15 minutes from its first call, and only for the binding's activation", async () => {
    // The relay reads the clock it started with, so the clock is held before the object starts and moved by the test.
    let at = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => at);
    const { person, model } = await world();
    const runtime = await tunnel(person);
    const decoded = person.crypto.decodeObject("activation-key", person.runtime.keyObject);
    if (!decoded.ok) {
      throw new Error(decoded.code);
    }
    const intent = oneTurn(person, decoded.id);
    expect(await ask(runtime, { id: 1, role: "turn", authority: { intent }, body: MESSAGES })).toMatchObject({ end: { ok: true } });
    expect(await ask(runtime, { id: 2, role: "turn", authority: { intent }, body: MESSAGES })).toMatchObject({ end: { ok: true } });
    expect(await ask(runtime, { id: 3, role: "turn", authority: { intent: oneTurn(person, new Uint8Array(32).fill(9)) }, body: MESSAGES })).toMatchObject({
      error: { code: "authority_refused", detail: "wrong_audience" },
    });
    // Never a code's exchange, which waits for a person connected; a renewal of a token the turn needs goes to the provider.
    const token = (id: number, body: Record<string, unknown>) =>
      ask(runtime, { id, role: "oauth_token", authority: { intent }, params: { provider: "example-mail" }, body });
    expect(await token(4, { grant: "authorization_code", code: "c", code_verifier: "v".repeat(43) })).toMatchObject({
      error: { code: "authority_refused", detail: "wrong_role" },
    });
    expect(await token(6, { grant: "refresh_token", refresh_token: await issuedInCloud(person) })).toMatchObject({ head: { status: 400 }, end: { ok: true } });
    at += 16 * MINUTE;
    expect(await ask(runtime, { id: 5, role: "turn", authority: { intent }, body: MESSAGES })).toMatchObject({
      error: { code: "authority_refused", detail: "spent" },
    });
    expect(model).toHaveLength(2);
  });
});

describe("Composio through the gateway", { timeout: 30_000 }, () => {
  it("goes under the relay's own user: an account that user holds is called, another person's is account_not_yours", async () => {
    const { person, composio } = await world();
    const mine = composio.connect({ user: RELAY_USER, authConfig: "ac_example_read", subject: "me", scopes: ["openid", "mail.read"] });
    const theirs = composio.connect({ user: "someone-else", authConfig: "ac_example_read", subject: "them", scopes: ["openid", "mail.read"] });
    composio.tool("EXAMPLE_LIST", { toolkit: TOOLKIT, version: "20261001_00", run: () => ({ data: { listed: 1 } }) });
    const runtime = await tunnel(person);
    const open = await channel(person, runtime);
    const ran = await ask(
      runtime,
      { id: 1, role: "composio", authority: { channel: open }, body: { tool: "EXAMPLE_LIST", account: mine, arguments: {} } },
      "connectors",
    );
    if (!("head" in ran)) {
      throw new Error(`refused: ${ran.error.code}`);
    }
    expect(JSON.parse(ran.text)).toEqual({ successful: true, data: { listed: 1 } });
    const executed = composio.requests.filter((request) => request.op === "execute");
    expect(executed).toHaveLength(1);
    expect(executed[0]?.body).toMatchObject({ user_id: RELAY_USER, connected_account_id: mine, version: "20261001_00" });
    // Our key went with every request, and only to Composio.
    expect(composio.requests.every((request) => request.key)).toBe(true);
    const refused = await ask(
      runtime,
      { id: 2, role: "composio", authority: { channel: open }, body: { tool: "EXAMPLE_LIST", account: theirs, arguments: {} } },
      "connectors",
    );
    expect(refused).toMatchObject({ error: { code: "account_not_yours" } });
    expect(composio.requests.filter((request) => request.op === "execute")).toHaveLength(1);
  });

  it("holds a Read account of a connector whose token can be wider than its level to Sylo's own reads, and lets an act account run any tool", async () => {
    const { person, composio } = await world();
    const wide = ["channels:history", "chat:write", "search:read"];
    const reading = composio.connect({ user: RELAY_USER, authConfig: "ac_slack_read", subject: "T1:U1", scopes: wide });
    const acting = composio.connect({ user: RELAY_USER, authConfig: "ac_slack_act", subject: "T1:U1", scopes: wide });
    for (const slug of ["SLACK_FETCH_CONVERSATION_HISTORY", "SLACK_SEND_MESSAGE"]) {
      composio.tool(slug, { toolkit: "slack", version: "20261101_00", run: () => ({ data: { slug } }) });
    }
    const runtime = await tunnel(person);
    const open = await channel(person, runtime);
    const run = (id: number, account: string, tool: string) =>
      ask(runtime, { id, role: "composio", authority: { channel: open }, body: { tool, account, arguments: {} } }, "connectors");
    // an owned read runs; a write, whatever the token holds or the provider tags it, does not leave the edge
    expect(await run(1, reading, "SLACK_FETCH_CONVERSATION_HISTORY")).toMatchObject({ head: expect.anything() });
    expect(await run(2, reading, "SLACK_SEND_MESSAGE")).toMatchObject({ error: { code: "invalid_body" } });
    expect(composio.requests.filter((request) => request.op === "execute")).toHaveLength(1);
    // the raw request is the grant probe's own GET alone
    const proxy = (id: number, account: string, method: string, url: string) =>
      ask(runtime, { id, role: "composio_proxy", authority: { channel: open }, body: { account, method, url, headers: {} } }, "connectors");
    expect(await proxy(3, reading, "POST", "https://slack.com/api/chat.postMessage")).toMatchObject({ error: { code: "invalid_body" } });
    expect(await proxy(4, reading, "GET", "https://slack.com/api/conversations.list")).toMatchObject({ error: { code: "invalid_body" } });
    expect(composio.requests.filter((request) => request.op === "proxy")).toHaveLength(0);
    // an account at the act level is the connection's own to hold to its level: the edge adds no bound of its own
    expect(await run(5, acting, "SLACK_SEND_MESSAGE")).toMatchObject({ head: expect.anything() });
    expect(composio.requests.filter((request) => request.op === "execute")).toHaveLength(2);
  });

  it("holds an account on an auth config this edge does not offer to the owned reads: an unknown level is never trusted with more", async () => {
    const { person, composio } = await world();
    composio.authConfig("slack", { id: "ac_slack_retired" });
    const retired = composio.connect({ user: RELAY_USER, authConfig: "ac_slack_retired", subject: "T1:U1", scopes: ["channels:history", "chat:write"] });
    for (const slug of ["SLACK_FETCH_CONVERSATION_HISTORY", "SLACK_SEND_MESSAGE"]) {
      composio.tool(slug, { toolkit: "slack", version: "20261101_00", run: () => ({ data: { slug } }) });
    }
    const runtime = await tunnel(person);
    const open = await channel(person, runtime);
    const run = (id: number, tool: string) =>
      ask(runtime, { id, role: "composio", authority: { channel: open }, body: { tool, account: retired, arguments: {} } }, "connectors");
    expect(await run(1, "SLACK_SEND_MESSAGE")).toMatchObject({ error: { code: "invalid_body" } });
    expect(composio.requests.filter((request) => request.op === "execute")).toHaveLength(0);
    expect(await run(2, "SLACK_FETCH_CONVERSATION_HISTORY")).toMatchObject({ head: expect.anything() });
  });

  it("makes a Connect Link for a registered nonce alone, with the relay's user and the edge's callback", async () => {
    const { person, composio } = await world();
    const runtime = await tunnel(person);
    const open = await channel(person, runtime);
    const nonce = encodeBase64url(crypto.getRandomValues(new Uint8Array(32)));
    const link = (id: number) =>
      ask(runtime, { id, role: "composio_link", authority: { channel: open }, body: { connector: "example-composio", level: "read", nonce } }, "connectors");
    expect(await link(1)).toMatchObject({ error: { code: "unknown_state" } });
    runtime.send({ type: "connect_register", nonce, lapses: Date.now() + 5 * MINUTE, kind: "web", connect: "c1" });
    const made = await link(2);
    if (!("head" in made)) {
      throw new Error(`refused: ${made.error.code}`);
    }
    expect(JSON.parse(made.text)).toMatchObject({ user: RELAY_USER, auth: "ac_example_read" });
    const asked = composio.requests.find((request) => request.op === "link");
    const route = await runInDurableObject(syloStub(env, person.name), async (_instance, state) => state.id.toString());
    expect(asked?.body).toMatchObject({
      user_id: RELAY_USER,
      auth_config_id: "ac_example_read",
      callback_url: `${Reflect.get(env, "CONNECT_CALLBACK_URL")}?state=${route}.${nonce}`,
    });
  });
});

describe("OAuth for a home", { timeout: 30_000 }, () => {
  it("renews for a confidential client a refresh token our client issued this account alone, adding the secret, the answer as it came", async () => {
    const { person, others, provider } = await world(1);
    const runtime = await tunnel(person);
    const open = await channel(person, runtime);
    const renew = (id: number, token: string) =>
      ask(runtime, {
        id,
        role: "oauth_token",
        authority: { channel: open },
        params: { provider: "example-mail" },
        body: { grant: "refresh_token", refresh_token: token },
      });
    // Never issued, or issued to someone else: refused before anything reaches the provider, as the token isn't this account's.
    expect(await renew(1, madeSecret())).toMatchObject({ error: { code: "account_not_yours" } });
    expect(await renew(2, await issuedInCloud(others[0] as HomePerson))).toMatchObject({ error: { code: "account_not_yours" } });
    expect(await renew(3, await issuedInCloud(person, "gmail"))).toMatchObject({ error: { code: "account_not_yours" } });
    expect(provider.requests).toEqual([]);
    const answer = await renew(4, await issuedInCloud(person));
    if (!("head" in answer)) {
      throw new Error(`refused: ${answer.error.code}`);
    }
    // The fake provider refuses a refresh token it never issued, and only after the client proved itself with the secret the edge holds.
    expect(answer.head.status).toBe(400);
    expect(JSON.parse(answer.text)).toMatchObject({ error: "invalid_grant" });
    expect(provider.authentications.length).toBeGreaterThan(0);
    expect(answer.end).toMatchObject({ sparks: 0, ok: true });
  });

  it("exchanges only a code the callback brought this relay for a flow of its own, once and within ten minutes", async () => {
    let at = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => at);
    const { person, others, provider } = await world(1);
    const other = others[0] as HomePerson;
    const runtime = await tunnel(person);
    const open = await channel(person, runtime);
    const theirs = await tunnel(other);
    const theirOpen = await channel(other, theirs);
    const exchange = (on: Runtime, id: number, channelNumber: number, code: string) =>
      ask(on, {
        id,
        role: "oauth_token",
        authority: { channel: channelNumber },
        params: { provider: "example-mail" },
        body: { grant: "authorization_code", code, code_verifier: "v".repeat(43) },
      });
    /** A flow `on` registers, and the code the callback brings it for that flow, as the provider's redirect would. */
    const flowWithCode = async (on: Runtime, whose: HomePerson): Promise<{ readonly nonce: string; readonly code: string }> => {
      const nonce = encodeBase64url(crypto.getRandomValues(new Uint8Array(32)));
      const code = madeSecret();
      on.send({ type: "connect_register", nonce, lapses: at + 5 * MINUTE, kind: "web", connect: "flow" });
      await vi.waitFor(async () => expect(await relayStorageText(whose)).toContain(nonce));
      const route = await runInDurableObject(syloStub(env, whose.name), async (_instance, state) => state.id.toString());
      const answered = await worker.fetch(
        new Request(`https://edge.example.com/oauth/callback?state=${route}.${nonce}&code=${code}`),
        env as unknown as EdgeEnv,
      );
      expect(answered.status).toBe(303);
      await vi.waitFor(() => expect(on.frames).toContainEqual({ type: "connect_code", nonce, code }));
      return { nonce, code };
    };
    // A code no flow brought, and one the callback brought another account's relay: neither reaches the provider.
    expect(await exchange(runtime, 1, open, madeSecret())).toMatchObject({ error: { code: "unknown_state" } });
    const theirFlow = await flowWithCode(theirs, other);
    expect(await exchange(runtime, 2, open, theirFlow.code)).toMatchObject({ error: { code: "unknown_state" } });
    expect(provider.requests).toEqual([]);
    // That account's own exchange goes, before its runtime acknowledged the code, and once only.
    expect(await exchange(theirs, 1, theirOpen, theirFlow.code)).toMatchObject({ head: { status: 400 } });
    theirs.send({ type: "connect_ack", nonce: theirFlow.nonce });
    expect(await exchange(theirs, 2, theirOpen, theirFlow.code)).toMatchObject({ error: { code: "unknown_state" } });
    expect(provider.requests.map((request) => request.grant)).toEqual(["authorization_code"]);
    // A code the runtime acknowledged first is held by its HMAC for its exchange, once.
    const mine = await flowWithCode(runtime, person);
    runtime.send({ type: "connect_ack", nonce: mine.nonce });
    await vi.waitFor(async () => expect(await relayStorageText(person)).not.toContain(mine.nonce));
    expect(await relayStorageText(person)).not.toContain(mine.code);
    expect(await exchange(runtime, 3, open, mine.code)).toMatchObject({ head: { status: 400 } });
    expect(await exchange(runtime, 4, open, mine.code)).toMatchObject({ error: { code: "unknown_state" } });
    // And for ten minutes: a provider's code lives no longer.
    const late = await flowWithCode(runtime, person);
    runtime.send({ type: "connect_ack", nonce: late.nonce });
    await vi.waitFor(async () => expect(await relayStorageText(person)).not.toContain(late.nonce));
    at += 11 * MINUTE;
    expect(await exchange(runtime, 5, open, late.code)).toMatchObject({ error: { code: "unknown_state" } });
    expect(provider.requests.map((request) => request.grant)).toEqual(["authorization_code", "authorization_code"]);
  });

  it("holds a home's token calls to the hour's count, refused ones counted, and takes them again the next hour", async () => {
    let at = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => at);
    const { person, provider } = await world();
    const runtime = await tunnel(person);
    const open = await channel(person, runtime);
    const issued = await issuedInCloud(person);
    const renew = (id: number, token: string) =>
      ask(runtime, {
        id,
        role: "oauth_token",
        authority: { channel: open },
        params: { provider: "example-mail" },
        body: { grant: "refresh_token", refresh_token: token },
      });
    for (let id = 1; id <= 7; id += 1) {
      expect(await renew(id, madeSecret())).toMatchObject({ error: { code: "account_not_yours" } });
    }
    expect(await renew(8, issued)).toMatchObject({ head: { status: 400 } });
    expect(await renew(9, issued)).toMatchObject({ error: { code: "limit_reached" } });
    expect(
      await ask(runtime, { id: 10, role: "oauth_revoke", authority: { channel: open }, params: { provider: "example-mail" }, body: { token: issued } }),
    ).toMatchObject({ error: { code: "limit_reached" } });
    expect(provider.requests).toHaveLength(1);
    at += 60 * MINUTE;
    expect(await renew(11, issued)).toMatchObject({ head: { status: 400 } });
  });

  it("forwards a callback only for a state the computer registered, to the return address it registered; any other is refused", async () => {
    const { person } = await world();
    const runtime = await tunnel(person);
    const route = await runInDurableObject(syloStub(env, person.name), async (_instance, state) => state.id.toString());
    const callback = (flow: string, query: string) =>
      worker.fetch(new Request(`https://edge.example.com/oauth/callback?state=${route}.${flow}&${query}`), env as unknown as EdgeEnv);
    const unregistered = encodeBase64url(crypto.getRandomValues(new Uint8Array(32)));
    expect((await callback(unregistered, "code=abc")).status).toBe(400);
    const nonce = encodeBase64url(crypto.getRandomValues(new Uint8Array(32)));
    runtime.send({ type: "connect_register", nonce, lapses: Date.now() + 5 * MINUTE, kind: "web", connect: "flow-1" });
    await vi.waitFor(async () => {
      const kept = await runInDurableObject(syloStub(env, person.name), async (_instance, state) =>
        state.storage.kv.get<Record<string, unknown>>("relay.connect"),
      );
      expect(kept).toHaveProperty(nonce);
    });
    const taken = await callback(nonce, "code=the-code");
    expect(taken.status).toBe(303);
    expect(taken.headers.get("location")).toBe(`${Reflect.get(env, "CONNECT_RETURN_WEB")}?connect=flow-1`);
    expect(await runtime.next("connect_code")).toEqual({ type: "connect_code", nonce, code: "the-code" });
    // A nonce is taken once.
    expect((await callback(nonce, "code=again")).status).toBe(400);
  });
});

describe("the shared news pool, read through the gateway", { timeout: 30_000 }, () => {
  it("answers with what the pool holds, tells the pool only a time and a number, and books nothing", async () => {
    pool.reads = [];
    pool.count = 37;
    pool.stories = [{ cluster: "1", title: "A story", url: "https://example.com/a" }];
    const { person, model } = await world();
    const runtime = await tunnelAt(person, HOME_SPEC_MINOR);
    const open = await channel(person, runtime);
    const counted = await ask(runtime, { id: 1, role: "news_pool", authority: { channel: open }, body: { op: "count", since: 1000 } }, "feed");
    expect(counted).toMatchObject({ head: { status: 200 }, end: { ok: true, sparks: 0 } });
    expect(JSON.parse((counted as { text: string }).text)).toEqual({ count: 37 });
    const read = await ask(runtime, { id: 2, role: "news_pool", authority: { channel: open }, body: { op: "candidates", since: 2000, limit: 180 } }, "feed");
    expect(read).toMatchObject({ head: { status: 200 }, end: { ok: true, sparks: 0 } });
    expect(JSON.parse((read as { text: string }).text)).toEqual({ candidates: pool.stories });
    // The pool is asked for its one number whatever the home names, and the home's number only cuts what comes back.
    expect(pool.reads).toEqual([[1000], [2000, 200]]);
    expect(model).toEqual([]);
  });

  it("cuts the stories to the number the home named, and asks the pool for the same number whatever it names", async () => {
    pool.reads = [];
    pool.stories = [{ cluster: "1" }, { cluster: "2" }, { cluster: "3" }];
    const { person } = await world();
    const runtime = await tunnelAt(person, HOME_SPEC_MINOR);
    const open = await channel(person, runtime);
    const few = await ask(runtime, { id: 1, role: "news_pool", authority: { channel: open }, body: { op: "candidates", since: 5, limit: 2 } }, "feed");
    expect(JSON.parse((few as { text: string }).text)).toEqual({ candidates: [{ cluster: "1" }, { cluster: "2" }] });
    await ask(runtime, { id: 2, role: "news_pool", authority: { channel: open }, body: { op: "candidates", since: 5, limit: 77 } }, "feed");
    expect(pool.reads).toEqual([
      [5, 200],
      [5, 200],
    ]);
    pool.stories = [];
  });

  it("serves a routine's Feed run at home: the role is one a receipt and a one-turn intent pay for", () => {
    expect(RECEIPT_ROLES).toContain("news_pool");
    expect(INTENT_ROLES).toContain("news_pool");
  });

  it("keeps its reads of the day in the relay's storage, so an object that restarted holds the home to the same day", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { person } = await world();
    const runtime = await tunnelAt(person, HOME_SPEC_MINOR);
    const open = await channel(person, runtime);
    // The day's reads already used (the cap is lowered to three): this instance never saw them, the storage did.
    await runInDurableObject(syloStub(env, person.name), async (_instance, state) => {
      state.storage.kv.put("home.day.pool", { day: new Date().toISOString().slice(0, 10), used: 3 });
    });
    expect(await ask(runtime, { id: 1, role: "news_pool", authority: { channel: open }, body: { op: "count", since: 0 } }, "feed")).toMatchObject({
      error: { code: "limit_reached" },
    });
  });

  it("refuses anything of the person, a tunnel from before the role, and no authority", async () => {
    pool.reads = [];
    const { person } = await world();
    const runtime = await tunnelAt(person, HOME_SPEC_MINOR);
    const open = await channel(person, runtime);
    expect(
      await ask(runtime, { id: 1, role: "news_pool", authority: { channel: open }, body: { op: "count", since: 0, topics: ["sailing"] } }, "feed"),
    ).toMatchObject({
      error: { code: "gateway_field" },
    });
    expect(await ask(runtime, { id: 2, role: "news_pool", authority: { channel: open + 1000 }, body: { op: "count", since: 0 } }, "feed")).toMatchObject({
      error: { code: "authority_refused" },
    });
    const older = await tunnelAt(person, 12);
    const olderChannel = await channel(person, older);
    expect(await ask(older, { id: 3, role: "news_pool", authority: { channel: olderChannel }, body: { op: "count", since: 0 } }, "feed")).toMatchObject({
      error: { code: "unknown_role" },
    });
    expect(pool.reads).toEqual([]);
  });

  it("holds a home to its reads of the day, as the pool serves everyone", async () => {
    const { person } = await world();
    const runtime = await tunnelAt(person, HOME_SPEC_MINOR);
    const open = await channel(person, runtime);
    for (const id of [1, 2, 3]) {
      expect(await ask(runtime, { id, role: "news_pool", authority: { channel: open }, body: { op: "count", since: 0 } }, "feed")).toMatchObject({
        end: { ok: true },
      });
    }
    expect(await ask(runtime, { id: 4, role: "news_pool", authority: { channel: open }, body: { op: "count", since: 0 } }, "feed")).toMatchObject({
      error: { code: "limit_reached" },
    });
  });
});

describe("an answer on its way to the computer", { timeout: 30_000 }, () => {
  it("ends ok false once a part of it was dropped at the tunnel's limits, so the computer never takes what came as the whole", async () => {
    // One read of the clock for the whole test: the day seeded below is the day the relay keeps, whenever the test runs.
    vi.useFakeTimers({ toFake: ["Date"] });
    const { person, model } = await world();
    // The day's bytes all but used: the request's body still fits, the answer's first part doesn't (rule 33).
    await runInDurableObject(syloStub(env, person.name), async (_instance, state) => {
      state.storage.kv.put("relay.day", { day: new Date().toISOString().slice(0, 10), bytes: DAY_BYTES - 200 });
    });
    const logged = vi.spyOn(console, "log");
    const runtime = await tunnel(person);
    const open = await channel(person, runtime);
    const answer = await ask(runtime, { id: 1, role: "turn", authority: { channel: open }, body: MESSAGES });
    expect(model).toHaveLength(1);
    expect(answer).toMatchObject({ head: { status: 200 }, text: "", end: { ok: false } });
    const lines = logged.mock.calls.map((call) => call.map(String).join(" ")).join("\n");
    expect(lines).toContain("over_limit");
  });

  it("gathers a fast stream, so an answer of any speed comes whole and well under the tunnel's limit", async () => {
    holdClock();
    const { person, answerModel } = await world();
    const runtime = await tunnel(person);
    const open = await channel(person, runtime);
    const { answer: stream, text } = fastStream(1000);
    answerModel(stream);
    const answer = await ask(runtime, { id: 1, role: "turn", authority: { channel: open }, body: MESSAGES });
    expect(answer).toMatchObject({ head: { status: 200 }, end: { ok: true } });
    expect(answer).toHaveProperty("text", text);
    expect(runtime.data.filter((each) => each.kind === DATA_GATEWAY && each.number === 1).length).toBeLessThan(MESSAGES_A_SECOND / 10);
    expect(runtime.frames.filter((frame) => frame.type === "relay_error")).toEqual([]);
  });

  it("stays under the tunnel's limit with every request in flight streaming at once", () => {
    expect((GATEWAY_IN_FLIGHT * 1000) / GATHER_MS).toBeLessThan(MESSAGES_A_SECOND);
  });

  it("holds a part while the second's messages are spent and sends it in the next, losing nothing", async () => {
    const clock = holdClock();
    const { person, answerModel } = await world();
    const runtime = await tunnel(person);
    const { number: open, phone } = await openChannel(person, runtime);
    await spendTheSecond(phone, runtime, open);
    const { answer: stream, text } = fastStream(5);
    answerModel(stream);
    const asked = ask(runtime, { id: 1, role: "turn", authority: { channel: open }, body: MESSAGES });
    await vi.waitFor(() => expect(runtime.frames.some((frame) => frame.type === "gateway_head" && frame.id === 1)).toBe(true), { timeout: 20_000 });
    // Longer than the gather, the second still spent: nothing of the answer has gone, and it isn't over.
    await new Promise((resolve) => setTimeout(resolve, GATHER_MS * 3));
    expect(runtime.data.some((each) => each.kind === DATA_GATEWAY && each.number === 1)).toBe(false);
    expect(runtime.frames.some((frame) => frame.type === "gateway_end" && frame.id === 1)).toBe(false);
    clock.advance(1000);
    const answer = await asked;
    expect(answer).toMatchObject({ head: { status: 200 }, end: { ok: true } });
    expect(answer).toHaveProperty("text", text);
    expect(runtime.frames.filter((frame) => frame.type === "relay_error")).toEqual([]);
  });

  it("ends ok false when a call is cancelled while its part waits for the next second", async () => {
    holdClock();
    const { person, answerModel } = await world();
    const runtime = await tunnel(person);
    const { number: open, phone } = await openChannel(person, runtime);
    await spendTheSecond(phone, runtime, open);
    answerModel(fastStream(5).answer);
    const asked = ask(runtime, { id: 1, role: "turn", authority: { channel: open }, body: MESSAGES });
    await vi.waitFor(() => expect(runtime.frames.some((frame) => frame.type === "gateway_head" && frame.id === 1)).toBe(true), { timeout: 20_000 });
    runtime.send({ type: "gateway_cancel", id: 1 });
    expect(await asked).toMatchObject({ head: { status: 200 }, text: "", end: { ok: false } });
  });

  it("asks the authority again once the body is whole: a channel whose tail ended while its body waited pays for nothing", async () => {
    let at = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => at);
    const { person, model } = await world();
    const runtime = await tunnel(person);
    const { number, phone } = await openChannel(person, runtime);
    const bytes = new TextEncoder().encode(JSON.stringify(MESSAGES));
    runtime.send({
      type: "gateway_request",
      id: 1,
      role: "turn",
      category: "chat",
      feature: "test",
      authority: { channel: number },
      params: {},
      size: bytes.length,
    });
    phone.send({ type: "channel_close" });
    await runtime.next("channel_close");
    at += CHANNEL_TAIL_MS + MINUTE;
    runtime.sendBytes(dataMessage(DATA_GATEWAY, 1, bytes));
    const refused = await vi.waitFor(() => {
      const found = runtime.frames.find((frame) => frame.type === "gateway_error" && frame.id === 1);
      if (found === undefined) {
        throw new Error("no answer yet");
      }
      return found;
    });
    expect(refused).toMatchObject({ code: "authority_refused", detail: "no_channel" });
    expect(model).toHaveLength(0);
  });

  it("ends with its tunnel: a call of a tunnel another replaced tells the new one nothing, and leaves the new one's call of the same id alone", async () => {
    const { person, model, holdModel } = await world();
    const first = await tunnel(person);
    const open = await channel(person, first);
    const release = holdModel();
    const bytes = new TextEncoder().encode(JSON.stringify(MESSAGES));
    first.send({
      type: "gateway_request",
      id: 1,
      role: "turn",
      category: "chat",
      feature: "test",
      authority: { channel: open },
      params: {},
      size: bytes.length,
    });
    first.sendBytes(dataMessage(DATA_GATEWAY, 1, bytes));
    await vi.waitFor(() => expect(model).toHaveLength(1));
    const second = await openTunnel(person);
    await second.hello(person, { minor: 3, ticket: person.ticket({ at: Date.now() + 1000 }) });
    await second.next("relay_welcome");
    const reopened = await channel(person, second);
    expect(await ask(second, { id: 1, role: "turn", authority: { channel: reopened }, body: MESSAGES })).toMatchObject({ end: { ok: true } });
    release();
    await vi.waitFor(() => expect(model).toHaveLength(2));
    // A moment for the first call's end, which must go nowhere.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(second.frames.filter((frame) => frame.type.startsWith("gateway_") && "id" in frame && frame.id === 1)).toEqual([]);
  });
});

describe("cancel statements at home", { timeout: 30_000 }, () => {
  it("reach the runtime as they are recorded, and one recorded while the tunnel was down comes after the next hello", async () => {
    const { person } = await world();
    const first = await tunnel(person);
    const one = person.cancel({ routine: dueRoutine(person).routine.routine });
    await syloStub(env, person.name).edgeCancel({ cancel: one });
    expect(decodeBase64url((await first.next("cancel")).cancel)).toEqual(one);
    first.close();
    await first.closed;
    const two = person.cancel({ routine: dueRoutine(person).routine.routine });
    await syloStub(env, person.name).edgeCancel({ cancel: two });
    const again = await tunnel(person);
    const sent = [await again.next("cancel"), await again.next("cancel")].map((frame) => decodeBase64url(frame.cancel));
    expect(sent).toEqual([one, two]);
  });

  it("device_retire_reaches_home_catch_up: the statement that retired a web device comes after the next hello, in the order it was recorded", async () => {
    const { person } = await world();
    const one = person.cancel({ routine: dueRoutine(person).routine.routine });
    await syloStub(env, person.name).edgeCancel({ cancel: one });
    // A retire is kept in the same table with its statement's bytes (client protocol, rule 1077); the stand-in person cannot sign one, so it is seeded
    const retire = new Uint8Array(96).fill(7);
    await runInDurableObject(syloStub(env, person.name), async (_instance, state) => {
      state.storage.sql.exec(
        "INSERT INTO cancel_records (names, target, statement) VALUES ('device', ?, ?)",
        encodeBase64url(new Uint8Array(32).fill(5)),
        retire.slice().buffer,
      );
    });
    const two = person.cancel({ routine: dueRoutine(person).routine.routine });
    await syloStub(env, person.name).edgeCancel({ cancel: two });
    const runtime = await tunnel(person);
    const sent = [await runtime.next("cancel"), await runtime.next("cancel"), await runtime.next("cancel")].map((frame) => decodeBase64url(frame.cancel));
    expect(sent).toEqual([one, retire, two]);
  });

  it("go to no tunnel of a minor before 1.2", async () => {
    const { person } = await world();
    const runtime = await openTunnel(person);
    await runtime.hello(person, { minor: 1 });
    await runtime.next("relay_welcome");
    const answer = await syloStub(env, person.name).edgeCancel({ cancel: person.cancel({ routine: dueRoutine(person).routine.routine }) });
    expect(answer.cancel).toBe("recorded");
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(runtime.frames.filter((frame) => frame.type === "cancel")).toEqual([]);
  });
});

describe("the cloud's own caps of each feature", { timeout: 30_000 }, () => {
  it("hold the router to its calls of the day", async () => {
    const { person, model } = await world();
    const runtime = await tunnel(person);
    const open = await channel(person, runtime);
    for (const id of [1, 2]) {
      expect(await ask(runtime, { id, role: "router", authority: { channel: open }, body: MESSAGES })).toMatchObject({ end: { ok: true } });
    }
    expect(await ask(runtime, { id: 3, role: "router", authority: { channel: open }, body: MESSAGES })).toMatchObject({ error: { code: "limit_reached" } });
    expect(model).toHaveLength(2);
  });

  it("hold each judge to its calls of the day, and leave other background work to the account's day", async () => {
    const { person, model } = await world();
    const runtime = await tunnel(person);
    const { routine, due } = dueRoutine(person);
    const authority = { receipt: receipt(person, routine.bytes, due), routine: encodeBase64url(routine.bytes) };
    const judge = (id: number, feature: string) => ask(runtime, { id, role: "background", authority, body: MESSAGES, feature }, "browser");
    expect(await judge(1, "press-judge")).toMatchObject({ end: { ok: true } });
    expect(await judge(2, "press-judge")).toMatchObject({ end: { ok: true } });
    expect(await judge(3, "press-judge")).toMatchObject({ error: { code: "limit_reached" } });
    expect(await judge(4, "question-judge")).toMatchObject({ end: { ok: true } });
    expect(await judge(5, "routine")).toMatchObject({ end: { ok: true } });
    expect(model).toHaveLength(4);
  });
});

/** A tunnel at the minor that brought the Composio accounts' roles (the home spec, 1.7), its hello accepted. */
async function tunnelAt(person: HomePerson, minor: number): Promise<Runtime> {
  const runtime = await openTunnel(person);
  await runtime.hello(person, { minor });
  await runtime.next("relay_welcome");
  return runtime;
}

/** A secret made at run time, never a literal: what Composio holds of an account and must never pass the gateway. */
function madeSecret(): string {
  return encodeBase64url(crypto.getRandomValues(new Uint8Array(24)));
}

/** A refresh token our client issued `person` in the cloud before their Sylo moved home, kept as the cloud keeps it: by its HMAC alone. */
async function issuedInCloud(person: HomePerson, provider = "example-mail"): Promise<string> {
  const token = madeSecret();
  await runInDurableObject(syloStub(env, person.name), async (_instance, state) => {
    await new IssuedTokens(state.storage.kv, env as unknown as TokenKeyEnv, Date.now).took(provider, undefined, JSON.stringify({ refresh_token: token }));
  });
  return token;
}

/**
 * Everything the relay keeps, as text to search: every row of every table, and every KV entry, bytes read as text. A token kept in any of
 * them, in any form the relay would write it, shows up here.
 */
async function relayStorageText(person: HomePerson): Promise<string> {
  return runInDurableObject(syloStub(env, person.name), async (_instance, state) => {
    const asText = (value: unknown): string =>
      value instanceof ArrayBuffer || ArrayBuffer.isView(value)
        ? new TextDecoder().decode(value instanceof ArrayBuffer ? value : new Uint8Array(value.buffer, value.byteOffset, value.byteLength))
        : JSON.stringify(value, (_key, inner: unknown) => (ArrayBuffer.isView(inner) ? new TextDecoder().decode(inner as Uint8Array) : inner));
    const tables = state.storage.sql
      .exec("SELECT name FROM sqlite_master WHERE type = 'table'")
      .toArray()
      .map((row) => String(row.name))
      // The KV's own table is the runtime's, read through the KV below.
      .filter((name) => !name.startsWith("_cf_"));
    const rows = tables.flatMap((table) => [...state.storage.sql.exec(`SELECT * FROM "${table}"`).raw()].map((row) => row.map(asText).join("|")));
    const kv = [...state.storage.kv.list()].map(([key, value]) => `${key}=${asText(value)}`);
    return [...rows, ...kv].join("\n");
  });
}

describe("connecting accounts at home, from 1.7", { timeout: 30_000 }, () => {
  it("lists the relay's user's accounts with ids, toolkits, statuses and auth configs alone, under a channel, a receipt or a one-turn intent", async () => {
    const { person, composio } = await world();
    const mine = composio.connect({ user: RELAY_USER, authConfig: "ac_example_read", subject: "me", scopes: ["openid", "mail.read"] });
    const ended = composio.connect({ user: RELAY_USER, authConfig: "ac_example_read", subject: "me2", scopes: ["openid"], status: "EXPIRED" });
    composio.connect({ user: "someone-else", authConfig: "ac_example_read", subject: "them", scopes: ["openid", "mail.read"] });
    const runtime = await tunnelAt(person, 7);
    const open = await channel(person, runtime);
    const listed = await ask(runtime, { id: 1, role: "composio_accounts", authority: { channel: open }, body: {} }, "connectors");
    if (!("head" in listed)) {
      throw new Error(`refused: ${listed.error.code}`);
    }
    const answer = JSON.parse(listed.text) as { accounts: Record<string, unknown>[] };
    expect(answer.accounts.map((account) => account.id).sort()).toEqual([mine, ended].sort());
    for (const account of answer.accounts) {
      expect(Object.keys(account).sort()).toEqual(["auth", "config_disabled", "disabled", "id", "status", "toolkit"]);
    }
    expect(answer.accounts.find((account) => account.id === ended)).toMatchObject({ status: "EXPIRED", toolkit: TOOLKIT, auth: "ac_example_read" });
    // Nothing of an account's words: its status reason names the person, and stays at Composio.
    expect(listed.text).not.toContain("@example.com");
    // Under the user, always the relay's, and by id when asked.
    const lists = composio.requests.filter((request) => request.op === "list");
    expect(lists.length).toBeGreaterThan(0);
    expect(lists.every((request) => request.query.some(([name, value]) => name === "user_ids" && value === RELAY_USER))).toBe(true);
    const byId = await ask(runtime, { id: 2, role: "composio_accounts", authority: { channel: open }, body: { accounts: [mine] } }, "connectors");
    expect("head" in byId && (JSON.parse(byId.text) as { accounts: { id: string }[] }).accounts.map((each) => each.id)).toEqual([mine]);
    // A routine's run reads them too, as a run in the cloud checks a grant; a mailbox turn as well.
    const { routine, due } = dueRoutine(person);
    const underReceipt = { receipt: receipt(person, routine.bytes, due), routine: encodeBase64url(routine.bytes) };
    expect(await ask(runtime, { id: 3, role: "composio_accounts", authority: underReceipt, body: {} }, "connectors")).toMatchObject({ end: { ok: true } });
    const decoded = person.crypto.decodeObject("activation-key", person.runtime.keyObject);
    if (!decoded.ok) {
      throw new Error(decoded.code);
    }
    const intent = { intent: oneTurn(person, decoded.id) };
    expect(await ask(runtime, { id: 4, role: "composio_accounts", authority: intent, body: {} }, "connectors")).toMatchObject({ end: { ok: true } });
  });

  it("deletes an account the relay's user holds for a person connected alone, and refuses another person's", async () => {
    const { person, composio } = await world();
    const mine = composio.connect({ user: RELAY_USER, authConfig: "ac_example_read", subject: "me", scopes: ["openid", "mail.read"] });
    const theirs = composio.connect({ user: "someone-else", authConfig: "ac_example_read", subject: "them", scopes: ["openid", "mail.read"] });
    const runtime = await tunnelAt(person, 7);
    const { routine, due } = dueRoutine(person);
    const underReceipt = { receipt: receipt(person, routine.bytes, due), routine: encodeBase64url(routine.bytes) };
    const decoded = person.crypto.decodeObject("activation-key", person.runtime.keyObject);
    if (!decoded.ok) {
      throw new Error(decoded.code);
    }
    const remove = (id: number, authority: Authority, account: string) =>
      ask(runtime, { id, role: "composio_delete", authority, body: { account, revoke: true } }, "connectors");
    // A deletion waits for the person, as a revocation does.
    expect(await remove(1, underReceipt, mine)).toMatchObject({ error: { code: "authority_refused", detail: "wrong_role" } });
    expect(await remove(2, { intent: oneTurn(person, decoded.id) }, mine)).toMatchObject({ error: { code: "authority_refused", detail: "wrong_role" } });
    expect(composio.requests.filter((request) => request.op === "delete")).toEqual([]);
    const open = await channel(person, runtime);
    expect(await remove(3, { channel: open }, theirs)).toMatchObject({ error: { code: "account_not_yours" } });
    expect(composio.accounts.has(theirs)).toBe(true);
    const deleted = await remove(4, { channel: open }, mine);
    expect("head" in deleted && JSON.parse(deleted.text)).toEqual({ deleted: "deleted" });
    expect(composio.accounts.has(mine)).toBe(false);
    expect(composio.requests.filter((request) => request.op === "delete").map((request) => request.query)).toEqual([[["revoke_on_delete", "true"]]]);
    // On a tunnel before 1.7 the roles don't exist.
    runtime.close();
    const older = await tunnelAt(person, 5);
    const early = await channel(person, older);
    expect(await ask(older, { id: 5, role: "composio_accounts", authority: { channel: early }, body: {} }, "connectors")).toMatchObject({
      error: { code: "unknown_role" },
    });
  });

  it("never exchanges a code under a routine's receipt: the provider isn't asked, and a renewal under the same receipt is", async () => {
    const { person, provider } = await world();
    const runtime = await tunnelAt(person, 7);
    const { routine, due } = dueRoutine(person);
    const authority = { receipt: receipt(person, routine.bytes, due), routine: encodeBase64url(routine.bytes) };
    const token = (id: number, body: Record<string, unknown>) =>
      ask(runtime, { id, role: "oauth_token", authority, params: { provider: "example-mail" }, body });
    expect(await token(1, { grant: "authorization_code", code: madeSecret(), code_verifier: "v".repeat(43) })).toMatchObject({
      error: { code: "authority_refused", detail: "wrong_role" },
    });
    expect(provider.requests).toEqual([]);
    expect(await token(2, { grant: "refresh_token", refresh_token: await issuedInCloud(person) })).toMatchObject({ head: { status: 400 }, end: { ok: true } });
    expect(provider.requests.map((request) => request.grant)).toEqual(["refresh_token"]);
    // Nor a revocation or a Connect Link, which wait for the person too.
    expect(await ask(runtime, { id: 3, role: "oauth_revoke", authority, params: { provider: "example-mail" }, body: { token: madeSecret() } })).toMatchObject({
      error: { code: "authority_refused", detail: "wrong_role" },
    });
  });

  it("passes a provider's refusal of Composio's credential back as its 401, so the computer lapses the connection", async () => {
    const { person, composio } = await world();
    const mine = composio.connect({ user: RELAY_USER, authConfig: "ac_example_read", subject: "me", scopes: ["openid", "mail.read"] });
    // The provider ended the grant Composio holds: its credential is one the provider no longer takes.
    const account = composio.accounts.get(mine);
    if (account === undefined) {
      throw new Error("no account");
    }
    account.credential = madeSecret();
    const runtime = await tunnelAt(person, 7);
    const open = await channel(person, runtime);
    const answered = await ask(
      runtime,
      { id: 1, role: "composio_proxy", authority: { channel: open }, body: { account: mine, method: "GET", url: `${FAKE_API}/me`, headers: {} } },
      "connectors",
    );
    expect(answered).toMatchObject({ head: { status: 401 }, end: { ok: true } });
    expect("head" in answered && JSON.parse(answered.text)).toEqual({ status: 401, headers: {}, text: "" });
  });

  it("keeps no token, code, verifier, secret or Composio credential in the relay's storage or its logs", async () => {
    const { person, composio, provider } = await world();
    const logged = vi.spyOn(console, "log");
    // What Composio holds of an account (its credential and its refresh token), which the gateway must read past and never keep.
    const held = { access: madeSecret(), refresh: madeSecret() };
    const answer = composio.fetch.bind(composio);
    vi.spyOn(composio, "fetch").mockImplementation(async (url, init) => {
      const answered = await answer(url, init);
      if (!url.includes("/connected_accounts") || init.method !== "GET") {
        return answered;
      }
      const json = JSON.parse(await answered.text()) as { items?: Record<string, unknown>[] } & Record<string, unknown>;
      const salt = (account: Record<string, unknown>) => ({ ...account, state: { val: { access_token: held.access } }, data: { refresh_token: held.refresh } });
      const salted = json.items === undefined ? salt(json) : { ...json, items: json.items.map(salt) };
      return { status: answered.status, text: async () => JSON.stringify(salted), json: async () => salted } as unknown as typeof answered;
    });
    const mine = composio.connect({ user: RELAY_USER, authConfig: "ac_example_read", subject: "me", scopes: ["openid", "mail.read"] });
    const runtime = await tunnelAt(person, 7);
    const open = await channel(person, runtime);
    const route = await runInDurableObject(syloStub(env, person.name), async (_instance, state) => state.id.toString());
    // The flow: its nonce registered, the person's consent at the fake provider, the code through the edge's callback to the runtime.
    const nonce = encodeBase64url(crypto.getRandomValues(new Uint8Array(32)));
    const verifier = encodeBase64url(crypto.getRandomValues(new Uint8Array(32)));
    const callback = String(Reflect.get(env, "CONNECT_CALLBACK_URL"));
    runtime.send({ type: "connect_register", nonce, lapses: Date.now() + 5 * MINUTE, kind: "web", connect: "flow-1" });
    const { consentUrl } = await import("@sylo/connectors/consent");
    const { FAKE_PROVIDER, FAKE_CLIENT } = await import("@sylo/connectors/testing");
    const made = await consentUrl({ definition: FAKE_PROVIDER, clientId: FAKE_CLIENT.clientId, callback, level: "read", state: `${route}.${nonce}`, verifier });
    if (!made.ok) {
      throw new Error(made.code);
    }
    const consent = await provider.consent(made.url);
    const code = new URLSearchParams(consent.query).get("code") ?? "";
    await vi.waitFor(async () => expect(await relayStorageText(person)).toContain(nonce));
    expect((await worker.fetch(new Request(`https://edge.example.com/oauth/callback?${consent.query}`), env as unknown as EdgeEnv)).status).toBe(303);
    expect(await runtime.next("connect_code")).toEqual({ type: "connect_code", nonce, code });
    runtime.send({ type: "connect_ack", nonce });
    // The exchange, a renewal and a revocation, each through the gateway, which adds the secret and passes the answers back.
    const exchanged = await ask(runtime, {
      id: 1,
      role: "oauth_token",
      authority: { channel: open },
      params: { provider: FAKE_PROVIDER.id },
      body: { grant: "authorization_code", code, code_verifier: verifier },
    });
    if (!("head" in exchanged) || exchanged.head.status !== 200) {
      throw new Error(`not exchanged: ${JSON.stringify(exchanged)}`);
    }
    const tokens = JSON.parse(exchanged.text) as { access_token: string; refresh_token: string };
    const renewed = await ask(runtime, {
      id: 2,
      role: "oauth_token",
      authority: { channel: open },
      params: { provider: FAKE_PROVIDER.id },
      body: { grant: "refresh_token", refresh_token: tokens.refresh_token },
    });
    expect(renewed).toMatchObject({ head: { status: 200 } });
    const revoked = await ask(runtime, {
      id: 3,
      role: "oauth_revoke",
      authority: { channel: open },
      params: { provider: FAKE_PROVIDER.id },
      body: { token: tokens.refresh_token, hint: "refresh_token" },
    });
    expect(revoked).toMatchObject({ head: { status: 200 } });
    // A revoked refresh token is renewed no more.
    const after = await ask(runtime, {
      id: 7,
      role: "oauth_token",
      authority: { channel: open },
      params: { provider: FAKE_PROVIDER.id },
      body: { grant: "refresh_token", refresh_token: tokens.refresh_token },
    });
    expect(after).toMatchObject({ error: { code: "account_not_yours" } });
    // Composio: a Connect Link, the accounts, a proxied call.
    const linkNonce = encodeBase64url(crypto.getRandomValues(new Uint8Array(32)));
    runtime.send({ type: "connect_register", nonce: linkNonce, lapses: Date.now() + 5 * MINUTE, kind: "web", connect: "flow-2" });
    const link = await ask(
      runtime,
      { id: 4, role: "composio_link", authority: { channel: open }, body: { connector: "example-composio", level: "read", nonce: linkNonce } },
      "connectors",
    );
    expect("head" in link && JSON.parse(link.text)).toMatchObject({ user: RELAY_USER, auth: "ac_example_read" });
    const listed = await ask(runtime, { id: 5, role: "composio_accounts", authority: { channel: open }, body: {} }, "connectors");
    const proxied = await ask(
      runtime,
      { id: 6, role: "composio_proxy", authority: { channel: open }, body: { account: mine, method: "GET", url: `${FAKE_API}/me`, headers: {} } },
      "connectors",
    );
    expect(proxied).toMatchObject({ end: { ok: true } });
    expect("head" in listed && listed.text).not.toContain(held.access);
    expect("head" in listed && listed.text).not.toContain(held.refresh);
    // Nothing of any of it stays at the relay, in storage or in the logs.
    const kept = await relayStorageText(person);
    const lines = logged.mock.calls.map((call) => call.map(String).join(" ")).join("\n");
    const secrets = {
      code,
      verifier,
      clientSecret: FAKE_CLIENT.clientSecret,
      composioKey: String(Reflect.get(env, "COMPOSIO_API_KEY")),
      composioAccess: held.access,
      composioRefresh: held.refresh,
      composioCredential: composio.accounts.get(mine)?.credential ?? "",
      ...Object.fromEntries(provider.issued.map((token, index) => [`issued${index}`, token])),
    };
    expect(provider.issued.length).toBeGreaterThanOrEqual(3);
    for (const [name, secret] of Object.entries(secrets)) {
      expect(secret.length, name).toBeGreaterThan(5);
      expect(kept.includes(secret), `${name} in the relay's storage`).toBe(false);
      expect(lines.includes(secret), `${name} in the logs`).toBe(false);
    }
    // The flow's nonce went with the runtime's acknowledgement too.
    expect(kept).not.toContain(nonce);
  });
});

describe("the account's ledger (from 1.26)", { timeout: 30_000 }, () => {
  it("is told to a runtime of 1.26 once it is welcomed, and once again for a call's booking", async () => {
    const { person } = await world();
    // A phone call's time the relay booked before, which no gateway_end ever tells the runtime.
    await runInDurableObject(syloStub(env, person.name), async (_instance, state) => {
      state.storage.kv.put("sparks.week", { start: Date.now() - 3_600_000, usd: 0.1, by: { calls: 0.1 }, apps: {} });
    });
    const runtime = await tunnelAt(person, LEDGER_MINOR);
    expect(await runtime.next("ledger")).toMatchObject({ used: sparksOf(0.1), by: { calls: sparksOf(0.1) }, daySparks: 0, calls: 0 });
    const open = await channel(person, runtime);
    // Every frame that came in, as `next` takes each out of the list.
    const order: string[] = [];
    const push = runtime.frames.push.bind(runtime.frames);
    runtime.frames.push = (...frames) => {
      order.push(...frames.map((frame) => frame.type));
      return push(...frames);
    };
    const answer = await ask(runtime, { id: 1, role: "turn", authority: { channel: open }, body: MESSAGES });
    if (!("head" in answer)) {
      throw new Error(`refused: ${answer.error.code}`);
    }
    const after = await runtime.next("ledger");
    expect(after).toMatchObject({ used: sparksOf(0.1 + COST_USD), by: { calls: sparksOf(0.1) }, daySparks: sparksOf(COST_USD), calls: 1 });
    expect(Object.values(after.by).reduce((sum, each) => sum + each, 0)).toBe(after.used);
    expect(order.filter((type) => type === "ledger")).toHaveLength(1);
  });

  it("is told to no runtime below 1.26, which keeps its own count", async () => {
    const { person } = await world();
    const runtime = await tunnelAt(person, LEDGER_MINOR - 1);
    const open = await channel(person, runtime);
    const answer = await ask(runtime, { id: 1, role: "turn", authority: { channel: open }, body: MESSAGES });
    expect(answer).toHaveProperty("head");
    expect(runtime.frames.some((frame) => frame.type === "ledger")).toBe(false);
  });
});

describe("the plan in the account's ledger (from the minor that adds it)", { timeout: 30_000 }, () => {
  it("is the plan the relay has the account on, with that plan's week and day, told as soon as the relay has it", async () => {
    const { person, backend } = await world();
    backend.plan = "max";
    const runtime = await tunnelAt(person, LEDGER_PLAN_MINOR);
    // The first ledger can go before the relay has read the plan, and then carries none: the one after the read carries it.
    await vi.waitFor(() => expect(runtime.frames.filter((frame) => frame.type === "ledger" && frame.plan === "max")).toHaveLength(1), { timeout: 10_000 });
    const told = runtime.frames.find((frame) => frame.type === "ledger" && frame.plan === "max");
    expect(told).toMatchObject({ plan: "max", weekLimit: PLANS.max.sparksPerWeek, dayLimit: sparksOf(MAX_PLAN_DAY.usd), dayCalls: MAX_PLAN_DAY.calls });
    expect(runtime.frames.filter((frame) => frame.type === "ledger" && frame.plan === undefined && frame.weekLimit !== undefined)).toEqual([]);
  });

  it("is told to no runtime below that minor, which would refuse the members, whatever plan the relay holds", async () => {
    const { person, backend } = await world();
    backend.plan = "max";
    const runtime = await tunnelAt(person, LEDGER_PLAN_MINOR - 1);
    await vi.waitFor(() => expect(backend.planAnswered.length).toBeGreaterThan(0), { timeout: 10_000 });
    const ledger = await runtime.next("ledger");
    expect(Object.keys(ledger)).not.toContain("plan");
    expect(runtime.frames.filter((frame) => frame.type === "ledger" && "plan" in frame)).toEqual([]);
  });
});

describe("clips through the gateway (from 1.27)", { timeout: 30_000 }, () => {
  it("are made by the cloud's own clip maker, the clip back as an MP4 and its cost booked under video", async () => {
    const { person, clips } = await world();
    const runtime = await tunnelAt(person, VIDEO_MINOR);
    const open = await channel(person, runtime);
    const body = { prompt: "A red kite", shape: "portrait", style: "anime", input: encodeBase64url(WEBP) };
    const answer = await ask(runtime, { id: 1, role: "video", authority: { channel: open }, body }, "video");
    if (!("head" in answer)) {
      throw new Error(`refused: ${answer.error.code}`);
    }
    expect(answer.head).toMatchObject({ status: 200, media: "video/mp4" });
    expect(concat(runtime.data.filter((each) => each.kind === DATA_GATEWAY && each.number === 1).map((each) => each.payload))).toEqual(CLIP);
    expect(answer.end).toMatchObject({ ok: true, sparks: sparksOf(CLIP_USD) });
    // The model, the length and the look's words are the gateway's, as for a Sylo in the cloud; the picture goes as the clip's first frame.
    expect(clips).toEqual([
      {
        model: VIDEO_MODEL,
        prompt: styledPrompt("A red kite", "anime"),
        resolution: "768p",
        duration: VIDEO_SECONDS,
        aspect_ratio: "9:16",
        frame_images: [{ type: "image_url", image_url: { url: `data:image/webp;base64,${btoa(String.fromCharCode(...WEBP))}` }, frame_type: "first_frame" }],
      },
    ]);
    await runInDurableObject(syloStub(env, person.name), async (_instance, state) => {
      expect(state.storage.kv.get<{ by: Record<string, number> }>("sparks.week")?.by.video).toBeCloseTo(CLIP_USD, 9);
    });
  });

  it("are unknown on a tunnel of 1.26, and nothing reaches the service", async () => {
    const { person, clips } = await world();
    const runtime = await tunnelAt(person, VIDEO_MINOR - 1);
    const open = await channel(person, runtime);
    const answer = await ask(runtime, { id: 1, role: "video", authority: { channel: open }, body: { prompt: "A red kite", shape: "square" } }, "video");
    expect(answer).toMatchObject({ error: { code: "unknown_role" } });
    expect(clips).toEqual([]);
  });

  it("asked for together are held against the Sparks left, so a burst on a nearly empty week does not overshoot", async () => {
    const { person, clips, holdClip } = await world();
    const runtime = await tunnelAt(person, VIDEO_MINOR);
    const open = await channel(person, runtime);
    // Room for one clip and not for a second at its estimate.
    await runInDurableObject(syloStub(env, person.name), async (_instance, state) => {
      state.storage.kv.put("sparks.week", { start: Date.now(), usd: 1 - ESTIMATE_VIDEO_USD + 0.01 });
    });
    const release = holdClip();
    const body = new TextEncoder().encode(JSON.stringify({ prompt: "A red kite", shape: "square" }));
    for (const id of [1, 2]) {
      runtime.send({
        type: "gateway_request",
        id,
        role: "video",
        category: "video",
        feature: "test",
        authority: { channel: open },
        params: {},
        size: body.length,
      });
      runtime.sendBytes(dataMessage(DATA_GATEWAY, id, body));
    }
    await vi.waitFor(() => expect(clips).toHaveLength(1));
    const refused = await vi.waitFor(() => {
      const found = runtime.frames.find((frame) => frame.type === "gateway_error" && frame.id === 2);
      if (found === undefined) {
        throw new Error("not refused yet");
      }
      return found;
    });
    expect(refused).toMatchObject({ code: "no_sparks" });
    release();
    expect(clips).toHaveLength(1);
  });
});

/** What the relay logged while `spy` listened, one line each. */
function loggedLines(spy: { readonly mock: { readonly calls: readonly unknown[][] } }): string[] {
  return spy.mock.calls.map((call) => call.map(String).join(" "));
}

/** OpenRouter's embeddings answer: one vector of the index's length for each text, and its cost. */
function embeddings(count: number): Response {
  return Response.json({
    data: Array.from({ length: count }, (_, index) => ({ index, embedding: Array.from({ length: INDEX_DIM }, () => 0.01) })),
    usage: { cost: COST_USD },
  });
}

describe("embeddings through the gateway", { timeout: 30_000 }, () => {
  it("are made by the cloud's own embedder, and a failure's line names the embedder's own code beside the gateway's", async () => {
    const { person, model, answerModel } = await world();
    const runtime = await tunnel(person);
    const open = await channel(person, runtime);
    const logged = vi.spyOn(console, "log");
    answerModel(() => embeddings(1));
    const made = await ask(runtime, { id: 1, role: "embedding", authority: { channel: open }, body: { input: ["where we said we'd meet"] } }, "mepedia");
    expect(made).toMatchObject({ head: { status: 200 }, end: { ok: true } });
    expect(JSON.parse((made as { readonly text: string }).text).vectors).toHaveLength(1);
    expect(model).toMatchObject([{ input: ["where we said we'd meet"], dimensions: INDEX_DIM, provider: { zdr: true, data_collection: "deny" } }]);
    // The provider's 429, more texts than one call carries, and an empty text: each answered as the gateway's own code, each logged as the embedder's.
    answerModel(() => new Response("busy", { status: 429 }));
    const bodies = [{ input: ["where we said we'd meet"] }, { input: Array.from({ length: EMBED_BATCH + 1 }, () => "a text") }, { input: [""] }];
    for (const [at, body] of bodies.entries()) {
      expect(await ask(runtime, { id: 2 + at, role: "embedding", authority: { channel: open }, body }, "mepedia")).toMatchObject({
        error: { code: "provider_failed" },
      });
    }
    expect(model).toHaveLength(2);
    const failed = loggedLines(logged).filter((line) => line.includes('"step":"failed"'));
    expect(failed.map((line) => JSON.parse(line) as Record<string, unknown>)).toEqual(
      ["busy", "too_large", "invalid"].map((cause) => ({ event: "home.gateway", step: "failed", role: "embedding", code: "provider_failed", cause })),
    );
  });

  it("cancelled by the computer while the provider works ends ok false, logged as stopped and never as a failure", async () => {
    const { person, model, holdModel } = await world();
    const runtime = await tunnel(person);
    const open = await channel(person, runtime);
    const logged = vi.spyOn(console, "log");
    const release = holdModel();
    const bytes = new TextEncoder().encode(JSON.stringify({ input: ["where we said we'd meet"] }));
    runtime.send({
      type: "gateway_request",
      id: 1,
      role: "embedding",
      category: "mepedia",
      feature: "test",
      authority: { channel: open },
      params: {},
      size: bytes.length,
    });
    runtime.sendBytes(dataMessage(DATA_GATEWAY, 1, bytes));
    await vi.waitFor(() => expect(model).toHaveLength(1));
    // A recall that waited its 700 ms on the computer lets the call go, as a turn does that cuts the index's pass.
    runtime.send({ type: "gateway_cancel", id: 1 });
    expect(await runtime.next("gateway_end")).toMatchObject({ id: 1, ok: false });
    release();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(runtime.frames.filter((frame) => frame.type === "gateway_error")).toEqual([]);
    const lines = loggedLines(logged).filter((line) => line.includes('"event":"home.gateway"'));
    expect(lines.map((line) => JSON.parse(line) as Record<string, unknown>)).toEqual([
      { event: "home.gateway", step: "stopped", role: "embedding", reason: "cancelled", sparks: expect.any(Number) },
    ]);
  });
});

describe("a cancel from the computer", { timeout: 30_000 }, () => {
  it("naming an id the gateway holds no request for is answered gateway_end ok false, which the computer ignores", async () => {
    const { person } = await world();
    const runtime = await tunnel(person);
    runtime.send({ type: "gateway_cancel", id: 42 });
    expect(await runtime.next("gateway_end", 2000)).toEqual({ type: "gateway_end", id: 42, sparks: 0, ok: false });
  });

  it("of a started call is answered at once, ok false, while its layer goes on regardless, and nothing more of the call follows", async () => {
    let release = () => {};
    pool.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    pool.reads = [];
    try {
      const { person } = await world();
      const runtime = await tunnelAt(person, HOME_SPEC_MINOR);
      const open = await channel(person, runtime);
      const bytes = new TextEncoder().encode(JSON.stringify({ op: "count", since: 0 }));
      runtime.send({
        type: "gateway_request",
        id: 1,
        role: "news_pool",
        category: "feed",
        feature: "test",
        authority: { channel: open },
        params: {},
        size: bytes.length,
      });
      runtime.sendBytes(dataMessage(DATA_GATEWAY, 1, bytes));
      await vi.waitFor(() => expect(pool.reads).toHaveLength(1));
      runtime.send({ type: "gateway_cancel", id: 1 });
      expect(await runtime.next("gateway_end", 2000)).toEqual({ type: "gateway_end", id: 1, sparks: 0, ok: false });
      release();
      // A moment for the read's late answer, which must go nowhere.
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(runtime.frames.filter((frame) => frame.type.startsWith("gateway_"))).toEqual([]);
      expect(runtime.data.filter((each) => each.kind === DATA_GATEWAY)).toEqual([]);
    } finally {
      release();
      pool.hold = undefined;
    }
  });
});

describe("a clip the service failed", { timeout: 30_000 }, () => {
  it("is answered provider_failed, its line naming the clip maker's own code", async () => {
    const { person, clips, failClip } = await world();
    const runtime = await tunnelAt(person, VIDEO_MINOR);
    const open = await channel(person, runtime);
    const logged = vi.spyOn(console, "log");
    failClip();
    const body = { prompt: "A red kite", shape: "square", input: encodeBase64url(WEBP) };
    expect(await ask(runtime, { id: 1, role: "video", authority: { channel: open }, body }, "video")).toMatchObject({ error: { code: "provider_failed" } });
    expect(clips).toHaveLength(1);
    expect(loggedLines(logged).filter((line) => line.includes('"step":"failed"'))).toEqual([
      JSON.stringify({ event: "home.gateway", step: "failed", role: "video", code: "provider_failed", cause: "refused" }),
    ]);
  });
});
