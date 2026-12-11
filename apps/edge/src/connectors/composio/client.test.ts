// The Composio adapter against the fake Composio, which proxies to the fake Gmail: what each request names, how each of Composio's answers
// and failures becomes a call's, the caps and the account's day, the audit line, and the key and the ids kept out of everything but the request.
import { FakeGmail, type FakeMessage } from "@sylo/cli/fake-gmail";
import type { ProxyRequest, ToolRequest } from "@sylo/connectors/composio";
import { CALL_LIMITS, CallFailure } from "@sylo/connectors/connection";
import { connectorFor, GMAIL } from "@sylo/connectors/providers";
import {
  FAKE_COMPOSIO_CLIENT_SECRET,
  FAKE_COMPOSIO_KEY,
  FAKE_GMAIL_CLIENT,
  FakeComposio,
  type FakeComposioFailure,
  type FakeComposioOp,
  FakeProviderServer,
} from "@sylo/connectors/testing";
import { describe, expect, it } from "vitest";
import type { LogEvent, LogFields } from "../../log.ts";
import { verifyAccount } from "./accounts.ts";
import { COMPOSIO_API, COMPOSIO_PRICE_USD, ComposioClient, composioFromEnv, retryAfterMs } from "./client.ts";
import { COMPOSIO_MINUTE_CAP } from "./limits.ts";

const RUN = new AbortController().signal;
const USER = "user-example-0001";
const API = "https://gmail.googleapis.com/gmail/v1/users/me";
const LUNCH: FakeMessage = {
  id: "18c0000000000001",
  threadId: "18c0000000000000",
  from: "Ana <ana@example.com>",
  to: "me@example.com",
  subject: "Lunch on Friday",
  date: Date.UTC(2026, 9, 6, 10, 0),
  text: "Are you free on Friday at 1?",
};

interface World {
  readonly gmail: FakeGmail;
  readonly provider: FakeProviderServer;
  readonly composio: FakeComposio;
  readonly client: ComposioClient;
  readonly config: string;
  readonly account: string;
  readonly logged: [LogEvent, LogFields][];
  readonly booked: number[];
  readonly store: Map<string, unknown>;
  readonly slept: number[];
  allows: boolean;
  now: number;
}

function world(options: { readonly timeoutMs?: number } = {}): World {
  const clock = { now: Date.UTC(2026, 9, 22, 12, 0) };
  const gmail = new FakeGmail();
  gmail.add("ana@example.com", LUNCH);
  const provider = new FakeProviderServer({
    definition: GMAIL,
    client: FAKE_GMAIL_CLIENT,
    api: (request) => (request.url.endsWith("/users/me/profile") ? { status: 200, json: { emailAddress: "ana@example.com" } } : gmail.answer(request)),
  });
  const composio = new FakeComposio({
    upstream: provider,
    toolkits: [{ slug: "gmail", api: ["https://gmail.googleapis.com"], managed: true }],
    now: () => clock.now,
  });
  const config = composio.authConfig("gmail");
  const account = composio.connect({ user: USER, authConfig: config, subject: "ana@example.com", scopes: GMAIL.scopes.act ?? [] });
  const store = new Map<string, unknown>();
  const logged: [LogEvent, LogFields][] = [];
  const booked: number[] = [];
  const slept: number[] = [];
  const guard = { allowed: true };
  const client = composioFromEnv(
    { COMPOSIO_API_KEY: FAKE_COMPOSIO_KEY },
    {
      log: (event, fields) => logged.push([event, fields]),
      kv: { get: (key) => store.get(key), put: (key, value) => store.set(key, value) },
      now: () => clock.now,
      fetch: composio.fetch,
      sleep: async (ms) => {
        slept.push(ms);
      },
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    },
    { allows: () => guard.allowed, record: (usd) => booked.push(usd) },
  );
  if (client === undefined) {
    throw new Error("no client");
  }
  return {
    gmail,
    provider,
    composio,
    client,
    config,
    account,
    logged,
    booked,
    store,
    slept,
    get allows() {
      return guard.allowed;
    },
    set allows(value: boolean) {
      guard.allowed = value;
    },
    get now() {
      return clock.now;
    },
    set now(value: number) {
      clock.now = value;
    },
  };
}

function proxied(w: World, request: Partial<ProxyRequest> = {}): ProxyRequest {
  return {
    account: { account: w.account, user: USER, auth: w.config },
    connection: "conn-composio-0000001",
    toolkit: "gmail",
    version: "20261018_00",
    method: "GET",
    url: `${API}/messages?q=lunch&maxResults=5`,
    headers: {},
    ...request,
  };
}

async function failure(promise: Promise<unknown>): Promise<CallFailure> {
  const error = await promise.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  if (!(error instanceof CallFailure)) {
    throw new Error(`the call didn't fail as a CallFailure: ${String(error)}`);
  }
  return error;
}

/** Everything the adapter let out of itself in a test: answers, failures and log lines, as one text to look for canaries in. */
function everything(w: World, ...more: unknown[]): string {
  return JSON.stringify([w.logged, ...more.map((each) => (each instanceof Error ? { name: each.name, message: each.message, each } : each))]);
}

describe("the proxy", () => {
  it("sends the provider's request naming the record's account and user, and gives the provider's answer back as it came", async () => {
    const w = world();
    const answer = await w.client.proxy(proxied(w, { headers: { accept: "application/json" } }), RUN);
    expect(answer.status).toBe(200);
    expect(JSON.parse(answer.text)).toEqual({ messages: [{ id: LUNCH.id, threadId: LUNCH.threadId }], resultSizeEstimate: 1 });
    expect(answer.truncated).toBe(false);
    expect(w.gmail.requests).toEqual(["GET /messages"]);
    const [sent] = w.composio.requests;
    expect(sent).toMatchObject({ op: "proxy", method: "POST", path: "/api/v3.1/tools/execute/proxy", key: true });
    expect(sent?.body).toEqual({
      connected_account_id: w.account,
      user_id: USER,
      endpoint: `${API}/messages?q=lunch&maxResults=5`,
      method: "GET",
      parameters: [{ name: "accept", value: "application/json", type: "header" }],
    });
  });

  it("sends a JSON body as JSON, and any other body as bytes with its type, which the provider gets as written", async () => {
    const w = world();
    const raw = "eA";
    await w.client.proxy(
      proxied(w, { method: "POST", url: `${API}/drafts`, headers: { "content-type": "application/json" }, body: JSON.stringify({ message: { raw } }) }),
      RUN,
    );
    expect(w.composio.requests[0]?.body).toMatchObject({ body: { message: { raw } } });
    expect(w.composio.requests[0]?.body).not.toHaveProperty("parameters");
    expect(w.gmail.drafts).toHaveLength(1);
    const text = await w.client.proxy(
      proxied(w, { method: "POST", url: `${API}/messages/import`, headers: { "content-type": "text/plain" }, body: "not json" }),
      RUN,
    );
    expect(text.status).toBe(404);
    expect(w.composio.requests[1]?.body).toMatchObject({ binary_body: { base64: btoa("not json"), content_type: "text/plain" } });
    expect(w.gmail.requests.at(-1)).toBe("POST /messages/import");
  });

  it("refuses its own Authorization, an unpinned version, a request that isn't https and a misshapen account, sending nothing", async () => {
    const w = world();
    const cases: Partial<ProxyRequest>[] = [
      // biome-ignore lint/style/useNamingConvention: a header as a handler might name it, refused whatever its case.
      { headers: { Authorization: "Bearer mine" } },
      { version: "latest" },
      { url: "http://gmail.googleapis.com/gmail/v1/users/me/messages" },
      { account: { account: "ca with space", user: USER, auth: "ac_1" } },
    ];
    for (const request of cases) {
      expect(await failure(w.client.proxy(proxied(w, request), RUN))).toMatchObject({ code: "internal_error", unsent: true });
    }
    expect(w.composio.requests).toEqual([]);
    expect(w.booked).toEqual([]);
  });

  it("passes the provider's own failures on as answers, and its 401 as an account that isn't connected", async () => {
    const w = world();
    const missing = await w.client.proxy(proxied(w, { url: `${API}/messages/18c00000000000ff` }), RUN);
    expect(missing.status).toBe(404);
    w.composio.setStatus(w.account, "EXPIRED");
    expect(await failure(w.client.proxy(proxied(w), RUN))).toMatchObject({ code: "not_connected", unsent: true });
    expect(everything(w)).not.toContain("refresh token revoked");
  });

  it("cuts a body longer than a native call's cap, and gives a file Composio links to as no body", async () => {
    const w = world();
    const long = "x".repeat(CALL_LIMITS.maxBytes + 10);
    const big = new FakeComposio({
      upstream: { fetch: async () => textAnswer(200, JSON.stringify({ long })), grant: () => "fake-credential" },
      toolkits: [{ slug: "gmail", api: ["https://gmail.googleapis.com"], managed: true }],
    });
    const client = new ComposioClient(FAKE_COMPOSIO_KEY, { log: () => undefined, kv: new MapStore(), now: () => w.now, fetch: big.fetch }, unlimited());
    const id = big.connect({ user: USER, authConfig: big.authConfig("gmail"), subject: "ana@example.com", scopes: [] });
    const answer = await client.proxy(proxied(w, { account: { account: id, user: USER, auth: "ac_1" } }), RUN);
    expect(answer.truncated).toBe(true);
    expect(new TextEncoder().encode(answer.text).length).toBe(CALL_LIMITS.maxBytes);
    const file = new ComposioClient(
      FAKE_COMPOSIO_KEY,
      {
        log: () => undefined,
        kv: new MapStore(),
        now: () => w.now,
        fetch: async () =>
          textAnswer(
            200,
            JSON.stringify({ status: 200, data: null, binary_data: { url: "https://files.example.com/a", content_type: "application/pdf", size: 3 } }),
          ),
      },
      unlimited(),
    );
    expect(await file.proxy(proxied(w), RUN)).toEqual({ status: 200, headers: {}, text: "", truncated: true });
  });
});

describe("a batch answer Composio keeps as a file", () => {
  const Link = "https://tmp-bucket.r2.cloudflarestorage.com/files/abc?X-Amz-Signature=sig";
  const Multipart = "--b\r\nContent-ID: <response-item0>\r\n\r\nHTTP/1.1 200 OK\r\n\r\n{}\r\n--b--\r\n";

  /** A Composio that answers the proxy with a file link, and a store that answers the link: the requests each saw are kept. */
  function filed(link: string, stored: { status: number; text: string }, envelope: Record<string, unknown> = {}, type = 'multipart/mixed; boundary="b"') {
    const seen: { url: string; key: string | undefined; redirect: string | undefined }[] = [];
    const client = new ComposioClient(
      FAKE_COMPOSIO_KEY,
      {
        log: () => undefined,
        kv: new MapStore(),
        now: () => Date.UTC(2026, 9, 22, 12, 0),
        fetch: async (url, init) => {
          seen.push({ url, key: init.headers["x-api-key"], redirect: init.redirect });
          return url.startsWith(COMPOSIO_API)
            ? textAnswer(200, JSON.stringify({ status: 200, data: {}, binary_data: { url: link, content_type: type, size: Multipart.length }, ...envelope }))
            : textAnswer(stored.status, stored.text);
        },
      },
      unlimited(),
    );
    return { client, seen };
  }
  const batch = (w: World): ProxyRequest =>
    proxied(w, {
      method: "POST",
      url: "https://gmail.googleapis.com/batch/gmail/v1",
      headers: { "content-type": "multipart/mixed; boundary=b" },
      body: "--b--",
    });

  it("reads the stored answer from its link once, without the key, as the batch's own body", async () => {
    const w = world();
    const { client, seen } = filed(Link, { status: 200, text: Multipart });
    expect(await client.proxy(batch(w), RUN)).toEqual({
      status: 200,
      headers: { "content-type": 'multipart/mixed; boundary="b"' },
      text: Multipart,
      truncated: false,
    });
    expect(seen).toHaveLength(2);
    expect(seen[1]).toEqual({ url: Link, key: undefined, redirect: "manual" });
  });

  it("leaves the answer without a body when the link is not Composio's storage, or can't be read", async () => {
    const w = world();
    const elsewhere = filed("https://files.example.com/a", { status: 200, text: Multipart });
    expect(await elsewhere.client.proxy(batch(w), RUN)).toEqual({ status: 200, headers: {}, text: "", truncated: true });
    expect(elsewhere.seen).toHaveLength(1);
    const plain = filed(Link.replace("https:", "http:"), { status: 200, text: Multipart });
    expect((await plain.client.proxy(batch(w), RUN)).truncated).toBe(true);
    expect(plain.seen).toHaveLength(1);
    const expired = filed(Link, { status: 403, text: "expired" });
    expect(await expired.client.proxy(batch(w), RUN)).toEqual({ status: 200, headers: {}, text: "", truncated: true });
  });

  it("takes the boundary from the answer's own content type when the file's names none", async () => {
    const w = world();
    const { client } = filed(Link, { status: 200, text: Multipart }, { headers: { "Content-Type": 'multipart/mixed; boundary="b"' } }, "multipart/mixed");
    expect((await client.proxy(batch(w), RUN)).headers).toEqual({ "content-type": 'multipart/mixed; boundary="b"' });
  });

  it("follows no link from an answer the provider refused, nor one whose address carries a port, a user or a password", async () => {
    const w = world();
    const refused = filed(Link, { status: 200, text: Multipart }, { status: 500 });
    expect(await refused.client.proxy(batch(w), RUN)).toEqual({ status: 500, headers: {}, text: "", truncated: true });
    expect(refused.seen).toHaveLength(1);
    for (const odd of [
      "https://tmp-bucket.r2.cloudflarestorage.com:8443/files/abc",
      "https://user@tmp-bucket.r2.cloudflarestorage.com/files/abc",
      "https://u:p@tmp-bucket.r2.cloudflarestorage.com/files/abc",
      "https://tmp-bucket.r2.cloudflarestorage.com.evil.example/files/abc",
      "https://evil.example/tmp-bucket.r2.cloudflarestorage.com",
    ]) {
      const each = filed(odd, { status: 200, text: Multipart });
      expect((await each.client.proxy(batch(w), RUN)).truncated).toBe(true);
      expect(each.seen).toHaveLength(1);
    }
  });

  it("does not take a redirect from the link, nor a file longer than a native call's cap", async () => {
    const w = world();
    const moved = filed(Link, { status: 302, text: "" });
    expect((await moved.client.proxy(batch(w), RUN)).truncated).toBe(true);
    const long = filed(Link, { status: 200, text: "x".repeat(CALL_LIMITS.maxBytes + 1) });
    expect((await long.client.proxy(batch(w), RUN)).truncated).toBe(true);
  });

  it("follows no link for any other call", async () => {
    const w = world();
    const { client, seen } = filed(Link, { status: 200, text: Multipart });
    expect(await client.proxy(proxied(w), RUN)).toEqual({ status: 200, headers: {}, text: "", truncated: true });
    expect(seen).toHaveLength(1);
  });
});

describe("Composio's failures", () => {
  const cases: [string, FakeComposioFailure, { readonly code: string; readonly unsent: boolean }][] = [
    ["a bad request", { kind: "status", status: 400 }, { code: "internal_error", unsent: true }],
    ["a key it refuses", { kind: "status", status: 401 }, { code: "unavailable", unsent: true }],
    ["an empty wallet", { kind: "status", status: 402 }, { code: "unavailable", unsent: true }],
    ["a forbidden call", { kind: "status", status: 403 }, { code: "unavailable", unsent: true }],
    ["an account it doesn't have", { kind: "status", status: 404, slug: "ConnectedAccount_ResourceNotFound" }, { code: "not_connected", unsent: true }],
    ["a version gone", { kind: "status", status: 410 }, { code: "unavailable", unsent: true }],
    ["an account it can't use", { kind: "status", status: 422 }, { code: "not_connected", unsent: true }],
    ["its limit, with a long wait", { kind: "status", status: 429, retryAfter: "30" }, { code: "limit_reached", unsent: true }],
    ["its limit, with no wait said", { kind: "status", status: 429 }, { code: "limit_reached", unsent: true }],
    ["a timeout of its own", { kind: "status", status: 408 }, { code: "unavailable", unsent: false }],
    ["a server error", { kind: "status", status: 500 }, { code: "unavailable", unsent: false }],
    ["a bad gateway", { kind: "status", status: 502 }, { code: "unavailable", unsent: false }],
    ["an answer that isn't its own", { kind: "malformed" }, { code: "unavailable", unsent: false }],
  ];

  it.for(cases)("%s fails the call as our own code, saying whether the request may have left", async ([, failed, expected]) => {
    const w = world();
    w.composio.fail("proxy", failed);
    const error = await failure(w.client.proxy(proxied(w), RUN));
    expect({ code: error.code, unsent: error.unsent }).toEqual(expected);
    expect(w.gmail.requests).toEqual([]);
    expect(w.booked).toEqual([COMPOSIO_PRICE_USD]);
    expect(w.logged).toEqual([["composio.call", expect.objectContaining({ op: "proxy", code: expected.code, left: !expected.unsent })]]);
  });

  it("waits out its own 429 once when it asks for 2 seconds or less, then sends", async () => {
    const w = world();
    w.composio.fail("proxy", { kind: "status", status: 429, retryAfter: "1" });
    const answer = await w.client.proxy(proxied(w), RUN);
    expect(answer.status).toBe(200);
    expect(w.slept).toEqual([1000]);
    expect(w.gmail.requests).toEqual(["GET /messages"]);
    expect(w.logged.map(([, fields]) => fields.code)).toEqual(["retry", "ok"]);
    expect(w.booked).toEqual([COMPOSIO_PRICE_USD, COMPOSIO_PRICE_USD]);
  });

  it("waits out a 429 only once", async () => {
    const w = world();
    w.composio.fail("proxy", { kind: "status", status: 429, retryAfter: "1" }, 2);
    expect(await failure(w.client.proxy(proxied(w), RUN))).toMatchObject({ code: "limit_reached", unsent: true });
    expect(w.slept).toEqual([1000]);
  });

  it("fails unavailable when Composio doesn't answer in time, and never sends again", async () => {
    const w = world({ timeoutMs: 50 });
    w.composio.fail("proxy", { kind: "timeout" });
    expect(await failure(w.client.proxy(proxied(w), RUN))).toMatchObject({ code: "unavailable", unsent: false });
    expect(w.composio.requests).toHaveLength(1);
  });

  it("fails as possibly sent when the provider took the request and the answer never came", async () => {
    const w = world({ timeoutMs: 50 });
    w.composio.fail("proxy", { kind: "after-send" });
    const error = await failure(w.client.proxy(proxied(w, { method: "POST", url: `${API}/messages/send`, body: '{"raw":"eA"}' }), RUN));
    expect(error).toMatchObject({ code: "unavailable", unsent: false });
    expect(w.gmail.requests).toEqual(["POST /messages/send"]);
    expect(w.composio.requests).toHaveLength(1);
  });

  it("passes the run's own cancel on as it is", async () => {
    const w = world();
    const run = new AbortController();
    w.composio.fail("proxy", { kind: "timeout" });
    const call = w.client.proxy(proxied(w), run.signal);
    run.abort(new Error("cancelled"));
    await expect(call).rejects.toThrow("cancelled");
  });

  it("keeps the key and every one of Composio's words out of failures and logs, though its message echoes part of the key", async () => {
    const w = world();
    const wrong = new ComposioClient(
      "sk-wrong-key-zq7x",
      { log: (event, fields) => w.logged.push([event, fields]), kv: new MapStore(), now: () => w.now, fetch: w.composio.fetch },
      unlimited(),
    );
    const error = await failure(wrong.proxy(proxied(w), RUN));
    expect(error).toMatchObject({ code: "unavailable", unsent: true });
    const seen = everything(w, error, error.cause);
    for (const canary of ["sk-wrong-key-zq7x", "zq7x", FAKE_COMPOSIO_KEY, "Invalid API key", w.account, USER, w.config, "/messages"]) {
      expect(seen).not.toContain(canary);
    }
  });
});

describe("the caps and the account's day", () => {
  it("books every request that left at the price, and refuses one past the minute's cap, sending nothing", async () => {
    const w = world();
    for (let call = 0; call < COMPOSIO_MINUTE_CAP; call += 1) {
      await w.client.proxy(proxied(w), RUN);
    }
    expect(await failure(w.client.proxy(proxied(w), RUN))).toMatchObject({ code: "limit_reached", unsent: true, limit: "minute" });
    expect(w.composio.requests).toHaveLength(COMPOSIO_MINUTE_CAP);
    expect(w.booked).toHaveLength(COMPOSIO_MINUTE_CAP);
    expect(w.logged.at(-1)).toEqual(["composio.call", expect.objectContaining({ code: "limit_minute", left: false, status: 0 })]);
    w.now += 60_000;
    expect((await w.client.proxy(proxied(w), RUN)).status).toBe(200);
  });

  it("holds no count of data requests to a day: more than five hundred in a day are all made, a minute's at a time", async () => {
    const w = world();
    for (let minute = 0; minute < 9; minute += 1) {
      for (let call = 0; call < COMPOSIO_MINUTE_CAP; call += 1) {
        expect((await w.client.proxy(proxied(w), RUN)).status).toBe(200);
      }
      w.now += 60_000;
    }
    expect(w.store.get("composio.day")).toBeUndefined();
  });

  it("refuses when the account's day of paid work is used up, sending nothing and booking nothing", async () => {
    const w = world();
    w.allows = false;
    expect(await failure(w.client.proxy(proxied(w), RUN))).toMatchObject({ code: "limit_reached", unsent: true, limit: "account" });
    expect(w.composio.requests).toEqual([]);
    expect(w.booked).toEqual([]);
  });

  // A reported defect: a day of chat and browsing used the account's day, and every Connect on staging then failed `limit_reached` ("Couldn't
  // connect. Try again.") with nothing wrong at Composio. Connecting is setup, not a day of work.
  it("still makes a Connect Link when the account's day is used up, booking it, and holds it to the minute's cap and its own day", async () => {
    const w = world();
    w.allows = false;
    const ask = () => w.client.link({ user: USER, authConfig: w.config, callback: "https://edge.example.com/oauth/callback", toolkit: "gmail" }, RUN);
    expect((await ask()).url).toMatch(/^https:\/\//);
    expect(w.booked).toEqual([COMPOSIO_PRICE_USD]);
    for (let call = 1; call < COMPOSIO_MINUTE_CAP; call += 1) {
      await ask();
    }
    expect(await failure(ask())).toMatchObject({ code: "limit_reached", unsent: true, limit: "minute" });
    w.now += 60_000;
    expect((await ask()).url).toMatch(/^https:\/\//);
  });

  it("names a just-connected account as a Gmail binding does even when the account's day is used up", async () => {
    const w = world();
    w.allows = false;
    const binding = connectorFor("gmail")?.composio;
    if (binding === undefined) {
      throw new Error("no gmail binding");
    }
    const verified = await verifyAccount(
      w.client,
      {
        user: USER,
        account: w.account,
        returned: w.account,
        status: undefined,
        auth: w.config,
        binding,
        name: "Gmail",
        connection: "conn-composio-0000001",
        connector: "gmail",
        level: "read",
      },
      RUN,
    );
    expect(verified).toEqual({ ok: true, subject: "ana@example.com", label: "ana@example.com" });
    expect(w.logged.map(([event, fields]) => [event, fields.op, fields.code, fields.left])).toEqual([
      ["composio.call", "list", "ok", true],
      ["composio.call", "proxy", "ok", true],
    ]);
    // while the same account's data calls stay refused
    expect(await failure(w.client.proxy(proxied(w), RUN))).toMatchObject({ code: "limit_reached", limit: "account" });
  });

  it("never holds up removing or reading accounts, which are booked all the same", async () => {
    const w = world();
    w.allows = false;
    expect(await w.client.list({ user: USER }, RUN)).toHaveLength(1);
    expect(await w.client.delete(w.account, { revoke: true }, RUN)).toBe("deleted");
    expect(w.booked).toEqual([COMPOSIO_PRICE_USD, COMPOSIO_PRICE_USD]);
  });
});

describe("the audit line", () => {
  it("is one content-free line a request: the op, toolkit, tool, our connection, statuses, code, size and time; no id of Composio's", async () => {
    const w = world();
    await w.client.proxy(proxied(w), RUN);
    expect(w.logged).toEqual([
      [
        "composio.call",
        {
          op: "proxy",
          toolkit: "gmail",
          tool: "proxy",
          connection: "conn-composio-0000001",
          status: 200,
          upstream: 200,
          code: "ok",
          left: true,
          bytes: expect.any(Number),
          ms: 0,
        },
      ],
    ]);
    expect(everything(w)).not.toContain(w.account);
    expect(everything(w)).not.toContain(USER);
  });
});

describe("tools", () => {
  function tool(w: World, request: Partial<ToolRequest> = {}): ToolRequest {
    return {
      account: { account: w.account, user: USER, auth: w.config },
      connection: "conn-composio-0000001",
      toolkit: "gmail",
      version: "20261018_00",
      tool: "GMAIL_GET_PROFILE",
      arguments: { user_id: "me" },
      ...request,
    };
  }

  it("runs a tool naming its pinned version, account and user, and gives its data back", async () => {
    const w = world();
    w.composio.tool("GMAIL_GET_PROFILE", { toolkit: "gmail", version: "20261018_00", run: (_args, account) => ({ data: { emailAddress: account.subject } }) });
    expect(await w.client.execute(tool(w), RUN)).toEqual({ successful: true, data: { emailAddress: "ana@example.com" }, error: undefined });
    expect(w.composio.requests[0]?.body).toEqual({ connected_account_id: w.account, user_id: USER, version: "20261018_00", arguments: { user_id: "me" } });
    expect(w.logged[0]?.[1]).toMatchObject({ op: "execute", tool: "GMAIL_GET_PROFILE", code: "ok", answered: true });
  });

  it("gives a tool's own failure back as outside content, never logged", async () => {
    const w = world();
    w.composio.tool("GMAIL_GET_PROFILE", { toolkit: "gmail", version: "20261018_00", run: () => ({ error: "Mailbox of ana@example.com is full" }) });
    const answer = await w.client.execute(tool(w), RUN);
    expect(answer).toMatchObject({ successful: false, error: "Mailbox of ana@example.com is full" });
    // The transport's `ok` alone can't tell a tool that ran from one that failed in a 200: the line says which.
    expect(w.logged[0]?.[1]).toMatchObject({ op: "execute", code: "ok", answered: false });
    expect(everything(w)).not.toContain("ana@example.com");
  });

  it("never sends a tool call without a pinned version, which the fake refuses as Composio would run its latest", async () => {
    const w = world();
    for (const version of ["latest", "", "20261018"]) {
      expect(await failure(w.client.execute(tool(w, { version }), RUN))).toMatchObject({ code: "internal_error", unsent: true });
    }
    expect(w.composio.requests).toEqual([]);
    const unpinned = await w.composio.fetch(`${COMPOSIO_API}/tools/execute/GMAIL_GET_PROFILE`, {
      method: "POST",
      headers: { "x-api-key": FAKE_COMPOSIO_KEY },
      body: JSON.stringify({ connected_account_id: w.account, user_id: USER, arguments: {} }),
    });
    expect(unpinned.status).toBe(400);
  });

  it("fails a tool gone at that version as unsent, and one Composio doesn't have as our bug", async () => {
    const w = world();
    w.composio.fail("execute", { kind: "status", status: 410 });
    expect(await failure(w.client.execute(tool(w), RUN))).toMatchObject({ code: "unavailable", unsent: true });
    expect(await failure(w.client.execute(tool(w, { tool: "GMAIL_NO_SUCH_TOOL" }), RUN))).toMatchObject({ code: "internal_error", unsent: true });
  });
});

describe("connected accounts and auth configs", () => {
  it("makes a Connect Link for the user and auth config, which the browser leaves with Composio's status appended", async () => {
    const w = world();
    const link = await w.client.link(
      { user: USER, authConfig: w.config, callback: "https://edge.example.com/oauth/callback?state=r.n", toolkit: "gmail" },
      RUN,
    );
    expect(link.url).toMatch(/^https:\/\/connect\.composio\.example\.com\/link\//);
    expect(link.expires).toBe(w.now + 10 * 60_000);
    expect(w.composio.requests[0]?.body).toEqual({
      auth_config_id: w.config,
      user_id: USER,
      callback_url: "https://edge.example.com/oauth/callback?state=r.n",
    });
    expect(await w.client.account(link.account, RUN)).toMatchObject({ id: link.account, status: "INITIATED", toolkit: "gmail", authConfig: w.config });
    const back = w.composio.finish(link.account, { subject: "bo@example.com", scopes: GMAIL.scopes.read ?? [] });
    expect(back).toBe(`https://edge.example.com/oauth/callback?state=r.n&status=success&connected_account_id=${link.account}`);
    expect(await w.client.account(link.account, RUN)).toMatchObject({ status: "ACTIVE", managed: true, configDisabled: false, disabled: false });
  });

  it("reads an account without its status reason, and none for one Composio doesn't have", async () => {
    const w = world();
    w.composio.setStatus(w.account, "EXPIRED");
    const state = await w.client.account(w.account, RUN);
    expect(state).toEqual({ id: w.account, status: "EXPIRED", toolkit: "gmail", authConfig: w.config, managed: true, configDisabled: false, disabled: false });
    expect(JSON.stringify(state)).not.toContain("ana@example.com");
    w.composio.forget(w.account);
    expect(await w.client.account(w.account, RUN)).toBeUndefined();
  });

  it("lists every page of one user's accounts, filtered, and never another user's", async () => {
    const w = world();
    for (let made = 0; made < 120; made += 1) {
      w.composio.connect({ user: USER, authConfig: w.config, subject: `p${made}@example.com`, scopes: [] });
    }
    w.composio.connect({ user: "user-example-0002", authConfig: w.config, subject: "cy@example.com", scopes: [] });
    const all = await w.client.list({ user: USER }, RUN);
    expect(all).toHaveLength(121);
    expect(w.composio.requests.filter((request) => request.op === "list")).toHaveLength(3);
    expect(w.composio.requests[0]?.query).toEqual([
      ["user_ids", USER],
      ["limit", "50"],
    ]);
    const one = await w.client.list({ user: USER, accounts: [w.account], statuses: ["ACTIVE"] }, RUN);
    expect(one.map((state) => state.id)).toEqual([w.account]);
  });

  it("deletes an account, revoking its grant when asked, and says gone for one already gone", async () => {
    const w = world();
    expect(await w.client.delete(w.account, { revoke: true }, RUN)).toBe("deleted");
    expect(await w.client.delete(w.account, { revoke: false }, RUN)).toBe("gone");
    expect(w.composio.deleted).toEqual([{ id: w.account, revoke: true }]);
    expect(w.composio.requests[0]?.query).toEqual([["revoke_on_delete", "true"]]);
  });

  it("fails a removal Composio can't do now as unavailable, so the record stays", async () => {
    const w = world();
    w.composio.fail("delete", { kind: "status", status: 503 });
    expect(await failure(w.client.delete(w.account, { revoke: true }, RUN))).toMatchObject({ code: "unavailable" });
    expect(w.composio.accounts.has(w.account)).toBe(true);
  });

  it("reads an auth config without its credentials, which name our client's secret", async () => {
    const w = world();
    const own = w.composio.authConfig("gmail", { managed: false, enabled: false });
    const config = await w.client.authConfig(own, RUN);
    expect(config).toEqual({ id: own, toolkit: "gmail", managed: false, enabled: false });
    expect(everything(w, config)).not.toContain(FAKE_COMPOSIO_CLIENT_SECRET);
    expect(await w.client.authConfig("ac_missing", RUN)).toBeUndefined();
  });

  it("refuses an id that can't be Composio's before anything is sent", async () => {
    const w = world();
    expect(await failure(w.client.account("../auth_configs", RUN))).toMatchObject({ code: "internal_error", unsent: true });
    expect(await failure(w.client.delete("a/b", { revoke: true }, RUN))).toMatchObject({ code: "internal_error", unsent: true });
    expect(await failure(w.client.list({ user: "x,y" }, RUN))).toMatchObject({ code: "internal_error", unsent: true });
    expect(w.composio.requests).toEqual([]);
  });
});

describe("the adapter", () => {
  it("exists only where the key is set", () => {
    const host = { log: () => undefined, kv: new MapStore(), now: Date.now };
    expect(composioFromEnv({}, host, unlimited())).toBeUndefined();
    expect(composioFromEnv({ COMPOSIO_API_KEY: "  " }, host, unlimited())).toBeUndefined();
    expect(composioFromEnv({ COMPOSIO_API_KEY: FAKE_COMPOSIO_KEY }, host, unlimited())).toBeInstanceOf(ComposioClient);
  });

  it("has no call that makes a trigger, a webhook or a session, and every call it made named a known endpoint", async () => {
    const methods = Object.getOwnPropertyNames(ComposioClient.prototype);
    expect(methods.filter((name) => /trigger|webhook|session/i.test(name))).toEqual([]);
    const w = world();
    await w.client.proxy(proxied(w), RUN);
    await w.client.list({ user: USER }, RUN);
    const ops: (FakeComposioOp | "other")[] = w.composio.requests.map((request) => request.op);
    expect(ops).toEqual(["proxy", "list"]);
  });

  it("reads Retry-After in seconds or as a date", () => {
    const now = Date.UTC(2026, 9, 22, 12, 0, 0);
    expect(retryAfterMs("2", now)).toBe(2000);
    expect(retryAfterMs(new Date(now + 1500).toUTCString(), now)).toBe(1000);
    expect(retryAfterMs("soon", now)).toBeUndefined();
    expect(retryAfterMs(undefined, now)).toBeUndefined();
  });
});

class MapStore {
  readonly #map = new Map<string, unknown>();
  get(key: string): unknown {
    return this.#map.get(key);
  }
  put(key: string, value: unknown): void {
    this.#map.set(key, value);
  }
}

function unlimited() {
  return { allows: () => true, record: () => undefined };
}

function textAnswer(status: number, text: string) {
  const bytes = new TextEncoder().encode(text);
  return {
    status,
    headers: { forEach: (callback: (value: string, name: string) => void) => callback("application/json", "content-type") },
    body: {
      getReader: () => {
        let done = false;
        return {
          read: async () => {
            if (done) {
              return { done: true as const };
            }
            done = true;
            return { done: false as const, value: bytes };
          },
          cancel: async () => undefined,
        };
      },
    },
    text: async () => text,
  };
}
