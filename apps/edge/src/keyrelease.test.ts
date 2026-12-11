// The edge's side of key release in workerd: each Sylo passes the session intents it takes to the per-person object of its own account as
// stamps, and the edge's routes `edge_cancel` and `edge_heads` reach both objects of the account they name. Behind the binding is the real
// key-release Worker, beside the edge in the tests' Worker (vitest.main.ts), which keeps what it was sent; it is tested itself in apps/keyrelease.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cancelRecords } from "./cancels.ts";
import { KEYRELEASE_TIMEOUT_MS, keyreleaseRoute, redeem } from "./keyrelease.ts";
import worker, { type EdgeEnv } from "./main.ts";
import { syloStub } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect } from "./test-device.ts";

interface Kept {
  readonly method: string;
  readonly target: string;
  readonly body: string;
}

const binding = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;

/** What the stand-in was sent for `account`: other test files' Sylos reach it at once, each at its own account's address. */
async function sentToKeyRelease(account: Uint8Array): Promise<Kept[]> {
  const sent = (await (await binding.fetch("https://keyrelease.internal/test/sent")).json()) as Kept[];
  return sent.filter((kept) => new URL(kept.target, "https://keyrelease.internal").pathname.endsWith(`/${encodeBase64url(account)}`));
}

beforeEach(async () => {
  await binding.fetch("https://keyrelease.internal/test/clear");
  await binding.fetch("https://keyrelease.internal/test/up");
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function serve(backend: TestBackend): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
}

function activationKeyOf(frames: readonly ServerFrame[]): string {
  const found = frames.find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const key = found?.type === "welcome" || found?.type === "rekey" ? found.activationKey : undefined;
  if (key === undefined) {
    throw new Error("no activation key");
  }
  return key;
}

async function edge(method: string, target: string, init: { body?: string; headers?: Record<string, string> } = {}) {
  const request = new Request(`https://edge.example.com${target}`, { method, ...init });
  const response = await worker.fetch(request, env as unknown as EdgeEnv);
  return { status: response.status, json: (await response.json()) as Record<string, unknown> };
}

describe("stamps", () => {
  it("go from each Sylo, for each session intent it takes, to the per-person object of its own account and no other", async () => {
    const ana = new TestPerson();
    const ben = new TestPerson();
    serve(new TestBackend(ana, ben));
    for (const person of [ana, ben]) {
      const device = await connect(person.name);
      const { id: _, ...session } = person.session(activationKeyOf(await device.open()));
      device.send(session);
    }
    const stamps = async (account: Uint8Array) => (await sentToKeyRelease(account)).filter((kept) => kept.target.startsWith("/v1/stamp/"));
    for (const person of [ana, ben]) {
      await vi.waitFor(async () => expect(await stamps(person.account)).toHaveLength(1), { timeout: 5000 });
      const mine = await stamps(person.account);
      expect(mine.map((kept) => kept.target)).toEqual([`/v1/stamp/${encodeBase64url(person.account)}`]);
      const intent = decodeBase64url(String((JSON.parse(mine[0]?.body ?? "{}") as { intent?: string }).intent)) ?? new Uint8Array();
      expect(person.crypto.decodeObject("intent", intent)).toMatchObject({ ok: true, object: { kind: "session" } });
    }
  });
});

describe("edge_cancel", () => {
  it("passes a statement to both objects of the account it names: the per-person object's answer, and your Sylo's record", async () => {
    const ana = new TestPerson();
    const ben = new TestPerson();
    const backend = new TestBackend(ana, ben);
    serve(backend);
    const routine = encodeBase64url(crypto.getRandomValues(new Uint8Array(16)));
    const statement = encodeBase64url(ana.cancel({ routine }));
    // A device sends the heads after an object's pin with its statement (crypto objects spec, rule 98): here, for objects that pin none, the genesis.
    const sent = { head: encodeBase64url(ana.heads[0] ?? new Uint8Array()), cancel: statement };
    const answered = await edge("POST", `/v1/cancel/${encodeBase64url(ana.account)}`, { body: JSON.stringify(sent) });
    const pinned = { pin: { seq: 0, id: encodeBase64url(ana.chain.last().head) }, head: "taken", cancel: "recorded" };
    expect(answered).toEqual({ status: 200, json: { keyrelease: pinned, sylo: pinned } });
    expect(await sentToKeyRelease(ana.account)).toEqual([{ method: "POST", target: `/v1/cancel/${encodeBase64url(ana.account)}`, body: JSON.stringify(sent) }]);
    // Ana's Sylo recorded it for good and passed it on to the backend; Ben's saw nothing.
    expect(await runInDurableObject(syloStub(env, ana.name), (_instance, state) => cancelRecords(state.storage))).toEqual([
      { names: "routine", target: routine },
    ]);
    expect(await runInDurableObject(syloStub(env, ben.name), (_instance, state) => cancelRecords(state.storage))).toEqual([]);
    expect(backend.cancels).toEqual([`${encodeBase64url(ana.account)}/routine/${routine}`]);

    // Ana's statement at Ben's address is checked against Ben's chain, and refused there.
    const misaddressed = await edge("POST", `/v1/cancel/${encodeBase64url(ben.account)}`, { body: JSON.stringify({ cancel: statement }) });
    expect(misaddressed.json.sylo).toMatchObject({ cancel: "wrong_account" });
    expect(misaddressed.json.keyrelease).toMatchObject({ cancel: "unknown_bundle_head" });
  });

  it("takes no credentials and checks the request first; a key-release Worker out of reach is unavailable", async () => {
    const ana = new TestPerson();
    serve(new TestBackend(ana));
    const target = `/v1/cancel/${encodeBase64url(ana.account)}`;
    const body = JSON.stringify({ cancel: encodeBase64url(ana.cancel({ routine: "AAAAAAAAAAAAAAAAAAAAAA" })) });
    expect(await edge("POST", target, { body, headers: { authorization: "Bearer x" } })).toEqual({ status: 400, json: { error: "invalid_request" } });
    expect(await edge("POST", target, { body: "{}" })).toEqual({ status: 400, json: { error: "invalid_request" } });
    expect(await edge("POST", target, { body: "[" })).toEqual({ status: 400, json: { error: "malformed" } });
    expect(await edge("POST", `/v1/cancel/${encodeBase64url(ana.account).slice(1)}`, { body })).toEqual({ status: 400, json: { error: "invalid_request" } });
    expect(await edge("PUT", target, { body })).toEqual({ status: 404, json: { error: "not_found" } });
    await binding.fetch("https://keyrelease.internal/test/down");
    expect(await edge("POST", target, { body })).toEqual({ status: 503, json: { error: "unavailable" } });
    const unbound = await keyreleaseRoute(new Request(`https://edge.example.com${target}`, { method: "POST", body }), {}, () => Promise.resolve({}));
    expect([unbound.status, await unbound.json()]).toEqual([503, { error: "unavailable" }]);
  });
});

describe("edge_heads", () => {
  it("answers what the per-person object of the account answers", async () => {
    const ana = new TestPerson();
    const account = encodeBase64url(ana.account);
    expect(await edge("GET", `/v1/heads/${account}?from=0&limit=10`)).toEqual({ status: 200, json: { heads: [] } });
    expect((await sentToKeyRelease(ana.account)).map((kept) => kept.target)).toEqual([`/v1/heads/${account}?from=0&limit=10`]);
    expect(await edge("GET", `/v1/heads/${account}?limit=101`)).toEqual({ status: 400, json: { error: "invalid_request" } });
  });
});

/** A binding that answers every request with `answer`, or never when it has none, until the request is aborted. */
function standIn(answer?: () => Response): KeyReleaseEnvWith {
  return {
    KEYRELEASE: {
      fetch: (_input: RequestInfo | URL, init?: RequestInit) =>
        answer === undefined
          ? new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))))
          : Promise.resolve(answer()),
    } as unknown as Fetcher,
  };
}

type KeyReleaseEnvWith = { readonly KEYRELEASE: Fetcher };

async function headsThrough(bound: KeyReleaseEnvWith): Promise<{ status: number; json: unknown }> {
  const account = encodeBase64url(new TestPerson().account);
  const response = await keyreleaseRoute(new Request(`https://edge.example.com/v1/heads/${account}`), bound, () => Promise.resolve({}));
  return { status: response.status, json: await response.json() };
}

describe("edge_heads, with a key-release Worker that answers oddly", () => {
  it("passes on a refusal it can read, and answers one it can't read as unavailable rather than failing", async () => {
    const refused = standIn(() => Response.json({ error: "invalid_request" }, { status: 400 }));
    expect(await headsThrough(refused)).toEqual({ status: 400, json: { error: "invalid_request" } });
    const unreadable = standIn(() => new Response("Not found", { status: 404 }));
    expect(await headsThrough(unreadable)).toEqual({ status: 503, json: { error: "unavailable" } });
    const empty = standIn(() => new Response(null, { status: 200 }));
    expect(await headsThrough(empty)).toEqual({ status: 503, json: { error: "unavailable" } });
  });
});

describe("a request over the binding", () => {
  it("gives up once its time runs out, so a redemption that hangs is one to ask again", async () => {
    vi.useFakeTimers();
    const redeemed = redeem(standIn(), new Uint8Array(16), { intent: new Uint8Array(8), activation: new Uint8Array(8), occurrence: 0 }, () => undefined);
    await vi.advanceTimersByTimeAsync(KEYRELEASE_TIMEOUT_MS);
    expect(await redeemed).toEqual({ kind: "unanswered" });
  });
});
