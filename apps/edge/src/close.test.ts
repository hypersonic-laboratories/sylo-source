// The edge's `edge_close` in workerd (backend API spec, rule 242; the chats spec, rule 51): a close token the backend signed, for one group, for a minute, sets
// that group's closed mark, and nothing else does. Behind it is the real chat's object.
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { atNoon, b64u, expectRefused, random } from "./chat/test-chat.ts";
import { GroupChat } from "./chat/test-group.ts";
import worker, { type EdgeEnv } from "./main.ts";
import { testBuild } from "./test-peers.ts";
import { type ClaimsOverride, keysSecret, mintToken, type SessionKey, sessionKey } from "./test-session.ts";

let key: SessionKey;
let keys: string;

beforeAll(async () => {
  key = await sessionKey("session-1");
  keys = keysSecret(key);
});

beforeEach(atNoon);
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const group = (): string => `g.${b64u(random(16))}`;

/** A close token as the backend issues one: for a minute, naming the group and nobody, unless the claims say otherwise. */
function closeToken(chat: string, claims: ClaimsOverride = {}): Promise<string> {
  const now = Date.now();
  return mintToken(key, { sub: undefined, acct: undefined, slot: undefined, dev: undefined, aud: "close", chat, iat: now, exp: now + 60_000, ...claims });
}

async function close(
  chat: string,
  init: { readonly token?: string; readonly method?: string; readonly body?: string; readonly deployment?: string } = {},
): Promise<readonly [number, unknown]> {
  const headers = init.token === undefined ? undefined : { authorization: `Bearer ${init.token}` };
  const request = new Request(`https://edge.example.com/v1/close/${chat}`, {
    method: init.method ?? "POST",
    ...(headers === undefined ? {} : { headers }),
    ...(init.body === undefined ? {} : { body: init.body }),
  });
  const bindings = { ...env, SESSION_TOKEN_KEYS: keys, ...(init.deployment === undefined ? {} : { SYLO_ENV: init.deployment }) } as unknown as EdgeEnv;
  const response = await worker.fetch(request, bindings);
  return [response.status, await response.json()];
}

describe("edge_close", () => {
  it.each(["production", "standalone", "home", "elsewhere"])("answers `not_available` on %s, before anything else is read", async (deployment) => {
    expect(await close("nothing", { method: "GET", deployment })).toEqual([403, { error: "not_available" }]);
  });

  it("refuses a target that isn't a group's name, and a body, as `invalid_request`", async () => {
    const chat = group();
    const token = await closeToken(chat);
    for (const target of [`d.${"A".repeat(43)}`, `g.${"A".repeat(21)}`, `g.${"A".repeat(23)}`, `${chat}?x=1`, `${chat}/more`]) {
      expect(await close(target, { token })).toEqual([400, { error: "invalid_request" }]);
    }
    expect(await close(chat, { token, body: "{}" })).toEqual([400, { error: "invalid_request" }]);
    expect(await close(chat, { token, method: "GET" })).toEqual([404, { error: "not_found" }]);
  });

  it("takes only a close token valid now, for this environment, of a minute at most, naming this group", async () => {
    const chat = group();
    const now = Date.now();
    for (const token of [
      undefined,
      "not-a-token",
      await closeToken(group()),
      await closeToken(chat, { exp: now + 60_001 }),
      await closeToken(chat, { env: "staging" }),
      await closeToken(chat, { iat: now - 120_000, exp: now - 60_000 }),
      await mintToken(key, { aud: "purge", dev: undefined, iat: now, exp: now + 60_000 }),
      await mintToken(key, { aud: "edge" }),
    ]) {
      expect(await close(chat, token === undefined ? {} : { token })).toEqual([401, { error: "unauthenticated" }]);
    }
  });
});

describe.skipIf(testBuild() === undefined)("edge_close on a group", () => {
  it("sets the closed mark, and answers the same again and for a name with no group", async () => {
    const { group: closed, passes } = await GroupChat.joined(2);
    const [ana] = closed.people;
    const [pass] = passes;
    if (ana === undefined || pass === undefined) {
      throw new Error("no maker");
    }
    expect(await close(closed.chat, { token: await closeToken(closed.chat) })).toEqual([200, {}]);
    expect(await close(closed.chat, { token: await closeToken(closed.chat) })).toEqual([200, {}]);
    expectRefused(await closed.say(pass, ana, { renew: true }), "closed");
    const nobody = group();
    expect(await close(nobody, { token: await closeToken(nobody) })).toEqual([200, {}]);
  });
});
