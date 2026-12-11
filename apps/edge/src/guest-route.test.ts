// The route a person's full device marks a browser's grant a guest's by (`/dev/guest`, src/guest.ts), through the edge Worker: it exists on the deployment that marks (dev) alone, takes a full
// session of the account and never a browser's, and answers staging, production and a home as a path never there.
import { env } from "cloudflare:workers";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { beforeAll, describe, expect, it } from "vitest";
import worker, { type EdgeEnv } from "./main.ts";
import { accountOf, keysSecret, mintToken, type SessionKey, sessionKey } from "./test-session.ts";

let key: SessionKey;
beforeAll(async () => {
  key = await sessionKey("session-1");
});

// biome-ignore lint/security/noSecrets: a made-up grant id, not a secret.
const GRANT = "AbCdEfGhIjKlMnOpQrStUvWx";

function ask(bearer: string | undefined, overrides: Partial<EdgeEnv>, init: { readonly method?: string; readonly body?: string } = {}): Promise<Response> {
  const headers = bearer === undefined ? {} : { authorization: `Bearer ${bearer}` };
  const request = new Request("https://edge.example.com/dev/guest", {
    method: init.method ?? "GET",
    headers,
    ...(init.body === undefined ? {} : { body: init.body }),
  });
  return worker.fetch(request, { ...env, SESSION_TOKEN_KEYS: keysSecret(key), ...overrides } as EdgeEnv);
}

const DEV = { SYLO_ENV: "staging", GUEST_MARKS: "on" };
const full = (deployment: string) => mintToken(key, { acct: accountOf(61), dev: undefined, env: deployment });

describe("the guest mark's route", () => {
  it("exists on the deployment that marks, and nowhere else", async () => {
    const token = await full("staging");
    expect((await ask(token, DEV)).status).toBe(200);
    expect(await (await ask(token, DEV)).json()).toEqual({ markable: true });
    // staging (no GUEST_MARKS), production and a home answer as a path never there, GET and POST alike
    for (const where of [{ SYLO_ENV: "staging" }, { SYLO_ENV: "production", GUEST_MARKS: "on" }, { SYLO_ENV: "home", GUEST_MARKS: "on" }]) {
      expect((await ask(await full(where.SYLO_ENV), where)).status).toBe(404);
      expect((await ask(await full(where.SYLO_ENV), where, { method: "POST", body: JSON.stringify({ grant: GRANT, label: "Guest" }) })).status).toBe(404);
    }
  });

  it("takes a full session of the account and no browser's, and a mark that reads", async () => {
    expect((await ask(undefined, DEV)).status).toBe(401);
    const browser = await mintToken(key, { acct: accountOf(62), grant: encodeBase64url(new Uint8Array(32).fill(9)), dev: undefined, env: "staging" });
    expect((await ask(browser, DEV)).status).toBe(401);
    expect((await ask(browser, DEV, { method: "POST", body: JSON.stringify({ grant: GRANT, label: "Guest" }) })).status).toBe(401);
    const token = await full("staging");
    expect((await ask(token, DEV, { method: "POST", body: JSON.stringify({ grant: "x", label: "Guest" }) })).status).toBe(400);
    expect((await ask(token, DEV, { method: "POST", body: JSON.stringify({ grant: GRANT, label: "bad<label>" }) })).status).toBe(400);
    expect((await ask(token, DEV, { method: "PUT", body: "{}" })).status).toBe(405);
  });
});
