// The edge's side of the Locked folder's password (key release spec, rules 73 to 75): the port the files desk reaches the Worker through, with a stand-in binding.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { lockPasswordPort } from "./keyrelease.ts";

const ACCOUNT = new Uint8Array(32).fill(1);
const LOCK = new Uint8Array(16).fill(2);
const KID = new Uint8Array(16).fill(3);
const REQUEST = new Uint8Array(120).fill(4);

function binding(status: number, body: unknown, seen: { target?: string; body?: unknown } = {}): Pick<Fetcher, "fetch"> {
  return {
    fetch: async (input, init) => {
      seen.target = new URL(String(input)).pathname;
      seen.body = init?.body === undefined ? undefined : JSON.parse(String(init.body));
      return Response.json(body, { status });
    },
  };
}

describe("the password's port to the key-release Worker", () => {
  it("sends a try with the account in the path and the lock the object names, and says the Worker's word as it was said", async () => {
    const seen: { target?: string; body?: unknown } = {};
    const logged: Record<string, unknown>[] = [];
    const port = lockPasswordPort({ KEYRELEASE: binding(200, { outcome: "wrong", left: 15, seconds: 60 }, seen) }, ACCOUNT, (_event, fields) =>
      logged.push({ ...fields }),
    );
    expect(await port.attempt({ lock: LOCK, kid: KID, generation: 1, request: REQUEST })).toEqual({ kind: "wrong", left: 15, seconds: 60 });
    expect(seen.target).toBe(`/v1/lockpw/${encodeBase64url(ACCOUNT)}`);
    expect(seen.body).toEqual({ generation: 1, lock: encodeBase64url(LOCK), kid: encodeBase64url(KID), request: encodeBase64url(REQUEST) });
    // Only a status and an outcome are logged: never a request, an answer, a lock or an account.
    expect(JSON.stringify(logged)).not.toContain(encodeBase64url(REQUEST));
    expect(JSON.stringify(logged)).not.toContain(encodeBase64url(ACCOUNT));
    expect(
      await lockPasswordPort({ KEYRELEASE: binding(200, { outcome: "wait", seconds: 9 }) }, ACCOUNT).attempt({
        lock: LOCK,
        kid: KID,
        generation: 1,
        request: REQUEST,
      }),
    ).toEqual({ kind: "wait", seconds: 9 });
    expect(
      await lockPasswordPort({ KEYRELEASE: binding(200, { outcome: "ok", answer: "AAAA" }) }, ACCOUNT).attempt({
        lock: LOCK,
        kid: KID,
        generation: 1,
        request: REQUEST,
      }),
    ).toEqual({ kind: "ok", answer: "AAAA" });
    expect(
      await lockPasswordPort({ KEYRELEASE: binding(200, { outcome: "ok" }) }, ACCOUNT).attempt({
        lock: LOCK,
        kid: KID,
        generation: 1,
        request: REQUEST,
      }),
    ).toMatchObject({ kind: "refused" });
  });

  it("says not_here for no binding or a Worker with no such route, unavailable for one that can't answer, and refused for a refusal", async () => {
    const attempt = (keyrelease: Pick<Fetcher, "fetch"> | undefined) =>
      lockPasswordPort(keyrelease === undefined ? {} : { KEYRELEASE: keyrelease }, ACCOUNT).attempt({
        lock: LOCK,
        kid: KID,
        generation: 1,
        request: REQUEST,
      });
    expect(await attempt(undefined)).toEqual({ kind: "refused", code: "not_here" });
    expect(await attempt(binding(404, { error: "not_found" }))).toEqual({ kind: "refused", code: "not_here" });
    expect(await attempt(binding(503, { error: "unavailable" }))).toEqual({ kind: "refused", code: "unavailable" });
    expect(await attempt(binding(403, { error: "lock_refused", detail: "wrong_item" }))).toEqual({ kind: "refused", code: "refused" });
    const down: Pick<Fetcher, "fetch"> = {
      fetch: async () => {
        throw new Error("down");
      },
    };
    expect(await attempt(down)).toEqual({ kind: "refused", code: "unavailable" });
  });

  it("sets, removes and asks the state through the Worker's other routes", async () => {
    const seen: { target?: string; body?: unknown } = {};
    const set = await lockPasswordPort({ KEYRELEASE: binding(200, { answer: "AAAA" }, seen) }, ACCOUNT).set({
      lock: LOCK,
      kid: KID,
      generation: 1,
      statement: new Uint8Array([1, 2, 3]),
      request: REQUEST,
    });
    expect(set).toEqual({ kind: "done", answer: "AAAA" });
    expect(seen.target).toBe(`/v1/lockpwset/${encodeBase64url(ACCOUNT)}`);
    expect(
      await lockPasswordPort({ KEYRELEASE: binding(200, {}, seen) }, ACCOUNT).set({ lock: LOCK, kid: KID, generation: 1, statement: new Uint8Array([1]) }),
    ).toEqual({ kind: "done" });
    expect(seen.body).not.toHaveProperty("request");
    expect(
      await lockPasswordPort({ KEYRELEASE: binding(403, { error: "lock_refused", detail: "wrong_key_role" }) }, ACCOUNT).set({
        lock: LOCK,
        kid: KID,
        generation: 1,
        statement: new Uint8Array([1]),
      }),
    ).toEqual({
      kind: "refused",
      code: "refused",
    });
    expect(
      await lockPasswordPort({ KEYRELEASE: binding(200, { set: true, seq: 2, generation: 1, off: false }) }, ACCOUNT).state({ lock: LOCK, kid: KID }),
    ).toEqual({
      kind: "state",
      set: true,
      seq: 2,
      generation: 1,
      off: false,
    });
  });
});
