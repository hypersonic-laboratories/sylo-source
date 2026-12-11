// The person's own model on your Sylo's side (client protocol, rules 900 to 909), in workerd with a real crypto core: the key's check and set, what is kept
// sealed and what is in the clear, what a device is told, how a problem and the fallback are kept, and that a key is never in a frame, a log or a table.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import type { FetchFn } from "./model/request.ts";
import { OwnModelDesk } from "./own-model.ts";
import { syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import { holds } from "./test-absent.ts";
import { TestPerson } from "./test-backend.ts";

const person = new TestPerson();
// biome-ignore lint/security/noSecrets: a made-up key for the test, not a secret.
const KEY = "sk-or-v1-EXAMPLE-0123456789abcdef";
// biome-ignore lint/security/noSecrets: a made-up key for the test, not a secret.
const OTHER_KEY = "sk-or-v1-EXAMPLE-fedcba9876543210";
// biome-ignore lint/security/noSecrets: a made-up key for the test, not a secret.
const ANTHROPIC_KEY = "sk-ant-api03-EXAMPLE-0123456789abcdef";
const SOCKET = {} as WebSocket;

function bytes(text: string): Uint8Array {
  const decoded = decodeBase64url(text);
  if (decoded === undefined) {
    throw new Error("not base64url");
  }
  return decoded;
}

/** What OpenRouter's public list says, for the list before a key: the newest first by `created`, and one model of another vendor. */
const PUBLIC = {
  data: [
    { id: "anthropic/claude-opus-5", name: "Anthropic: Claude Opus 5", created: 100, supported_parameters: ["tools"] },
    { id: "anthropic/claude-haiku-5.5", name: "Anthropic: Claude Haiku 5.5", created: 300, supported_parameters: ["tools"] },
    { id: "anthropic/claude-sonnet-5.5", name: "Anthropic: Claude Sonnet 5.5", created: 200, supported_parameters: ["tools"] },
    { id: "openai/gpt-x", name: "OpenAI: GPT X", created: 150, supported_parameters: ["tools"] },
  ],
};

const MODELS = {
  data: [
    { id: "vendor/model-one", name: "Model One", supported_parameters: ["tools"], architecture: { output_modalities: ["text"] } },
    { id: "vendor/model-big-pro", supported_parameters: ["tools"] },
  ],
};

interface Provider {
  readonly fetch: FetchFn;
  /** `METHOD path` of every request, and the authorization it carried. */
  readonly seen: { readonly what: string; readonly host: string; readonly authorization: string | null; readonly body: string | undefined }[];
  /** Keys the provider takes; any other is 401. */
  readonly takes: Set<string>;
  /** The status the one-token call is answered with. */
  tryStatus: number;
  /** The status OpenRouter's public list is answered with. */
  publicStatus: number;
  /** The status a key's own list (and OpenRouter's key check) is answered with when the key is taken. */
  listStatus: number;
  /** What Anthropic's list says its model writes at most. */
  anthropicMax: number | undefined;
}

/** What the stand-in provider answers to one request: the public list to a request with no credential, a refusal to a key it does not take. */
function answerFrom(state: Provider, url: string, authorization: string | null): Response {
  if (authorization === null && url.startsWith("https://openrouter.ai/api/v1/models")) {
    return new Response(JSON.stringify(PUBLIC), { status: state.publicStatus });
  }
  if (authorization === null || !state.takes.has(authorization.replace("Bearer ", ""))) {
    return new Response(JSON.stringify({ error: { message: `Incorrect API key ${authorization}` } }), { status: 401 });
  }
  if (state.listStatus !== 200 && (url.endsWith("/key") || url.includes("/models"))) {
    return new Response("{}", { status: state.listStatus });
  }
  if (url.endsWith("/key")) {
    return new Response(JSON.stringify({ data: { limit_remaining: null } }));
  }
  if (url.startsWith("https://api.anthropic.com") && url.includes("/models")) {
    return new Response(
      JSON.stringify({
        data: [{ id: "claude-sonnet-5-5", display_name: "Claude Sonnet 5.5", ...(state.anthropicMax === undefined ? {} : { max_tokens: state.anthropicMax }) }],
      }),
    );
  }
  if (url.endsWith("/models")) {
    return new Response(JSON.stringify(MODELS));
  }
  return new Response(state.tryStatus === 200 ? "data: [DONE]\n\n" : "{}", { status: state.tryStatus });
}

function provider(): Provider {
  const seen: Provider["seen"][number][] = [];
  const state: Provider = {
    seen,
    takes: new Set([KEY, OTHER_KEY, ANTHROPIC_KEY]),
    tryStatus: 200,
    publicStatus: 200,
    listStatus: 200,
    anthropicMax: undefined,
    fetch: (url, init) => {
      const headers = new Headers(init.headers);
      const authorization = headers.get("authorization") ?? (headers.get("x-api-key") === null ? null : `Bearer ${headers.get("x-api-key")}`);
      seen.push({
        what: `${init.method} ${new URL(url).pathname}`,
        host: new URL(url).host,
        authorization,
        body: typeof init.body === "string" ? init.body : undefined,
      });
      return Promise.resolve(answerFrom(state, url, authorization));
    },
  };
  return state;
}

interface World {
  desk: OwnModelDesk;
  readonly keys: SyloKeys;
  readonly provider: Provider;
  readonly storage: DurableObjectStorage;
  readonly told: ServerFrame[];
  readonly answers: ServerFrame[];
  readonly logs: { event: string; fields: unknown }[];
  /** The lines the desk said in the chat. */
  readonly said: string[];
  rekeyed: number;
  clock: number;
  offered: string[];
}

async function inWorld(use: (world: World) => Promise<void>, options: { session?: boolean } = {}): Promise<void> {
  const stub = syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
  await runInDurableObject(stub, async (_instance, state) => {
    const keys = new SyloKeys(cryptoModule, "local", person.account, state.storage);
    if (options.session !== false) {
      const frame = person.session(keys.activationKey);
      const opened = await keys.openSession(bytes(frame.intent), bytes(frame.sealedKeys), async () => person.heads);
      if (!opened.ok) {
        throw new Error(`the session was refused: ${opened.code}`);
      }
    }
    const told: ServerFrame[] = [];
    const answers: ServerFrame[] = [];
    const logs: World["logs"] = [];
    const said: string[] = [];
    const prov = provider();
    const world: World = {
      said,
      keys,
      provider: prov,
      storage: state.storage,
      told,
      answers,
      logs,
      rekeyed: 0,
      clock: 1_790_000_000_000,
      offered: ["openrouter"],
    } as World;
    const desk = new OwnModelDesk({
      storage: state.storage,
      keys,
      log: (event, fields) => logs.push({ event, fields }),
      offered: () => world.offered as never,
      fetch: prov.fetch,
      now: () => world.clock,
      broadcast: (frame) => told.push(frame),
      sendTo: (_socket, frame) => answers.push(frame),
      rekey: () => {
        world.rekeyed += 1;
      },
      say: (text) => said.push(text),
    });
    world.desk = desk;
    await use(world);
  });
}

const opId = (n: number): string => `op-${n}`;
const SYLO_ROW = { provider: "sylo", name: "Sylo", model: "Default", state: "ok", line: "Connected", answering: true } as const;

describe("the person's own model", () => {
  it("is Sylo's model with the fallback on until a device chooses, and says which providers it offers", async () => {
    await inWorld(async ({ desk }) => {
      expect(desk.frame()).toEqual({
        type: "model_settings",
        version: 0,
        use: "sylo",
        fallback: true,
        connections: [SYLO_ROW],
        offered: ["openrouter"],
      });
      expect(desk.current()).toBeUndefined();
      expect(desk.standing()).toBeUndefined();
    });
  });

  it("checks a key against the provider's list and keeps nothing", async () => {
    await inWorld(async ({ desk, answers, provider: prov, storage }) => {
      await desk.check(SOCKET, { type: "model_key_check", opId: opId(1), provider: "openrouter", apiKey: KEY });
      expect(answers).toEqual([
        {
          type: "model_result",
          opId: opId(1),
          outcome: "done",
          models: [
            { id: "vendor/model-one", name: "Model One", recommended: true },
            { id: "vendor/model-big-pro", costly: true },
          ],
          source: "live",
        },
      ]);
      expect(prov.seen.map((request) => request.what)).toEqual(["GET /api/v1/key", "GET /api/v1/models"]);
      expect(desk.frame().version).toBe(0);
      expect(storage.sql.exec("SELECT count(*) AS n FROM own_model").toArray()[0]?.n).toBe(0);
    });
  });

  it("refuses a key the provider does not take, a provider this deployment does not offer, and a busy device", async () => {
    await inWorld(async ({ desk, answers, offered: _ }) => {
      await desk.check(SOCKET, { type: "model_key_check", opId: opId(1), provider: "openrouter", apiKey: "sk-or-v1-NOT-A-REAL-KEY-0000" });
      await desk.check(SOCKET, { type: "model_key_check", opId: opId(2), provider: "openai", apiKey: KEY });
      for (let n = 3; n < 15; n += 1) {
        await desk.check(SOCKET, { type: "model_key_check", opId: opId(n), provider: "openrouter", apiKey: "sk-or-v1-NOT-A-REAL-KEY-0000" });
      }
      const codes = answers.map((frame) => (frame.type === "model_result" ? frame.code : undefined));
      expect(codes.slice(0, 2)).toEqual(["key_refused", "unavailable"]);
      expect(codes.at(-1)).toBe("busy");
      expect(JSON.stringify(answers)).not.toContain("Incorrect API key");
    });
  });

  it("keeps a key sealed, tells every device the provider and the last four characters and never the key", async () => {
    await inWorld(async ({ desk, told, answers, provider: prov, storage, logs }) => {
      await desk.set(SOCKET, {
        type: "model_set",
        opId: opId(1),
        version: 0,
        use: "key",
        provider: "openrouter",
        model: "vendor/model-one",
        apiKey: KEY,
        fallback: true,
      });
      expect(answers).toEqual([{ type: "model_result", opId: opId(1), outcome: "done" }]);
      // The one-token call went through the same path every call takes, to the provider's address.
      const tried = prov.seen.at(-1);
      expect(tried?.what).toBe("POST /api/v1/chat/completions");
      expect(JSON.parse(tried?.body ?? "{}")).toMatchObject({ model: "vendor/model-one", max_tokens: 16_384 });
      const frame = desk.frame();
      expect(frame).toMatchObject({ version: 1, use: "key", provider: "openrouter", model: "vendor/model-one", tail: "cdef", fallback: true });
      expect(told).toEqual([frame]);
      expect(JSON.stringify(frame)).not.toContain(KEY);
      expect(desk.current()).toMatchObject({ provider: "openrouter", model: "vendor/model-one", apiKey: KEY });
      // The table holds the record sealed and a few clear flags; the key is nowhere in the rows or the log.
      const rows = storage.sql.exec("SELECT * FROM own_model").toArray();
      expect(JSON.stringify(rows)).not.toContain(KEY);
      expect(Object.keys(rows[0] ?? {}).sort()).toEqual([
        "at",
        "fallback",
        "noticed",
        "problem",
        "problem_at",
        "problem_fell",
        "sealed",
        "slot",
        "use_key",
        "version",
      ]);
      const sealed = rows[0]?.sealed as ArrayBuffer;
      expect(new TextDecoder("latin1").decode(sealed)).not.toContain(KEY);
      expect(JSON.stringify(logs)).not.toContain(KEY);
      expect(JSON.stringify(logs)).not.toContain("cdef");
    });
  });

  it("refuses a new key whose one-token call fails, and keeps nothing", async () => {
    for (const [status, code] of [
      [401, "key_refused"],
      [402, "no_money"],
      [429, "rate_limited"],
      [503, "provider_down"],
      [404, "bad_model"],
    ] as const) {
      await inWorld(async ({ desk, answers, provider: prov }) => {
        prov.tryStatus = status;
        await desk.set(SOCKET, {
          type: "model_set",
          opId: opId(1),
          version: 0,
          use: "key",
          provider: "openrouter",
          model: "vendor/model-one",
          apiKey: KEY,
          fallback: true,
        });
        // A model the provider does not run for the key comes with the list that key can run (rule 905).
        const listed =
          code === "bad_model"
            ? {
                models: [
                  { id: "vendor/model-one", name: "Model One", recommended: true },
                  { id: "vendor/model-big-pro", costly: true },
                ],
                source: "live",
              }
            : {};
        expect(answers).toEqual([{ type: "model_result", opId: opId(1), outcome: "refused", code, ...listed }]);
        expect(desk.frame().version).toBe(0);
        expect(desk.current()).toBeUndefined();
      });
    }
  });

  it("refuses a stale version with the choice as it stands, a missing key, and a provider it does not offer", async () => {
    await inWorld(async ({ desk, answers, told, offered: _ }) => {
      await desk.set(SOCKET, { type: "model_set", opId: opId(1), version: 5, use: "sylo", fallback: true });
      expect(answers.at(-1)).toEqual({ type: "model_result", opId: opId(1), outcome: "refused", code: "changed" });
      expect(answers.at(-2)).toMatchObject({ type: "model_settings", version: 0 });
      await desk.set(SOCKET, { type: "model_set", opId: opId(2), version: 0, use: "key", provider: "openrouter", model: "vendor/model-one", fallback: true });
      // No key to try is no failed try: `key_refused` is the provider's answer to one.
      expect(answers.at(-1)).toMatchObject({ code: "refused" });
      await desk.set(SOCKET, { type: "model_set", opId: opId(3), version: 0, use: "key", provider: "openai", model: "gpt-x", apiKey: KEY, fallback: true });
      expect(answers.at(-1)).toMatchObject({ code: "unavailable" });
      expect(told).toEqual([]);
    });
  });

  it("limits a device's sets, and asks the devices for a session when it holds no keys", async () => {
    await inWorld(async (world) => {
      for (let n = 1; n <= 21; n += 1) {
        await world.desk.set(SOCKET, { type: "model_set", opId: opId(n), version: 0, use: "sylo", fallback: n % 2 === 0 });
      }
      expect(world.answers.at(-1)).toMatchObject({ code: "busy" });
    });
    await inWorld(
      async (world) => {
        await world.desk.set(SOCKET, { type: "model_set", opId: opId(1), version: 0, use: "sylo", fallback: true });
        expect(world.answers).toEqual([{ type: "model_result", opId: opId(1), outcome: "refused", code: "no_keys" }]);
        expect(world.rekeyed).toBe(1);
      },
      { session: false },
    );
  });

  it("keeps a stored key when Sylo's model is chosen, keeps the Fallback setting a device sends, and forgets on request", async () => {
    await inWorld(async ({ desk, provider: prov }) => {
      await desk.set(SOCKET, {
        type: "model_set",
        opId: opId(1),
        version: 0,
        use: "key",
        provider: "openrouter",
        model: "vendor/model-one",
        apiKey: KEY,
      });
      // A first connection is on the fallback unless the device says otherwise (rule 924).
      expect(desk.frame()).toMatchObject({ version: 1, use: "key", fallback: true });
      const calls = prov.seen.length;
      // The same key and model with the fallback turned off is a change of the setting alone: no call to the provider, a new version.
      await desk.set(SOCKET, { type: "model_set", opId: opId(2), version: 1, use: "key", provider: "openrouter", model: "vendor/model-one", fallback: false });
      expect(prov.seen).toHaveLength(calls);
      expect(desk.frame()).toMatchObject({ version: 2, use: "key", fallback: false });
      expect(desk.current()).toMatchObject({ fallback: false });
      // Sylo's model: the key stays reachable, no call uses it, and a frame with no setting keeps the one the person chose.
      await desk.set(SOCKET, { type: "model_set", opId: opId(3), version: 2, use: "sylo" });
      expect(desk.frame()).toMatchObject({ version: 3, use: "sylo", provider: "openrouter", tail: "cdef", model: "vendor/model-one", fallback: false });
      expect(desk.current()).toBeUndefined();
      // Choosing it again with the stored key and another model is tried once on that model, and the setting still stands.
      await desk.set(SOCKET, { type: "model_set", opId: opId(4), version: 3, use: "key", provider: "openrouter", model: "vendor/model-big-pro" });
      expect(prov.seen.at(-1)?.authorization).toBe(`Bearer ${KEY}`);
      expect(desk.current()).toMatchObject({ model: "vendor/model-big-pro", fallback: false });
      // With every key gone the next connection is a new one: the fallback is on again.
      await desk.set(SOCKET, { type: "model_set", opId: opId(5), version: 4, use: "sylo", forget: true });
      expect(desk.frame()).not.toHaveProperty("provider");
      expect(desk.frame()).not.toHaveProperty("tail");
      expect(desk.frame()).toMatchObject({ fallback: true });
    });
  });

  it("keeps a problem of their model, tells it once, and clears it by an answer; only a fresh one stands against a routine", async () => {
    await inWorld(async (world) => {
      const { desk, told } = world;
      await desk.set(SOCKET, {
        type: "model_set",
        opId: opId(1),
        version: 0,
        use: "key",
        provider: "openrouter",
        model: "vendor/model-one",
        apiKey: KEY,
        fallback: false,
      });
      told.length = 0;
      expect(desk.standing()).toEqual({ fallback: false, problem: false });
      desk.outcome({ provider: "openrouter", problem: "no_money", fellBack: false, ok: false });
      desk.outcome({ provider: "openrouter", problem: "no_money", fellBack: false, ok: false });
      expect(told).toHaveLength(1);
      expect(desk.frame()).toMatchObject({ problem: { kind: "no_money", at: world.clock, fellBack: false } });
      expect(desk.standing()).toEqual({ fallback: false, problem: true });
      world.clock += 31 * 60_000;
      expect(desk.standing()).toEqual({ fallback: false, problem: false });
      // A stop, a limit or a failure that is no fault of theirs carries no problem and is no answer: a problem that stands stays.
      desk.outcome({ provider: "openrouter", fellBack: false, ok: false });
      expect(desk.frame()).toMatchObject({ problem: { kind: "no_money" } });
      desk.outcome({ provider: "openrouter", fellBack: false, ok: true });
      expect(desk.frame()).not.toHaveProperty("problem");
      expect(told).toHaveLength(2);
      // A call that Sylo's model answered says so, and does not clear the problem.
      desk.outcome({ provider: "openrouter", problem: "refused", fellBack: true, ok: false });
      desk.outcome({ provider: "openrouter", fellBack: true, ok: false });
      expect(desk.frame()).toMatchObject({ problem: { kind: "refused", fellBack: true } });
    });
  });

  it("keeps a problem that keeps happening current, without telling the devices again, so a routine is still skipped after thirty minutes", async () => {
    await inWorld(async (world) => {
      const { desk, told } = world;
      await desk.set(SOCKET, {
        type: "model_set",
        opId: opId(1),
        version: 0,
        use: "key",
        provider: "openrouter",
        model: "vendor/model-one",
        apiKey: KEY,
        fallback: false,
      });
      told.length = 0;
      desk.outcome({ provider: "openrouter", problem: "no_money", fellBack: false, ok: false });
      expect(desk.standing()).toEqual({ fallback: false, problem: true });
      // Thirty-one minutes on, the account is still empty: the one call that was tried fails the same way.
      world.clock += 31 * 60_000;
      expect(desk.standing()).toEqual({ fallback: false, problem: false });
      desk.outcome({ provider: "openrouter", problem: "no_money", fellBack: false, ok: false });
      expect(desk.standing()).toEqual({ fallback: false, problem: true });
      expect(told).toHaveLength(1);
      // And it stays current for another thirty minutes from then.
      world.clock += 29 * 60_000;
      expect(desk.standing()).toEqual({ fallback: false, problem: true });
      world.clock += 2 * 60_000;
      expect(desk.standing()).toEqual({ fallback: false, problem: false });
    });
  });

  it("answers with the spec's first code: a provider not offered is unavailable even before the keys are asked for", async () => {
    await inWorld(
      async (world) => {
        await world.desk.set(SOCKET, {
          type: "model_set",
          opId: opId(1),
          version: 0,
          use: "key",
          provider: "openai",
          model: "gpt-x",
          apiKey: KEY,
          fallback: true,
        });
        expect(world.answers).toEqual([{ type: "model_result", opId: opId(1), outcome: "refused", code: "unavailable" }]);
        expect(world.rekeyed).toBe(0);
      },
      { session: false },
    );
  });

  it("reads as unavailable and gives no key to a call while the keys that open it are not held", async () => {
    await inWorld(async ({ desk, keys }) => {
      await desk.set(SOCKET, {
        type: "model_set",
        opId: opId(1),
        version: 0,
        use: "key",
        provider: "openrouter",
        model: "vendor/model-one",
        apiKey: KEY,
        fallback: true,
      });
      expect(desk.current()).toBeDefined();
      keys.dropKeys();
      desk.dropped();
      expect(desk.frame()).toEqual({ type: "model_settings", version: 1, unavailable: true, offered: ["openrouter"] });
      expect(desk.current()).toBeUndefined();
      // What the clear columns say still holds, for a routine judged before anything is released.
      expect(desk.standing()).toEqual({ fallback: true, problem: false });
    });
  });

  it("gives no key to a call for a provider the deployment no longer offers", async () => {
    await inWorld(async (world) => {
      await world.desk.set(SOCKET, {
        type: "model_set",
        opId: opId(1),
        version: 0,
        use: "key",
        provider: "openrouter",
        model: "vendor/model-one",
        apiKey: KEY,
        fallback: true,
      });
      world.offered = [];
      expect(world.desk.current()).toBeUndefined();
    });
  });
  it("lists again with the stored key when a check names no key, and never sends the key back", async () => {
    await inWorld(async ({ desk, answers, provider: prov }) => {
      // With no key stored the list is the public one (rule 904), asked with no credential at all.
      await desk.check(SOCKET, { type: "model_key_check", opId: opId(1), provider: "openrouter" });
      expect(answers.at(-1)).toMatchObject({ type: "model_result", opId: opId(1), outcome: "done", source: "public" });
      expect(prov.seen.every((request) => request.authorization === null)).toBe(true);
      await desk.set(SOCKET, { type: "model_set", opId: opId(2), version: 0, use: "key", provider: "openrouter", model: "vendor/model-one", apiKey: KEY });
      prov.seen.length = 0;
      await desk.check(SOCKET, { type: "model_key_check", opId: opId(3), provider: "openrouter" });
      expect(answers.at(-1)).toMatchObject({ type: "model_result", opId: opId(3), outcome: "done", source: "live" });
      expect(prov.seen.every((request) => request.authorization === `Bearer ${KEY}`)).toBe(true);
      expect(JSON.stringify(answers)).not.toContain(KEY);
    });
  });

  it("keeps a connection for each provider, switches between them with no key typed again, and removes one with its key (rule 928)", async () => {
    await inWorld(async (world) => {
      const { desk, provider: prov, storage, told } = world;
      world.offered = ["openrouter", "anthropic"];
      await desk.set(SOCKET, { type: "model_set", opId: opId(1), version: 0, use: "key", provider: "openrouter", model: "vendor/model-one", apiKey: KEY });
      await desk.set(SOCKET, {
        type: "model_set",
        opId: opId(2),
        version: 1,
        use: "key",
        provider: "anthropic",
        model: "claude-sonnet-5-5",
        apiKey: ANTHROPIC_KEY,
      });
      // Anthropic's own key went in its own header, to its own address.
      expect(prov.seen.filter((request) => request.host === "api.anthropic.com" && request.what.startsWith("POST"))).toHaveLength(1);
      expect(desk.frame()).toMatchObject({
        version: 2,
        use: "key",
        provider: "anthropic",
        tail: "cdef",
        model: "claude-sonnet-5-5",
        connections: [
          { ...SYLO_ROW, answering: false },
          {
            provider: "openrouter",
            name: "OpenRouter",
            model: "vendor/model-one",
            tail: "cdef",
            state: "ok",
            line: "Connected",
            lastOk: world.clock,
            answering: false,
          },
          {
            provider: "anthropic",
            name: "Claude",
            model: "claude-sonnet-5-5",
            tail: "cdef",
            state: "ok",
            line: "Connected",
            lastOk: world.clock,
            answering: true,
          },
        ],
      });
      expect(desk.current()).toMatchObject({ provider: "anthropic", apiKey: ANTHROPIC_KEY });
      // Back to the other one: the key stays where it is, nothing is asked of the provider, and the answer is theirs again.
      const calls = prov.seen.length;
      await desk.set(SOCKET, { type: "model_set", opId: opId(3), version: 2, use: "key", provider: "openrouter", model: "vendor/model-one" });
      expect(prov.seen).toHaveLength(calls);
      expect(desk.current()).toMatchObject({ provider: "openrouter", apiKey: KEY });
      // Sylo's model answers, and both stay saved.
      await desk.set(SOCKET, { type: "model_set", opId: opId(4), version: 3, use: "sylo" });
      const rows = desk.frame().connections ?? [];
      expect(rows.map((row) => [row.provider, row.answering])).toEqual([
        ["sylo", true],
        ["openrouter", false],
        ["anthropic", false],
      ]);
      expect(desk.current()).toBeUndefined();
      // Removing one connection takes its key and its note, and nothing else; the key is not in the table in the clear.
      told.length = 0;
      await desk.set(SOCKET, { type: "model_set", opId: opId(5), version: 4, use: "sylo", forget: "anthropic" });
      expect((desk.frame().connections ?? []).map((row) => row.provider)).toEqual(["sylo", "openrouter"]);
      expect(
        storage.sql
          .exec("SELECT provider FROM own_connection")
          .toArray()
          .map((row) => row.provider),
      ).toEqual(["openrouter"]);
      expect(told).toHaveLength(1);
      // Another provider can be removed in the same stroke as one is chosen; the one chosen cannot be.
      await desk.set(SOCKET, {
        type: "model_set",
        opId: opId(6),
        version: 5,
        use: "key",
        provider: "anthropic",
        model: "claude-sonnet-5-5",
        apiKey: ANTHROPIC_KEY,
        forget: "openrouter",
      });
      expect((desk.frame().connections ?? []).map((row) => [row.provider, row.answering])).toEqual([
        ["sylo", false],
        ["anthropic", true],
      ]);
      await desk.set(SOCKET, { type: "model_set", opId: opId(7), version: 6, use: "sylo", forget: true });
      expect(desk.frame().connections).toEqual([SYLO_ROW]);
      expect(desk.frame()).not.toHaveProperty("provider");
      expect(JSON.stringify(told)).not.toContain(KEY);
      expect(JSON.stringify(told)).not.toContain(ANTHROPIC_KEY);
    });
  });

  it("says how each connection stands in words a screen can show, and when it last went through (rule 927)", async () => {
    await inWorld(async (world) => {
      const { desk, provider: prov } = world;
      world.offered = ["openrouter", "anthropic"];
      await desk.set(SOCKET, { type: "model_set", opId: opId(1), version: 0, use: "key", provider: "openrouter", model: "vendor/model-one", apiKey: KEY });
      await desk.set(SOCKET, {
        type: "model_set",
        opId: opId(2),
        version: 1,
        use: "key",
        provider: "anthropic",
        model: "claude-sonnet-5-5",
        apiKey: ANTHROPIC_KEY,
      });
      const rowOf = (name: string) => desk.frame().connections?.find((row) => row.provider === name);
      const connectedAt = world.clock;
      // Trouble on the one answering reads as its state, and the other is untouched.
      world.clock += 60_000;
      for (const [kind, state, line] of [
        ["refused", "key_expired", "Key expired"],
        ["no_money", "billing", "There's a billing issue"],
        ["rate_limited", "busy", "Busy right now"],
        ["overloaded", "busy", "Busy right now"],
        ["bad_model", "model_gone", "That model is gone"],
        ["down", "disconnected", "Got disconnected"],
      ] as const) {
        desk.outcome({ provider: "anthropic", problem: kind, fellBack: true, ok: false });
        expect(rowOf("anthropic")).toMatchObject({ state, line, lastOk: connectedAt });
        expect(rowOf("openrouter")).toMatchObject({ state: "ok" });
        expect(desk.frame().connections?.some((row) => JSON.stringify(row).includes(kind))).toBe(false);
      }
      // A call that goes through puts it right and says when.
      world.clock += 60_000;
      desk.outcome({ provider: "anthropic", fellBack: false, ok: true });
      expect(rowOf("anthropic")).toMatchObject({ state: "ok", line: "Connected", lastOk: world.clock });
      // Asking again with the stored key: a key the provider has stopped taking reads as expired, with no problem of the answering model's.
      prov.takes.delete(KEY);
      world.clock += 6 * 60_000;
      await desk.check(SOCKET, { type: "model_key_check", opId: opId(3), provider: "openrouter" });
      expect(rowOf("openrouter")).toMatchObject({ state: "key_expired", line: "Key expired", lastOk: connectedAt });
      // A list that comes back proves the key is read and nothing of what a call needs, so it never says Connected, and trouble that stands stays until a call
      // goes through (rule 927). The list is served from the memory the second time, and that says nothing either.
      prov.takes.add(KEY);
      await desk.check(SOCKET, { type: "model_key_check", opId: opId(4), provider: "openrouter" });
      await desk.check(SOCKET, { type: "model_key_check", opId: opId(5), provider: "openrouter" });
      expect(rowOf("openrouter")).toMatchObject({ state: "key_expired", lastOk: connectedAt });
      world.clock += 60_000;
      desk.outcome({ provider: "openrouter", fellBack: false, ok: true });
      expect(rowOf("openrouter")).toMatchObject({ state: "ok", lastOk: world.clock });
      // "Last worked" is written at most every five minutes, so a busy loop is not a stream of writes.
      desk.outcome({ provider: "anthropic", fellBack: false, ok: true });
      const before = rowOf("anthropic")?.lastOk;
      expect(before).toBe(world.clock);
      world.clock += 60_000;
      desk.outcome({ provider: "anthropic", fellBack: false, ok: true });
      expect(rowOf("anthropic")?.lastOk).toBe(before);
    });
  });

  it("gives the list before a key from the public catalogue, in the provider's own ids, newest first, asked with no credential (rule 904)", async () => {
    await inWorld(async (world) => {
      const { desk, answers, provider: prov } = world;
      world.offered = ["openrouter", "anthropic", "openai"];
      await desk.check(SOCKET, { type: "model_key_check", opId: opId(1), provider: "anthropic" });
      expect(answers.at(-1)).toEqual({
        type: "model_result",
        opId: opId(1),
        outcome: "done",
        source: "public",
        // The balanced model, not the newest and not the dearest, is the one to start with.
        models: [
          { id: "claude-haiku-5-5", name: "Claude Haiku 5.5" },
          { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", recommended: true },
          { id: "claude-opus-5", name: "Claude Opus 5", costly: true },
        ],
      });
      expect(prov.seen.map((request) => request.authorization)).toEqual([null]);
      // Kept five minutes in memory, like a key's list; asking again makes no request, and another provider's list is cut from the same catalogue.
      await desk.check(SOCKET, { type: "model_key_check", opId: opId(2), provider: "anthropic" });
      expect(prov.seen).toHaveLength(1);
      await desk.check(SOCKET, { type: "model_key_check", opId: opId(4), provider: "openai" });
      expect(answers.at(-1)).toMatchObject({ outcome: "done", source: "public", models: [{ id: "gpt-x", recommended: true }] });
      // The catalogue cannot be had: nothing is invented.
      world.clock += 6 * 60_000;
      prov.publicStatus = 503;
      await desk.check(SOCKET, { type: "model_key_check", opId: opId(3), provider: "anthropic" });
      expect(answers.at(-1)).toEqual({ type: "model_result", opId: opId(3), outcome: "refused", code: "provider_down" });
    });
  });

  it("keeps a key's list for five minutes in memory and asks the provider again after", async () => {
    await inWorld(async (world) => {
      const { desk, provider: prov } = world;
      const ask = (n: number) => desk.check(SOCKET, { type: "model_key_check", opId: opId(n), provider: "openrouter", apiKey: KEY });
      await ask(1);
      const first = prov.seen.length;
      await ask(2);
      expect(prov.seen).toHaveLength(first);
      world.clock += 4 * 60_000;
      await ask(3);
      expect(prov.seen).toHaveLength(first);
      // Another key is another list.
      await desk.check(SOCKET, { type: "model_key_check", opId: opId(4), provider: "openrouter", apiKey: OTHER_KEY });
      expect(prov.seen.length).toBeGreaterThan(first);
      const second = prov.seen.length;
      world.clock += 2 * 60_000;
      await ask(5);
      expect(prov.seen.length).toBeGreaterThan(second);
      // The cache is dropped with the keys.
      const third = prov.seen.length;
      desk.dropped();
      await ask(6);
      expect(prov.seen.length).toBeGreaterThan(third);
    });
  });

  it("tells the chat once an episode when Sylo's model takes over, and quietly when theirs answers again", async () => {
    await inWorld(async (world) => {
      const { desk, said } = world;
      await desk.set(SOCKET, { type: "model_set", opId: opId(1), version: 0, use: "key", provider: "openrouter", model: "vendor/model-one", apiKey: KEY });
      // Nothing took over: the failed turn tells it, not the chat.
      desk.outcome({ provider: "openrouter", problem: "no_money", fellBack: false, ok: false });
      expect(said).toEqual([]);
      // Sylo's model takes over: one line, however many calls and whatever kind follows.
      desk.outcome({ provider: "openrouter", problem: "no_money", fellBack: true, ok: false });
      desk.outcome({ provider: "openrouter", problem: "no_money", fellBack: true, ok: false });
      desk.outcome({ provider: "openrouter", problem: "overloaded", fellBack: true, ok: false });
      expect(said).toEqual(["Having trouble reaching OpenRouter (out of credits). Falling back to Sylo for now."]);
      // Theirs answers: the problem is gone, and one quiet line says so.
      desk.outcome({ provider: "openrouter", fellBack: false, ok: true });
      expect(said).toHaveLength(2);
      expect(said[1]).toBe("OpenRouter is answering again.");
      desk.outcome({ provider: "openrouter", fellBack: false, ok: true });
      expect(said).toHaveLength(2);
      // The next failure is a new episode.
      desk.outcome({ provider: "openrouter", problem: "refused", fellBack: true, ok: false });
      expect(said[2]).toBe("Having trouble reaching OpenRouter (wrong key). Falling back to Sylo for now.");
    });
  });

  it("says nothing of an episode when recovering from one that was never told", async () => {
    await inWorld(async (world) => {
      const { desk, said } = world;
      await desk.set(SOCKET, { type: "model_set", opId: opId(1), version: 0, use: "key", provider: "openrouter", model: "vendor/model-one", apiKey: KEY });
      desk.outcome({ provider: "openrouter", problem: "down", fellBack: false, ok: false });
      desk.outcome({ provider: "openrouter", fellBack: false, ok: true });
      expect(said).toEqual([]);
    });
  });

  it("keeps the Fallback setting a record holds, and reads a record that held false as false (rule 924)", async () => {
    await inWorld(async ({ desk }) => {
      await desk.set(SOCKET, {
        type: "model_set",
        opId: opId(1),
        version: 0,
        use: "key",
        provider: "openrouter",
        model: "vendor/model-one",
        apiKey: KEY,
        fallback: false,
      });
      expect(desk.frame()).toMatchObject({ fallback: false });
      expect(desk.standing()).toEqual({ fallback: false, problem: false });
      expect(desk.current()).toMatchObject({ fallback: false });
    });
  });

  it("marks a connection Connected only by a call that went through, never by a list, and trouble with the key or the money stands until one does (M1)", async () => {
    await inWorld(async (world) => {
      const { desk, provider: prov } = world;
      await desk.set(SOCKET, { type: "model_set", opId: opId(1), version: 0, use: "key", provider: "openrouter", model: "vendor/model-one", apiKey: KEY });
      const state = () => desk.frame().connections?.find((row) => row.provider === "openrouter")?.state;
      const ask = (n: number) => desk.check(SOCKET, { type: "model_key_check", opId: opId(n), provider: "openrouter" });
      // A call met an empty account. A list of models does not say the account can pay.
      desk.outcome({ provider: "openrouter", problem: "no_money", fellBack: true, ok: false });
      expect(state()).toBe("billing");
      world.clock += 6 * 60_000;
      await ask(2);
      expect(world.answers.at(-1)).toMatchObject({ outcome: "done", source: "live" });
      expect(state()).toBe("billing");
      // Nor does one served from the memory a minute later.
      const before = prov.seen.length;
      world.clock += 60_000;
      await ask(3);
      expect(prov.seen).toHaveLength(before);
      expect(state()).toBe("billing");
      // A pace, or a provider out of reach, met by a list does not hide the empty account.
      world.clock += 6 * 60_000;
      prov.listStatus = 429;
      await ask(4);
      expect(state()).toBe("billing");
      world.clock += 6 * 60_000;
      prov.listStatus = 503;
      await ask(5);
      expect(state()).toBe("billing");
      // A key the provider has stopped taking is told at once, whatever stood.
      world.clock += 6 * 60_000;
      prov.listStatus = 401;
      await ask(6);
      expect(state()).toBe("key_expired");
      // And a list that comes back again changes nothing: only a call that goes through puts it right.
      world.clock += 6 * 60_000;
      prov.listStatus = 200;
      await ask(7);
      expect(state()).toBe("key_expired");
      desk.outcome({ provider: "openrouter", fellBack: false, ok: true });
      expect(state()).toBe("ok");
    });
  });

  it("lets a list say a provider is out of reach when nothing worse stands, and not that it is well (M1)", async () => {
    await inWorld(async (world) => {
      const { desk, provider: prov } = world;
      await desk.set(SOCKET, { type: "model_set", opId: opId(1), version: 0, use: "key", provider: "openrouter", model: "vendor/model-one", apiKey: KEY });
      const state = () => desk.frame().connections?.find((row) => row.provider === "openrouter")?.state;
      world.clock += 6 * 60_000;
      prov.listStatus = 503;
      await desk.check(SOCKET, { type: "model_key_check", opId: opId(2), provider: "openrouter" });
      expect(state()).toBe("disconnected");
      world.clock += 6 * 60_000;
      prov.listStatus = 200;
      await desk.check(SOCKET, { type: "model_key_check", opId: opId(3), provider: "openrouter" });
      expect(state()).toBe("disconnected");
    });
  });

  it("does not keep a public stand-in list as the key's own list, nor let it stand for the key being well (E17)", async () => {
    await inWorld(async (world) => {
      const { desk, answers, provider: prov } = world;
      const ask = (n: number) => desk.check(SOCKET, { type: "model_key_check", opId: opId(n), provider: "openrouter", apiKey: KEY });
      prov.listStatus = 503;
      await ask(1);
      expect(answers.at(-1)).toMatchObject({ outcome: "done", source: "public" });
      // The provider is back a moment later. A stand-in kept as the key's list would be served now, as live, for five minutes.
      prov.listStatus = 200;
      world.clock += 60_000;
      const before = prov.seen.length;
      await ask(2);
      expect(prov.seen.length).toBeGreaterThan(before);
      expect(answers.at(-1)).toMatchObject({
        outcome: "done",
        source: "live",
        models: [
          { id: "vendor/model-one", name: "Model One", recommended: true },
          { id: "vendor/model-big-pro", costly: true },
        ],
      });
    });
  });

  it("asks the devices for a session when a list with the stored key is asked for while the keys are not held (M6)", async () => {
    await inWorld(async (world) => {
      const { desk, keys, provider: prov, answers } = world;
      world.offered = ["openrouter", "anthropic"];
      await desk.set(SOCKET, { type: "model_set", opId: opId(1), version: 0, use: "key", provider: "openrouter", model: "vendor/model-one", apiKey: KEY });
      keys.dropKeys();
      desk.dropped();
      prov.seen.length = 0;
      world.rekeyed = 0;
      // The connection is there but cannot be opened: no list is invented, and nothing is asked of any provider.
      await desk.check(SOCKET, { type: "model_key_check", opId: opId(2), provider: "openrouter" });
      expect(answers.at(-1)).toEqual({ type: "model_result", opId: opId(2), outcome: "refused", code: "no_keys" });
      expect(world.rekeyed).toBe(1);
      expect(prov.seen).toEqual([]);
      // A provider the person never connected has no key to wait for: the list before a key, as ever.
      await desk.check(SOCKET, { type: "model_key_check", opId: opId(3), provider: "anthropic" });
      expect(answers.at(-1)).toMatchObject({ outcome: "done", source: "public" });
      // A key typed in the frame needs no session.
      await desk.check(SOCKET, { type: "model_key_check", opId: opId(4), provider: "openrouter", apiKey: KEY });
      expect(answers.at(-1)).toMatchObject({ outcome: "done", source: "live" });
    });
  });

  it("lets a background call fail quietly: no line in the chat, and an episode a reply opened keeps its words (rule 924)", async () => {
    await inWorld(async (world) => {
      const { desk, said } = world;
      await desk.set(SOCKET, { type: "model_set", opId: opId(1), version: 0, use: "key", provider: "openrouter", model: "vendor/model-one", apiKey: KEY });
      const row = () => desk.frame().connections?.find((each) => each.provider === "openrouter")?.state;
      // A quick reply's call or the memory sweep fails on their key with nothing to take over: it is noted, and nothing is said.
      desk.outcome({ provider: "openrouter", problem: "no_money", fellBack: false, background: true, ok: false });
      expect(said).toEqual([]);
      expect(row()).toBe("billing");
      expect(desk.frame()).toMatchObject({ problem: { kind: "no_money", fellBack: false } });
      // A reply that fell back to Sylo's model is the one that tells the chat, once.
      desk.outcome({ provider: "openrouter", problem: "no_money", fellBack: true, ok: false });
      expect(said).toEqual(["Having trouble reaching OpenRouter (out of credits). Falling back to Sylo for now."]);
      // A background call that fails after that, of whatever kind, changes neither what the episode says nor the chat.
      desk.outcome({ provider: "openrouter", problem: "down", fellBack: false, background: true, ok: false });
      expect(said).toHaveLength(1);
      expect(desk.frame()).toMatchObject({ problem: { kind: "no_money", fellBack: true } });
      expect(row()).toBe("disconnected");
    });
  });

  it("keeps the most a model writes when the provider's list says, and asks the connect call for what a turn will (M2)", async () => {
    await inWorld(async (world) => {
      const { desk, provider: prov } = world;
      world.offered = ["openrouter", "anthropic"];
      prov.anthropicMax = 4_096;
      await desk.set(SOCKET, {
        type: "model_set",
        opId: opId(1),
        version: 0,
        use: "key",
        provider: "anthropic",
        model: "claude-sonnet-5-5",
        apiKey: ANTHROPIC_KEY,
      });
      const tried = prov.seen.findLast((request) => request.what.startsWith("POST"));
      expect(JSON.parse(tried?.body ?? "{}")).toMatchObject({ model: "claude-sonnet-5-5", max_tokens: 4_096 });
      expect(desk.current()?.maxOutput).toBe(4_096);
      // It is kept sealed with the key, and nothing a device is told carries it.
      desk.dropped();
      expect(desk.current()?.maxOutput).toBe(4_096);
      expect(holds(JSON.stringify([desk.frame(), ...world.told, ...world.answers]), "4096")).toBe(false);
      // A list that says nothing leaves it unknown, and the call asks for the safe figure.
      await desk.set(SOCKET, { type: "model_set", opId: opId(2), version: 1, use: "sylo", forget: "anthropic" });
      prov.anthropicMax = undefined;
      world.clock += 6 * 60_000;
      await desk.set(SOCKET, {
        type: "model_set",
        opId: opId(3),
        version: 2,
        use: "key",
        provider: "anthropic",
        model: "claude-sonnet-5-5",
        apiKey: ANTHROPIC_KEY,
      });
      const again = prov.seen.findLast((request) => request.what.startsWith("POST"));
      expect(JSON.parse(again?.body ?? "{}")).toMatchObject({ max_tokens: 8_192 });
      expect(desk.current()?.maxOutput).toBeUndefined();
    });
  });

  it("keeps the told-episode flag across a new desk over the same storage (restart)", async () => {
    await inWorld(async (world) => {
      const { desk, said } = world;
      await desk.set(SOCKET, { type: "model_set", opId: opId(1), version: 0, use: "key", provider: "openrouter", model: "vendor/model-one", apiKey: KEY });
      desk.outcome({ provider: "openrouter", problem: "no_money", fellBack: true, ok: false });
      expect(said).toHaveLength(1);
      const said2: string[] = [];
      const again = new OwnModelDesk({
        storage: world.storage,
        keys: world.keys,
        log: () => undefined,
        offered: () => ["openrouter"],
        fetch: world.provider.fetch,
        now: () => world.clock + 120_000,
        broadcast: () => undefined,
        sendTo: () => undefined,
        rekey: () => undefined,
        say: (text) => said2.push(text),
      });
      again.outcome({ provider: "openrouter", problem: "overloaded", fellBack: true, ok: false });
      again.outcome({ provider: "openrouter", problem: "no_money", fellBack: true, ok: false });
      expect(said2).toEqual([]);
      again.outcome({ provider: "openrouter", fellBack: false, ok: true });
      expect(said2).toEqual(["OpenRouter is answering again."]);
    });
  });

  it("reads a sealed minor-98 record (one key) as one connection, keeps its Fallback setting, and lets its key be forgotten", async () => {
    await inWorld(async (world) => {
      const { desk } = world;
      // A made-up key, put together here so no whole key stands in the source.
      const madeUp = ["sk", "proj", "OLDKEY", "WXYZ"].join("-");
      const old = { use: "key", provider: "openai", model: "gpt-5", apiKey: madeUp, fallback: false };
      const ctx = { use: "record", scope: "core", kind: "model-settings", id: "model-settings", version: 3 } as const;
      const sealed = world.keys.seal(ctx as never, new TextEncoder().encode(JSON.stringify(old)));
      world.storage.sql.exec("INSERT INTO own_model (slot, version, at, use_key, fallback, sealed) VALUES (1, 3, 1, 1, 0, ?)", sealed.slice().buffer);
      world.offered = ["openrouter", "openai"] as never;
      const frame = desk.frame();
      // The setting the person made is the one that stands: the record held `false`, so Sylo's model does not take over for them.
      expect(frame).toMatchObject({ version: 3, use: "key", provider: "openai", tail: "WXYZ", model: "gpt-5", fallback: false });
      expect(JSON.stringify(frame)).not.toContain("OLDKEY");
      expect(desk.current()).toMatchObject({ provider: "openai", model: "gpt-5", fallback: false });
      expect(desk.standing()).toEqual({ fallback: false, problem: false });
      await desk.set(SOCKET, { type: "model_set", opId: opId(2), version: 3, use: "sylo", forget: "openai" });
      const read = desk.read();
      expect(read.state === "set" && read.record.connections).toEqual([]);
      expect(JSON.stringify([...world.told, ...world.answers, ...world.logs])).not.toContain("OLDKEY");
      // The sealed blob of the new version no longer opens to the key.
      const row = world.storage.sql.exec("SELECT version, sealed FROM own_model").toArray()[0];
      const opened = new TextDecoder().decode(world.keys.open({ ...ctx, version: Number(row?.version) } as never, new Uint8Array(row?.sealed as ArrayBuffer)));
      expect(opened).not.toContain("OLDKEY");
    });
  });

  it("answers with Sylo's model when the saved provider is no longer offered and the Fallback is on, and fails the call when it is off (N1)", async () => {
    await inWorld(async (world) => {
      const { desk } = world;
      await desk.set(SOCKET, { type: "model_set", opId: opId(1), version: 0, use: "key", provider: "openrouter", model: "vendor/model-one", apiKey: KEY });
      expect(desk.current()).toBeDefined();
      world.offered = [] as never;
      // Fallback on (the default): Sylo's model answers, the row says so, and the connection is not shown as Connected.
      expect(desk.current()).toBeUndefined();
      let rows = desk.frame().connections ?? [];
      expect(rows.find((row) => row.provider === "sylo")).toMatchObject({ answering: true });
      expect(rows.find((row) => row.provider === "openrouter")).toMatchObject({ state: "disconnected", line: "Got disconnected", answering: false });
      // Fallback off (set while it is offered): nothing goes to Sylo's providers; the call is theirs and fails, with no key in it.
      world.offered = ["openrouter"];
      const stored = desk.frame();
      await desk.set(SOCKET, {
        type: "model_set",
        opId: opId(2),
        version: stored.version,
        use: "key",
        provider: "openrouter",
        model: "vendor/model-one",
        fallback: false,
      });
      world.offered = [] as never;
      const current = desk.current();
      expect(current).toMatchObject({ provider: "openrouter", fallback: false, unoffered: true, apiKey: "" });
      rows = desk.frame().connections ?? [];
      expect(rows.find((row) => row.provider === "sylo")).toMatchObject({ answering: false });
      expect(rows.find((row) => row.provider === "openrouter")).toMatchObject({ state: "disconnected", answering: true });
      expect(JSON.stringify(desk.frame())).not.toContain(KEY);
      await desk.check(SOCKET, { type: "model_key_check", opId: opId(3), provider: "anthropic" });
      expect(world.answers.at(-1)).toMatchObject({ outcome: "refused", code: "unavailable" });
    });
  });
});
