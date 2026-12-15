// Who may take the vault role (client protocol, rule 1077): the key page's origin asking for `role=vault` with a person's token, and no one else. The
// edge Worker decides it from the request's own origin and query, before anything reaches the person's object, so a fake object that records what
// it was handed stands in for the object.

import { env } from "cloudflare:workers";
import { STAGING_APP_ORIGIN } from "@sylo/protocol/deployments";
import { beforeAll, describe, expect, it } from "vitest";
import { KEY_PAGE_ORIGINS, keyPageOrigin, ROLE_HEADER, USER_ID_HEADER, vaultAdmission } from "./connect.ts";
import worker, { type EdgeEnv } from "./main.ts";
import type { Sylo } from "./sylo.ts";
import { accountOf, keysSecret, mintToken, type SessionKey, sessionKey } from "./test-session.ts";

const TOKEN = "alice-phone-test-token-0000000000";
let key: SessionKey;

beforeAll(async () => {
  key = await sessionKey("session-1");
});

/** A web device's session token (backend API spec, rule 148), or the same person's ordinary session token. */
const vaultToken = (account = accountOf(71)) => mintToken(key, { acct: account, vault: true, dev: undefined });
const plainToken = (account = accountOf(71)) => mintToken(key, { acct: account, dev: undefined });
const KEY_PAGE = "http://localhost:5174";
const APP = STAGING_APP_ORIGIN;

/** An object that answers 200 and records the headers of each request it is handed. */
function recording(handed: Headers[]): DurableObjectNamespace<Sylo> {
  const stub = {
    fetch: async (_input: unknown, init?: { headers?: HeadersInit }) => {
      handed.push(new Headers(init?.headers));
      return new Response("object", { status: 200 });
    },
  };
  const namespace = { idFromName: (name: string) => name, get: () => stub, jurisdiction: () => namespace };
  return namespace as unknown as DurableObjectNamespace<Sylo>;
}

function edge(handed: Headers[], overrides: Partial<EdgeEnv> = {}): EdgeEnv {
  const { ADMIN_ACCOUNTS: _localOnly, ...shared } = env as unknown as EdgeEnv;
  return {
    ...shared,
    DEV_TOKENS: JSON.stringify({ [TOKEN]: "alice" }),
    SESSION_TOKEN_KEYS: keysSecret(key),
    SYLO: recording(handed),
    KEY_PAGE_ORIGIN: KEY_PAGE,
    ...overrides,
  };
}

function upgrade(input: { readonly origin?: string; readonly query?: string; readonly protocols?: string; readonly token?: string }): Request {
  const headers = new Headers({ upgrade: "websocket", "sec-websocket-protocol": input.protocols ?? `sylo, sylo.bearer.${input.token ?? TOKEN}` });
  if (input.origin !== undefined) {
    headers.set("origin", input.origin);
  }
  return new Request(`https://edge.example.com/connect${input.query ?? ""}`, { headers });
}

describe("who may take the vault role", () => {
  it("app_origin_cannot_take_vault_role: the app's origin asking for it is refused before the object is reached", async () => {
    const handed: Headers[] = [];
    for (const origin of [APP, "https://evil.example.com", "https://keys.sylo.im", undefined]) {
      const response = await worker.fetch(upgrade({ ...(origin === undefined ? {} : { origin }), query: "?role=vault" }), edge(handed));
      expect(response.status).toBe(403);
    }
    expect(handed).toEqual([]);
  });

  it("the key page with a web device's token and role=vault is handed on as the vault role, and as no other", async () => {
    const handed: Headers[] = [];
    const token = await vaultToken();
    const response = await worker.fetch(upgrade({ origin: KEY_PAGE, query: "?role=vault", token }), edge(handed));
    expect(response.status).toBe(200);
    expect(handed).toHaveLength(1);
    expect(handed[0]?.get(ROLE_HEADER)).toBe("vault");
    expect(handed[0]?.get(USER_ID_HEADER)).toBe(`${accountOf(71)}.main`);
  });

  it("vault_token_admitted_only_as_vault: a web device's token, with the app's origin, a wrong one or none, asking for the client role or any other, is refused", async () => {
    const handed: Headers[] = [];
    const token = await vaultToken();
    const asked = [undefined, APP, "https://evil.example.com", "https://keys.sylo.im", KEY_PAGE];
    for (const origin of asked) {
      const where = origin === undefined ? {} : { origin };
      // The client role (no query): the ordinary connection a copied browser profile would open, with whatever Origin it sends.
      expect((await worker.fetch(upgrade({ ...where, token }), edge(handed))).status, `client from ${origin}`).toBe(403);
      // The roles a token names beside it: a host's, a box's, a companion's.
      for (const protocols of [`sylo, sylo.host, sylo.bearer.${token}`, `sylo, sylo.host.chrome, sylo.bearer.${token}`]) {
        expect((await worker.fetch(upgrade({ ...where, protocols }), edge(handed))).status, `host from ${origin}`).toBe(403);
      }
      expect((await worker.fetch(upgrade({ ...where, query: "?role=companion", token }), edge(handed))).status, `companion from ${origin}`).toBe(403);
      // The vault role from any origin but the key page's.
      if (origin !== KEY_PAGE) {
        expect((await worker.fetch(upgrade({ ...where, query: "?role=vault", token }), edge(handed))).status, `vault from ${origin}`).toBe(403);
      }
    }
    expect(handed).toEqual([]);
  });

  it("vault_role_without_vault_claim_refused: the key page's vault connection takes no token but a web device's", async () => {
    const handed: Headers[] = [];
    for (const token of [await plainToken(), await mintToken(key, { acct: accountOf(71) }), TOKEN]) {
      const response = await worker.fetch(upgrade({ origin: KEY_PAGE, query: "?role=vault", token }), edge(handed));
      expect([response.status, await response.text()]).toEqual([403, "This sign-in opens only the Vault\n"]);
    }
    expect(handed).toEqual([]);
  });

  it("the key page takes no role but the vault's, and a vault connection is no host's or box's", async () => {
    const handed: Headers[] = [];
    expect((await worker.fetch(upgrade({ origin: KEY_PAGE }), edge(handed))).status).toBe(403);
    expect((await worker.fetch(upgrade({ origin: KEY_PAGE, query: "?role=companion" }), edge(handed))).status).toBe(403);
    for (const protocols of [`sylo, sylo.host, sylo.bearer.${TOKEN}`, `sylo, sylo.host.chrome, sylo.bearer.${TOKEN}`]) {
      expect((await worker.fetch(upgrade({ origin: KEY_PAGE, query: "?role=vault", protocols }), edge(handed))).status).toBe(403);
    }
    expect(handed).toEqual([]);
  });

  it("a vault connection with no token is refused as any connection is", async () => {
    const handed: Headers[] = [];
    const response = await worker.fetch(upgrade({ origin: KEY_PAGE, query: "?role=vault", protocols: "sylo" }), edge(handed));
    expect(response.status).toBe(401);
    expect(handed).toEqual([]);
  });

  it("an app connection without the query is the ordinary one", async () => {
    const handed: Headers[] = [];
    const response = await worker.fetch(upgrade({ origin: APP }), edge(handed));
    expect(response.status).toBe(200);
    expect(handed[0]?.get(ROLE_HEADER)).not.toBe("vault");
  });
});

describe("the key page's origin", () => {
  it("is fixed for staging and production, named for a local deployment, and none for a home or an odd one", () => {
    expect(keyPageOrigin("production", "https://evil.example.com")).toBe(KEY_PAGE_ORIGINS.production);
    expect(keyPageOrigin("staging", undefined)).toBe(KEY_PAGE_ORIGINS.staging);
    expect(keyPageOrigin("local", "http://localhost:5174")).toBe("http://localhost:5174");
    expect(keyPageOrigin("local", "http://evil.example.com")).toBeUndefined();
    expect(keyPageOrigin("local", "https://keys.test/path")).toBeUndefined();
    expect(keyPageOrigin("local", undefined)).toBeUndefined();
    expect(keyPageOrigin("home", "https://keys.test")).toBeUndefined();
    expect(keyPageOrigin("standalone", "https://keys.test")).toBeUndefined();
    expect(keyPageOrigin(undefined, "https://keys.test")).toBeUndefined();
  });

  it("is told from the app's origin by the admission rule alone", () => {
    const keyPage = KEY_PAGE_ORIGINS.staging;
    expect(vaultAdmission({ origin: keyPage, url: "https://e/connect?role=vault", keyPage })).toBe("vault");
    expect(vaultAdmission({ origin: APP, url: "https://e/connect?role=vault", keyPage })).toBe("forbidden");
    expect(vaultAdmission({ origin: keyPage, url: "https://e/connect", keyPage })).toBe("forbidden");
    expect(vaultAdmission({ origin: APP, url: "https://e/connect", keyPage })).toBe("other");
    expect(vaultAdmission({ origin: null, url: "https://e/connect", keyPage })).toBe("other");
    expect(vaultAdmission({ origin: keyPage, url: "https://e/connect?role=vault", keyPage: undefined })).toBe("forbidden");
  });
});
