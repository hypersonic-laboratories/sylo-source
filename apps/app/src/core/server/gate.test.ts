// The pinned install's gate (./gate.ts): until a proof passed for a burst, nothing but the proof request reaches the server.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SignInClient } from "../auth/sign-in-client.ts";
import type { ProofVerdict } from "./core.ts";
import { carriesBearer, ServerUnproven, serverGate } from "./gate.ts";
import { PROOF_PATH } from "./proof.ts";
import { fakeCore, fakeServer, passing, proofFor, SAMPLE_PIN, SAMPLE_SERVER, type SeenRequest } from "./test-rig.ts";

const API = SAMPLE_PIN.api;
const paths = (seen: readonly SeenRequest[]) => seen.map((request) => new URL(request.url).pathname);
const AT = Date.UTC(2026, 11, 16, 12, 0, 0);
const SIGNED_IN = { session: "s".repeat(43), user: "user-1", backendToken: "b.t", edgeToken: "e.t", expires: 1 };
const TOKENS = { backendToken: "b.t", edgeToken: "e.t", expires: 1 };

function gated(verdict?: Parameters<typeof fakeCore>[0]) {
  const core = fakeCore(verdict);
  const server = fakeServer({
    "/auth/email/start": { challenge: "c".repeat(22) },
    "/auth/email/verify": SIGNED_IN,
    "/auth/token": TOKENS,
    "/auth/sign-out": {},
    "/auth/account": { email: "person@example.com", phoneVerified: null },
  });
  const gate = serverGate({ pin: SAMPLE_PIN, core: async () => core, fetch: server.fetch });
  return { core, server, gate, client: new SignInClient(API, gate.fetch(server.fetch)) };
}

describe("a pinned install's credential-bearing calls", () => {
  it("each sign-in step, a renewal and the sign-out go only right after a proof of their own, never following a redirect", async () => {
    const { server, client, core } = gated();
    await client.startEmail("person@example.com");
    await client.verifyEmail("c".repeat(22), "123456");
    await client.renew("s".repeat(43));
    await client.signOut("s".repeat(43));
    expect(paths(server.seen)).toEqual([
      PROOF_PATH,
      "/auth/email/start",
      PROOF_PATH,
      "/auth/email/verify",
      PROOF_PATH,
      "/auth/token",
      PROOF_PATH,
      "/auth/sign-out",
    ]);
    expect(server.seen.filter((request) => !request.url.endsWith(PROOF_PATH)).every((request) => request.redirect === "error")).toBe(true);
    expect(new Set(core.nonces).size).toBe(4);
  });

  it("send nothing of the person's when the proof doesn't pass: the email, the code and the session's secret stay on the device", async () => {
    for (const code of ["server_changed", "wrong_challenge", "wrong_origin", "bad_signature", "wrong_env"] as const) {
      const verdict = (): ProofVerdict => {
        if (code === "server_changed") {
          return { ok: false, code, fingerprint: "ABCDE-FGHJK-MNPQR-STUVW" };
        }
        if (code === "wrong_origin") {
          return { ok: false, code, origin: "https://elsewhere.example.com" };
        }
        return { ok: false, code };
      };
      const { server, client, gate } = gated(verdict);
      expect(await client.startEmail("person@example.com")).toEqual({ ok: false, problem: "network" });
      expect(await client.verifyEmail("c".repeat(22), "123456")).toEqual({ ok: false, problem: "network" });
      expect(await client.renew("s".repeat(43))).toEqual({ ok: false, problem: "network" });
      await client.signOut("s".repeat(43));
      expect(paths(server.seen).every((path) => path === PROOF_PATH)).toBe(true);
      expect(JSON.stringify(server.seen)).not.toMatch(/person@example\.com|123456|s{43}/);
      // the core's verdict whole: a changed key's fingerprint and a moved server's origin reach the screens as the core reported them
      expect(gate.last()).toEqual(verdict());
    }
  });

  it("send nothing while the device's core can't check a server", async () => {
    const server = fakeServer();
    const gate = serverGate({ pin: SAMPLE_PIN, core: async () => undefined, fetch: server.fetch });
    const client = new SignInClient(API, gate.fetch(server.fetch));
    expect(await client.startEmail("person@example.com")).toEqual({ ok: false, problem: "network" });
    expect(server.seen).toEqual([]);
    expect(gate.last()).toEqual({ ok: false, code: "no_core" });
  });

  it("a call carrying a bearer token belongs to the burst that minted it: it takes no proof of its own", async () => {
    const { server, client } = gated();
    expect(await client.account("b.t")).toEqual({ ok: true, value: { email: "person@example.com", phoneVerified: null } });
    expect(paths(server.seen)).toEqual(["/auth/account"]);
  });

  it("a report takes a proof of its own, a bearer token or not", async () => {
    const { server, gate } = gated();
    const send = gate.proving(server.fetch);
    await send(`${API}/v1/feedback`, { method: "POST", headers: { authorization: "Bearer b.t" }, body: "{}" });
    expect(paths(server.seen)).toEqual([PROOF_PATH, "/v1/feedback"]);
  });

  it("never sends to another host than the server's", async () => {
    const { server, gate } = gated();
    await expect(gate.fetch(server.fetch)("https://elsewhere.example.com/auth/token", { method: "POST", body: "{}" })).rejects.toThrow(TypeError);
    expect(paths(server.seen).filter((path) => path !== PROOF_PATH)).toEqual([]);
  });

  it("keeps a newer release, API version or code delivery, and holds a burst back when the addresses moved", async () => {
    const onNewer = vi.fn();
    const onMoved = vi.fn();
    const newer = { ...SAMPLE_SERVER, release: "2027.1.0", code: "email" as const };
    const core = fakeCore(() => passing(newer));
    const server = fakeServer({ "/auth/token": TOKENS });
    const gate = serverGate({ pin: SAMPLE_PIN, core: async () => core, fetch: server.fetch, onNewer, onMoved });
    await gate.prove();
    expect(onNewer).toHaveBeenCalledWith(newer);
    const moved = { ...SAMPLE_SERVER, api: "https://sylo.example.com:9443" };
    const movedGate = serverGate({ pin: SAMPLE_PIN, core: async () => fakeCore(() => passing(moved)), fetch: server.fetch, onMoved });
    await expect(movedGate.prove()).rejects.toBeInstanceOf(ServerUnproven);
    expect(onMoved).toHaveBeenCalledWith(moved);
    expect(movedGate.last()).toEqual({ ok: false, code: "addresses_moved", server: moved });
  });

  it("tells whoever listens what the last proof came to", async () => {
    const { gate } = gated();
    const heard = vi.fn();
    const stop = gate.subscribe(heard);
    await gate.prove();
    stop();
    await gate.prove();
    expect(heard).toHaveBeenCalledTimes(1);
    expect(gate.last()).toEqual(passing());
  });
});

describe("a server that answers busy (429) to the proof's request", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(AT);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** The gate of a server whose proof route answers 429 with `retryAfter` while `answer.busy`, and a proof otherwise. */
  function busyGate(retryAfter: string | undefined) {
    const answer: { busy: boolean } = { busy: true };
    const core = fakeCore();
    const server = fakeServer({ "/auth/email/start": { challenge: "c".repeat(22) }, "/auth/token": TOKENS, "/auth/sign-out": {} });
    const fetch = async (url: string, init: RequestInit): Promise<Response> => {
      if (answer.busy && url.endsWith(PROOF_PATH)) {
        server.seen.push({ url, method: init.method ?? "GET", redirect: init.redirect, bearer: false, body: String(init.body) });
        return Response.json({ error: "rate_limited" }, { status: 429, headers: retryAfter === undefined ? {} : { "retry-after": retryAfter } });
      }
      return server.fetch(url, init);
    };
    const onNewer = vi.fn();
    const onMoved = vi.fn();
    const gate = serverGate({ pin: SAMPLE_PIN, core: async () => core, fetch, onNewer, onMoved });
    return { answer, core, server, gate, onNewer, onMoved, client: new SignInClient(API, gate.fetch(fetch)) };
  }

  it("is never a pass: the email and the session's secret stay on the device, and the pin is neither changed nor moved", async () => {
    const { server, gate, client, onNewer, onMoved } = busyGate("30");
    expect(await client.startEmail("person@example.com")).toEqual({ ok: false, problem: "network" });
    expect(await client.renew("s".repeat(43))).toEqual({ ok: false, problem: "network" });
    await client.signOut("s".repeat(43));
    expect(paths(server.seen)).toEqual([PROOF_PATH]);
    expect(JSON.stringify(server.seen)).not.toMatch(/person@example\.com|s{43}/);
    expect(onNewer).not.toHaveBeenCalled();
    expect(onMoved).not.toHaveBeenCalled();
    // busy, never "another server answers here": the sign-in screen's watch opens the stop screen only for server_changed
    expect(gate.last()).toMatchObject({ ok: false, code: "busy" });
  });

  it("is not asked again until its wait is over: every burst meanwhile is refused with nothing sent, the proof's request included", async () => {
    const { answer, server, gate, client } = busyGate("30");
    await expect(gate.prove()).rejects.toBeInstanceOf(ServerUnproven);
    vi.setSystemTime(AT + 29_999);
    await expect(gate.prove()).rejects.toMatchObject({ outcome: { ok: false, code: "busy", waitMs: 1 } });
    expect(await client.renew("s".repeat(43))).toEqual({ ok: false, problem: "network" });
    expect(paths(server.seen)).toEqual([PROOF_PATH]);
    vi.setSystemTime(AT + 30_000);
    answer.busy = false;
    expect(await client.renew("s".repeat(43))).toMatchObject({ ok: true });
    expect(paths(server.seen)).toEqual([PROOF_PATH, PROOF_PATH, "/auth/token"]);
  });

  it("is waited out for ten seconds when it says no wait this side reads, a second when it says none, and a minute at most", async () => {
    for (const [retryAfter, waitMs] of [
      [undefined, 10_000],
      ["0", 1_000],
      ["86400", 60_000],
    ] as const) {
      vi.setSystemTime(AT);
      const { server, gate } = busyGate(retryAfter);
      await expect(gate.prove()).rejects.toMatchObject({ outcome: { code: "busy", waitMs } });
      vi.setSystemTime(AT + waitMs - 1);
      await expect(gate.prove()).rejects.toBeInstanceOf(ServerUnproven);
      expect(paths(server.seen), `Retry-After ${retryAfter}`).toEqual([PROOF_PATH]);
      vi.setSystemTime(AT + waitMs);
      await expect(gate.prove()).rejects.toBeInstanceOf(ServerUnproven);
      expect(paths(server.seen), `Retry-After ${retryAfter}`).toEqual([PROOF_PATH, PROOF_PATH]);
    }
  });

  it("hides no stop for good: once its wait is over, another key answering there reaches the screens as it does today", async () => {
    const busy: { now: boolean } = { now: true };
    const core = fakeCore(() => ({ ok: false, code: "server_changed", fingerprint: "ABCDE-FGHJK-MNPQR-STUVW" }));
    const server = fakeServer();
    const fetch = async (url: string, init: RequestInit): Promise<Response> =>
      busy.now ? Response.json({ error: "rate_limited" }, { status: 429, headers: { "retry-after": "60" } }) : server.fetch(url, init);
    const gate = serverGate({ pin: SAMPLE_PIN, core: async () => core, fetch });
    await expect(gate.prove()).rejects.toBeInstanceOf(ServerUnproven);
    busy.now = false;
    vi.setSystemTime(AT + 60_000);
    await expect(gate.prove()).rejects.toBeInstanceOf(ServerUnproven);
    expect(gate.last()).toEqual({ ok: false, code: "server_changed", fingerprint: "ABCDE-FGHJK-MNPQR-STUVW" });
  });

  /** A gate whose proof requests wait until the test answers each, by its turn: 429 or the proof. */
  function heldAnswers() {
    const waiting: { readonly nonce: string; readonly answer: (response: Response) => void }[] = [];
    const server = fakeServer();
    const fetch = (url: string, init: RequestInit): Promise<Response> => {
      server.seen.push({ url, method: init.method ?? "GET", redirect: init.redirect, bearer: false, body: String(init.body) });
      const nonce = JSON.parse(String(init.body)).nonce as string;
      return new Promise((resolve) => waiting.push({ nonce, answer: resolve }));
    };
    const gate = serverGate({ pin: SAMPLE_PIN, core: async () => fakeCore(), fetch });
    const answer = (turn: number, busy: boolean) => {
      const held = waiting[turn];
      if (held === undefined) {
        throw new Error(`no request ${turn} waits`);
      }
      held.answer(
        busy ? Response.json({ error: "rate_limited" }, { status: 429, headers: { "retry-after": "60" } }) : Response.json({ proof: proofFor(held.nonce) }),
      );
    };
    return { server, gate, answer, waiting };
  }

  it("ends its wait when another burst's proof passes after the busy answer came: the server has answered since", async () => {
    const { server, gate, answer, waiting } = heldAnswers();
    const first = gate.prove();
    const second = gate.prove();
    await vi.waitFor(() => expect(waiting).toHaveLength(2));
    answer(0, true);
    await expect(first).rejects.toMatchObject({ outcome: { code: "busy" } });
    answer(1, false);
    // the pass is for its own burst alone; it only lets the next burst ask
    expect(await second).toEqual(passing());
    const third = gate.prove();
    await vi.waitFor(() => expect(waiting).toHaveLength(3));
    answer(2, false);
    expect(await third).toEqual(passing());
    expect(paths(server.seen)).toEqual([PROOF_PATH, PROOF_PATH, PROOF_PATH]);
  });

  it("arms no wait from a busy answer to an ask begun before the latest pass, though it comes after it", async () => {
    const { server, gate, answer, waiting } = heldAnswers();
    const first = gate.prove();
    const second = gate.prove();
    await vi.waitFor(() => expect(waiting).toHaveLength(2));
    answer(1, false);
    expect(await second).toEqual(passing());
    answer(0, true);
    // the late busy answer still refuses its own burst
    await expect(first).rejects.toMatchObject({ outcome: { code: "busy" } });
    const third = gate.prove();
    await vi.waitFor(() => expect(waiting).toHaveLength(3));
    answer(2, false);
    expect(await third).toEqual(passing());
    expect(paths(server.seen)).toEqual([PROOF_PATH, PROOF_PATH, PROOF_PATH]);
  });

  it("is asked again once the device's clock was set back past the longest wait: a clock can't hold the gate shut for hours", async () => {
    const { server, gate } = busyGate("60");
    await expect(gate.prove()).rejects.toBeInstanceOf(ServerUnproven);
    vi.setSystemTime(AT - 3_600_000);
    await expect(gate.prove()).rejects.toBeInstanceOf(ServerUnproven);
    expect(paths(server.seen)).toEqual([PROOF_PATH, PROOF_PATH]);
  });

  it("holds nothing back after any other failure: a server that isn't one is asked again at the next burst, as before", async () => {
    const core = fakeCore(() => ({ ok: false, code: "bad_signature" }));
    const server = fakeServer();
    const gate = serverGate({ pin: SAMPLE_PIN, core: async () => core, fetch: server.fetch });
    await expect(gate.prove()).rejects.toBeInstanceOf(ServerUnproven);
    await expect(gate.prove()).rejects.toBeInstanceOf(ServerUnproven);
    expect(paths(server.seen)).toEqual([PROOF_PATH, PROOF_PATH]);
  });
});

describe("a bearer token in a request's headers", () => {
  it("is read from every form headers take, and nothing else counts", () => {
    expect(carriesBearer({ authorization: "Bearer t" })).toBe(true);
    expect(carriesBearer({ ["Authorization" as string]: "Bearer t" })).toBe(true);
    expect(carriesBearer(new Headers({ authorization: "Bearer t" }))).toBe(true);
    expect(carriesBearer([["authorization", "Bearer t"]])).toBe(true);
    const none: readonly RequestInit["headers"][] = [
      undefined,
      {},
      { authorization: "Bearer " },
      { authorization: "Basic t" },
      { "x-authorization": "Bearer t" },
    ];
    for (const headers of none) {
      expect(carriesBearer(headers)).toBe(false);
    }
  });
});

describe("where a pinned install's calls go and come back from", () => {
  it("never over plain http, even to the server's own host", async () => {
    const { server, gate } = gated();
    await expect(gate.fetch(server.fetch)("http://sylo.example.com:8443/auth/token", { method: "POST", body: "{}" })).rejects.toThrow(TypeError);
    expect(paths(server.seen).filter((path) => path !== PROOF_PATH)).toEqual([]);
  });

  it("never uses an answer that came from another origin, as a phone's fetch follows a redirect whatever `redirect` says", async () => {
    const elsewhere = async (url: string, init: RequestInit): Promise<Response> => {
      if (url.endsWith(PROOF_PATH)) {
        return fakeServer().fetch(url, init);
      }
      const answer = Response.json(TOKENS);
      Object.defineProperty(answer, "url", { value: "https://elsewhere.example.com/auth/token" });
      return answer;
    };
    const core = fakeCore();
    const gate = serverGate({ pin: SAMPLE_PIN, core: async () => core, fetch: elsewhere });
    expect(await new SignInClient(API, gate.fetch(elsewhere)).renew("s".repeat(43))).toEqual({ ok: false, problem: "network" });
  });
});

describe("a proof's word (client protocol, rule 1168)", () => {
  const says = (proves: boolean, marked: boolean) => (): ProofVerdict => ({ ok: true, server: SAMPLE_SERVER, proves, marked });

  it("is given to the burst that asked for it: whether the server proves its connections, and whether the instance it was checked on is marked", async () => {
    for (const [proves, marked] of [
      [true, false],
      [false, true],
      [true, true],
      [false, false],
    ] as const) {
      const { gate } = gated(says(proves, marked));
      expect(await gate.prove(), `proves ${proves}, marked ${marked}`).toEqual({ ok: true, server: SAMPLE_SERVER, proves, marked });
    }
  });

  it("is that burst's alone: a later proof that fails gives nothing and takes back nothing an earlier one gave", async () => {
    const answer: { passes: boolean } = { passes: true };
    const { gate } = gated(() => (answer.passes ? { ok: true, server: SAMPLE_SERVER, proves: true, marked: false } : { ok: false, code: "wrong_challenge" }));
    const earlier = await gate.prove();
    answer.passes = false;
    await expect(gate.prove()).rejects.toBeInstanceOf(ServerUnproven);
    expect(earlier).toEqual({ ok: true, server: SAMPLE_SERVER, proves: true, marked: false });
    // the screens see the latest outcome; no burst acts on it
    expect(gate.last()).toEqual({ ok: false, code: "wrong_challenge" });
  });
});

describe("a proof that marks the device's instance (crypto objects spec, rule 369)", () => {
  function marking(kept: () => Promise<void>) {
    const core = { ...fakeCore(() => ({ ok: true, server: SAMPLE_SERVER, proves: true, marked: true })), kept };
    const server = fakeServer({ "/auth/token": TOKENS });
    const gate = serverGate({ pin: SAMPLE_PIN, core: async () => core, fetch: server.fetch });
    return { server, client: new SignInClient(API, gate.fetch(server.fetch)) };
  }

  it("has the device's record sealed again before the burst it was asked for goes", async () => {
    const order: string[] = [];
    // the seal ends a moment later, as the phone's write of its vault does: the burst waits for it
    const { server, client } = marking(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      order.push(`kept after ${paths(server.seen).join(",")}`);
    });
    await client.renew("s".repeat(43));
    expect(order).toEqual([`kept after ${PROOF_PATH}`]);
    expect(paths(server.seen)).toEqual([PROOF_PATH, "/auth/token"]);
  });

  it("lets the burst go when the seal fails: the device keeps refusing every seal to an activation until it is sealed", async () => {
    const { server, client } = marking(() => Promise.reject(new Error("keychain")));
    await client.renew("s".repeat(43));
    expect(paths(server.seen)).toEqual([PROOF_PATH, "/auth/token"]);
  });
});
