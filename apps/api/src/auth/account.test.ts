// GET /auth/account: the signed-in user's own sign-in address and phone-verified time, for Settings' Account page.
import { afterEach, describe, expect, it } from "vitest";
import { bearer, devSignIn, emailSignIn, json, startBackend, type TestBackend } from "../test/backend.ts";

const backends: TestBackend[] = [];
afterEach(async () => {
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
});

const account = (backend: TestBackend, token: string | undefined) =>
  backend.send({ method: "GET", target: "/auth/account", headers: token === undefined ? [] : [bearer(token)] });

describe("/auth/account", () => {
  it("answers the session's own address and phone state, and no other user's", async () => {
    const backend = await startBackend();
    backends.push(backend);
    const person = await emailSignIn(backend, "person@mail.example");
    const other = await emailSignIn(backend, "other@mail.example", { identity: new Uint8Array(32).fill(7) });
    const answer = await account(backend, person.token);
    expect(answer.status).toBe(200);
    expect(answer.json).toEqual({ email: "person@mail.example", phoneVerified: null });
    expect(answer.headers["cache-control"]).toBe("no-store");
    expect((await account(backend, other.token)).json).toEqual({ email: "other@mail.example", phoneVerified: null });
  });

  it("answers a null address for a dev sign-in and the time a phone was verified", async () => {
    const backend = await startBackend();
    backends.push(backend);
    const dev = await devSignIn(backend);
    await backend.pool.query("UPDATE api.users SET phone_verified = $1", [backend.clock.now]);
    expect((await account(backend, dev.token)).json).toEqual({ email: null, phoneVerified: backend.clock.now });
  });

  it("refuses a request with no live session", async () => {
    const backend = await startBackend();
    backends.push(backend);
    const answer = await account(backend, undefined);
    expect(answer.status).toBe(401);
    expect(answer.json).toEqual({ error: "unauthenticated" });
  });

  it("refuses an edge token, a signed-out session's token and a companion session's token", async () => {
    const backend = await startBackend();
    backends.push(backend);
    const person = await emailSignIn(backend, "person@mail.example");
    expect((await account(backend, person.edgeToken)).json).toEqual({ error: "unauthenticated" });
    // The same session once it is a companion's (it names a grant): its backend token is taken by the report route alone (rule 134).
    const companion = await emailSignIn(backend, "companion@mail.example", { identity: new Uint8Array(32).fill(9) });
    expect((await account(backend, companion.token)).status).toBe(200);
    await backend.pool.query("UPDATE api.sessions SET grant_id = $1 WHERE user_id = $2", [new Uint8Array(32).fill(5), companion.user]);
    const refused = await account(backend, companion.token);
    expect(refused.status).toBe(401);
    expect(refused.json).toEqual({ error: "unauthenticated" });
    await backend.send(json("POST", "/auth/sign-out", { session: person.session }));
    expect((await account(backend, person.token)).json).toEqual({ error: "unauthenticated" });
  });

  it("web_session_refused_on_auth_account: a web device's session reads none of it, and any other session still does", async () => {
    const backend = await startBackend();
    backends.push(backend);
    const web = await emailSignIn(backend, "web@mail.example", { identity: new Uint8Array(32).fill(11) });
    const full = await emailSignIn(backend, "full@mail.example", { identity: new Uint8Array(32).fill(12) });
    expect((await account(backend, web.token)).status).toBe(200);
    await backend.pool.query("UPDATE api.sessions SET web = true WHERE user_id = $1", [web.user]);
    const refused = await account(backend, web.token);
    expect([refused.status, refused.json]).toEqual([401, { error: "unauthenticated" }]);
    expect((await account(backend, full.token)).json).toEqual({ email: "full@mail.example", phoneVerified: null });
  });
});
