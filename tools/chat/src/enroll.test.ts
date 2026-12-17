// The terminal client enrolling as a dev device, against a stand-in for the backend that checks the genesis and the request proof with the real
// crypto core, as the backend does.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { encodeSessionClaims, joinSessionToken, parseSessionToken } from "@sylo/protocol/api/session-token";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { credentialsFor, SERVER_SETTING, serverOf } from "./credentials.ts";
import { addDevKeys } from "./dev-key.ts";
import { deviceFile, deviceIdentity, enroll } from "./enroll.ts";
import { SignInError, sessionFile } from "./sign-in.ts";

const NOW = Date.UTC(2026, 9, 8, 9, 0, 0);
const BEARER = /^Bearer (.+)$/;

type Answer = readonly [number, unknown];

/**
 * The backend as enrolling sees it: sign-in and renewals, the genesis checked as rule 22 checks it (against the identity the sign-in named),
 * and registration with a request proof, each taking only a backend token.
 */
class Backend {
  readonly calls: string[] = [];
  /** Whether the next bundle post is stored but its connection dropped before the answer. */
  losesNextAnswer: boolean = false;
  /** The identity key the latest sign-in named. */
  signedInIdentity: string | undefined;
  /** A first head stored for the user from elsewhere, which this terminal's genesis then conflicts with. */
  othersGenesis: boolean = false;
  /** Whether every genesis is refused `key_mismatch`, whatever the sign-in named. */
  refusesIdentity: boolean = false;
  url = "";
  genesis: Uint8Array | undefined;
  registered: Record<string, unknown> | undefined;
  readonly #server: Server;
  readonly #crypto: SyloCrypto;
  #issued = 0;

  constructor(crypto: SyloCrypto) {
    this.#crypto = crypto;
    this.#server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        this.calls.push(`${request.method} ${request.url}`);
        const [status, json] = this.#answer(request, new Uint8Array(Buffer.concat(chunks)));
        if (status === 0) {
          request.socket.destroy();
          return;
        }
        response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(json));
      });
    });
  }

  async start(): Promise<this> {
    await new Promise<void>((resolve) => this.#server.listen(0, "127.0.0.1", resolve));
    const address = this.#server.address();
    this.url = `http://127.0.0.1:${typeof address === "object" && address !== null ? address.port : 0}`;
    return this;
  }

  close(): Promise<void> {
    return new Promise((resolve) => this.#server.close(() => resolve()));
  }

  token(aud: "edge" | "backend" = "backend"): string {
    this.#issued += 1;
    const account = this.genesis === undefined ? {} : { acct: encodeBase64url(this.#account()), slot: "main" as const };
    const claims = { sid: encodeBase64url(new Uint8Array(16).fill(1)), sub: "user-1", ...account, aud, env: "staging", iat: NOW, exp: NOW + 900_000 };
    return joinSessionToken("session-1", encodeSessionClaims(claims), new Uint8Array(64).fill(this.#issued));
  }

  #tokens(): { readonly backendToken: string; readonly edgeToken: string; readonly expires: number } {
    return { backendToken: this.token("backend"), edgeToken: this.token("edge"), expires: NOW + 900_000 };
  }

  #account(): Uint8Array {
    const opened = this.#crypto.openChain({ heads: [this.genesis ?? new Uint8Array()], pinned: null });
    return opened.ok ? opened.account : new Uint8Array();
  }

  #answer(request: IncomingMessage, body: Uint8Array): Answer {
    const json = body.length === 0 ? {} : (JSON.parse(new TextDecoder().decode(body)) as Record<string, unknown>);
    if (request.url === "/auth/dev") {
      this.signedInIdentity = typeof json.identity === "string" ? json.identity : undefined;
      return [200, { session: encodeBase64url(new Uint8Array(32).fill(2)), user: "user-1", ...this.#tokens() }];
    }
    if (request.url === "/auth/token") {
      return [200, this.#tokens()];
    }
    const [, token = ""] = String(request.headers.authorization ?? "").match(BEARER) ?? [];
    const claims = parseSessionToken(token);
    if (!claims.ok || claims.claims.aud !== "backend") {
      return [401, { error: "unauthenticated" }];
    }
    if (request.url === "/v1/bundle" && request.method === "POST") {
      return this.#genesis(decodeBase64url(String(json.head)) ?? new Uint8Array());
    }
    if (request.url?.startsWith("/v1/devices/") === true && request.method === "PUT") {
      return this.#register(request, body);
    }
    return [404, { error: "not_found" }];
  }

  #genesis(head: Uint8Array): Answer {
    if (this.othersGenesis || (this.genesis !== undefined && !Buffer.from(this.genesis).equals(head))) {
      return [409, { error: "head_conflict" }];
    }
    const verified = this.#crypto.verifyBundle({ heads: [head], pinned: null });
    if (!verified.ok) {
      return [400, { error: "bundle_refused", detail: verified.code }];
    }
    const decoded = this.#crypto.decodeObject("bundle", head);
    const identity = decoded.ok ? decoded.object.identity : undefined;
    if (this.refusesIdentity || !(identity instanceof Uint8Array) || encodeBase64url(identity) !== this.signedInIdentity) {
      return [400, { error: "bundle_refused", detail: "key_mismatch" }];
    }
    this.genesis = head;
    if (this.losesNextAnswer) {
      this.losesNextAnswer = false;
      return [0, undefined];
    }
    return [200, { seq: 0, id: encodeBase64url(verified.head) }];
  }

  #register(request: IncomingMessage, body: Uint8Array): Answer {
    const target = request.url ?? "";
    const digest = this.#crypto.requestDigest({ method: "PUT", target, body });
    const opened = this.#crypto.openChain({ heads: [this.genesis ?? new Uint8Array()], pinned: null });
    const proof = decodeBase64url(String(request.headers["sylo-proof"] ?? "")) ?? new Uint8Array();
    const verified = opened.ok ? opened.chain.verifyRequestProof({ proof, request: digest, presence: false }) : opened;
    if (!verified.ok) {
      return [401, { error: "proof_refused", detail: verified.code }];
    }
    const device = target.slice("/v1/devices/".length);
    if (encodeBase64url(verified.device) !== device) {
      return [403, { error: "wrong_device" }];
    }
    this.registered = JSON.parse(new TextDecoder().decode(body)) as Record<string, unknown>;
    return [200, { device, platform: this.registered.platform, at: verified.at }];
  }
}

let home: string;
let backend: Backend;

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "sylo-enroll-"));
  mkdirSync(join(home, ".sylo"));
  backend = await new Backend(SyloCrypto.instantiate(await loadModule(), { environment: "staging" })).start();
});

afterEach(async () => {
  await backend.close();
  rmSync(home, { recursive: true, force: true });
});

/** An enrollment as the terminal client makes one: the device made first, its identity named at sign-in, then a backend token. */
async function input() {
  const device = { home, env: "staging" as const, user: "dev-test", now: () => NOW };
  backend.signedInIdentity = encodeBase64url(await deviceIdentity(device));
  return { ...device, api: backend.url, token: backend.token("backend") };
}

describe("enrolling the terminal client", () => {
  it("makes a dev device whose genesis the core verifies, and registers it with a proof the core accepts", async () => {
    await enroll(await input());
    expect(backend.genesis).toBeDefined();
    expect(backend.registered).toEqual({ platform: "terminal" });
    const saved = JSON.parse(readFileSync(deviceFile(home, "staging"), "utf8")) as Record<string, { genesis?: string } | undefined>;
    expect(decodeBase64url(saved["dev-test"]?.genesis ?? "")).toEqual(backend.genesis);
  });

  it("lists a workspace epoch in the genesis, so the account's box home can be sealed", async () => {
    await enroll(await input());
    const crypto = SyloCrypto.instantiate(await loadModule(), { environment: "staging" });
    const opened = crypto.openChain({ heads: [backend.genesis ?? new Uint8Array()], pinned: null });
    expect(opened.ok).toBe(true);
    const scopes = opened.ok ? opened.chain.last().scopes.map((entry) => entry.scope) : [];
    expect(scopes).toContain("workspace");
    expect(scopes).toContain("conversation");
    expect(scopes).toContain("core");
  });

  it("posts the same genesis again after the connection dropped before the answer, and finishes", async () => {
    backend.losesNextAnswer = true;
    await expect(enroll(await input())).rejects.toThrow("couldn't reach the backend");
    const first = backend.genesis;
    expect(first).toBeDefined();
    await enroll(await input());
    expect(backend.genesis).toEqual(first);
    expect(backend.registered).toEqual({ platform: "terminal" });
  });

  it("stops at once, saying why, when another first head is stored for the user", async () => {
    backend.othersGenesis = true;
    await expect(enroll(await input())).rejects.toThrow("holds another first head for dev-test: the account began on another device");
    expect(backend.calls.filter((call) => call === "POST /v1/bundle")).toHaveLength(1);
  });

  it("enrolls the first time a dev user signs in with no account, naming its identity, then connects with an edge token naming the account", async () => {
    addDevKeys(home, { env: "staging", users: ["dev-test"] });
    const credentials = credentialsFor({ home, env: "staging", user: "dev-test", api: backend.url, environ: {} });
    const token = await credentials.token();
    expect(backend.calls).toEqual(["POST /auth/dev", "POST /v1/bundle", `PUT /v1/devices/${backend.calls[2]?.split("/").at(-1)}`, "POST /auth/token"]);
    const claims = parseSessionToken(token);
    expect(claims.ok && claims.claims).toMatchObject({ aud: "edge", slot: "main" });
    expect(backend.signedInIdentity).toBeDefined();
    // Enrolled now: every later connection offers the edge token too, never the backend's.
    const again = parseSessionToken(await credentials.token());
    expect(again.ok && again.claims).toMatchObject({ aud: "edge", slot: "main" });
  });

  it("signs in again, naming this device's identity, when its saved session named another, then enrolls; and says why when it can't", async () => {
    addDevKeys(home, { env: "staging", users: ["dev-test"] });
    // A session saved by an earlier sign-in, from a device whose file is gone: the backend holds the identity that one named.
    const stale = encodeBase64url(new Uint8Array(32).fill(9));
    writeFileSync(sessionFile(home, "staging"), JSON.stringify({ "dev-test": { session: stale } }));
    backend.signedInIdentity = encodeBase64url(new Uint8Array(32).fill(3));
    const credentials = credentialsFor({ home, env: "staging", user: "dev-test", api: backend.url, environ: {} });
    const token = parseSessionToken(await credentials.token());
    expect(token.ok && token.claims).toMatchObject({ aud: "edge", slot: "main" });
    expect(backend.calls.slice(0, 5)).toEqual(["POST /auth/token", "POST /v1/bundle", "POST /auth/sign-out", "POST /auth/dev", "POST /v1/bundle"]);
    const saved = JSON.parse(readFileSync(sessionFile(home, "staging"), "utf8")) as Record<string, { session?: string } | undefined>;
    expect(saved["dev-test"]?.session).not.toBe(stale);
    // A backend that refuses the genesis under the new sign-in too: the detail is shown, and nothing loops.
    rmSync(join(home, ".sylo", "dev-devices-staging.json"));
    writeFileSync(sessionFile(home, "staging"), JSON.stringify({ "dev-test": { session: stale } }));
    backend.genesis = undefined;
    backend.refusesIdentity = true;
    const refused = credentialsFor({ home, env: "staging", user: "dev-test", api: backend.url, environ: {} });
    await expect(refused.token()).rejects.toThrow("refused dev-test's genesis: bundle_refused, key_mismatch");
  });
});

describe("the terminal client on a server of a person's own", () => {
  const server = new Uint8Array(32).fill(7);

  it("makes a device whose genesis names the server it is given: it opens there and on no instance of Sylo's own or of another server", async () => {
    const device = { home, env: "staging" as const, user: "dev-test", now: () => NOW, server };
    await deviceIdentity(device);
    const saved = JSON.parse(readFileSync(deviceFile(home, "staging"), "utf8")) as Record<string, { genesis?: string } | undefined>;
    const genesis = decodeBase64url(saved["dev-test"]?.genesis ?? "") ?? new Uint8Array();
    const opens = async (on?: Uint8Array) =>
      SyloCrypto.instantiate(await loadModule(), { environment: "staging", ...(on === undefined ? {} : { server: on }) }).openChain({
        heads: [genesis],
        pinned: null,
      }).ok;
    expect([await opens(server), await opens(), await opens(new Uint8Array(32).fill(8))]).toEqual([true, false, false]);
  });

  it("takes the server from SYLO_CHAT_SERVER, as a key id's 32 bytes alone", () => {
    expect(serverOf({})).toBeUndefined();
    expect(serverOf({ [SERVER_SETTING]: "" })).toBeUndefined();
    expect(serverOf({ [SERVER_SETTING]: encodeBase64url(server) })).toEqual(server);
    expect(() => serverOf({ [SERVER_SETTING]: encodeBase64url(new Uint8Array(31)) })).toThrow("SYLO_CHAT_SERVER is a server's key id: 32 bytes in base64url");
    expect(() => serverOf({ [SERVER_SETTING]: "not base64url!" })).toThrow(SignInError);
  });
});
