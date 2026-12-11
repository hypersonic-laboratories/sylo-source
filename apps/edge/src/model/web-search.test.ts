// The search adapter in workerd: built from the Worker's env, posting through a fetch that's mocked, and never letting the key or the
// provider's words reach what the model sees.
import { env } from "cloudflare:workers";
import { CommandError } from "@sylo/cli/command";
import type { SearchRequest } from "@sylo/cli/context";
import { afterEach, describe, expect, test, vi } from "vitest";
import { citations, SEARCH_FEE_USD, type SearchEnv, type SearchFetch, SearchRequestError, searchFromEnv } from "./web-search.ts";

const KEY = "sk-or-test-key";
const RUN = new AbortController().signal;
const REQUEST: SearchRequest = { query: "opening hours Museo del Prado", limit: 5, sites: [] };

const WITH_KEY: SearchEnv = { MODEL_ID: env.MODEL_ID, MODEL_BASE_URL: env.MODEL_BASE_URL, OPENROUTER_API_KEY: KEY };

const ANSWER = {
  choices: [
    {
      message: {
        role: "assistant",
        content: "done",
        annotations: [
          {
            type: "url_citation",
            url_citation: { url: "https://example.com/prado", title: "Museo del Prado", content: "Open daily from 10:00.", start_index: 0, end_index: 4 },
          },
          { type: "url_citation", url_citation: { url: "https://example.org/visit" } },
          { type: "file_citation", url_citation: { url: "https://example.net/ignored" } },
          { type: "url_citation", url_citation: { title: "No address" } },
        ],
      },
    },
  ],
};

interface Sent {
  readonly url: string;
  readonly headers: Headers;
  readonly body: unknown;
}

function provider(answer: () => Response): { readonly send: SearchFetch; readonly sent: Sent[] } {
  const sent: Sent[] = [];
  const send: SearchFetch = async (url, init) => {
    sent.push({ url, headers: new Headers(init.headers), body: JSON.parse(String(init.body)) });
    return answer();
  };
  return { send, sent };
}

const ok = (value: unknown) => () => Response.json(value);

async function failure(search: Promise<unknown>): Promise<unknown> {
  return await search.then(
    () => undefined,
    (reason: unknown) => reason,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("web search through OpenRouter", () => {
  test("posts one search to the model's endpoint with its key, its model and its privacy routing, and nothing that names the person", async () => {
    const { send, sent } = provider(ok(ANSWER));
    await searchFromEnv(WITH_KEY, send).search(REQUEST, RUN);
    expect(sent).toHaveLength(1);
    const [request] = sent;
    expect(request?.url).toBe(`${env.MODEL_BASE_URL}/chat/completions`);
    expect([...(request?.headers.entries() ?? [])]).toEqual([
      ["authorization", `Bearer ${KEY}`],
      ["content-type", "application/json"],
    ]);
    expect(request?.body).toEqual({
      model: env.MODEL_ID,
      messages: [
        { role: "system", content: expect.stringContaining("web search tool") },
        { role: "user", content: "opening hours Museo del Prado" },
      ],
      tools: [{ type: "openrouter:web_search", parameters: { engine: "exa", max_results: 5, max_characters: 1000 } }],
      max_tool_calls: 1,
      provider: { data_collection: "deny", zdr: true },
      reasoning: { effort: "none" },
      max_tokens: 512,
      stream: false,
    });
  });

  test("passes the sites, and the engine set by env", async () => {
    const { send, sent } = provider(ok(ANSWER));
    await searchFromEnv({ ...WITH_KEY, SEARCH_ENGINE: "parallel" }, send).search({ ...REQUEST, limit: 3, sites: ["example.com"] }, RUN);
    expect(sent[0]?.body).toMatchObject({
      tools: [{ type: "openrouter:web_search", parameters: { engine: "parallel", max_results: 3, allowed_domains: ["example.com"] } }],
    });
  });

  test("gives the reply's citations as results and drops its text", async () => {
    const { send } = provider(ok(ANSWER));
    expect(await searchFromEnv(WITH_KEY, send).search(REQUEST, RUN)).toEqual([
      { url: "https://example.com/prado", title: "Museo del Prado", snippet: "Open daily from 10:00." },
      { url: "https://example.org/visit", title: "", snippet: "" },
    ]);
    expect(citations({ choices: [{ message: { content: "no citations" } }] })).toEqual([]);
  });

  test("counts the engine's fee for every answered search, or the cost the service reports when that is more", async () => {
    const spent: number[] = [];
    const spend = { add: (usd: number) => void spent.push(usd) };
    await searchFromEnv(WITH_KEY, provider(ok(ANSWER)).send, spend).search(REQUEST, RUN);
    await searchFromEnv({ ...WITH_KEY, SEARCH_ENGINE: "parallel" }, provider(ok(ANSWER)).send, spend).search(REQUEST, RUN);
    await searchFromEnv(WITH_KEY, provider(ok({ ...ANSWER, usage: { cost: 0.0123 } })).send, spend).search(REQUEST, RUN);
    expect(spent).toEqual([SEARCH_FEE_USD.exa, SEARCH_FEE_USD.parallel, 0.0123]);
  });

  test("counts the engine's fee for a search the service answered but whose answer was cut short", async () => {
    const spent: number[] = [];
    await failure(
      searchFromEnv(WITH_KEY, provider(() => new Response("{not json", { status: 200 })).send, { add: (usd) => void spent.push(usd) }).search(REQUEST, RUN),
    );
    expect(spent).toEqual([SEARCH_FEE_USD.exa]);
  });

  test("books each answered search against the account's day, once, beside the run's own meter", async () => {
    const booked: { usd: number; calls: number | undefined }[] = [];
    const metered: number[] = [];
    const guard = { allows: () => true, record: (usd: number, calls?: number) => void booked.push({ usd, calls }) };
    await searchFromEnv(WITH_KEY, provider(ok(ANSWER)).send, { add: (usd) => void metered.push(usd) }, guard).search(REQUEST, RUN);
    await searchFromEnv(WITH_KEY, provider(ok(ANSWER)).send, undefined, guard).search(REQUEST, RUN);
    expect(metered).toEqual([SEARCH_FEE_USD.exa]);
    expect(booked).toEqual([
      { usd: SEARCH_FEE_USD.exa, calls: 1 },
      { usd: SEARCH_FEE_USD.exa, calls: 1 },
    ]);
  });

  test("refuses a search once the account's day is spent, before it is sent, in the person's words", async () => {
    const { send, sent } = provider(ok(ANSWER));
    const guard = { allows: () => false, record: () => undefined };
    const error = await failure(searchFromEnv(WITH_KEY, send, undefined, guard).search(REQUEST, RUN));
    expect(sent).toHaveLength(0);
    expect(error).toBeInstanceOf(CommandError);
    expect(error).toMatchObject({ error: { code: "limit_reached" } });
    expect(JSON.stringify(error)).not.toContain(KEY);
  });

  test("counts nothing for a search the service refused", async () => {
    const spent: number[] = [];
    await failure(
      searchFromEnv(WITH_KEY, provider(() => Response.json({}, { status: 429 })).send, { add: (usd) => void spent.push(usd) }).search(REQUEST, RUN),
    );
    expect(spent).toEqual([]);
  });

  test.for<[string, SearchEnv]>([
    ["no key", { MODEL_ID: env.MODEL_ID, MODEL_BASE_URL: env.MODEL_BASE_URL }],
    ["an empty key", { ...WITH_KEY, OPENROUTER_API_KEY: "" }],
    ["an engine it doesn't know", { ...WITH_KEY, SEARCH_ENGINE: "native" }],
  ])("is unavailable with %s, and asks no one", async ([, searchEnv]) => {
    const { send, sent } = provider(ok(ANSWER));
    const error = await failure(searchFromEnv(searchEnv, send).search(REQUEST, RUN));
    expect(error).toBeInstanceOf(CommandError);
    expect(error).toMatchObject({ error: { code: "unavailable", message: "Web search isn't set up here." } });
    expect(sent).toEqual([]);
  });

  test.for<[number, string]>([
    [402, "limit_reached"],
    [429, "limit_reached"],
    [408, "unavailable"],
    [500, "unavailable"],
    [503, "unavailable"],
  ])("answers status %i with %s, in its own words", async ([status, code]) => {
    const { send } = provider(() => Response.json({ error: { message: `provider detail ${KEY}` } }, { status }));
    const error = await failure(searchFromEnv(WITH_KEY, send).search(REQUEST, RUN));
    expect(error).toBeInstanceOf(CommandError);
    expect(error).toMatchObject({ error: { code } });
    expect(JSON.stringify(error)).not.toContain("provider detail");
  });

  test.for([400, 401, 403, 404])("treats status %i as a fault of ours, for the error tracker", async (status) => {
    const { send } = provider(() => new Response("bad request", { status }));
    const error = await failure(searchFromEnv(WITH_KEY, send).search(REQUEST, RUN));
    expect(error).toBeInstanceOf(SearchRequestError);
    expect(error).toMatchObject({ status, message: `web search refused with status ${status}` });
  });

  test.for<[string, () => Response]>([
    ["a body that isn't JSON", () => new Response("<html>", { status: 200 })],
    ["JSON without choices", ok({ error: { message: "upstream" } })],
  ])("is unavailable for %s", async ([, answer]) => {
    const { send } = provider(answer);
    const error = await failure(searchFromEnv(WITH_KEY, send).search(REQUEST, RUN));
    expect(error).toMatchObject({ error: { code: "unavailable" } });
  });

  test("is unavailable when the network fails", async () => {
    const send: SearchFetch = () => Promise.reject(new TypeError("network connection lost"));
    expect(await failure(searchFromEnv(WITH_KEY, send).search(REQUEST, RUN))).toMatchObject({ error: { code: "unavailable" } });
  });

  test("stops with the run, rejecting with the run's own reason", async () => {
    const controller = new AbortController();
    const stopped = new Error("stopped by the person");
    const send: SearchFetch = () => new Promise<never>(() => undefined);
    const search = searchFromEnv(WITH_KEY, send).search(REQUEST, controller.signal);
    controller.abort(stopped);
    expect(await failure(search)).toBe(stopped);
  });

  test("uses the Worker's own fetch when given none", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(ANSWER));
    expect(await searchFromEnv(WITH_KEY).search(REQUEST, RUN)).toHaveLength(2);
    expect(spy).toHaveBeenCalledOnce();
  });
});
