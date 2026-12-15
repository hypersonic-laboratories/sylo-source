// The pinned install's gate (./gate.ts): until a proof passed for a burst, nothing but the proof request reaches the server.
import { describe, expect, it, vi } from "vitest";
import { SignInClient } from "../auth/sign-in-client.ts";
import type { ProofVerdict } from "./core.ts";
import { carriesBearer, ServerUnproven, serverGate } from "./gate.ts";
import { PROOF_PATH } from "./proof.ts";
import { fakeCore, fakeServer, passing, SAMPLE_PIN, SAMPLE_SERVER, type SeenRequest } from "./test-rig.ts";

const API = SAMPLE_PIN.api;
const paths = (seen: readonly SeenRequest[]) => seen.map((request) => new URL(request.url).pathname);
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
