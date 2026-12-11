// Log out, then sign in again on the same phone: the dialog says "your keys stay on this phone" (features/settings/logout-words.ts), so a phone that was on
// the account must come back on it with no recovery words, for every way it got on (it started the account, or joined it with the words), across logging
// out, a relaunch and another person's sign-in in between. Built as second-account.test.ts builds a phone: the real core, the key module's stand-in,
// SessionBridge's wiring of tokens and standing, and a backend of several people.
import { type InstanceOptions, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetCredential } from "../auth/credentials.ts";
import { forgetPendingSignIn } from "../auth/pending-sign-in.ts";
import { forgetPhoneChecked } from "../auth/phone-step.ts";
import { SessionTokenSource } from "../auth/session-tokens.ts";
import { enrollOrSignInAgain } from "../auth/sign-in-again.ts";
import { SignInClient } from "../auth/sign-in-client.ts";
import { forgetProfile } from "../onboarding/profile.ts";
import { type DeviceStore, memoryStore } from "../platform/device-store.ts";
import { asOnPhone, withWebCrypto } from "../platform/test-hermes.ts";
import { knownStanding } from "../recovery/standing.ts";
import type { KeyPurpose } from "./key-store.ts";
import { shelved, slotsOf } from "./shelf.ts";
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
  /** `loseToken`: the edge token is fetched (which enrols this device when the account has none) and then lost before the standing is read, once. */
  const signIn = async (email: string, faults: { readonly loseToken?: boolean; readonly naming?: string } = {}) => {
    let losing = faults.loseToken === true;
    const named = faults.naming ?? (await device.identity());
    const { session, user } = server.signIn(email, named);
    const tokens = new SessionTokenSource(client, session, { enroll });
    const backendToken = () => tokens.backendToken();
    const sources = {
      account: () => device.account(),
      edgeToken: async () => {
        const token = await tokens.edgeToken();
        if (losing) {
          losing = false;
          throw new Error("the renewed token was lost");
        }
        return token;
      },
      useAccount: (account: string) => device.useAccount(account),
    };
    const recovery = () => device.recovery(backendToken, () => undefined);
    return {
      /** The device identity this sign-in named. */
      named,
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

/**
 * Logging out as SessionBridge.signOut does to the store: the credential, profile, phone check and pending sign-in go, and nothing of the device,
 * its shelf or its standing is touched (the session's courtesy sign-out at the backend and the push token are not in the store).
 */
async function logOut(store: DeviceStore): Promise<void> {
  await Promise.all([forgetCredential(store), forgetProfile(store), forgetPhoneChecked(store), forgetPendingSignIn(store)]);
}

describe("logging out and signing in again on a phone that was on the account", () => {
  it("an account this phone started comes back on, however often, in the same launch and after relaunches", async () => {
    const store = memoryStore();
    const server = backend();
    phone.native = keyModule();
    let app = launch(store, server);
    const first = await app.signIn("r@example.com");
    expect(await first.standing()).toBe("on");
    const account = server.person("r@example.com").account;
    for (let round = 0; round < 3; round += 1) {
      await logOut(store);
      const again = await app.signIn("r@example.com");
      expect(await again.standing()).toBe("on");
      app = launch(store, server);
      const relaunched = await app.signIn("r@example.com");
      expect(await relaunched.standing()).toBe("on");
    }
    expect(server.person("r@example.com").account).toBe(account);
    expect(server.person("r@example.com").heads).toHaveLength(1);
    expect(app.sentBack).not.toHaveBeenCalled();
  });

  it("an account joined with the words comes back on after logging out, with a relaunch and with another account in between", async () => {
    const server = backend();
    phone.native = keyModule();
    // R began on another phone, which saved its words.
    const other = launch(memoryStore(), server);
    const rOther = await other.signIn("r@example.com");
    expect(await rOther.standing()).toBe("on");
    const shown = await rOther.recovery()?.show();
    expect(await shown?.save()).toEqual({ ok: true });
    const words = shown?.words.join(" ") ?? "";

    // This phone was on another account first (its device is in use), then signs in to R: new here, joins with the words.
    const store = memoryStore();
    let app = launch(store, server);
    const a = await app.signIn("a@example.com");
    expect(await a.standing()).toBe("on");
    const r = await app.signIn("r@example.com");
    expect(await r.standing()).toBe("off");
    expect(await r.recovery()?.join(words)).toEqual({ ok: true });
    expect(await r.standing()).toBe("on");
    const joined = encodeBase64url((await app.device.account()) ?? new Uint8Array());

    // Log out and in again: same launch, then a relaunch, then another person's sign-in in between, then a relaunch.
    await logOut(store);
    expect(await (await app.signIn("r@example.com")).standing()).toBe("on");
    app = launch(store, server);
    expect(await (await app.signIn("r@example.com")).standing()).toBe("on");
    expect(await (await app.signIn("a@example.com")).standing()).toBe("on");
    expect(await (await app.signIn("r@example.com")).standing()).toBe("on");
    app = launch(store, server);
    expect(await (await app.signIn("r@example.com")).standing()).toBe("on");
    expect(encodeBase64url((await app.device.account()) ?? new Uint8Array())).toBe(joined);
    expect(server.person("r@example.com").heads).toHaveLength(2);
    expect(app.sentBack).not.toHaveBeenCalled();
  });

  it("an account joined with the words on a fresh phone (no account of its own before) comes back on too", async () => {
    const server = backend();
    phone.native = keyModule();
    const other = launch(memoryStore(), server);
    const rOther = await other.signIn("r@example.com");
    expect(await rOther.standing()).toBe("on");
    const shown = await rOther.recovery()?.show();
    expect(await shown?.save()).toEqual({ ok: true });

    const store = memoryStore();
    let app = launch(store, server);
    const r = await app.signIn("r@example.com");
    // a fresh phone starts the account if it has none, and R has one: it is not on it
    expect(await r.standing()).toBe("off");
    expect(await r.recovery()?.join(shown?.words.join(" ") ?? "")).toEqual({ ok: true });
    for (let round = 0; round < 3; round += 1) {
      await logOut(store);
      expect(await (await app.signIn("r@example.com")).standing()).toBe("on");
      app = launch(store, server);
      expect(await (await app.signIn("r@example.com")).standing()).toBe("on");
    }
    expect(app.sentBack).not.toHaveBeenCalled();
  });
});

/** What the shelf must hold after any step: every entry names an account, and no account has two slots. */
async function expectShelfSound(store: DeviceStore): Promise<void> {
  const kept = await shelved(store);
  expect(kept.filter((entry) => entry.account === undefined)).toEqual([]);
  const accounts = kept.map((entry) => entry.account);
  expect(new Set(accounts).size).toBe(accounts.length);
}

describe("signing out and in across accounts, with a relaunch before every sign-in", () => {
  async function wordsOf(server: AccountsBackend, email: string): Promise<string> {
    const other = launch(memoryStore(), server);
    const first = await other.signIn(email);
    expect(await first.standing()).toBe("on");
    const shown = await first.recovery()?.show();
    expect(await shown?.save()).toEqual({ ok: true });
    return shown?.words.join(" ") ?? "";
  }

  it("Q starts, R joins with the words, then Q and R alternate: every return is on, with no words, and the shelf stays sound", async () => {
    const server = backend();
    phone.native = keyModule();
    const rWords = await wordsOf(server, "r@example.com");
    const store = memoryStore();
    let app = launch(store, server);
    expect(await (await app.signIn("q@example.com")).standing()).toBe("on");
    await logOut(store);
    app = launch(store, server);
    const r = await app.signIn("r@example.com");
    expect(await r.standing()).toBe("off");
    expect(await r.recovery()?.join(rWords)).toEqual({ ok: true });
    for (const email of ["r", "q", "r", "q", "r", "r"].map((who) => `${who}@example.com`)) {
      await logOut(store);
      app = launch(store, server);
      const back = await app.signIn(email);
      expect(await back.standing(), email).toBe("on");
      expect(await back.signer()).toBeDefined();
      await expectShelfSound(store);
    }
    expect(server.person("q@example.com").heads).toHaveLength(1);
    expect(server.person("r@example.com").heads).toHaveLength(2);
    expect(server.answered.filter((line) => /account_taken|identity_mismatch/.test(line))).toEqual([]);
    expect(phone.reported).toEqual([]);
    expect(app.sentBack).not.toHaveBeenCalled();
  });

  it("a sign-out between two sign-ins of one account never asks for the words, whoever the phone was on before", async () => {
    const server = backend();
    phone.native = keyModule();
    const rWords = await wordsOf(server, "r@example.com");
    const store = memoryStore();
    let app = launch(store, server);
    expect(await (await app.signIn("q@example.com")).standing()).toBe("on");
    await logOut(store);
    const r = await app.signIn("r@example.com");
    expect(await r.standing()).toBe("off");
    expect(await r.recovery()?.join(rWords)).toEqual({ ok: true });
    for (let round = 0; round < 3; round += 1) {
      await logOut(store);
      expect(await (await app.signIn("r@example.com")).standing()).toBe("on");
      app = launch(store, server);
      await logOut(store);
      expect(await (await app.signIn("r@example.com")).standing()).toBe("on");
    }
    expect(server.person("r@example.com").heads).toHaveLength(2);
  });
});

describe("an account whose standing was never kept", () => {
  it("B starts on this phone but its first standing read is lost: B's device stays B's, and a later new person is not given it", async () => {
    const store = memoryStore();
    const server = backend();
    phone.native = keyModule();
    let app = launch(store, server);
    expect(await (await app.signIn("a@example.com")).standing()).toBe("on");
    await logOut(store);
    // B signs up: this phone enrols B's device, then the answer is lost, so B's standing is unknown and never kept.
    expect(await (await app.signIn("b@example.com", { loseToken: true })).standing()).toBe("unknown");
    await logOut(store);
    app = launch(store, server);
    expect(await (await app.signIn("a@example.com")).standing()).toBe("on");
    await logOut(store);
    app = launch(store, server);
    const b = await app.signIn("b@example.com");
    expect(await b.standing()).toBe("on");
    expect(await b.recovery()?.show()).toBeDefined();
    await logOut(store);
    app = launch(store, server);
    const c = await app.signIn("c@example.com");
    expect(await c.standing()).toBe("on");
    expect(server.answered.filter((line) => /account_taken|identity_mismatch/.test(line))).toEqual([]);
    expect(server.person("b@example.com").heads).toHaveLength(1);
    expect(server.person("c@example.com").account).not.toBe(server.person("b@example.com").account);
    expect(await slotsOf(store, server.person("b@example.com").account ?? "")).toHaveLength(1);
    await expectShelfSound(store);
  });

  it("a session whose token was lost defers the join and gives this phone's device none of the account's keys (documented, unchanged)", async () => {
    const server = backend();
    phone.native = keyModule();
    const other = launch(memoryStore(), server);
    const rOther = await other.signIn("r@example.com");
    expect(await rOther.standing()).toBe("on");
    const store = memoryStore();
    const app = launch(store, server);
    expect(await (await app.signIn("a@example.com")).standing()).toBe("on");
    await logOut(store);
    const r = await app.signIn("r@example.com", { loseToken: true });
    expect(await r.standing()).toBe("unknown");
    expect(await r.signer()).toBeUndefined();
    await logOut(store);
    expect(await (await app.signIn("r@example.com")).standing()).toBe("off");
  });
});

describe("a device the index files under an account it does not hold", () => {
  it("is not taken up for that account: the index's word is checked against the device's own chain, and the slot stays", async () => {
    const server = backend();
    phone.native = keyModule();
    // C's account began on another phone.
    const other = launch(memoryStore(), server);
    expect(await (await other.signIn("c@example.com")).standing()).toBe("on");
    const cAccount = server.person("c@example.com").account ?? "";

    const store = memoryStore();
    const app = launch(store, server);
    expect(await (await app.signIn("a@example.com")).standing()).toBe("on");
    await logOut(store);
    expect(await (await app.signIn("b@example.com")).standing()).toBe("on");
    const bAccount = encodeBase64url((await app.device.account()) ?? new Uint8Array());
    // A's device is on the shelf; the index is made to say it is C's.
    const index = JSON.parse((await store.get("sylo.devices")) ?? "[]") as { slot: string; account: string }[];
    expect(index).toHaveLength(1);
    const slot = index[0]?.slot ?? "";
    await store.set("sylo.devices", JSON.stringify(index.map((entry) => ({ ...entry, account: cAccount }))));

    await logOut(store);
    expect(await (await app.signIn("c@example.com")).standing()).toBe("off");
    expect(encodeBase64url((await app.device.account()) ?? new Uint8Array())).toBe(bAccount);
    expect((await shelved(store)).map((entry) => entry.slot)).toEqual([slot]);
  });
});

describe("a device's genesis is marked sent before it is sent", () => {
  /** The backend, with a look at the device's record each time a genesis arrives. */
  function watched(store: DeviceStore, server: AccountsBackend, seen: boolean[]): AccountsBackend {
    return {
      ...server,
      fetch: async (input, init) => {
        if (String(input).includes("/v1/bundle") && init?.method === "POST") {
          seen.push((JSON.parse((await store.get("sylo.device")) ?? "{}") as { sentUnder?: string }).sentUnder !== undefined);
        }
        return server.fetch(input, init);
      },
    };
  }

  it("holds in the record already when the genesis reaches the backend", async () => {
    const store = memoryStore();
    const server = backend();
    phone.native = keyModule();
    const seen: boolean[] = [];
    const app = launch(store, watched(store, server, seen));
    expect(await (await app.signIn("a@example.com")).standing()).toBe("on");
    expect(seen).toEqual([true]);
  });

  it("sends nothing when the record cannot say so", async () => {
    const inner = memoryStore();
    const failing: DeviceStore = {
      ...inner,
      set: (key, value) => (key === "sylo.device" && value.includes("sentUnder") ? Promise.reject(new Error("the store refused")) : inner.set(key, value)),
    };
    const server = backend();
    phone.native = keyModule();
    const app = launch(failing, server);
    expect(await (await app.signIn("a@example.com")).standing()).not.toBe("on");
    expect(server.answered.filter((line) => line.startsWith("POST /v1/bundle"))).toEqual([]);
    expect(server.person("a@example.com").heads).toHaveLength(0);
  });
});

describe("a device whose genesis was sent is never named or sent for another sign-in", () => {
  const refusals = (server: AccountsBackend) => server.answered.filter((line) => /account_taken|identity_mismatch|key_mismatch/.test(line));

  async function sequence(net?: (inner: AccountsBackend["fetch"]) => AccountsBackend["fetch"], first: { readonly loseToken?: boolean } = {}) {
    const store = memoryStore();
    const server = backend();
    phone.native = keyModule();
    const wrapped: AccountsBackend = net === undefined ? server : { ...server, fetch: net(server.fetch) };
    let app = launch(store, wrapped);
    const a = await app.signIn("a@example.com");
    expect(await a.standing()).toBe("on");
    await logOut(store);
    app = launch(store, wrapped);
    const b = await app.signIn("b@example.com", first);
    expect(await b.standing()).toBe("unknown");
    await logOut(store);
    app = launch(store, wrapped);
    const c = await app.signIn("c@example.com");
    return { store, server, app, a, b, c };
  }

  it("R1: B starts with its token lost, then a new person C signs up: C names neither A's nor B's device, and is on with no refusal", async () => {
    const { store, server, c, a, b } = await sequence(undefined, { loseToken: true });
    expect([a.named, b.named]).not.toContain(c.named);
    expect(await c.standing()).toBe("on");
    expect(refusals(server)).toEqual([]);
    expect(await slotsOf(store, server.person("b@example.com").account ?? "")).toHaveLength(1);
  });

  it("R2: B's genesis lands but the answer is lost, then C signs up: the same, because the session is marked before the send", async () => {
    let landed = false;
    let geneses = 0;
    const { store, server, c, a, b } = await sequence((inner) => async (input, init) => {
      const answer = await inner(input, init);
      // A's genesis is the first, B's the second
      if (String(input).includes("/v1/bundle") && init?.method === "POST" && answer.ok) {
        geneses += 1;
        if (geneses === 2) {
          landed = true;
          throw new TypeError("the answer was lost");
        }
      }
      return answer;
    });
    expect(landed).toBe(true);
    expect(server.person("b@example.com").heads).toHaveLength(1);
    expect([a.named, b.named]).not.toContain(c.named);
    expect(await c.standing()).toBe("on");
    expect(refusals(server)).toEqual([]);
    expect(await slotsOf(store, server.person("b@example.com").account ?? "")).toHaveLength(1);
  });

  it("the same session's next try sends the same device again, with no keys made", async () => {
    const server = backend();
    const native = keyModule();
    phone.native = native;
    const generate = vi.spyOn(native, "generate");
    const net: { offline: boolean } = { offline: true };
    const wrapped: AccountsBackend = {
      ...server,
      fetch: async (input, init) => {
        if (net.offline && String(input).includes("/v1/bundle")) {
          throw new TypeError("network down");
        }
        return server.fetch(input, init);
      },
    };
    const app = launch(memoryStore(), wrapped);
    const a = await app.signIn("a@example.com");
    expect(await a.standing()).toBe("unknown");
    const made = generate.mock.calls.length;
    net.offline = false;
    expect(await a.standing()).toBe("on");
    expect(generate.mock.calls.length).toBe(made);
    expect(server.person("a@example.com").heads).toHaveLength(1);
  });

  it("R5: a stamp that was there before the refusal stays: a device whose first try was stopped by the network is not named again", async () => {
    const server = backend();
    const native = keyModule();
    phone.native = native;
    const net: { offline: boolean } = { offline: true };
    const wrapped: AccountsBackend = {
      ...server,
      fetch: async (input, init) => {
        if (net.offline && String(input).includes("/v1/bundle")) {
          throw new TypeError("network down");
        }
        return server.fetch(input, init);
      },
    };
    const app = launch(memoryStore(), wrapped);
    const device = await app.device.identity();
    const wrong = await app.signIn("a@example.com", { naming: "not-this-device" });
    // the network stops the first try (sent under this session, so marked), and the second is refused for the identity: the mark was not this send's to take back
    expect(await wrong.standing()).toBe("unknown");
    net.offline = false;
    expect(await wrong.standing()).toBe("unknown");
    expect(server.answered).toContain("POST /v1/bundle 400 bundle_refused");
    expect(await app.device.identity()).not.toBe(device);
  });

  it("R4: refused for the identity it named, a device is free again: the next sign-in names it, and no keys are made", async () => {
    const server = backend();
    const native = keyModule();
    phone.native = native;
    const generate = vi.spyOn(native, "generate");
    const app = launch(memoryStore(), server);
    const device = await app.device.identity();
    const made = generate.mock.calls.length;
    const wrong = await app.signIn("a@example.com", { naming: "not-this-device" });
    expect(await wrong.standing()).toBe("unknown");
    expect(server.answered).toContain("POST /v1/bundle 400 bundle_refused");
    expect(await app.device.identity()).toBe(device);
    const again = await app.signIn("a@example.com");
    expect(again.named).toBe(device);
    expect(await again.standing()).toBe("on");
    expect(generate.mock.calls.length).toBe(made);
  });
});
