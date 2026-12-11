// A phone another device removed, as the app holds it (client protocol, rule 258): this device built as on a phone (the crypto core's binding
// stood in for by the WebAssembly module, the key module by Node's keys), signed in to its account against a backend of several people
// (core/device/test-accounts.ts). Once it keeps that it was removed it gives itself to nothing that signs or proves for the account, and the
// device list still finds it, to tell the person and erase its keys when they say so.
import { type InstanceOptions, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionTokenSource } from "../auth/session-tokens.ts";
import { enrollOrSignInAgain } from "../auth/sign-in-again.ts";
import { SignInClient } from "../auth/sign-in-client.ts";
import type { KeyPurpose } from "../device/key-store.ts";
import { accountsBackend } from "../device/test-accounts.ts";
import { fakeKeys } from "../device/test-keys.ts";
import { thisDevice } from "../device/this-device.ts";
import { memoryStore } from "../platform/device-store.ts";
import { asOnPhone, withWebCrypto } from "../platform/test-hermes.ts";
import { knownStanding } from "../recovery/standing.ts";
import { markRemoved } from "./removed.ts";

const phone = vi.hoisted(() => ({ module: undefined as object | undefined, native: undefined as object | undefined }));

// biome-ignore lint/style/useNamingConvention: React Native's own names.
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("@sentry/react-native", () => ({ init: () => undefined, captureException: () => "a".repeat(32) }));
vi.mock("../errors/reporting.ts", () => ({ reportError: () => undefined }));
// As Metro builds the app for a phone: the native seams, not the web build's.
vi.mock("../device/crypto", () => import("../device/crypto.native.ts"));
vi.mock("../device/platform-keys", () => import("../device/platform-keys.native.ts"));
vi.mock("@sylo/crypto-mobile", () => ({
  createSyloCrypto: (options: InstanceOptions): SyloCrypto => withWebCrypto(() => SyloCrypto.instantiate(phone.module ?? {}, options)),
}));
vi.mock("../../../modules/sylo-keys/index.ts", () => ({
  // biome-ignore lint/style/useNamingConvention: the key module's own export.
  get SyloKeys() {
    return phone.native;
  },
}));

const ORIGIN = "https://api.example.com";
const EDGE = "https://edge.example.com";
const NOW = Date.UTC(2026, 9, 15, 9, 0, 0);
phone.module = await loadModule();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** The key module as an iPhone answers it. */
function keyModule() {
  const keys = fakeKeys();
  return {
    generate: (alias: string, purpose: KeyPurpose) => keys.generate(alias, purpose),
    publicKey: (alias: string) => keys.publicKey(alias) ?? null,
    signNow: (alias: string, message: Uint8Array) => keys.signNow(alias, message),
    sign: async (alias: string, message: Uint8Array) => keys.signNow(alias, message),
    agree: (alias: string, point: Uint8Array) => keys.agree(alias, point),
    remove: (alias: string) => keys.remove(alias),
    store: (name: string, bytes: Uint8Array) => keys.store(name, bytes),
    load: (name: string) => keys.load(name) ?? null,
    erase: (name: string) => keys.erase(name),
    biometrics: () => "available",
    softwareFallback: () => false,
  };
}

describe("a phone another device removed", () => {
  it("gives itself to nothing that signs or proves for the account, and the device list still finds it", async () => {
    const server = accountsBackend(withWebCrypto(() => SyloCrypto.instantiate(phone.module ?? {}, { environment: "staging" })));
    phone.native = keyModule();
    asOnPhone();
    vi.stubGlobal("fetch", server.fetch);
    const store = memoryStore();
    const device = thisDevice(store, "staging", ORIGIN, { fetch: server.fetch });
    const client = new SignInClient(ORIGIN, server.fetch);
    const enroll = enrollOrSignInAgain(device.enroll, { store, identity: () => device.identity(), signInAgain: () => undefined });
    const { session, user } = server.signIn("a@example.com", await device.identity());
    const tokens = new SessionTokenSource(client, session, { enroll });
    const backendToken = () => tokens.backendToken();
    const sources = { account: () => device.account(), edgeToken: () => tokens.edgeToken(), useAccount: (account: string) => device.useAccount(account) };
    expect(await knownStanding(store, user, sources)).toBe("on");

    const devices = device.devices(backendToken, EDGE);
    expect(await devices?.device()).toBeDefined();
    expect(await device.signer(backendToken)).toBeDefined();
    const current = await devices?.current();
    if (current === undefined) {
      throw new Error("no current device");
    }
    await markRemoved(store, current.id, NOW);

    expect(await device.signer(backendToken)).toBeUndefined();
    expect(await devices?.device()).toBeUndefined();
    expect(await device.exports(backendToken)?.device()).toBeUndefined();
    expect(await device.deletion(backendToken, () => undefined)?.device()).toBeUndefined();
    // What it holds stays, to say what happened and to erase when the person says so.
    expect((await devices?.current())?.id).toEqual(current.id);
  });
});
