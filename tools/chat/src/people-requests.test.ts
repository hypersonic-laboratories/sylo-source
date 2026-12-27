// The steps of `pnpm chat people` that go through a person's Sylo, as far as this computer decides them: which arguments they take, whom and where they refuse, what
// the dev device signs for, and one command from sign-in to the answer of a Sylo. What the Sylos do is tried against real ones, in ../test/workerd.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { encodeSessionClaims, joinSessionToken, parseSessionToken } from "@sylo/protocol/api/session-token";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { PRODUCTION_BACKEND, PRODUCTION_EDGE_CONNECT, STAGING_EDGE_CONNECT } from "@sylo/protocol/deployments";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addDevKeys } from "./dev-key.ts";
import { FakePeopleBackend } from "./fake-people-backend.ts";
import { FakeSylo } from "./fake-sylo.ts";
import { UsageError } from "./options.ts";
import { parsePeopleArgs, runPeople } from "./people-cli.ts";
import { PeersSigner } from "./people-requests.ts";
import { refuseProduction } from "./people-requests-cli.ts";

const API = "https://people.example.com";

describe("the arguments of the steps with requests", () => {
  it("reads each step, the two users of the whole path, a report's reason and how long a wait lasts", () => {
    expect(parsePeopleArgs(["tell", "Ben", "Hello there", "--user", "bench-ana"], {})).toMatchObject({
      step: "tell",
      args: ["Ben", "Hello there"],
      env: "staging",
      user: "bench-ana",
      waitMs: 120_000,
    });
    expect(parsePeopleArgs(["requests-run", "--user", "bench-ana", "--with", "dev-ben", "--env", "dev", "--timeout", "30"], {})).toMatchObject({
      step: "requests-run",
      other: "dev-ben",
      waitMs: 30_000,
    });
    expect(parsePeopleArgs(["report", "abc", "--reason", "spam"], {})).toMatchObject({ step: "report", reason: "spam" });
    expect(() => parsePeopleArgs(["report", "abc", "--reason", "dull"], {})).toThrow(/--reason is one of spam, /u);
    expect(() => parsePeopleArgs(["requests", "--timeout", "0"], {})).toThrow(/--timeout is a whole number of seconds/u);
    expect(() => parsePeopleArgs(["answer", "abc"], {})).toThrow(/answer takes 2 arguments/u);
    expect(() => parsePeopleArgs(["requests-run"], {})).toThrow(/--with <user>/u);
    expect(() => parsePeopleArgs(["requests", "--with", "bench-ben"], {})).toThrow(/--with <user>/u);
  });
});

describe("whom and where the People steps refuse", () => {
  it("runs the steps through a Sylo on staging and dev alone", () => {
    expect(() => parsePeopleArgs(["requests", "--env", "local"], {})).toThrow(/runs on staging or a dev environment/u);
    expect(() => parsePeopleArgs(["requests-run", "--with", "bench-ben", "--env", "production"], {})).toThrow(/--env is one of local, staging, dev/u);
    expect(parsePeopleArgs(["show", "--env", "local", "--user", "sam"], {})).toMatchObject({ env: "local", user: "sam" });
  });

  it("runs as a bench or dev test account alone, on either side", () => {
    for (const argv of [
      ["requests", "--user", "hamed"],
      ["block", "Ben", "--user", "someone"],
      ["requests-run", "--user", "bench-ana", "--with", "ben"],
      ["requests-run", "--user", "bench", "--with", "bench-ben"],
    ]) {
      expect(() => parsePeopleArgs(argv, {}), argv.join(" ")).toThrow(/isn't a bench or dev test account's name/u);
    }
  });

  it("never runs with a lab device, which signs in as a person's own account", () => {
    expect(() => parsePeopleArgs(["requests"], { SYLO_CHAT_LAB_DEVICE: "1" })).toThrow(/a person's own account/u);
  });

  it("refuses production's addresses, before anything is asked of them", async () => {
    const fetched = vi.spyOn(globalThis, "fetch");
    for (const address of [PRODUCTION_BACKEND, PRODUCTION_EDGE_CONNECT, "https://APP-API.sylo.im.:443"]) {
      expect(() => refuseProduction(address), address).toThrow(UsageError);
    }
    const io = { home: tmpdir(), environ: { SYLO_API_URL: PRODUCTION_BACKEND }, output: { write: () => undefined } };
    await expect(runPeople(["requests", "--user", "bench-ana"], io)).rejects.toThrow(/production's address/u);
    await expect(runPeople(["show", "--user", "bench-ana", "--api", PRODUCTION_BACKEND], { ...io, environ: {} })).rejects.toThrow(/production's address/u);
    expect(fetched).not.toHaveBeenCalled();
    fetched.mockRestore();
  });
});

/** The deployment's sign-in for dev users, before the People routes of the stand-in: a user has an account once their genesis is stored. */
class Deployment {
  readonly people: FakePeopleBackend;
  readonly #accounts = new Map<string, string>();
  readonly #sessions = new Map<string, string>();

  constructor(people: FakePeopleBackend) {
    this.people = people;
  }

  #token(user: string, aud: "edge" | "backend"): string {
    const account = this.#accounts.get(user);
    const named = account === undefined ? {} : { acct: account, slot: "main" as const };
    const claims = { sid: encodeBase64url(new Uint8Array(16).fill(1)), sub: user, ...named, aud, env: "staging", iat: Date.now(), exp: Date.now() + 900_000 };
    return joinSessionToken("session-1", encodeSessionClaims(claims), new Uint8Array(64).fill(1));
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const { pathname } = new URL(String(input));
    const headers = Object.fromEntries(new Headers(init?.headers));
    const body = init?.body === undefined ? {} : (JSON.parse(String(init.body)) as Record<string, string | undefined>);
    if (pathname.startsWith("/auth/")) {
      const user = body.name ?? this.#sessions.get(body.session ?? "") ?? "";
      const session = body.session ?? encodeBase64url(crypto.getRandomValues(new Uint8Array(32)));
      this.#sessions.set(session, user);
      return Response.json({
        session,
        user,
        backendToken: this.#token(user, "backend"),
        edgeToken: this.#token(user, "edge"),
        expires: Date.now() + 900_000,
      });
    }
    const signedIn = parseSessionToken((headers.authorization ?? "").replace("Bearer ", ""));
    const user = signedIn.ok ? (signedIn.claims.sub ?? "") : "";
    if (pathname === "/v1/bundle" && init?.method === "POST" && !this.#accounts.has(user)) {
      this.#accounts.set(user, this.people.enroll(`token-${user}`, new Uint8Array(Buffer.from(body.head ?? "", "base64url"))));
      return Response.json({ seq: 0, id: encodeBase64url(new Uint8Array(32)) });
    }
    return pathname.startsWith("/v1/devices/")
      ? Response.json({})
      : await this.people.fetch(input, { ...init, headers: { ...headers, authorization: `Bearer token-${user}` } });
  };
}

describe("a step that goes through a person's Sylo", () => {
  let home: string;
  let sylo: FakeSylo;
  let deployment: Deployment;
  const addresses: string[] = [];

  beforeEach(async () => {
    home = mkdtempSync(join(tmpdir(), "sylo-people-"));
    mkdirSync(join(home, ".sylo"));
    addDevKeys(home, { env: "staging", users: ["bench-ana", "bench-ben"] });
    deployment = new Deployment(new FakePeopleBackend(SyloCrypto.instantiate(await loadModule(), { environment: "staging" }), Date.now()));
    sylo = await FakeSylo.start(["signed-in"]);
    addresses.length = 0;
    vi.stubGlobal("fetch", deployment.fetch);
    const url = sylo.url;
    vi.stubGlobal(
      "WebSocket",
      class extends WebSocket {
        constructor(address: string, protocols?: string[]) {
          addresses.push(address);
          super(
            url,
            protocols?.map((each) => (each.startsWith("sylo.bearer.") ? "sylo.bearer.signed-in" : each)),
          );
        }
      },
    );
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await sylo.stop();
    rmSync(home, { recursive: true, force: true });
  });

  async function people(...argv: string[]): Promise<{ readonly code: number; readonly said: string }> {
    const said: string[] = [];
    const io = { home, environ: { SYLO_API_URL: API }, output: { write: (text: string) => said.push(text) } };
    return { code: await runPeople([...argv, "--timeout", "5"], io), said: said.join("") };
  }

  it("signs in, connects to that person's Sylo, and says when it doesn't speak requests", async () => {
    const { code, said } = await people("requests", "--user", "bench-ana");
    expect(said).toMatch(/^bench-ana: bench-ana's Sylo doesn't speak requests between people: /u);
    expect(code).toBe(1);
    expect(addresses).toEqual([STAGING_EDGE_CONNECT]);
    await vi.waitFor(() => expect(sylo.openConnections).toBe(0));
  });

  it("signs both users in for the whole path, and runs none of it where their Sylos don't speak requests", async () => {
    const { code, said } = await people("requests-run", "--user", "bench-ana", "--with", "bench-ben");
    const lines = said.trim().split("\n");
    expect(lines[0]).toMatch(/^FAIL {2}1 .*: bench-ana's Sylo doesn't speak requests between people: /u);
    expect(lines.at(-1)).toMatch(/^1 of 14 steps passed/u);
    expect(code).toBe(1);
    expect(addresses).toEqual([STAGING_EDGE_CONNECT, STAGING_EDGE_CONNECT]);
  });

  it("blocks at the backend all the same where the Sylo can't be told, and says so", async () => {
    await people("setup", "--user", "bench-ana", "--name", "Ana");
    await people("setup", "--user", "bench-ben", "--name", "Ben");
    for (const user of ["bench-ana", "bench-ben"]) {
      await people("terms", "2026-12-01", "--user", user);
    }
    await people("invite", "--user", "bench-ana");
    await people("join", "--user", "bench-ben", "--from", "bench-ana");
    const { code, said } = await people("block", "Ana", "--user", "bench-ben");
    expect(said).toMatch(/^blocked Ana\nbench-ben's Sylo wasn't told yet: bench-ben's Sylo doesn't speak requests/u);
    expect(code).toBe(0);
    expect(deployment.people.blocks.size).toBe(1);
  });
});

describe("what the dev device signs for a Sylo's ask", () => {
  const activation = "an activation key";

  async function signer(): Promise<PeersSigner> {
    const crypto = SyloCrypto.instantiate(await loadModule(), { environment: "staging" });
    const device = crypto.createDevDevice();
    const genesis = device.genesis({ at: Date.now(), epochs: [{ scope: "core", epoch: 1, from: Date.now() }] });
    const opened = genesis.ok ? crypto.openChain({ heads: [genesis.head], pinned: null }) : genesis;
    if (!opened.ok) {
      throw new Error(opened.code);
    }
    return new PeersSigner({ crypto, device, chain: opened.chain });
  }

  it("signs to send whenever it is asked, to open only while the app is open, and for no other scope", async () => {
    const signs = await signer();
    const released = vi.spyOn(signs, "peers").mockReturnValue({ type: "session", intent: "signed", keys: [] } as never);
    expect(signs.subIntent(activation, "peers", undefined, "send")).toBeDefined();
    expect(signs.subIntent(activation, "peers", undefined, "open")).toBeUndefined();
    signs.opens = true;
    expect(signs.subIntent(activation, "peers", undefined, "open")).toBeDefined();
    expect(signs.subIntent(activation, "peers")).toBeUndefined();
    expect(signs.subIntent(activation, "vault", true, "send")).toBeUndefined();
    expect(released).toHaveBeenCalledTimes(2);
  });
});
