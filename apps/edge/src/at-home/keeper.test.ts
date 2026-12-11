// A home's Sylo and its computer's keeper: the key-release binding's routes reach the keeper's `/release` (home spec, rule 35), its other
// routes carry what rules 41 to 43 say, and a release the keeper made is opened against the home device's background key, never a key set
// (key release spec, rule 67; crypto objects spec, rule 281).
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { ErrorReports, plantedError } from "../errors.ts";
import { HOME_RECEIPTS, passStamp, redeem, releaseState } from "../keyrelease.ts";
import { syloStub } from "../sylo.ts";
import { SyloKeys } from "../sylo-keys.ts";
import { TestPerson } from "../test-backend.ts";
import {
  HOME_REPORT_DSN,
  keeperCancel,
  keeperClock,
  keeperLocal,
  keeperRelease,
  keeperReleaseEnv,
  keeperReports,
  keeperTicket,
  keeperTunnelProof,
  keeperWaitMs,
} from "./keeper.ts";

const HOUR = 3_600_000;

function bytes(text: string): Uint8Array {
  const decoded = decodeBase64url(text);
  if (decoded === undefined) {
    throw new Error("not base64url");
  }
  return decoded;
}

function ok<T extends { readonly ok: boolean }>(outcome: T): Extract<T, { readonly ok: true }> {
  if (!outcome.ok) {
    throw new Error(`refused: ${JSON.stringify(outcome)}`);
  }
  return outcome as Extract<T, { readonly ok: true }>;
}

/** A keeper that keeps what it was sent and answers each path as `answer` says. */
function fakeKeeper(answer: (path: string, method: string, body: string) => { readonly status: number; readonly json: unknown }) {
  const sent: { readonly url: string; readonly method: string; readonly body: string }[] = [];
  const keeper = {
    async fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      const request = new Request(input, init);
      const body = await request.text();
      sent.push({ url: request.url, method: request.method, body });
      const { status, json } = answer(new URL(request.url).pathname, request.method, body);
      return Response.json(json, { status });
    },
  } as unknown as Fetcher;
  return { keeper, sent };
}

describe("the keeper as the key-release binding", () => {
  it("takes the binding's routes at its /release, with their methods and bodies, and refuses any other path itself", async () => {
    const { keeper, sent } = fakeKeeper((path) =>
      path.startsWith("/release/v1/redeem/")
        ? { status: 409, json: { error: "not_home" } }
        : { status: 200, json: { since: 1, receipts: { seq: 2, id: "A".repeat(43) } } },
    );
    const account = new Uint8Array(32).fill(1);
    const bound = keeperReleaseEnv(keeper);
    expect(await redeem(bound, account, { intent: new Uint8Array([1]), activation: new Uint8Array([2]), occurrence: 5 })).toEqual({
      kind: "refused",
      code: "not_home",
    });
    expect(await releaseState(bound, account)).toMatchObject({ since: 1 });
    expect(sent.map((request) => [request.method, request.url])).toEqual([
      ["POST", `http://keeper/release/v1/redeem/${encodeBase64url(account)}`],
      ["GET", `http://keeper/release/v1/state/${encodeBase64url(account)}`],
    ]);
    expect(JSON.parse(sent[0]?.body ?? "")).toEqual({ intent: "AQ", activation: "Ag", occurrence: 5 });
    const elsewhere = await keeperRelease(keeper)?.fetch("https://keyrelease.internal/other");
    expect(elsewhere?.status).toBe(404);
    expect(sent).toHaveLength(2);
    expect(keeperReleaseEnv(undefined)).toEqual({});
    expect(await passStamp(keeperReleaseEnv(undefined), account, new Uint8Array([1]))).toBe(false);
  });

  it("asks again for a clock that's off or a keeper that's out of reach, and stops for a Sylo that left the computer", async () => {
    const statuses: Record<string, number> = { clock_skew: 503, unavailable: 503, not_home: 409, release_refused: 403 };
    for (const [code, status] of Object.entries(statuses)) {
      const { keeper } = fakeKeeper(() => ({ status, json: { error: code } }));
      const redeemed = await redeem(keeperReleaseEnv(keeper), new Uint8Array(32), { intent: new Uint8Array([1]), activation: new Uint8Array([2]) });
      expect(redeemed.kind, code).toBe(status >= 500 ? "unanswered" : "refused");
    }
  });
});

describe("the keeper's own routes", () => {
  it("carry a ticket's activation and key, a tunnel's challenge and ticket, the edge's time, heads and cancels, and the local secret", async () => {
    const secret = new Uint8Array(32).fill(6);
    const { keeper, sent } = fakeKeeper((path) => {
      switch (path) {
        case "/ticket":
          return { status: 200, json: { ticket: "AQID" } };
        case "/tunnel-proof":
          return { status: 409, json: { error: "wrong_ticket" } };
        case "/local":
          return { status: 200, json: { port: 48123, secret: encodeBase64url(secret) } };
        default:
          return { status: 200, json: { cancel: "recorded" } };
      }
    });
    expect(await keeperTicket(keeper, new Uint8Array([1]), new Uint8Array(32))).toEqual({ ok: true, answer: new Uint8Array([1, 2, 3]) });
    expect(await keeperTunnelProof(keeper, new Uint8Array(32), new Uint8Array(32))).toEqual({ ok: false, code: "wrong_ticket" });
    expect(await keeperClock(keeper, 1_790_000_000_000)).toBe(true);
    expect(await keeperCancel(keeper, "abc", { cancel: new Uint8Array([7]) })).toEqual({ ok: true, answer: { cancel: "recorded" } });
    expect(await keeperLocal(keeper)).toEqual({ ok: true, answer: { port: 48123, secret } });
    expect(sent.map((request) => [request.method, new URL(request.url).pathname, request.body])).toEqual([
      ["POST", "/ticket", JSON.stringify({ activation: "AQ", key: encodeBase64url(new Uint8Array(32)) })],
      ["POST", "/tunnel-proof", JSON.stringify({ challenge: encodeBase64url(new Uint8Array(32)), ticket: encodeBase64url(new Uint8Array(32)) })],
      ["POST", "/clock", JSON.stringify({ time: 1_790_000_000_000 })],
      ["POST", "/release/v1/cancel/abc", JSON.stringify({ cancel: "Bw" })],
      ["GET", "/local", ""],
    ]);
    expect(await keeperLocal(undefined)).toEqual({ ok: false, code: "unavailable" });
    const { keeper: odd } = fakeKeeper(() => ({ status: 200, json: { port: 0, secret: "AA" } }));
    expect(await keeperLocal(odd)).toEqual({ ok: false, code: "unavailable" });
  });
});

describe("a release the keeper made", () => {
  it("opens against the home device's background key, and a receipt checked as the key-release Worker's opens nothing", async () => {
    const person = new TestPerson();
    const { device, crypto: core, account } = person;
    const now = Date.now();
    const id = device.info().id;
    const statement = ok(device.sign("home", { account, prev: person.chain.last().head, seq: 1, to: id, at: now - HOUR }, "passcode")).signed;
    const home = ok(device.signHomeHead({ chain: person.chain, statement, home: id, at: now - HOUR })).head;
    ok(person.chain.extend(home));
    const heads = [...person.heads, home];
    const stub = syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
    await runInDurableObject(stub, async (_, state) => {
      const keys = new SyloKeys(cryptoModule, "local", account, state.storage);
      const frame = person.session(keys.activationKey);
      ok(await keys.openSession(bytes(frame.intent), bytes(frame.sealedKeys), async () => heads));
      const routine = person.routineIntent({ schedule: { tz: "UTC", at: [480] }, scopes: ["core"] });
      const scopes = ok(device.homeReleaseScopes({ chain: person.chain, intent: routine.bytes })).scopes;
      const activation = bytes(keys.activationKey);
      const members = {
        account,
        bundle: person.chain.last().head,
        seq: 1,
        intent: routine.id,
        aud: ok(core.decodeObject("activation-key", activation)).id,
        scopes: scopes.map((scope) => ({ scope: scope.scope, epoch: scope.epoch })),
        due: now,
        at: now,
      };
      const receipt = ok(device.sign("home-receipt", members, "background")).signed;
      const receiptId = ok(core.decodeObject("home-receipt", receipt)).id;
      const release = ok(device.sealHomeRelease({ chain: person.chain, activationKey: activation, receipt: receiptId, scopes })).release;
      // Read as a key-release Worker's receipt, a home's is another type: nothing opens.
      const asWorkers = keys.openRelease({ receipt, release, intent: routine.bytes, keySet: { generations: [] } as never });
      expect(asWorkers).toMatchObject({ ok: false, code: "wrong_type" });
      const opened = keys.openRelease({ receipt, release, intent: routine.bytes, keySet: HOME_RECEIPTS });
      expect(opened).toMatchObject({ ok: true, seq: 1 });
      expect(opened.ok && opened.live.scopes).toEqual(scopes);
    });
  });
});

describe("the runtime's wait for the keeper", () => {
  // A package's file, its id the hash of its bytes: here a stand-in of the id's form.
  const File = `/v1/blobs/pkf-${"A".repeat(43)}`;

  it("gives a package's upload time for its size at 1 Mbit/s past the keeper's own, at most a little over ten minutes; every other request 20 s", () => {
    expect(keeperWaitMs("PUT", "/v1/blobs/pkg-AAAAAAAAAAAAAAAAAAAAAA-0", 0)).toBe(25_000);
    expect(keeperWaitMs("PUT", "/v1/blobs/pkg-AAAAAAAAAAAAAAAAAAAAAA-0", 1_000_000)).toBe(33_000);
    let last = 0;
    for (const size of [1, 1_048_576, 33_554_432, 67_108_864, 134_217_728]) {
      const wait = keeperWaitMs("PUT", File, size);
      expect(wait).toBeGreaterThanOrEqual(last);
      expect(wait).toBeLessThanOrEqual(610_000);
      last = wait;
    }
    expect(keeperWaitMs("PUT", File, 134_217_728)).toBe(610_000);
    for (const [method, target] of [
      ["GET", "/v1/blobs/b_1"],
      ["PUT", "/v1/blobs/b_1"],
      ["GET", "/v1/usage"],
    ] as const) {
      expect(keeperWaitMs(method, target, 33_554_432)).toBe(20_000);
    }
  });

  // A 32 MiB part in 20 s needs about 13 Mbit/s, in the keeper's 15 about 17: a large account on a slower link could never move in.
  it("gives a package's download the time of the most it can bring at 1 Mbit/s, as its size isn't known before it comes", () => {
    const part = "/v1/blobs/pkg-AAAAAAAAAAAAAAAAAAAAAA-0";
    expect(keeperWaitMs("GET", part, 0)).toBe(keeperWaitMs("PUT", part, 33_554_432));
    expect(keeperWaitMs("GET", part, 0)).toBe(293_436);
    expect(keeperWaitMs("GET", `/v1/blobs/pkb-${"A".repeat(22)}-0`, 0)).toBe(293_436);
    expect(keeperWaitMs("GET", "/v1/blobs/pkg-AAAAAAAAAAAAAAAAAAAAAA-m", 0)).toBe(293_436);
    expect(keeperWaitMs("GET", File, 0)).toBe(keeperWaitMs("PUT", File, 67_108_864));
    expect(keeperWaitMs("GET", File, 0)).toBeLessThan(610_000);
    expect(keeperWaitMs("DELETE", part, 0)).toBe(20_000);
  });
});

describe("a home's error reports", () => {
  const canary = "canary-5c2e81a0-home-report";

  it("go to the keeper's /report as the SDK's envelope, scrubbed and tagged home, made with an address that never leaves the computer", async () => {
    const { keeper, sent } = fakeKeeper(() => ({ status: 202, json: { ok: true } }));
    const reports = new ErrorReports({ SYLO_ENV: "home", SYLO_RELEASE: "abc1234" }, { waitUntil: () => undefined, route: keeperReports(keeper) });
    // No DSN is bound at home, and a route's address is the keeper's to check, so reporting is on.
    expect(reports.state).toBe("on");
    const eventId = reports.report(plantedError(canary), "sylo.alarm");
    expect(await reports.flush()).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ url: "http://keeper/report", method: "POST" });
    expect(sent[0]?.body).not.toContain(canary);
    const [header, item, event] = (sent[0]?.body ?? "").split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
    // The SDK writes an address into an envelope only for a tunnel, so not even the placeholder reaches the keeper.
    expect(header).toMatchObject({ event_id: eventId });
    expect(JSON.stringify(header)).not.toContain(new URL(HOME_REPORT_DSN).hostname);
    expect(item).toMatchObject({ type: "event" });
    expect(event).toMatchObject({ event_id: eventId, release: "abc1234", environment: "home", tags: { component: "home", site: "sylo.alarm" } });
  });

  it("have no route with no keeper bound, so nothing is reported", () => {
    expect(keeperReports(undefined)).toBeUndefined();
    expect(new ErrorReports({ SYLO_ENV: "home" }, { waitUntil: () => undefined, route: keeperReports(undefined) }).state).toBe("off");
  });
});
