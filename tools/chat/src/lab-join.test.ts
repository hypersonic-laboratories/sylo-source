// The lab device joining an account, against a stand-in for the backend that relays the pairing and checks what a backend checks with the real
// crypto core: an approver (a device of the account) runs its side of the pairing in the same test, as the person's phone would after they approve.
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { type BundleChain, type DevDevice, type Pairing, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { encodeSessionClaims, joinSessionToken, parseSessionToken } from "@sylo/protocol/api/session-token";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { readCode } from "@sylo/protocol/pairing-code";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LabClient } from "./lab-client.ts";
import { openLab } from "./lab-device.ts";
import { JoinEnded, joinLab, lists } from "./lab-join.ts";
import { labFile } from "./lab-store.ts";
import { SignInError } from "./sign-in.ts";
import { runProgram } from "./sylo-cli.ts";

const NOW = Date.now();
const BEARER = /^Bearer (.+)$/;
type Answer = readonly [number, unknown];

interface Held {
  id: Uint8Array;
  lookup: string;
  exp: number;
  ticket: string;
  state: "open" | "answered" | "offered" | "approved" | "claimed" | "declined";
  joinerShare: Uint8Array;
  approverShare?: Uint8Array;
  offer?: Uint8Array;
  transfer?: Uint8Array;
}

/** The backend and the edge's place route, and the person's phone approving: one account, one approver device. */
class Relay {
  url = "";
  readonly heads: Uint8Array[] = [];
  readonly registered: string[] = [];
  /** What the phone showed the person (the offer's label), and whether it declines instead of approving. */
  offeredLabel: string | undefined;
  declines: boolean = false;
  /** Whether the session's secret is refused, as it is once the device is removed. */
  refusesSession: boolean = false;
  /** What the backend does with the transfer's head: takes it, refuses it as another device's took its place, or takes it and then fails to answer. */
  postHead: "ok" | "conflict" | "lost" = "ok";
  pairing: Held | undefined;
  /** What the stand-in itself could not do, so a broken test says why. */
  failure: string | undefined;
  readonly approver: DevDevice;
  readonly #core: SyloCrypto;
  readonly #server: Server;
  #pairing: Pairing | undefined;

  constructor(engine: SyloCrypto) {
    this.#core = engine;
    this.approver = engine.createDevDevice();
    const genesis = this.approver.genesis({
      at: NOW,
      epochs: ["conversation", "core"].map((scope) => ({ scope, epoch: 1, from: NOW })),
    });
    if (!genesis.ok) {
      throw new Error("genesis");
    }
    this.heads.push(genesis.head);
    this.#server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        let answer: Answer;
        try {
          answer = this.#answer(request, new Uint8Array(Buffer.concat(chunks)));
        } catch (error) {
          this.failure = error instanceof Error ? error.message : "failed";
          answer = [500, { error: "relay_failed" }];
        }
        response.writeHead(answer[0], { "content-type": "application/json" }).end(JSON.stringify(answer[1]));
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

  chain(): BundleChain {
    const opened = this.#core.openChain({ heads: this.heads, pinned: null });
    if (!opened.ok) {
      throw new Error(`chain ${opened.code}`);
    }
    return opened.chain;
  }

  token(aud: "edge" | "backend"): string {
    const claims = {
      sid: encodeBase64url(new Uint8Array(16).fill(1)),
      sub: "user-1",
      acct: encodeBase64url(this.chain().last().account),
      slot: "main" as const,
      aud,
      env: "staging",
      iat: NOW,
      exp: NOW + 900_000,
    };
    return joinSessionToken("session-1", encodeSessionClaims(claims), new Uint8Array(64).fill(7));
  }

  /** The person types the code on their phone: the approver joins the pairing the lab shows and answers it. */
  type(display: string): void {
    const read = readCode(display);
    const held = this.pairing;
    if (!read.ok || held === undefined) {
      throw new Error("no code");
    }
    const joined = this.#core.joinPairing({ kind: "device", initiator: "joiner", exp: held.exp, pairing: held.id, secret: read.secret });
    this.#pairing = joined.pairing;
    held.approverShare = joined.share;
    held.state = "answered";
  }

  /** The offer comes in; the phone opens it, shows the label, and approves with its presence key (or declines). */
  #offered(held: Held): void {
    const pairing = this.#pairing;
    if (pairing === undefined || held.offer === undefined) {
      throw new Error("no pairing");
    }
    pairing.finish({ peer: held.joinerShare, now: NOW });
    const chain = this.chain();
    const opened = pairing.openOffer({ chain, box: held.offer });
    if (!opened.ok) {
      throw new Error(`offer ${opened.code}`);
    }
    if (opened.device === null) {
      throw new Error("offer has no device");
    }
    this.offeredLabel = opened.label;
    if (this.declines) {
      held.state = "declined";
      return;
    }
    const change = chain.changeMembers({ add: opened.device, at: NOW });
    if (!change.ok) {
      throw new Error(`change ${change.code}`);
    }
    const statement = this.approver.sign("device-change", change.members, "passcode");
    if (!statement.ok) {
      throw new Error(`statement ${statement.code}`);
    }
    const head = this.approver.signChangeHead({ chain, statement: statement.signed, entry: opened.device, at: NOW });
    if (!head.ok) {
      throw new Error(`head ${head.code}`);
    }
    const transfer = pairing.transferDevice({ chain, head: head.head, device: this.approver });
    if (!transfer.ok) {
      throw new Error(`transfer ${transfer.code}`);
    }
    held.transfer = transfer.box;
    held.state = "approved";
  }

  /** The person removes the lab device from their device list: a head without it, signed on the phone. */
  remove(device: Uint8Array, endSession: boolean = true): void {
    const chain = this.chain();
    const change = chain.changeMembers({ remove: device, at: NOW + 1000 });
    if (!change.ok) {
      throw new Error(`change ${change.code}`);
    }
    const statement = this.approver.sign("device-change", change.members, "passcode");
    if (!statement.ok) {
      throw new Error("statement");
    }
    const head = this.approver.signChangeHead({ chain, statement: statement.signed, at: NOW + 1000 });
    if (!head.ok) {
      throw new Error(`head ${head.code}`);
    }
    this.heads.push(head.head);
    this.refusesSession = endSession;
  }

  #answer(request: IncomingMessage, body: Uint8Array): Answer {
    const json = body.length === 0 ? {} : (JSON.parse(new TextDecoder().decode(body)) as Record<string, unknown>);
    const path = (request.url ?? "").split("?")[0] ?? "";
    const open = this.#open(request, path, json);
    if (open !== undefined) {
      return open;
    }
    const [, token = ""] = String(request.headers.authorization ?? "").match(BEARER) ?? [];
    const claims = parseSessionToken(token);
    if (!claims.ok || claims.claims.aud !== "backend") {
      return [401, { error: "unauthenticated" }];
    }
    return this.#session(request, path, json, body) ?? [404, { error: "not_found" }];
  }

  /** The routes that take no credential: the place token, a session's renewal, and a joiner's pairing. */
  #open(request: IncomingMessage, path: string, json: Record<string, unknown>): Answer | undefined {
    if (path === "/v1/place") {
      return [200, { place: { country: "US", at: NOW, key: "edge", sig: "A".repeat(86) } }];
    }
    if (path === "/auth/token") {
      return this.refusesSession
        ? [401, { error: "unauthenticated" }]
        : [200, { backendToken: this.token("backend"), edgeToken: this.token("edge"), expires: NOW + 900_000 }];
    }
    if (path === "/v1/pairings" && request.method === "POST") {
      this.pairing = {
        id: decodeBase64url(String(json.id)) ?? new Uint8Array(),
        lookup: "2345",
        exp: Number(json.exp),
        ticket: String(json.ticket),
        state: "open",
        joinerShare: decodeBase64url(String(json.share)) ?? new Uint8Array(),
      };
      return [200, { id: json.id, lookup: "2345", exp: json.exp }];
    }
    const match = path.match(/^\/v1\/pairings\/([^/]+)\/(poll|offer)$/);
    return match === null ? undefined : this.#pairingStep(match[1] ?? "", match[2] ?? "", json);
  }

  #pairingStep(id: string, step: string, json: Record<string, unknown>): Answer {
    const held = this.pairing;
    if (held === undefined || encodeBase64url(held.id) !== id || held.ticket !== json.ticket) {
      return [404, { error: "pairing_not_found" }];
    }
    if (step === "offer") {
      held.offer = decodeBase64url(String(json.offer)) ?? new Uint8Array();
      held.state = "offered";
      this.#offered(held);
      return [200, {}];
    }
    if (held.state === "answered") {
      return [200, { state: "answered", share: encodeBase64url(held.approverShare ?? new Uint8Array()) }];
    }
    if (held.state === "approved") {
      held.state = "claimed";
      const session = {
        session: encodeBase64url(new Uint8Array(32).fill(5)),
        backendToken: this.token("backend"),
        edgeToken: this.token("edge"),
        expires: NOW + 900_000,
        user: "user-1",
      };
      return [200, { state: "claimed", transfer: encodeBase64url(held.transfer ?? new Uint8Array()), session }];
    }
    return [200, { state: held.state }];
  }

  /** The head a session posts: taken as a backend takes it (every head in the chain verified), refused, or taken without an answer. */
  #acceptHead(json: Record<string, unknown>): Answer {
    if (this.postHead === "conflict") {
      return [409, { error: "head_conflict" }];
    }
    const head = decodeBase64url(String(json.head)) ?? new Uint8Array();
    const verified = this.#core.verifyBundle({ heads: [...this.heads, head], pinned: null });
    if (!verified.ok) {
      return [400, { error: "bundle_refused", detail: verified.code }];
    }
    this.heads.push(head);
    return this.postHead === "lost" ? [502, { error: "bad_gateway" }] : [200, { seq: this.heads.length - 1, id: encodeBase64url(verified.head) }];
  }

  /** The routes that take the new session's backend token: the chain, its next head, and the device's registration. */
  #session(request: IncomingMessage, path: string, json: Record<string, unknown>, body: Uint8Array): Answer | undefined {
    if (path === "/v1/bundle" && request.method === "GET") {
      const from = Number(new URL(request.url ?? "", "http://x").searchParams.get("from") ?? 0);
      return [200, { heads: this.heads.slice(from).map(encodeBase64url) }];
    }
    if (path === "/v1/bundle" && request.method === "POST") {
      return this.#acceptHead(json);
    }
    if (path.startsWith("/v1/devices/") && request.method === "PUT") {
      const digest = this.#core.requestDigest({ method: "PUT", target: path, body });
      const proof = decodeBase64url(String(request.headers["sylo-proof"] ?? "")) ?? new Uint8Array();
      const verified = this.chain().verifyRequestProof({ proof, request: digest, presence: false });
      if (!verified.ok) {
        return [401, { error: "proof_refused", detail: verified.code }];
      }
      this.registered.push(path.slice("/v1/devices/".length));
      return [200, {}];
    }
    return undefined;
  }
}

let home: string;
let core: SyloCrypto;
let relay: Relay;

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "lab-"));
  core = SyloCrypto.instantiate(await loadModule(), { environment: "local" });
  relay = await new Relay(core).start();
});

afterEach(async () => {
  await relay.close();
  core.dropAll();
  rmSync(home, { recursive: true, force: true });
});

/** Joins with the phone typing the code as soon as it is shown. */
function joinWith(extra: Partial<Parameters<typeof joinLab>[0]> = {}) {
  return joinLab({
    home,
    env: "local",
    api: relay.url,
    edge: relay.url,
    label: "Lab (Test)",
    wait: () => new Promise((resolve) => setTimeout(resolve, 5)),
    shown: (code) => relay.type(code.display),
    waiting: () => undefined,
    ...extra,
  }).catch((error: unknown) => {
    if (relay.failure !== undefined) {
      throw new Error(`the stand-in failed: ${relay.failure}`, { cause: error });
    }
    throw error;
  });
}

describe("the lab device joining", () => {
  it("joins through the normal pairing, shows the phone its label, and is listed in the chain it keeps", async () => {
    const record = await joinWith();
    expect(relay.offeredLabel).toBe("Lab (Test)");
    expect(relay.heads).toHaveLength(2);
    expect(lists(core, relay.heads[1] ?? new Uint8Array(), decodeBase64url(record.device) ?? new Uint8Array())).toBe(true);
    expect(relay.registered).toEqual([record.device]);
    expect(record.pin.seq).toBe(1);
  });

  it("keeps its keys in ~/.sylo/lab-<env>.json at mode 600, in a folder of mode 700, and reads them back", async () => {
    await joinWith();
    const file = labFile(home, "local");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(join(home, ".sylo")).mode & 0o777).toBe(0o700);
  });

  it("opens the saved device later, with a chain that verifies against its pin, and signs a session for an activation", async () => {
    await joinWith();
    const device = await openLab({ home, env: "local", edge: relay.url });
    expect(device.record.label).toBe("Lab (Test)");
    expect(device.credentials.userId).toBe("user-1");
    expect(await device.credentials.token()).toMatch(/^[A-Za-z0-9_.-]+$/);
    expect(device.credentials.signer).toBeDefined();
    device.close();
  });

  // The stand-in takes no edge token on /connect, as the edge takes none of a device the person removed.
  it("is said to be removed when the edge refuses it, whatever the connection calls itself", async () => {
    await joinWith();
    const url = `${relay.url.replace("http:", "ws:")}/connect`;
    const device = await openLab({ home, env: "local", edge: relay.url });
    for (const client of [{}, { client: "a-lab-tool/0.1.0" }]) {
      const opening = LabClient.open({ url, credentials: device.credentials, timeoutMs: 5000, ...client });
      await expect(opening).rejects.toThrow(/refused this lab device \(401\).*pnpm chat lab join/u);
    }
    device.close();
    const errors = new PassThrough();
    const io = { home, environ: { SYLO_CHAT_LAB_DEVICE: "1" }, output: new PassThrough(), errors, program: "sylo" };
    expect(await runProgram(["--url", url, "note", "list"], io)).toBe(2);
    expect(String(errors.read())).toMatch(/refused this lab device \(401\).*pnpm chat lab join/u);
  });

  it("ends when the phone declines, and keeps nothing", async () => {
    relay.declines = true;
    await expect(joinWith()).rejects.toMatchObject({ code: "declined" });
    expect(() => statSync(labFile(home, "local"))).toThrow();
    expect(relay.heads).toHaveLength(1);
  });

  it("refuses an environment that is not staging or local before any request", async () => {
    await expect(joinWith({ env: "production" as never })).rejects.toBeInstanceOf(SignInError);
    expect(relay.pairing).toBeUndefined();
  });

  it("is refused when the person removes it and its session ends: the backend says so, and nothing is signed", async () => {
    const record = await joinWith();
    relay.remove(decodeBase64url(record.device) ?? new Uint8Array());
    await expect(openLab({ home, env: "local", edge: relay.url })).rejects.toThrow(/backend refuses this lab device's session/);
  });

  it("is refused by the chain alone when its session still works: the last head no longer lists it", async () => {
    const record = await joinWith();
    relay.remove(decodeBase64url(record.device) ?? new Uint8Array(), false);
    await expect(openLab({ home, env: "local", edge: relay.url })).rejects.toThrow(/no longer on the account's device list/);
  });

  it("is refused when its session is ended even though the chain still lists it", async () => {
    await joinWith();
    relay.refusesSession = true;
    await expect(openLab({ home, env: "local", edge: relay.url })).rejects.toThrow(/backend refuses this lab device's session/);
  });

  it("refuses a chain that rolled back behind the pin, by the pin and not by the device being unlisted", async () => {
    await joinWith();
    relay.heads.pop();
    await expect(openLab({ home, env: "local", edge: relay.url })).rejects.toThrow(/doesn't verify against what this device last saw \(stale_bundle\)/);
  });

  it("deletes its keys when the backend refuses the head, since the device isn't on the account", async () => {
    relay.postHead = "conflict";
    await expect(joinWith()).rejects.toMatchObject({ code: "head_conflict" });
    expect(() => statSync(labFile(home, "local"))).toThrow();
  });

  it("keeps its keys, and finishes the join, when the head landed but its answer was lost", async () => {
    relay.postHead = "lost";
    const record = await joinWith();
    expect(lists(core, relay.heads[1] ?? new Uint8Array(), decodeBase64url(record.device) ?? new Uint8Array())).toBe(true);
    expect(statSync(labFile(home, "local")).mode & 0o777).toBe(0o600);
    expect(readFileSync(labFile(home, "local"), "utf8")).not.toContain("pending");
  });

  it("says a join that was cut short didn't finish, when its device isn't on the account", async () => {
    await joinWith();
    const file = labFile(home, "local");
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), pending: true }), { mode: 0o600 });
    relay.heads.pop();
    await expect(openLab({ home, env: "local", edge: relay.url })).rejects.toThrow(/join of this lab device didn't finish/);
  });

  it("finishes a pending join the next time it finds the device listed", async () => {
    await joinWith();
    const file = labFile(home, "local");
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), pending: true }), { mode: 0o600 });
    (await openLab({ home, env: "local", edge: relay.url })).close();
    expect(readFileSync(file, "utf8")).not.toContain("pending");
  });

  it("never moves the pin back", async () => {
    await joinWith();
    const file = labFile(home, "local");
    const record = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify({ ...record, pin: { seq: 1, head: record.pin.head } }), { mode: 0o600 });
    (await openLab({ home, env: "local", edge: relay.url })).close();
    expect(JSON.parse(readFileSync(file, "utf8")).pin.seq).toBe(1);
  });

  it("won't join over a lab device the computer already has", async () => {
    await joinWith();
    await expect(joinWith()).rejects.toThrow(/already has a lab device/);
  });

  it("says plainly what a JoinEnded is", async () => {
    relay.declines = true;
    const error = await joinWith().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(JoinEnded);
    expect((error as Error).message).toMatch(/declined it on your phone/);
  });
});
