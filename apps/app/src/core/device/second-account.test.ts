// A second account on a phone that holds the first one's device, as the app holds it: this device built as on a phone (the crypto core's
// binding stood in for by the WebAssembly module, the key module by Node's keys), each session's tokens and standing as SessionBridge wires
// them, and a backend of several people applying the rules a phone meets (test-accounts.ts). A signs up, logs out, B signs up on the same
// phone and saves its recovery words, B logs out and A signs back in: each account keeps its own device here, and neither needs its words.
import { type InstanceOptions, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionTokenSource } from "../auth/session-tokens.ts";
import { enrollOrSignInAgain } from "../auth/sign-in-again.ts";
import { SignInClient } from "../auth/sign-in-client.ts";
import { type DeviceStore, memoryStore } from "../platform/device-store.ts";
import { asOnPhone, withWebCrypto } from "../platform/test-hermes.ts";
import { knownStanding } from "../recovery/standing.ts";
import type { KeyPurpose } from "./key-store.ts";
import { type AccountsBackend, accountsBackend } from "./test-accounts.ts";
import { fakeKeys } from "./test-keys.ts";
import { thisDevice } from "./this-device.ts";

const phone = vi.hoisted(() => ({
  module: undefined as object | undefined,
  native: undefined as object | undefined,
  reported: [] as { readonly site: string; readonly code: unknown }[],
}));

// biome-ignore lint/style/useNamingConvention: React Native's own names.
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("@sentry/react-native", () => ({ init: () => undefined, captureException: () => "a".repeat(32) }));
vi.mock("../errors/reporting.ts", () => ({
  reportError: (error: unknown, site: string) => {
    phone.reported.push({ site, code: error instanceof Error ? Reflect.get(error, "code") : undefined });
  },
}));
// As Metro builds the app for a phone: the native seams, not the web build's.
vi.mock("./crypto", () => import("./crypto.native.ts"));
vi.mock("./platform-keys", () => import("./platform-keys.native.ts"));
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
phone.module = await loadModule();

beforeEach(() => {
  phone.reported.length = 0;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The key module as an iPhone answers it; while `hiding` names an alias, the Keychain answers that it holds no key under it. */
function keyModule(hiding: (alias: string) => boolean = () => false) {
  const keys = fakeKeys();
  return {
    generate: (alias: string, purpose: KeyPurpose) => keys.generate(alias, purpose),
    publicKey: (alias: string) => (hiding(alias) ? null : (keys.publicKey(alias) ?? null)),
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

function backend(): AccountsBackend {
  return accountsBackend(withWebCrypto(() => SyloCrypto.instantiate(phone.module ?? {}, { environment: "staging" })));
}

/** A launch of the app on this phone, as SessionBridge wires it: this device, and sign-ins on it, each naming the identity it gives. */
function launch(store: DeviceStore, server: AccountsBackend) {
  asOnPhone();
  vi.stubGlobal("fetch", server.fetch);
  const device = thisDevice(store, "staging", ORIGIN);
  const client = new SignInClient(ORIGIN, server.fetch);
  const sentBack = vi.fn();
  const enroll = enrollOrSignInAgain(device.enroll, { store, identity: () => device.identity(), signInAgain: sentBack });
  const signIn = async (email: string) => {
    const { session, user } = server.signIn(email, await device.identity());
    const tokens = new SessionTokenSource(client, session, { enroll });
    const backendToken = () => tokens.backendToken();
    const sources = { account: () => device.account(), edgeToken: () => tokens.edgeToken(), useAccount: (account: string) => device.useAccount(account) };
    const recovery = () => device.recovery(backendToken, () => undefined);
    return {
      /** Whether this phone is on the person's account, as the app learns it before the chat connects: `off` asks for the words. */
      standing: () => knownStanding(store, user, sources),
      recovery,
      /** New recovery words shown, then saved. */
      saveWords: async () => (await recovery()?.show())?.save(),
      signer: () => device.signer(backendToken),
      /** The device the Unlock Log reads the person's log with. */
      logDevice: async () => device.unlockLog(backendToken, undefined)?.device(),
    };
  };
  return { device, signIn, sentBack };
}

describe("a second account on a phone that holds the first one's device", () => {
  it("starts with one sign-in on a device of its own and saves its words, and the first comes back after with its own device", async () => {
    const store = memoryStore();
    const server = backend();
    phone.native = keyModule();
    const app = launch(store, server);

    // A signs up on this phone: its account starts with this phone's device.
    const a = await app.signIn("a@example.com");
    expect(await a.standing()).toBe("on");
    const aAccount = server.person("a@example.com").account;
    expect(aAccount).toBeDefined();

    // A logs out, and B signs up on the same phone in the same launch.
    const b = await app.signIn("b@example.com");
    expect(await b.standing()).toBe("on");
    expect(server.answered).not.toContain("POST /v1/bundle 409 account_taken");
    const bPerson = server.person("b@example.com");
    expect(bPerson.account).toBeDefined();
    expect(bPerson.account).not.toBe(aAccount);
    // This phone is B's first device: B's chain is its genesis alone.
    expect(bPerson.heads).toHaveLength(1);
    expect(app.sentBack).not.toHaveBeenCalled();
    expect(await b.saveWords()).toEqual({ ok: true });
    expect(bPerson.wrap).toBeDefined();
    // A's session, still valid, gets nothing signed or opened by B's device: no sessions or approvals, no words, no Unlock Log.
    expect(await a.signer()).toBeUndefined();
    expect(await a.saveWords()).toBeUndefined();
    expect(await a.logDevice()).toBeUndefined();
    expect(await b.logDevice()).toBeDefined();

    // B logs out, and A signs back in after a relaunch: A's own device again, its account unchanged, and no words asked.
    const relaunched = launch(store, server);
    const aAgain = await relaunched.signIn("a@example.com");
    expect(await aAgain.standing()).toBe("on");
    expect(encodeBase64url((await relaunched.device.account()) ?? new Uint8Array())).toBe(aAccount);
    expect(server.person("a@example.com").heads).toHaveLength(1);
    expect(await aAgain.saveWords()).toEqual({ ok: true });

    // And B again, in the same launch: its own device back, its words still its own.
    const bAgain = await relaunched.signIn("b@example.com");
    expect(await bAgain.standing()).toBe("on");
    expect(encodeBase64url((await relaunched.device.account()) ?? new Uint8Array())).toBe(bPerson.account);
    expect(bPerson.heads).toHaveLength(1);
    expect(server.answered.filter((line) => line.startsWith("PUT /v1/ark-wrap"))).toEqual(["PUT /v1/ark-wrap 200", "PUT /v1/ark-wrap 200"]);
    expect(phone.reported).toEqual([]);
  });

  it("starts a fresh install's account on its first sign-in, and saves its words", async () => {
    const server = backend();
    phone.native = keyModule();
    const app = launch(memoryStore(), server);
    const b = await app.signIn("b@example.com");
    expect(await b.standing()).toBe("on");
    expect(server.person("b@example.com").heads).toHaveLength(1);
    expect(await b.saveWords()).toEqual({ ok: true });
    expect(server.person("b@example.com").wrap).toBeDefined();
  });

  it("joins with the words an account another phone started, keeping the account it was on, and each comes back without words", async () => {
    const server = backend();
    phone.native = keyModule();
    // C's account began on another phone, which made and saved its words.
    const other = launch(memoryStore(), server);
    const c = await other.signIn("c@example.com");
    expect(await c.standing()).toBe("on");
    const shown = await c.recovery()?.show();
    expect(await shown?.save()).toEqual({ ok: true });

    const app = launch(memoryStore(), server);
    const a = await app.signIn("a@example.com");
    expect(await a.standing()).toBe("on");
    const onC = await app.signIn("c@example.com");
    expect(await onC.standing()).toBe("off");
    expect(await onC.recovery()?.join(shown?.words.join(" ") ?? "")).toEqual({ ok: true });
    expect(await onC.standing()).toBe("on");
    expect(server.person("c@example.com").heads).toHaveLength(2);

    const aAgain = await app.signIn("a@example.com");
    expect(await aAgain.standing()).toBe("on");
    expect(await aAgain.saveWords()).toEqual({ ok: true });
    const cAgain = await app.signIn("c@example.com");
    expect(await cAgain.standing()).toBe("on");
    expect(server.person("c@example.com").heads).toHaveLength(2);
  });
});

describe("a phone whose kept device doesn't open at a launch", () => {
  it("sets it aside rather than writing over it, says why, and takes it up again when its account signs in and it opens", async () => {
    const store = memoryStore();
    const server = backend();
    let hidden: string | undefined;
    phone.native = keyModule((alias) => alias === hidden);
    const first = launch(store, server);
    const a = await first.signIn("a@example.com");
    expect(await a.standing()).toBe("on");
    const aAccount = server.person("a@example.com").account;
    const kept = await store.get("sylo.device");
    const tag = JSON.parse(kept ?? "{}").platform;

    // The Keychain answers that it holds no passcode key for A's device: the launch makes a new device, and A's is kept aside.
    hidden = `sylo.${tag}.passcode`;
    const missing = launch(store, server);
    const aMissing = await missing.signIn("a@example.com");
    expect(await aMissing.standing()).toBe("off");
    expect(phone.reported).toEqual([{ site: "device.aside", code: "gone:key:passcode" }]);
    expect(Object.values(await storeValues(store))).toContain(kept);

    // The key answers again: A's sign-in takes up A's own device.
    hidden = undefined;
    const back = launch(store, server);
    const aBack = await back.signIn("a@example.com");
    expect(await aBack.standing()).toBe("on");
    expect(encodeBase64url((await back.device.account()) ?? new Uint8Array())).toBe(aAccount);
    expect(await aBack.saveWords()).toEqual({ ok: true });
  });
});

/** What the store holds under the keys the device code uses. */
async function storeValues(store: DeviceStore): Promise<Record<string, string | undefined>> {
  const index = JSON.parse((await store.get("sylo.devices")) ?? "[]") as { readonly slot: string }[];
  const slots = ["sylo.device", "sylo.device.spare", ...index.map((entry) => entry.slot)];
  return Object.fromEntries(await Promise.all(slots.map(async (slot) => [slot, await store.get(slot)] as const)));
}
