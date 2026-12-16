// A pinned install's socket (./socket.ts): its own proof's word goes with it, and that proof is checked on the device's own instance, opened for it first,
// so a server that proves its connections has marked the device (crypto objects spec, rule 369) before any hello. The last part runs the real device,
// gate and crypto core: the device as the app opens it (./this-device.ts), on an instance pinned to the server, and the server's key proving over HTTP.
import { type InstanceOptions, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it, vi } from "vitest";
import type { FetchFn } from "../device/enroll.ts";
import type { PlatformKeys } from "../device/key-store.ts";
import { fakeKeys } from "../device/test-keys.ts";
import { thisDevice } from "../device/this-device.ts";
import { memoryStore } from "../platform/device-store.ts";
import { withWebCrypto } from "../platform/test-hermes.ts";
import type { ProofVerdict, ServerCore } from "./core.ts";
import { ServerUnproven, serverGate } from "./gate.ts";
import type { Pin } from "./pin.ts";
import { gateCore, provedSocket } from "./socket.ts";
import { fakeCore, SAMPLE_SERVER } from "./test-rig.ts";

const phone = vi.hoisted(() => ({
  module: undefined as object | undefined,
  keyId: undefined as string | undefined,
  keys: undefined as PlatformKeys | undefined,
}));

// biome-ignore lint/style/useNamingConvention: React Native's own names.
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("../errors/reporting.ts", () => ({ reportError: () => undefined }));
vi.mock("../platform/storage.ts", () => ({ installPin: async () => (phone.keyId === undefined ? undefined : { keyId: phone.keyId }) }));
vi.mock("../device/crypto", () => import("../device/crypto.native.ts"));
vi.mock("../device/platform-keys", () => ({ platformKeys: () => phone.keys }));
vi.mock("@sylo/crypto-mobile", () => ({
  createSyloCrypto: (options: InstanceOptions): SyloCrypto => withWebCrypto(() => SyloCrypto.instantiate(phone.module ?? {}, options)),
}));
phone.module = await loadModule();

const ORIGIN = "https://sylo.example.com";

/** A gate whose proofs give `verdicts` in turn, and what happened in what order. */
function scripted(verdicts: ProofVerdict[]) {
  const log: string[] = [];
  const gate = {
    prove: async () => {
      log.push("prove");
      const verdict = verdicts.shift();
      if (verdict === undefined || !verdict.ok) {
        throw new ServerUnproven({ ok: false, code: "wrong_challenge" });
      }
      return verdict;
    },
  };
  const token = async () => {
    log.push("token");
    return "edge-token";
  };
  const open = async () => {
    log.push("open");
  };
  return { gate, token, open, log };
}

describe("a pinned install's socket", () => {
  it("takes its edge token, opens the device, then asks its own proof, and is proven by that proof's word alone", async () => {
    for (const [proves, marked, proven] of [
      [true, false, true],
      [false, true, true],
      [true, true, true],
      [false, false, false],
    ] as const) {
      const { gate, token, open, log } = scripted([{ ok: true, server: SAMPLE_SERVER, proves, marked }]);
      expect(await provedSocket({ token, gate, open })(), `proves ${proves}, marked ${marked}`).toEqual({ token: "edge-token", proves: proven });
      expect(log).toEqual(["token", "open", "prove"]);
    }
  });

  it("opens no socket when its own proof didn't pass, whatever an earlier socket's proof said", async () => {
    const { gate, token, open } = scripted([
      { ok: true, server: SAMPLE_SERVER, proves: true, marked: true },
      { ok: false, code: "wrong_challenge" },
    ]);
    const socket = provedSocket({ token, gate, open });
    expect(await socket()).toEqual({ token: "edge-token", proves: true });
    await expect(socket()).rejects.toBeInstanceOf(ServerUnproven);
  });

  it("asks its proof even where the device didn't open: the proof is then checked on the gate's own instance", async () => {
    const { gate, token, log } = scripted([{ ok: true, server: SAMPLE_SERVER, proves: true, marked: false }]);
    const open = () => Promise.reject(new Error("the device didn't open"));
    expect(await provedSocket({ token, gate, open })()).toEqual({ token: "edge-token", proves: true });
    expect(log).toEqual(["token", "prove"]);
  });
});

describe("the core a pinned install's gate checks a proof on", () => {
  it("is the open device's own, and the gate's own only while none is open, opened once and again after it failed to open", async () => {
    const device: { core: ServerCore | undefined } = { core: undefined };
    const gates: ServerCore[] = [fakeCore(), fakeCore()];
    const opening: { fails: boolean } = { fails: true };
    const own = vi.fn(async () => {
      if (opening.fails) {
        throw new Error("no instance");
      }
      return gates.shift();
    });
    const core = gateCore(() => device.core, own);
    await expect(core()).rejects.toThrow("no instance");
    opening.fails = false;
    const first = await core();
    expect(await core()).toBe(first);
    expect(own).toHaveBeenCalledTimes(2);
    const held = fakeCore();
    device.core = held;
    expect(await core()).toBe(held);
    expect(own).toHaveBeenCalledTimes(2);
  });
});

/** A server a person runs, at `ORIGIN`: its key, held by an instance made for it, proving over HTTP as its edge does, and its object's activations. */
function aServer(proves: boolean) {
  const made = SyloCrypto.instantiate(phone.module ?? {}, { environment: "staging" }).createServerKey();
  const own = SyloCrypto.instantiate(phone.module ?? {}, { environment: "staging", server: made.server });
  const key = own.importServerKey(made.secret);
  const statement = {
    origin: ORIGIN,
    connect: "wss://sylo.example.com/connect",
    api: ORIGIN,
    release: "2026.12.1",
    apiVersion: "1.75",
    code: "printed",
  } as const;
  const fetch: FetchFn = async (_url, init) => {
    const { nonce } = JSON.parse(String(init.body)) as { nonce: string };
    const proved = key.prove({ use: "server", nonce: decodeBase64url(nonce) ?? new Uint8Array(), ...statement, proves });
    if (!proved.ok) {
      throw new Error(`no proof: ${proved.code}`);
    }
    return new Response(JSON.stringify({ proof: encodeBase64url(proved.proof) }), { status: 200 });
  };
  const pin: Pin = {
    env: "staging",
    identity: "server-identity-of-this-test",
    keyId: encodeBase64url(made.server),
    fingerprint: "AAAAA-BBBBB-CCCCC-DDDDD",
    ...statement,
  };
  return { pin, fetch, activation: () => own.createActivation() };
}

/** The device as the app opens it on an install pinned to `server`, a phone's with keys in hardware, and the gate the install makes for it. */
function install(server: ReturnType<typeof aServer>) {
  phone.keyId = server.pin.keyId;
  phone.keys = fakeKeys();
  const device = thisDevice(memoryStore(), "staging", undefined, { pin: server.pin });
  const gates = vi.fn(async (): Promise<ServerCore | undefined> => undefined);
  const gate = serverGate({ pin: server.pin, core: gateCore(() => device.serverCore(), gates), fetch: server.fetch });
  return { device, gate, gates };
}

describe("a socket's proof, on the device as the app opens it", () => {
  it("is checked on the device's own instance, opened for it, so a server that proves its connections marks the device before any hello", async () => {
    const server = aServer(true);
    const { device, gate, gates } = install(server);
    expect(device.serverCore()).toBeUndefined();
    expect(await provedSocket({ token: async () => "edge-token", gate, open: () => device.account() })()).toEqual({ token: "edge-token", proves: true });
    expect(gates).not.toHaveBeenCalled();
    // marked: with no proven connection open, the device signs nothing for an activation's bytes (crypto objects spec, rule 369)
    const signer = await device.signer(undefined);
    expect(signer).toBeDefined();
    expect(await signer?.session(encodeBase64url(server.activation().keyObject))).toBeUndefined();
  });

  it("marks nothing where the server proves no connection: the device signs for an activation as it did before", async () => {
    const server = aServer(false);
    const { device, gate } = install(server);
    expect(await provedSocket({ token: async () => "edge-token", gate, open: () => device.account() })()).toEqual({ token: "edge-token", proves: false });
    const signer = await device.signer(undefined);
    expect(await signer?.session(encodeBase64url(server.activation().keyObject))).toMatchObject({ type: "session" });
  });
});
