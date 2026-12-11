// The embedder in workerd: built from env, posting through a fetch that is mocked, and never letting the key or the words reach an error.
import { env } from "cloudflare:workers";
import { INDEX_DIM } from "@sylo/loop/memory-index";
import { describe, expect, test } from "vitest";
import {
  assertPrivateEmbedding,
  DEFAULT_EMBEDDING_MODEL,
  EMBED_BATCH,
  type EmbedEnv,
  EmbedError,
  type EmbedFetch,
  embedderFromEnv,
  embeddingsBody,
} from "./embed.ts";
import type { HomeGateway } from "./home-gateway.ts";
import { PrivacyOptionsError } from "./request.ts";
import type { SpendGuard } from "./spend.ts";

const KEY = "sk-or-test-key";
const WITH_KEY: EmbedEnv = { MODEL_BASE_URL: env.MODEL_BASE_URL, OPENROUTER_API_KEY: KEY };
const vector = (seed: number): number[] => Array.from({ length: INDEX_DIM }, (_, at) => Math.sin(seed + at));

function answer(count: number, usage: unknown = { prompt_tokens: 10, cost: 0.0000002 }): Response {
  return Response.json({
    object: "list",
    data: Array.from({ length: count }, (_, index) => ({ object: "embedding", index, embedding: vector(index) })).reverse(),
    usage,
  });
}

function provider(reply: () => Response | Promise<Response>): {
  readonly send: EmbedFetch;
  readonly sent: { url: string; headers: Headers; body: Record<string, unknown> }[];
} {
  const sent: { url: string; headers: Headers; body: Record<string, unknown> }[] = [];
  return {
    sent,
    send: async (url, init) => {
      sent.push({ url, headers: new Headers(init.headers), body: JSON.parse(String(init.body)) as Record<string, unknown> });
      return await reply();
    },
  };
}

function ledger(allows = true): SpendGuard & { readonly booked: [number, number | undefined][] } {
  const booked: [number, number | undefined][] = [];
  return { allows: () => allows, record: (usd, calls) => void booked.push([usd, calls]), booked };
}

function build(send: EmbedFetch, guard?: SpendGuard, over: EmbedEnv = WITH_KEY) {
  const built = embedderFromEnv(over, send, undefined, guard);
  if (built === undefined) {
    throw new Error("expected an embedder");
  }
  return built;
}

/** A headline cut by UTF-16 units in the middle of an emoji: it ends in a lone surrogate. */
const CUT = "a headline cut \u{1F994}".slice(0, -1);
/** U+FFFD, what that half character is sent as. */
const REPLACED = String.fromCharCode(0xfffd);

/** Whether each text is well formed, so a failing check shows no lone surrogate (which the test runner can't carry back from workerd). */
function wellFormed(texts: unknown): boolean[] {
  return Array.isArray(texts) ? texts.map((text) => typeof text === "string" && text.isWellFormed()) : [];
}

async function failure(call: Promise<unknown>): Promise<unknown> {
  return await call.then(
    () => undefined,
    (reason: unknown) => reason,
  );
}

describe("the embedder", () => {
  test("is built only with an endpoint and a key", () => {
    expect(embedderFromEnv({}, provider(() => answer(1)).send)).toBeUndefined();
    expect(embedderFromEnv({ MODEL_BASE_URL: env.MODEL_BASE_URL }, provider(() => answer(1)).send)).toBeUndefined();
    expect(build(provider(() => answer(1)).send).model).toBe(DEFAULT_EMBEDDING_MODEL);
    expect(build(provider(() => answer(1)).send, undefined, { ...WITH_KEY, EMBEDDING_MODEL_ID: "baai/bge-m3" }).model).toBe("baai/bge-m3");
  });

  test("sends the texts with zero-retention routing, the dimension and no identifier, and returns the vectors in order", async () => {
    const reply = provider(() => answer(2));
    const done = await build(reply.send).embed(["first", "second"]);
    const [sent] = reply.sent;
    expect(sent?.url).toMatch(/\/embeddings$/u);
    expect(sent?.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(sent?.body).toEqual({
      model: DEFAULT_EMBEDDING_MODEL,
      input: ["first", "second"],
      dimensions: INDEX_DIM,
      encoding_format: "float",
      provider: { data_collection: "deny", zdr: true, require_parameters: true },
    });
    expect(done.vectors).toHaveLength(2);
    expect(done.vectors[0]?.[3]).toBeCloseTo(vector(0)[3] ?? 0, 5);
    expect(done.vectors[1]?.[3]).toBeCloseTo(vector(1)[3] ?? 0, 5);
    expect(done.tokens).toBe(10);
  });

  test("refuses a body that allows retention or names the person", () => {
    const body = embeddingsBody("m/x", ["a"]);
    expect(() => assertPrivateEmbedding(body)).not.toThrow();
    expect(() => assertPrivateEmbedding({ ...body, provider: { zdr: false, data_collection: "deny" } as never })).toThrow(PrivacyOptionsError);
    expect(() => assertPrivateEmbedding({ ...body, user: "person-1" } as never)).toThrow(PrivacyOptionsError);
  });

  test("books what the provider said it cost, and a lost call at an estimate", async () => {
    const guard = ledger();
    await build(provider(() => answer(1)).send, guard).embed(["hello there"]);
    expect(guard.booked).toEqual([[0.0000002, 1]]);
    const lost = ledger();
    const reason = await failure(build(provider(() => new Response("x", { status: 503 })).send, lost).embed(["hello there"]));
    expect(reason).toBeInstanceOf(EmbedError);
    expect((reason as EmbedError).code).toBe("unavailable");
    expect(lost.booked).toHaveLength(1);
    expect(lost.booked[0]?.[0]).toBeGreaterThan(0);
  });

  test("books nothing for a refusal made before any work, and never sends past the day's limit", async () => {
    const busy = ledger();
    expect(((await failure(build(provider(() => new Response("x", { status: 429 })).send, busy).embed(["a b"]))) as EmbedError).code).toBe("busy");
    expect(busy.booked).toEqual([]);
    const reply = provider(() => answer(1));
    expect(((await failure(build(reply.send, ledger(false)).embed(["a b"]))) as EmbedError).code).toBe("day_limit");
    expect(reply.sent).toEqual([]);
  });

  test("refuses empty input, too many texts and an answer of the wrong shape, with a message that holds no word", async () => {
    const built = build(provider(() => answer(1)).send);
    expect(((await failure(built.embed([]))) as EmbedError).code).toBe("invalid");
    expect(((await failure(built.embed(Array.from({ length: EMBED_BATCH + 1 }, () => "x")))) as EmbedError).code).toBe("too_large");
    const short = build(provider(() => Response.json({ data: [{ index: 0, embedding: [1, 2, 3] }], usage: {} })).send);
    const reason = (await failure(short.embed(["secret words here"]))) as EmbedError;
    expect(reason.code).toBe("unavailable");
    expect(`${reason.message} ${String(reason.cause)}`).not.toContain("secret");
    expect(reason.message).not.toContain(KEY);
  });

  test("sends a text cut in half a character with U+FFFD in its place, never a lone surrogate", async () => {
    const reply = provider(() => answer(1));
    await build(reply.send).embed([CUT]);
    expect(wellFormed(reply.sent[0]?.body.input)).toEqual([true]);
    expect(reply.sent[0]?.body.input).toEqual([`a headline cut ${REPLACED}`]);
  });
});

describe("the embedder at home", () => {
  function home(reply: () => Response = () => Response.json({ vectors: [vector(0)] })) {
    const calls: { readonly role: string; readonly body: unknown }[] = [];
    const gateway: HomeGateway = {
      call: async (input) => {
        calls.push({ role: input.role, body: JSON.parse(new TextDecoder().decode(input.body)) });
        return reply();
      },
    };
    return { embedder: build(provider(() => answer(1)).send, undefined, { HOME_GATEWAY: gateway }), calls };
  }

  test("refuses on the computer, with the cloud's codes, what the cloud's embedder refuses, and nothing crosses the tunnel", async () => {
    const { embedder, calls } = home();
    expect(((await failure(embedder.embed([]))) as EmbedError).code).toBe("invalid");
    expect(((await failure(embedder.embed(["a text", ""]))) as EmbedError).code).toBe("invalid");
    expect(((await failure(embedder.embed(Array.from({ length: EMBED_BATCH + 1 }, () => "a text")))) as EmbedError).code).toBe("too_large");
    expect(calls).toEqual([]);
  });

  test("asks the gateway's embedding row for well-formed texts alone, and returns its vectors", async () => {
    const { embedder, calls } = home();
    const done = await embedder.embed([CUT]);
    expect(wellFormed((calls[0]?.body as { readonly input?: unknown } | undefined)?.input)).toEqual([true]);
    expect(calls).toEqual([{ role: "embedding", body: { input: [`a headline cut ${REPLACED}`] } }]);
    expect(done.vectors).toHaveLength(1);
    expect(done.vectors[0]?.[3]).toBeCloseTo(vector(0)[3] ?? 0, 5);
  });
});
