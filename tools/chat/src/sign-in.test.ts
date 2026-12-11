// Dev sign-in from the terminal client, against a stand-in for the backend's sign-in routes that checks the signature as the backend does.
import { createPublicKey, verify } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { devSignInInput } from "@sylo/protocol/api/auth";
import { encodeSessionClaims, joinSessionToken } from "@sylo/protocol/api/session-token";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { apiFor, credentialsFor } from "./credentials.ts";
import { addDevKeys, parseDevKeyArgs, report } from "./dev-key.ts";
import { apiUrl, UsageError } from "./options.ts";
import { DevSession, devKeyFile, SignInError, sessionFile } from "./sign-in.ts";

const NOW = Date.UTC(2026, 9, 8, 9, 0, 0);

type Answer = readonly [number, unknown];

/** The backend's sign-in routes as far as the client sees them: dev sign-in checked as the backend checks it, and renewals of live sessions. */
class FakeBackend {
  readonly calls: { readonly path: string; readonly body: Record<string, unknown> }[] = [];
  /** The origin it signs in for: its own unless a test says otherwise, as a host passing sign-ins on would have it. */
  origin: string | undefined;
  /** Sessions the backend still takes. */
  readonly sessions = new Set<string>();
  /** Whether a dev user signed in here has an account. */
  hasAccount: boolean = true;
  url = "";
  readonly #publicKeys: () => Readonly<Record<string, string>>;
  readonly #server: Server;
  #issued = 0;

  constructor(publicKeys: () => Readonly<Record<string, string>>) {
    this.#publicKeys = publicKeys;
    this.#server = createServer((request, response) => {
      let text = "";
      request.on("data", (chunk: Buffer) => {
        text += chunk.toString("utf8");
      });
      request.on("end", () => {
        const body = JSON.parse(text) as Record<string, unknown>;
        this.calls.push({ path: request.url ?? "", body });
        const [status, json] = this.#answer(request.url ?? "", body);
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

  #answer(path: string, body: Record<string, unknown>): Answer {
    if (path === "/auth/dev") {
      return this.#signIn(body);
    }
    if (path === "/auth/token") {
      return this.sessions.has(String(body.session)) ? [200, this.#token()] : [401, { error: "unauthenticated" }];
    }
    return [404, { error: "not_found" }];
  }

  #signIn(body: Record<string, unknown>): Answer {
    const key = this.#publicKeys()[String(body.name)];
    const identity = typeof body.identity === "string" ? body.identity : undefined;
    const fields = { origin: this.origin ?? this.url, env: "staging", name: String(body.name), at: Number(body.at), nonce: String(body.nonce), identity };
    const input = devSignInInput(fields);
    const publicKey = key === undefined ? undefined : createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: key }, format: "jwk" });
    if (publicKey === undefined || !verify(null, input, publicKey, decodeBase64url(String(body.sig)) ?? new Uint8Array())) {
      return [401, { error: "unauthenticated" }];
    }
    const secret = encodeBase64url(crypto.getRandomValues(new Uint8Array(32)));
    this.sessions.add(secret);
    return [200, { session: secret, user: "user-1", ...this.#token() }];
  }

  #token(): { readonly backendToken: string; readonly edgeToken: string; readonly expires: number } {
    this.#issued += 1;
    const account = this.hasAccount ? { acct: encodeBase64url(new Uint8Array(32).fill(1)), slot: "main" as const } : {};
    const claims = { sid: encodeBase64url(new Uint8Array(16).fill(this.#issued)), sub: "user-1", ...account, env: "staging", iat: NOW, exp: NOW + 15 * 60_000 };
    const token = (aud: "edge" | "backend") => joinSessionToken("session-1", encodeSessionClaims({ ...claims, aud }), new Uint8Array(64).fill(this.#issued));
    return { backendToken: token("backend"), edgeToken: token("edge"), expires: claims.exp };
  }
}

let home: string;
let backend: FakeBackend;

function publicKeysOnDisk(): Readonly<Record<string, string>> {
  try {
    return addDevKeys(home, { env: "staging", users: [] }).publicKeys;
  } catch {
    return {};
  }
}

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "sylo-sign-in-"));
  mkdirSync(join(home, ".sylo"));
  backend = await new FakeBackend(publicKeysOnDisk).start();
});

afterEach(async () => {
  await backend.close();
  rmSync(home, { recursive: true, force: true });
});

function session(now = (): number => NOW): DevSession {
  return new DevSession({ home, env: "staging", user: "dev-test", api: backend.url, now });
}

describe("dev-key", () => {
  it("makes a key for each new user, keeps the old ones, and prints public keys only", () => {
    const first = addDevKeys(home, { env: "staging", users: ["dev-test"] });
    const again = addDevKeys(home, { env: "staging", users: ["dev-test", "dev-other"] });
    expect(first.added).toEqual(["dev-test"]);
    expect(again.added).toEqual(["dev-other"]);
    expect(again.publicKeys["dev-test"]).toBe(first.publicKeys["dev-test"]);
    const seeds = JSON.parse(readFileSync(devKeyFile(home, "staging"), "utf8")) as Record<string, string>;
    const printed = report(again, "staging");
    expect(printed).toContain(`DEV_SIGN_IN_KEYS=${JSON.stringify(again.publicKeys)}`);
    for (const seed of Object.values(seeds)) {
      expect(printed).not.toContain(seed);
    }
  });

  it("takes local and staging only", () => {
    expect(parseDevKeyArgs(["--env", "staging", "dev-a", "dev-a"])).toEqual({ env: "staging", users: ["dev-a"] });
    expect(() => parseDevKeyArgs(["--env", "preview", "dev-a"])).toThrow(SignInError);
    expect(() => parseDevKeyArgs(["--env", "staging", "dev a"])).toThrow(SignInError);
  });
});

describe("a dev session", () => {
  it("signs in with the user's key, keeps only the session's secret on disk, and reuses the token until near its end", async () => {
    addDevKeys(home, { env: "staging", users: ["dev-test"] });
    let now = NOW;
    const dev = session(() => now);
    const first = await dev.token();
    expect(first.account).toBe(encodeBase64url(new Uint8Array(32).fill(1)));
    expect((await dev.token()).edgeToken).toBe(first.edgeToken);
    const saved = readFileSync(sessionFile(home, "staging"), "utf8");
    expect(saved).not.toContain(first.edgeToken);
    expect(saved).not.toContain(first.backendToken);
    expect(Object.keys(JSON.parse(saved) as object)).toEqual(["dev-test"]);
    now = first.expires - 60_000;
    const renewed = await dev.token();
    expect(renewed.edgeToken).not.toBe(first.edgeToken);
    expect(backend.calls.map((call) => call.path)).toEqual(["/auth/dev", "/auth/token"]);
  });

  it("starts from the saved session on the next run, and signs in again once the backend no longer takes it", async () => {
    addDevKeys(home, { env: "staging", users: ["dev-test"] });
    await session().token();
    await session().token();
    expect(backend.calls.map((call) => call.path)).toEqual(["/auth/dev", "/auth/token"]);
    backend.sessions.clear();
    await session().token();
    expect(backend.calls.map((call) => call.path)).toEqual(["/auth/dev", "/auth/token", "/auth/token", "/auth/dev"]);
  });

  it("signs for the backend's origin as it addresses it, and names the identity of the device that will make the account", async () => {
    addDevKeys(home, { env: "staging", users: ["dev-test"] });
    const identity = new Uint8Array(32).fill(9);
    await new DevSession({ home, env: "staging", user: "dev-test", api: backend.url, now: () => NOW, identity: async () => identity }).token();
    expect(backend.calls[0]?.body.identity).toBe(encodeBase64url(identity));
    // A backend that answers for another origin than the one the device addressed, as a host passing the sign-in on would, refuses it.
    backend.sessions.clear();
    backend.origin = "https://relay.example.com";
    await expect(new DevSession({ home, env: "staging", user: "dev-test", api: backend.url, now: () => NOW }).token()).rejects.toThrow("HTTP 401");
  });

  // Windows keeps no POSIX modes (the folder's access list decides there); CI's Linux checks them.
  it.skipIf(process.platform === "win32")("writes the session file readable by its owner only, in a folder only its owner opens", async () => {
    rmSync(join(home, ".sylo"), { recursive: true, force: true });
    addDevKeys(home, { env: "staging", users: ["dev-test"] });
    await session().token();
    expect(statSync(sessionFile(home, "staging")).mode & 0o777).toBe(0o600);
    expect(statSync(join(home, ".sylo")).mode & 0o777).toBe(0o700);
  });

  it("says what's missing, without a secret or a file's text", async () => {
    await expect(session().token()).rejects.toThrow(`${devKeyFile(home, "staging")} has no sign-in key for dev-test`);
    addDevKeys(home, { env: "staging", users: ["dev-other"] });
    const refused = new DevSession({ home, env: "staging", user: "dev-other", api: backend.url, now: () => NOW });
    backend.sessions.clear();
    await expect(new DevSession({ home, env: "staging", user: "dev-test", api: backend.url }).token()).rejects.toThrow(SignInError);
    expect((await refused.token()).edgeToken).toEqual(expect.any(String));
  });
});

describe("where to sign in", () => {
  it("signs in at --api, then SYLO_API_URL; without either, staging refuses to start and elsewhere uses dev tokens", () => {
    expect(apiFor({ env: "staging", api: undefined, environ: {} })).toBeUndefined();
    expect(() => credentialsFor({ home, env: "staging", user: "dev-test", api: undefined, environ: { SYLO_API_URL: "" } })).toThrow(
      "staging signs in at its backend: give its address with --api or SYLO_API_URL",
    );
    expect(apiFor({ env: "staging", api: "http://127.0.0.1:8080", environ: { SYLO_API_URL: "https://x.example.com" } })).toBe("http://127.0.0.1:8080");
    expect(apiFor({ env: "local", api: undefined, environ: { SYLO_API_URL: "https://x.example.com" } })).toBe("https://x.example.com");
    expect(apiFor({ env: "local", api: undefined, environ: {} })).toBeUndefined();
    expect(apiFor({ env: "local", api: undefined, environ: { SYLO_API_URL: "" } })).toBeUndefined();
  });

  it("takes an https origin for --api and SYLO_API_URL, http only on this machine, and nothing more", () => {
    expect(apiUrl("https://api.example.com/")).toBe("https://api.example.com");
    for (const loopback of ["http://127.0.0.1:8080", "http://localhost:8080", "http://[::1]:8080"]) {
      expect(apiUrl(loopback)).toBe(loopback);
    }
    const bad = [
      "http://api.example.com",
      "ftp://api.example.com",
      "https://api.example.com/v1",
      "https://u:p@api.example.com",
      "https://api.example.com/?a=1",
    ];
    for (const text of [...bad, "https://api.example.com/#x", "nonsense"]) {
      expect(() => apiUrl(text)).toThrow(UsageError);
    }
    expect(() => apiFor({ env: "staging", api: undefined, environ: { SYLO_API_URL: "http://api.example.com" } })).toThrow(
      "SYLO_API_URL takes a backend's address: https:// and a host (http:// only on this machine), with no path",
    );
  });
});
