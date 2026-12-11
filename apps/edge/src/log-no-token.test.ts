// A device's session token never reaches a log: not our events in Workers Logs, not any other console output, not your Sylo's own
// record, and not an answer. Each way a token is presented to the edge is driven with a canary token, taken and refused, and every line
// written while it ran is read for it. What only the platform records, a request's headers in `wrangler tail`, is out of the code's reach:
// docs/ops/dev-environment.md says how to read the tail without them.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { contentFreeFields, credentialShaped, type LogFields, logLine, REDACTED } from "./log.ts";
import worker, { type EdgeEnv } from "./main.ts";
import { Recorder } from "./recorder.ts";
import { syloName } from "./session.ts";
import { syloStub } from "./sylo.ts";
import { accountOf, keysSecret, mintToken, type SessionKey, sessionKey } from "./test-session.ts";

let key: SessionKey;
let keys: string;
/** What was written to the console while a test ran, each call's arguments as one line. */
let written: string[] = [];

beforeAll(async () => {
  key = await sessionKey("session-1");
  keys = keysSecret(key);
});

beforeEach(() => {
  written = [];
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...parts: unknown[]) => {
      written.push(parts.map((part) => (typeof part === "string" ? part : (JSON.stringify(part) ?? String(part)))).join(" "));
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

function edgeEnv(overrides: Partial<EdgeEnv> = {}): EdgeEnv {
  return { ...env, SESSION_TOKEN_KEYS: keys, ...overrides };
}

/** A canary token: a session token for `account`, signed as the backend signs one, with a session id of `fill`. */
function canary(account: string, fill: number, claims: Parameters<typeof mintToken>[1] = {}): Promise<string> {
  return mintToken(key, { acct: account, sid: encodeBase64url(new Uint8Array(16).fill(fill)), ...claims });
}

/** Each part of a token that alone names it: its payload and its signature (the key's name is not secret). */
function partsOf(token: string): string[] {
  return token.split(".").slice(1);
}

/** What every log line, and `account`'s record, hold of `token`: nothing, whole or in part. */
async function holdsNoToken(token: string, account: string, answers: readonly string[] = []): Promise<void> {
  const record = await runInDurableObject(syloStub(env, syloName(account, "main")), (_instance, state) =>
    JSON.stringify(state.storage.sql.exec("SELECT event, fields FROM diagnostics").toArray()),
  );
  for (const text of [written.join("\n"), record, ...answers]) {
    expect(text).not.toContain(token);
    for (const part of partsOf(token)) {
      expect(text).not.toContain(part);
    }
  }
}

function upgrade(path: string, headers: Record<string, string>): Request {
  return new Request(`https://edge.example.com${path}`, { headers: { upgrade: "websocket", ...headers } });
}

describe("a session token presented to the edge", () => {
  it("is in no log line, record or answer when a connection opens with it, and when it is refused", async () => {
    const account = accountOf(71);
    const token = await canary(account, 71);
    const answers: string[] = [];
    const opened = await worker.fetch(upgrade("/connect", { "sec-websocket-protocol": `sylo, sylo.bearer.${token}` }), edgeEnv());
    expect(opened.status).toBe(101);
    opened.webSocket?.accept();
    opened.webSocket?.close(1000);
    for (const [protocols, status] of [
      // offered twice, which is no token
      [`sylo, sylo.bearer.${token}, sylo.bearer.${token}`, 401],
      // without the sylo subprotocol
      [`sylo.bearer.${token}`, 400],
      // a host's and a box's at once
      [`sylo, sylo.host, sylo.host.chrome, sylo.bearer.${token}`, 400],
    ] as const) {
      const refused = await worker.fetch(upgrade("/connect", { "sec-websocket-protocol": protocols }), edgeEnv());
      expect(refused.status).toBe(status);
      answers.push(await refused.text());
    }
    // where no session key is bound, and on a deployment the edge doesn't know
    const { SESSION_TOKEN_KEYS: _keys, ...unkeyed } = edgeEnv({ SYLO_ENV: "staging" });
    for (const deployment of [unkeyed, edgeEnv({ SYLO_ENV: "elsewhere" })]) {
      const refused = await worker.fetch(upgrade("/connect", { "sec-websocket-protocol": `sylo, sylo.bearer.${token}` }), deployment);
      expect(refused.status).toBe(401);
      answers.push(await refused.text());
    }
    await holdsNoToken(token, account, answers);
  });

  it("is in no log line, record or answer when it is expired, for another environment, or for the backend", async () => {
    const account = accountOf(72);
    for (const [fill, claims] of [
      [1, { iat: Date.now() - 15 * 60_000, exp: Date.now() - 1 }],
      [2, { env: "staging" as const }],
      [3, { aud: "backend" as const }],
    ] as const) {
      const token = await canary(account, 72 + fill, claims);
      const refused = await worker.fetch(upgrade("/connect", { "sec-websocket-protocol": `sylo, sylo.bearer.${token}` }), edgeEnv());
      expect(refused.status).toBe(401);
      await holdsNoToken(token, account, [await refused.text()]);
    }
  });

  it("is in no log line or answer at a live view's route", async () => {
    const account = accountOf(73);
    const token = await canary(account, 73);
    const session = "A".repeat(43);
    const answers: string[] = [];
    for (const protocols of [`sylo.view, sylo.bearer.${token}, sylo.viewer.${session}`, `sylo.view, sylo.bearer.${token}`, `sylo.bearer.${token}`]) {
      const response = await worker.fetch(upgrade("/view", { "sec-websocket-protocol": protocols }), edgeEnv());
      response.webSocket?.accept();
      response.webSocket?.close(1000);
      answers.push(response.status === 101 ? "" : await response.text());
    }
    await holdsNoToken(token, account, answers);
  });

  it("is in no log line or answer at the dev routes, which take it as a bearer token", async () => {
    const account = accountOf(74);
    const token = await canary(account, 74);
    const answers: string[] = [];
    for (const [method, path, body] of [
      ["GET", "/dev/loop-mode", undefined],
      ["POST", "/dev/loop-mode", '{"mode":"lab"}'],
      ["POST", "/dev/storage", "{"],
      ["POST", "/dev/upkeep", undefined],
      ["GET", "/dev/box", undefined],
    ] as const) {
      for (const deployment of [edgeEnv(), edgeEnv({ SYLO_ENV: "production" })]) {
        const response = await worker.fetch(
          new Request(`https://edge.example.com${path}`, { method, headers: { authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body }) }),
          deployment,
        );
        answers.push(await response.text());
      }
    }
    await holdsNoToken(token, account, answers);
  });

  it("is in no log line or answer where it doesn't belong: a home's tunnel, a query, a path", async () => {
    const account = accountOf(75);
    const token = await canary(account, 75);
    const home = `/home/${accountOf(75)}`;
    const answers: string[] = [];
    for (const request of [
      upgrade(home, { "sec-websocket-protocol": "sylo.home", authorization: `Bearer ${token}` }),
      upgrade(home, { "sec-websocket-protocol": `sylo.home, sylo.bearer.${token}` }),
      upgrade(`/connect?token=${token}`, { "sec-websocket-protocol": "sylo" }),
      new Request(`https://edge.example.com/${token}`),
      new Request(`https://edge.example.com${home}/calls/c-1/end`, { method: "POST", headers: { "sylo-proof": token } }),
    ]) {
      const response = await worker.fetch(request, edgeEnv());
      response.webSocket?.accept();
      response.webSocket?.close(1000);
      answers.push(response.status === 101 ? "" : await response.text());
    }
    await holdsNoToken(token, account, answers);
  });
});

describe("a log field shaped like a credential", () => {
  it("is written as redacted, in the line and in the fields the record keeps, whatever event carries it", async () => {
    const token = await canary(accountOf(76), 76);
    for (const value of [token, `sylo, sylo.bearer.${token}`, `Bearer ${token}`, `wss://edge.example.com/connect?t=${token}`, "Bearer dev-token-1"]) {
      expect(credentialShaped(value)).toBe(true);
      const line = logLine("session.refused", { code: value, n: 1 });
      expect(line).toBe(`{"event":"session.refused","code":"${REDACTED}","n":1}`);
      expect(contentFreeFields({ code: value, ok: true })).toEqual({ code: REDACTED, ok: true });
    }
  });

  it("is kept in your Sylo's record as redacted, never as the token", async () => {
    const account = accountOf(77);
    const token = await canary(account, 77);
    const stored = await runInDurableObject(syloStub(env, syloName(account, "main")), (_instance, state) => {
      const recorder = new Recorder(state.storage);
      recorder.record("session.refused", { code: `sylo.bearer.${token}`, reason: `Bearer ${token}`, outcome: "refused" });
      const [entry] = recorder.page().entries;
      expect(entry?.event).toBe("session.refused");
      expect(entry?.fields).toEqual({ code: REDACTED, reason: REDACTED, outcome: "refused" });
      return JSON.stringify(state.storage.sql.exec("SELECT event, fields FROM diagnostics").toArray());
    });
    expect(stored).not.toContain(token);
    for (const part of partsOf(token)) {
      expect(stored).not.toContain(part);
    }
  });

  it("leaves what our events carry as it is: codes, names, hosts, versions and ids", () => {
    const fields: LogFields = {
      code: "wrong_account",
      event_name: "remote.stream.part",
      host: "login.example.com",
      release: "3b3a5e063f-dirty",
      id: "AAAAAAAAAAAAAAAAAAAAAA",
      account: accountOf(1),
      version: "1.11.0",
      model: "anthropic/claude-sonnet-4.5",
      count: 3,
      ok: false,
    };
    for (const value of Object.values(fields)) {
      expect(typeof value !== "string" || !credentialShaped(value)).toBe(true);
    }
    expect(contentFreeFields(fields)).toBe(fields);
  });
});
