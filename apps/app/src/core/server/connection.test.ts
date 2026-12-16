// A pinned install's connection proofs against the real crypto core (the module crypto/wasm builds, loaded as Node loads it): a server's key proves each
// frame as a server a person runs proves it, and the device's own instance checks it, gives the proven activation and seals only to it once the core marked
// the device (crypto objects spec, rules 364 and 369; client protocol, rules 1168 and 1169). What the app adds is the wiring: the nonce on the device's
// instance, for its account and the pin's origin; the frame's bytes to the check; the latest proven activation to every signature; the mark kept.
import { type Activation, type BundleChain, type ProvenActivation, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { AppDevice, type DeviceSigner, type SignedSession } from "../device/app-device.ts";
import type { PlatformKeys } from "../device/key-store.ts";
import type { OpenCrypto } from "../device/open-crypto.ts";
import { fakeKeys } from "../device/test-keys.ts";
import { memoryStore } from "../platform/device-store.ts";
import { instanceOptions } from "./core.ts";

const ORIGIN = "https://sylo.example.com";
const OTHER_ORIGIN = "https://other.example.com";
const NOW = Date.UTC(2026, 11, 15, 12, 0, 0);
/** A lock's id and key id, as a Locked statement names them, and a statement's window around `NOW`. */
const LOCK = new Uint8Array(16).fill(0x22);
const KID = new Uint8Array(16).fill(0x23);
const WINDOW = { nbf: NOW - 1000, exp: NOW + 60_000 };
const module = await loadModule();

/** A server a person runs: its key, made by the core, held by an instance made for it, as its edge holds one. */
function aServer() {
  const made = SyloCrypto.instantiate(module, { environment: "staging" }).createServerKey();
  const own = SyloCrypto.instantiate(module, { environment: "staging", server: made.server });
  const key = own.importServerKey(made.secret);
  // what a server states of itself at `origin`: its edge and backend on that host
  const statement = (origin: string) =>
    ({ origin, connect: `wss://${new URL(origin).host}/connect`, api: origin, release: "2026.12.1", apiVersion: "1.75", code: "printed" }) as const;
  return {
    id: made.server,
    /** Its object's activation, as a woken object makes a new one. */
    activation: (): Activation => own.createActivation(),
    /** The account's chain as its object holds it, on the instance its activations are made on. */
    chain: (heads: readonly Uint8Array[]): BundleChain => {
      const opened = own.openChain({ heads, pinned: null });
      if (!opened.ok) {
        throw new Error(`no chain: ${opened.code}`);
      }
      return opened.chain;
    },
    proveHttp: (nonce: string, proves = true) => bytes(key.prove({ use: "server", nonce: decoded(nonce), ...statement(ORIGIN), proves })),
    proveConnection: (nonce: string, aud: Uint8Array, account: Uint8Array, origin: string = ORIGIN) =>
      bytes(key.prove({ use: "connection", nonce: decoded(nonce), ...statement(origin), aud, account, proves: true })),
  };
}

type Server = ReturnType<typeof aServer>;

function decoded(text: string): Uint8Array {
  const value = decodeBase64url(text);
  if (value === undefined) {
    throw new Error("not base64url");
  }
  return value;
}

function bytes(made: { readonly ok: true; readonly proof: Uint8Array } | { readonly ok: false; readonly code: string }): string {
  if (!made.ok) {
    throw new Error(`no proof: ${made.code}`);
  }
  return encodeBase64url(made.proof);
}

/** The install's instances, as crypto.native.ts makes them: pinned to `server`, with the wiring. */
const pinnedTo =
  (server: Uint8Array, options: { readonly wiring?: boolean } = {}): OpenCrypto =>
  async (environment) =>
    SyloCrypto.instantiate(module, options.wiring === false ? { environment, server } : instanceOptions(environment, encodeBase64url(server)));

async function aDevice(server: Server, store = memoryStore(), options: { readonly wiring?: boolean; readonly keys?: PlatformKeys } = {}) {
  const device = await AppDevice.open(store, "staging", {
    now: () => NOW,
    crypto: pinnedTo(server.id, options),
    ...(options.keys === undefined ? {} : { keys: options.keys }),
  });
  const signer = device.signer();
  const connection = signer.connection;
  if (connection === undefined) {
    throw new Error("a device's signer opens connections");
  }
  return { device, signer, connection, store };
}

/** The proof over HTTP before a socket, checked on the device's own instance, and the mark kept as the gate keeps it. */
async function proveOverHttp(device: AppDevice, server: Server, proves = true) {
  const core = device.serverCore();
  const challenge = core.challenge(ORIGIN);
  if (challenge === undefined) {
    throw new Error("no challenge");
  }
  const verdict = core.verify(challenge, server.proveHttp(challenge.nonce, proves));
  if (verdict.ok && verdict.marked) {
    await core.kept?.();
  }
  return verdict;
}

/** The session the device signs for `activation`'s key object, read back: its `aud`, or undefined where it signed none. */
async function signedFor(signer: DeviceSigner, activation: Activation): Promise<Uint8Array | undefined> {
  const frame = await signer.session(encodeBase64url(activation.keyObject));
  if (frame === undefined) {
    return undefined;
  }
  const intent = SyloCrypto.instantiate(module, { environment: "staging" }).decodeObject("intent", decoded(frame.intent));
  if (!intent.ok) {
    throw new Error(`a session the core wouldn't read: ${intent.code}`);
  }
  return (intent.object as { readonly aud: Uint8Array }).aud;
}

describe("a pinned install's connection, checked on its device's instance", () => {
  it("passes the welcome's proof for its nonce, account and activation, and signs the session for that activation", async () => {
    const server = aServer();
    const { device, signer, connection } = await aDevice(server);
    const nonce = connection.opened(ORIGIN);
    expect(nonce).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const first = server.activation();
    const proof = server.proveConnection(nonce ?? "", first.id, device.account());
    expect(connection.check(encodeBase64url(first.keyObject), proof)).toEqual({ ok: true });
    expect(await signedFor(signer, first)).toEqual(first.id);
  });

  for (const [what, make, code] of [
    [
      "for another connection's nonce",
      (server: Server, _nonce: string, aud: Uint8Array, account: Uint8Array, other: string) => server.proveConnection(other, aud, account),
      "wrong_challenge",
    ],
    [
      "naming another activation",
      (server: Server, nonce: string, _aud: Uint8Array, account: Uint8Array) => server.proveConnection(nonce, server.activation().id, account),
      "wrong_audience",
    ],
    [
      "for another account",
      (server: Server, nonce: string, aud: Uint8Array) => server.proveConnection(nonce, aud, new Uint8Array(32).fill(7)),
      "wrong_account",
    ],
    [
      "made for another origin",
      (server: Server, nonce: string, aud: Uint8Array, account: Uint8Array) => server.proveConnection(nonce, aud, account, OTHER_ORIGIN),
      "wrong_origin",
    ],
    ["asked over HTTP, carried into a connection", (server: Server, nonce: string) => server.proveHttp(nonce), "wrong_use"],
    [
      "made by another server's key",
      (_server: Server, nonce: string, aud: Uint8Array, account: Uint8Array) => aServer().proveConnection(nonce, aud, account),
      "server_changed",
    ],
  ] as const) {
    it(`refuses a proof ${what}, and signs nothing for its activation once the device is marked`, async () => {
      const server = aServer();
      const { device, signer, connection } = await aDevice(server);
      expect(await proveOverHttp(device, server)).toMatchObject({ ok: true, proves: true, marked: true });
      const other = connection.opened(ORIGIN) ?? "";
      const nonce = connection.opened(ORIGIN) ?? "";
      const first = server.activation();
      expect(connection.check(encodeBase64url(first.keyObject), make(server, nonce, first.id, device.account(), other))).toEqual({ ok: false, code });
      expect(await signedFor(signer, first)).toBeUndefined();
    });
  }

  it("refuses a connection's proof asked for over HTTP: a frame's proof answers no challenge", async () => {
    const server = aServer();
    const { device, connection } = await aDevice(server);
    const core = device.serverCore();
    const challenge = core.challenge(ORIGIN);
    const nonce = connection.opened(ORIGIN) ?? "";
    expect(challenge).toBeDefined();
    const connectionProof = server.proveConnection(challenge?.nonce ?? nonce, server.activation().id, device.account());
    expect(challenge === undefined ? undefined : core.verify(challenge, connectionProof)).toMatchObject({ ok: false, code: "wrong_use" });
  });

  it("refuses an activation key or a proof that isn't base64url, and the device signs nothing for that welcome's activation", async () => {
    const server = aServer();
    const { device, signer, connection } = await aDevice(server);
    const nonce = connection.opened(ORIGIN) ?? "";
    const first = server.activation();
    const proof = server.proveConnection(nonce, first.id, device.account());
    expect(connection.check("not an activation key!", proof)).toEqual({ ok: false, code: "invalid_object" });
    expect(connection.check(encodeBase64url(first.keyObject), "not a proof!")).toEqual({ ok: false, code: "invalid_object" });
    expect(await signedFor(signer, first)).toBeUndefined();
  });
});

describe("a proven connection's rekeys", () => {
  async function opened() {
    const server = aServer();
    const made = await aDevice(server);
    expect(await proveOverHttp(made.device, server)).toMatchObject({ ok: true, marked: true });
    const nonce = made.connection.opened(ORIGIN) ?? "";
    const first = server.activation();
    expect(made.connection.check(encodeBase64url(first.keyObject), server.proveConnection(nonce, first.id, made.device.account()))).toEqual({ ok: true });
    return { ...made, server, nonce, first };
  }

  it("pass for a new activation, as after the object woke from hibernation, and the device then signs for that one alone", async () => {
    const { server, signer, connection, device, nonce, first } = await opened();
    const woken = server.activation();
    expect(connection.check(encodeBase64url(woken.keyObject), server.proveConnection(nonce, woken.id, device.account()))).toEqual({ ok: true });
    expect(await signedFor(signer, woken)).toEqual(woken.id);
    // the activation the connection moved past seals nothing, whatever key object a caller names
    expect(await signedFor(signer, first)).toBeUndefined();
  });

  it("refuse the welcome's proof replayed for another activation, and an older activation's proof once the connection moved past it", async () => {
    const { server, connection, device, nonce, first } = await opened();
    const welcomeProof = server.proveConnection(nonce, first.id, device.account());
    const injected = server.activation();
    expect(connection.check(encodeBase64url(injected.keyObject), welcomeProof)).toEqual({ ok: false, code: "wrong_audience" });
    const woken = server.activation();
    expect(connection.check(encodeBase64url(woken.keyObject), server.proveConnection(nonce, woken.id, device.account()))).toEqual({ ok: true });
    expect(connection.check(encodeBase64url(first.keyObject), welcomeProof)).toEqual({ ok: false, code: "superseded_activation" });
  });

  it("refuse a rekey's proof carried into the next connection's welcome: a new connection has a new nonce", async () => {
    const { server, connection, device, nonce } = await opened();
    const woken = server.activation();
    const rekeyProof = server.proveConnection(nonce, woken.id, device.account());
    connection.opened(ORIGIN);
    expect(connection.check(encodeBase64url(woken.keyObject), rekeyProof)).toEqual({ ok: false, code: "wrong_challenge" });
  });

  it("sign each sub-intent for the activation proven last alone, as the session", async () => {
    const { server, device, connection, nonce, first } = await opened();
    const audOf = async (made: Promise<SignedSession | undefined>) => {
      const signed = await made;
      const intent = signed === undefined ? undefined : SyloCrypto.instantiate(module, { environment: "staging" }).decodeObject("intent", signed.intent);
      return intent?.ok === true ? (intent.object as { readonly aud: Uint8Array }).aud : undefined;
    };
    const keyOf = (activation: Activation) => encodeBase64url(activation.keyObject);
    expect(await audOf(device.signSubIntentAsync(keyOf(first), "files"))).toEqual(first.id);
    const woken = server.activation();
    expect(connection.check(keyOf(woken), server.proveConnection(nonce, woken.id, device.account()))).toEqual({ ok: true });
    expect(await audOf(device.signSubIntentAsync(keyOf(first), "files"))).toBeUndefined();
    expect(await audOf(device.signSubIntentAsync(keyOf(woken), "profile"))).toEqual(woken.id);
  });

  it("leave a marked device signing nothing for an activation no proof of the open connection named", async () => {
    const { server, signer } = await opened();
    expect(await signedFor(signer, server.activation())).toBeUndefined();
  });
});

describe("the mark", () => {
  it("comes from a proof over HTTP that says the server proves its connections, and then no activation's bytes are sealed to", async () => {
    const server = aServer();
    const { device, signer, connection } = await aDevice(server);
    // before the mark, with no proven connection open, a session goes to the key object's bytes as it always did
    expect(await signedFor(signer, server.activation())).toBeDefined();
    expect(await proveOverHttp(device, server, false)).toMatchObject({ ok: true, proves: false, marked: false });
    expect(await signedFor(signer, server.activation())).toBeDefined();
    expect(await proveOverHttp(device, server)).toMatchObject({ ok: true, proves: true, marked: true });
    connection.closed();
    expect(await signedFor(signer, server.activation())).toBeUndefined();
  });

  for (const [kind, keys] of [
    ["a dev device's file", () => undefined],
    ["a phone's vault, sealed to its platform key", () => fakeKeys()],
  ] as const) {
    it(`is kept in ${kind}, so the device opened again is marked on an instance that has no wiring`, async () => {
      const server = aServer();
      const store = memoryStore();
      const platform = keys();
      const { device, signer, connection } = await aDevice(server, store, platform === undefined ? {} : { keys: platform });
      expect(device.custody().keys.kind).toBe(platform === undefined ? "dev" : "platform");
      expect(await proveOverHttp(device, server)).toMatchObject({ ok: true, marked: true });
      // sealed again before the burst: the marked device seals to a proven activation at once
      const nonce = connection.opened(ORIGIN) ?? "";
      const first = server.activation();
      expect(connection.check(encodeBase64url(first.keyObject), server.proveConnection(nonce, first.id, device.account()))).toEqual({ ok: true });
      expect(await signedFor(signer, first)).toEqual(first.id);
      device.close();
      const reopened = await aDevice(server, store, { wiring: false, ...(platform === undefined ? {} : { keys: platform }) });
      expect(reopened.device.id).toEqual(device.id);
      expect(await signedFor(reopened.signer, server.activation())).toBeUndefined();
    });
  }

  it("makes a device that couldn't open its connection sign nothing for it", async () => {
    const server = aServer();
    const { signer, connection } = await aDevice(server);
    expect(connection.opened("wss://sylo.example.com/connect")).toBeUndefined();
    expect(await signedFor(signer, server.activation())).toBeUndefined();
    connection.closed();
    expect(await signedFor(signer, server.activation())).toBeDefined();
  });
});

describe("a Locked opening on a marked device (crypto objects spec, rules 305, 306 and 369)", () => {
  /** A phone's device (Locked signs only with keys in hardware) on a proven connection: marked, its welcome proven for `first`. */
  async function provenPhone() {
    const server = aServer();
    const made = await aDevice(server, memoryStore(), { keys: fakeKeys() });
    expect(await proveOverHttp(made.device, server)).toMatchObject({ ok: true, marked: true });
    const nonce = made.connection.opened(ORIGIN) ?? "";
    const first = server.activation();
    expect(made.connection.check(encodeBase64url(first.keyObject), server.proveConnection(nonce, first.id, made.device.account()))).toEqual({ ok: true });
    return { ...made, server, nonce, first };
  }

  /** An opening of `item` for `work` naming `activation`, as the Locked world asks the device for one. */
  const open = (device: AppDevice, activation: Activation, work: string) =>
    device.signLock({ kind: "open", lock: LOCK, kid: KID, items: ["a"], work, activation: activation.id, ...WINDOW }, "Open files from Locked");

  /** An item key sealed for the opening `statement`, to `to`: a proven activation, or an activation's key. */
  function release(device: AppDevice, statement: Uint8Array, work: string, to: { readonly proven: ProvenActivation } | { readonly activationPk: Uint8Array }) {
    const id = device.lockCrypto().decodeObject("lock-open", statement);
    if (!id.ok) {
      throw new Error(id.code);
    }
    return device
      .lockCrypto()
      .lockReleaseSeal({ ...to, account: device.account(), lock: LOCK, item: "a", work, statement: id.id, ik: new Uint8Array(32).fill(0x31) });
  }

  it("names the activation proven last, and its release, sealed to it, opens at that activation and nowhere else", async () => {
    const { device, server, first } = await provenPhone();
    const signed = await open(device, first, "w1");
    if (!signed.ok || signed.proven === undefined) {
      throw new Error(`not signed with the proven activation: ${signed.ok ? "none" : signed.reason}`);
    }
    const chain = server.chain([device.genesis]);
    expect(chain.verifyLockOpen({ statement: signed.statement, now: NOW, lock: LOCK, kid: KID, items: ["a"], activation: first.id, work: "w1" })).toMatchObject(
      { ok: true },
    );
    const sealed = release(device, signed.statement, "w1", { proven: signed.proven });
    if (!sealed.ok) {
      throw new Error(sealed.code);
    }
    const releases = [{ item: "a", sealed: sealed.sealed }];
    const opened = first.openLockReleases({ chain, statement: signed.statement, now: NOW, lock: LOCK, kid: KID, work: "w1", releases });
    expect(opened.ok && opened.keys.map((key) => [key.item, key.ik])).toEqual([["a", new Uint8Array(32).fill(0x31)]]);
    expect(server.activation().openLockReleases({ chain, statement: signed.statement, now: NOW, lock: LOCK, kid: KID, work: "w1", releases }).ok).toBe(false);
  });

  it("is refused for an activation's key on a marked device: the release takes only a proven activation", async () => {
    const { device, first } = await provenPhone();
    const signed = await open(device, first, "w1");
    const pk = device.lockCrypto().decodeObject("activation-key", first.keyObject);
    if (!signed.ok || !pk.ok || !(pk.object.pk instanceof Uint8Array)) {
      throw new Error("no opening");
    }
    expect(release(device, signed.statement, "w1", { activationPk: pk.object.pk })).toEqual({ ok: false, code: "unproven_activation" });
  });

  it("signs no opening with no proven connection open: none before a new connection's welcome is proven, and an activation's bytes are refused", async () => {
    const { device, connection, first } = await provenPhone();
    connection.opened(ORIGIN);
    expect(await open(device, first, "w1")).toEqual({ ok: false, reason: "no_connection" });
    connection.closed();
    expect(await open(device, first, "w1")).toEqual({ ok: false, reason: "unproven_activation" });
  });

  it("moves to the activation a rekey proved: an older one's release is refused, and the next opening names the new one", async () => {
    const { device, server, connection, nonce, first } = await provenPhone();
    const before = await open(device, first, "w1");
    if (!before.ok || before.proven === undefined) {
      throw new Error("no opening");
    }
    const woken = server.activation();
    expect(connection.check(encodeBase64url(woken.keyObject), server.proveConnection(nonce, woken.id, device.account()))).toEqual({ ok: true });
    expect(release(device, before.statement, "w1", { proven: before.proven })).toEqual({ ok: false, code: "superseded_activation" });
    const after = await open(device, woken, "w2");
    if (!after.ok || after.proven === undefined) {
      throw new Error("no opening");
    }
    const chain = server.chain([device.genesis]);
    expect(chain.verifyLockOpen({ statement: after.statement, now: NOW, lock: LOCK, kid: KID, items: ["a"], activation: woken.id, work: "w2" })).toMatchObject({
      ok: true,
    });
    expect(release(device, after.statement, "w2", { proven: after.proven }).ok).toBe(true);
    // an opening asked while the chat still named the older activation names the one proven last: the device names no other
    const late = await open(device, first, "w3");
    if (!late.ok) {
      throw new Error(late.reason);
    }
    const named = (activation: Activation) =>
      chain.verifyLockOpen({ statement: late.statement, now: NOW, lock: LOCK, kid: KID, items: ["a"], activation: activation.id, work: "w3" }).ok;
    expect([named(woken), named(first)]).toEqual([true, false]);
  });
});
