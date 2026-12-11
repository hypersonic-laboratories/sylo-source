import { encodeSessionClaims, joinSessionToken } from "@sylo/protocol/api/session-token";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it, vi } from "vitest";
import { heldEdgeToken } from "./credentials.ts";
import { SessionTokenSource } from "./session-tokens.ts";
import type { SessionTokens, SignInClient, SignInResult } from "./sign-in-client.ts";

const NOW = Date.UTC(2026, 9, 8, 12, 0, 0);
const MIN = 60_000;
const SESSION = encodeBase64url(new Uint8Array(32).fill(7));
const ACCOUNT = encodeBase64url(new Uint8Array(32).fill(9));

/** An edge token in the backend's format; its signature is filler, since the app never checks one. */
function edge(options: { readonly account?: boolean; readonly mark?: number } = {}): string {
  const claims = {
    sid: encodeBase64url(new Uint8Array(16).fill(1)),
    sub: "user-1",
    ...(options.account === false ? {} : { acct: ACCOUNT, slot: "main" as const }),
    aud: "edge" as const,
    env: "staging",
    iat: NOW + (options.mark ?? 0),
    exp: NOW + 15 * MIN,
  };
  return joinSessionToken("k1", encodeSessionClaims(claims), new Uint8Array(64).fill(3));
}

function source(results: readonly SignInResult<SessionTokens>[], clock: { now: number }) {
  const renew = vi.fn(
    async (_session: string): Promise<SignInResult<SessionTokens>> =>
      results[Math.min(renew.mock.calls.length - 1, results.length - 1)] ?? { ok: false, problem: "network" },
  );
  const client = { renew } as unknown as SignInClient;
  return { tokens: new SessionTokenSource(client, SESSION, { now: () => clock.now }), renew };
}

const issued = (token: string, minutes: number, clock: { now: number }): SignInResult<SessionTokens> => ({
  ok: true,
  value: { backendToken: "b", edgeToken: token, expires: clock.now + minutes * MIN },
});

describe("the token held", () => {
  it("is none before any renewal, and never asks the backend", () => {
    const clock = { now: NOW };
    const { tokens, renew } = source([], clock);
    expect(tokens.held()).toBeUndefined();
    expect(renew).not.toHaveBeenCalled();
  });

  it("is the edge token with five minutes left, handed back with no call to the backend", async () => {
    const clock = { now: NOW };
    const token = edge();
    const { tokens, renew } = source([issued(token, 15, clock)], clock);
    await tokens.edgeToken();
    clock.now += 10 * MIN;
    expect(tokens.held()).toBe(token);
    expect(renew).toHaveBeenCalledTimes(1);
  });

  it("is none within a minute of the end, and none once it ended, so an expired token never opens a socket", async () => {
    const clock = { now: NOW };
    const { tokens, renew } = source([issued(edge(), 15, clock)], clock);
    await tokens.edgeToken();
    clock.now += 14 * MIN + 30_000;
    expect(tokens.held()).toBeUndefined();
    clock.now += 10 * MIN;
    expect(tokens.held()).toBeUndefined();
    expect(renew).toHaveBeenCalledTimes(1);
  });

  it("is none for a token that names no account, which the edge refuses", async () => {
    const clock = { now: NOW };
    const { tokens } = source([issued(edge({ account: false }), 15, clock)], clock);
    await tokens.hasAccount();
    expect(tokens.held()).toBeUndefined();
  });

  it("is none for a token that does not read", async () => {
    const clock = { now: NOW };
    const { tokens } = source([issued("not-a-token", 15, clock)], clock);
    await tokens.backendToken();
    expect(tokens.held()).toBeUndefined();
  });

  it("is none while a renewal that replaces it is under way, as the token source clears its token first", async () => {
    const clock = { now: NOW };
    const { tokens, renew } = source([issued(edge(), 15, clock)], clock);
    await tokens.edgeToken();
    clock.now += 14 * MIN + 30_000;
    renew.mockImplementationOnce(() => new Promise(() => undefined));
    void tokens.edgeToken();
    expect(tokens.held()).toBeUndefined();
  });
});

describe("a token the edge may have refused", () => {
  it("is let go of when it is the one held, so the next asks for a new one; another token's word changes nothing", async () => {
    const clock = { now: NOW };
    const first = edge({ mark: 1 });
    const next = edge({ mark: 2 });
    const { tokens, renew } = source([issued(first, 15, clock), issued(next, 15, clock)], clock);
    await tokens.edgeToken();
    tokens.letGo(next);
    expect(tokens.held()).toBe(first);
    tokens.letGo(first);
    expect(tokens.held()).toBeUndefined();
    expect(await tokens.edgeToken()).toBe(next);
    expect(renew).toHaveBeenCalledTimes(2);
  });
});

describe("a device clock that is not the backend's", () => {
  /** What the backend answers at its own time, NOW: a token issued then for fifteen minutes, with its end in the backend's time. */
  const fromBackend = (token: string): SignInResult<SessionTokens> => ({ ok: true, value: { backendToken: "b", edgeToken: token, expires: NOW + 15 * MIN } });

  // Breaks if the end is read against the device's clock: two minutes slow, it holds a token past the end the edge refuses it at.
  it("two minutes slow, holds no token within a minute of its end, nor after it, and renews it", async () => {
    const clock = { now: NOW - 2 * MIN };
    const token = edge();
    const { tokens, renew } = source([fromBackend(token)], clock);
    await tokens.edgeToken();
    // the backend's clock says two minutes are left
    clock.now += 13 * MIN;
    expect(tokens.held()).toBe(token);
    // thirty seconds left
    clock.now += 90_000;
    expect(tokens.held()).toBeUndefined();
    // ended thirty seconds ago
    clock.now += MIN;
    expect(tokens.held()).toBeUndefined();
    await tokens.edgeToken();
    expect(renew).toHaveBeenCalledTimes(2);
  });

  // Breaks the other way round: twenty minutes fast, a token just issued reads as ended, so no connection ever opens with one held.
  it("twenty minutes fast, holds the token it was just given until a minute before its end", async () => {
    const clock = { now: NOW + 20 * MIN };
    const token = edge();
    const { tokens, renew } = source([fromBackend(token)], clock);
    await tokens.edgeToken();
    expect(tokens.held()).toBe(token);
    clock.now += 13 * MIN;
    expect(tokens.held()).toBe(token);
    clock.now += MIN + 30_000;
    expect(tokens.held()).toBeUndefined();
    expect(renew).toHaveBeenCalledTimes(1);
  });
});

describe("heldEdgeToken", () => {
  it("is a dev credential's token, and the session's held one otherwise", async () => {
    const clock = { now: NOW };
    const token = edge();
    const { tokens } = source([issued(token, 15, clock)], clock);
    expect(heldEdgeToken({ kind: "dev", token: "d".repeat(32) }, undefined)()).toBe("d".repeat(32));
    const session = heldEdgeToken({ kind: "session", session: SESSION, user: "user-1" }, tokens);
    expect(session()).toBeUndefined();
    await tokens.edgeToken();
    expect(session()).toBe(token);
    expect(heldEdgeToken(undefined, undefined)()).toBeUndefined();
  });
});

describe("renewing ahead", () => {
  it("renews a token with under ten minutes left, keeps the old one until the new one lands, and asks once", async () => {
    const clock = { now: NOW };
    const first = edge({ mark: 1 });
    const next = edge({ mark: 2 });
    const { tokens, renew } = source([issued(first, 15, clock), issued(next, 15, clock)], clock);
    await tokens.edgeToken();
    clock.now += 6 * MIN;
    tokens.renewAhead();
    tokens.renewAhead();
    expect(renew).toHaveBeenCalledTimes(2);
    expect(tokens.held()).toBe(first);
    await vi.waitFor(() => expect(tokens.held()).toBe(next));
    expect(renew).toHaveBeenCalledTimes(2);
  });

  it("leaves a token with more than ten minutes, or none, alone", async () => {
    const clock = { now: NOW };
    const { tokens, renew } = source([issued(edge(), 15, clock)], clock);
    tokens.renewAhead();
    expect(renew).not.toHaveBeenCalled();
    await tokens.edgeToken();
    clock.now += 2 * MIN;
    tokens.renewAhead();
    expect(renew).toHaveBeenCalledTimes(1);
  });

  it("does not enroll or renew a token that names no account", async () => {
    const clock = { now: NOW };
    const { tokens, renew } = source([issued(edge({ account: false }), 15, clock)], clock);
    await tokens.hasAccount();
    clock.now += 12 * MIN;
    tokens.renewAhead();
    expect(renew).toHaveBeenCalledTimes(1);
  });

  it("ignores a failed renewal: the token held stays, and the return renews as it does today", async () => {
    const clock = { now: NOW };
    const first = edge();
    const { tokens, renew } = source([issued(first, 15, clock), { ok: false, problem: "network" }], clock);
    await tokens.edgeToken();
    clock.now += 8 * MIN;
    tokens.renewAhead();
    await vi.waitFor(() => expect(renew).toHaveBeenCalledTimes(2));
    await Promise.resolve();
    expect(tokens.held()).toBe(first);
    // (and a later hide may ask again)
    tokens.renewAhead();
    expect(renew).toHaveBeenCalledTimes(3);
  });
});
