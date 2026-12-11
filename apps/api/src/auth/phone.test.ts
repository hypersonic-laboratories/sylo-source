// Phone verification for the demo against the real backend: a Firebase ID token from a signed-in session marks its user phone-verified, and
// only the time is kept.
import { afterEach, describe, expect, it } from "vitest";
import { bearer, devSignIn, json, type SignedIn, startBackend, type TestBackend } from "../test/backend.ts";
import { FIREBASE_PROJECT, firebaseToken, googleKeys, PHONE_NUMBER, signingKey } from "../test/firebase.ts";
import { firebaseVerifier } from "./firebase.ts";

const KEY = signingKey("key-1");
const backends: TestBackend[] = [];
afterEach(async () => {
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
});

async function signedIn(options: { readonly phone?: boolean } = {}): Promise<{ backend: TestBackend; user: SignedIn; google: ReturnType<typeof googleKeys> }> {
  const google = googleKeys([KEY]);
  const phone = options.phone === false ? undefined : firebaseVerifier(FIREBASE_PROJECT, { event: () => undefined }, google.send);
  const backend = await startBackend(phone === undefined ? {} : { phone });
  backends.push(backend);
  return { backend, user: await devSignIn(backend), google };
}

const tokenAt = (backend: TestBackend, claims: Record<string, unknown> = {}) => firebaseToken({ at: Math.floor(backend.clock.now / 1000), key: KEY, claims });
const post = (backend: TestBackend, token: string | undefined, idToken: string) =>
  backend.send(json("POST", "/auth/phone", { idToken }, token === undefined ? [] : [bearer(token)]));
const state = (backend: TestBackend, token: string | undefined) =>
  backend.send({ method: "GET", target: "/auth/phone", headers: token === undefined ? [] : [bearer(token)] });

describe("/auth/phone", () => {
  it("marks the session's user phone-verified with a good token, answering when, and keeps no number", async () => {
    const { backend, user } = await signedIn();
    expect((await state(backend, user.token)).json).toEqual({ phoneVerified: null });
    const verified = await post(backend, user.token, tokenAt(backend));
    expect(verified.status).toBe(200);
    expect(verified.json).toEqual({ phoneVerified: backend.clock.now });
    expect(verified.headers["cache-control"]).toBe("no-store");
    expect((await state(backend, user.token)).json).toEqual({ phoneVerified: backend.clock.now });
    const first = backend.clock.now;
    backend.clock.now += 60_000;
    expect((await post(backend, user.token, tokenAt(backend))).json).toEqual({ phoneVerified: first + 60_000 });
    const { rows } = await backend.pool.query("SELECT row_to_json(u)::text AS row FROM api.users u");
    expect(JSON.stringify(rows)).not.toContain(PHONE_NUMBER.slice(1));
    expect(JSON.stringify(backend.logged)).not.toContain(PHONE_NUMBER.slice(1));
  });

  it("refuses a forged token, one for another project or issuer, an expired one, and one with no phone number, marking nothing", async () => {
    const { backend, user } = await signedIn();
    const at = Math.floor(backend.clock.now / 1000);
    const refused = [
      firebaseToken({ at, key: signingKey("key-1") }),
      tokenAt(backend, { aud: "another-project" }),
      tokenAt(backend, { iss: "https://securetoken.google.com/another-project" }),
      firebaseToken({ at: at - 7200, key: KEY }),
      tokenAt(backend, { phone_number: undefined }),
    ];
    for (const idToken of refused) {
      const answer = await post(backend, user.token, idToken);
      expect(answer.status).toBe(400);
      expect(answer.json).toEqual({ error: "phone_refused" });
    }
    expect(backend.logged.filter((line) => line.event === "phone.refused").map((line) => line.fields.reason)).toEqual([
      "signature",
      "audience",
      "issuer",
      "time",
      "phone",
    ]);
    expect((await state(backend, user.token)).json).toEqual({ phoneVerified: null });
  });

  it("needs a live session's backend token: none, an edge token or a signed-out session's is refused", async () => {
    const { backend, user } = await signedIn();
    const idToken = tokenAt(backend);
    expect((await post(backend, undefined, idToken)).json).toEqual({ error: "unauthenticated" });
    expect((await post(backend, user.edgeToken, idToken)).status).toBe(401);
    expect((await state(backend, undefined)).status).toBe(401);
    await backend.send(json("POST", "/auth/sign-out", { session: user.session }));
    expect((await post(backend, user.token, idToken)).json).toEqual({ error: "unauthenticated" });
    expect((await state(backend, user.token)).status).toBe(401);
  });

  it("answers phone_unavailable without a Firebase project, or while Google's keys can't be had", async () => {
    const off = await signedIn({ phone: false });
    expect((await post(off.backend, off.user.token, tokenAt(off.backend))).json).toEqual({ error: "phone_unavailable" });
    expect((await state(off.backend, off.user.token)).json).toEqual({ phoneVerified: null });
    const { backend, user, google } = await signedIn();
    google.state.down = true;
    const answer = await post(backend, user.token, tokenAt(backend));
    expect(answer.status).toBe(503);
    expect(answer.json).toEqual({ error: "phone_unavailable" });
  });

  it("refuses a body that isn't a token, or too large", async () => {
    const { backend, user } = await signedIn();
    expect((await post(backend, user.token, "not a token")).json).toEqual({ error: "invalid_request" });
    const large = await post(backend, user.token, `${"a".repeat(5200)}.b.c`);
    expect(large.status).toBe(413);
    const extra = await backend.send(json("POST", "/auth/phone", { idToken: tokenAt(backend), phone: PHONE_NUMBER }, [bearer(user.token)]));
    expect(extra.json).toEqual({ error: "invalid_request" });
  });

  it("web_session_refused_on_auth_phone: a web device's session neither reads nor links a phone, and marks nothing", async () => {
    const { backend, user } = await signedIn();
    await backend.pool.query("UPDATE api.sessions SET web = true WHERE user_id = $1", [user.user]);
    for (const answer of [await state(backend, user.token), await post(backend, user.token, tokenAt(backend))]) {
      expect([answer.status, answer.json]).toEqual([401, { error: "unauthenticated" }]);
    }
    const { rows } = await backend.pool.query("SELECT phone_verified FROM api.users WHERE id = $1", [user.user]);
    expect(rows).toEqual([{ phone_verified: null }]);
    // The same user's session that is not a web device's goes on as before.
    await backend.pool.query("UPDATE api.sessions SET web = false WHERE user_id = $1", [user.user]);
    expect((await post(backend, user.token, tokenAt(backend))).json).toEqual({ phoneVerified: backend.clock.now });
  });
});
