// The report of the device being made for the account (making.ts), as this device tells it on a phone: the crypto core's binding stood in
// for by the WebAssembly module, the key module by Node's keys, each session's tokens and standing as SessionBridge wires them, and a backend
// of several people (test-accounts.ts). The report hears a first device start the account, a second one join it, and an enrolment fail, and
// hearing it never makes a device, posts a genesis or changes what the device code does: the same walk makes the same calls with a watcher
// on it as without, and with one that throws.
import { type InstanceOptions, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionTokenSource } from "../auth/session-tokens.ts";
import { enrollOrSignInAgain } from "../auth/sign-in-again.ts";
import { SignInClient } from "../auth/sign-in-client.ts";
import { type DeviceStore, memoryStore } from "../platform/device-store.ts";
import { asOnPhone, withWebCrypto } from "../platform/test-hermes.ts";
import { knownStanding } from "../recovery/standing.ts";
import type { KeyPurpose } from "./key-store.ts";
import { type DeviceMaking, MakingReport } from "./making.ts";
import { type AccountsBackend, accountsBackend } from "./test-accounts.ts";
import { fakeKeys } from "./test-keys.ts";
import { thisDevice } from "./this-device.ts";

const phone = vi.hoisted(() => ({
  module: undefined as object | undefined,
  native: undefined as object | undefined,
}));

// biome-ignore lint/style/useNamingConvention: React Native's own names.
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("@sentry/react-native", () => ({ init: () => undefined, captureException: () => "a".repeat(32) }));
vi.mock("../errors/reporting.ts", () => ({ reportError: () => undefined }));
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

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Every call the device code makes of the key module and the backend, in order: what the report must never add to or change. */
type Calls = string[];

/** The key module as an iPhone answers it, each call counted; `presence: false` is a phone with no Face ID and no passcode set up. */
function keyModule(calls: Calls, { presence = true }: { readonly presence?: boolean } = {}) {
  const keys = fakeKeys();
  return {
    generate: (alias: string, purpose: KeyPurpose) => {
      calls.push(`generate:${purpose}`);
      if (!presence && purpose !== "background" && purpose !== "vault") {
        return Promise.reject(Object.assign(new Error("no check set up"), { code: "ERR_UNAVAILABLE" }));
      }
      return keys.generate(alias, purpose);
    },
    publicKey: (alias: string) => keys.publicKey(alias) ?? null,
    signNow: (alias: string, message: Uint8Array) => keys.signNow(alias, message),
    sign: async (alias: string, message: Uint8Array) => keys.signNow(alias, message),
    agree: (alias: string, point: Uint8Array) => keys.agree(alias, point),
    remove: (alias: string) => keys.remove(alias),
    store: (name: string, bytes: Uint8Array) => keys.store(name, bytes),
    load: (name: string) => keys.load(name) ?? null,
    erase: (name: string) => keys.erase(name),
    biometrics: () => (presence ? "available" : "unavailable"),
    softwareFallback: () => false,
  };
}

function backend(): AccountsBackend {
  return accountsBackend(withWebCrypto(() => SyloCrypto.instantiate(phone.module ?? {}, { environment: "staging" })));
}

/** A launch of the app on this phone, as SessionBridge wires it, with its own report and every backend call counted. */
function launch(store: DeviceStore, server: AccountsBackend, calls: Calls, options: { readonly offline?: boolean } = {}) {
  asOnPhone();
  const fetch = async (url: string, init: RequestInit) => {
    // a device's id is new on each run: the call is the same whichever id it names
    calls.push(`${init.method ?? "GET"} ${new URL(url).pathname.replace(/^\/v1\/devices\/.+$/, "/v1/devices/:id")}`);
    if (options.offline === true && new URL(url).pathname.startsWith("/v1/bundle")) {
      throw new TypeError("network down");
    }
    return server.fetch(url, init);
  };
  vi.stubGlobal("fetch", fetch);
  const report = new MakingReport();
  const heard: DeviceMaking[] = [];
  report.watch((making) => heard.push(making));
  const device = thisDevice(store, "staging", ORIGIN, { making: report });
  const client = new SignInClient(ORIGIN, fetch);
  const enroll = enrollOrSignInAgain(device.enroll, { store, identity: () => device.identity(), signInAgain: () => undefined });
  const signIn = async (email: string) => {
    const { session, user } = server.signIn(email, await device.identity());
    const tokens = new SessionTokenSource(client, session, { enroll });
    const backendToken = () => tokens.backendToken();
    const sources = { account: () => device.account(), edgeToken: () => tokens.edgeToken(), useAccount: (account: string) => device.useAccount(account) };
    return {
      standing: () => knownStanding(store, user, sources),
      recovery: () => device.recovery(backendToken, () => undefined),
    };
  };
  return { device, report, heard, signIn };
}

/** A first device's whole sign-in on a fresh phone, its standing known: what the device code did, and what the report heard. */
async function firstDevice(watcher?: (making: DeviceMaking) => void) {
  const calls: Calls = [];
  phone.native = keyModule(calls);
  const server = backend();
  const app = launch(memoryStore(), server, calls);
  if (watcher !== undefined) {
    app.report.watch(watcher);
  }
  const a = await app.signIn("a@example.com");
  expect(await a.standing()).toBe("on");
  return { calls, server, app };
}

describe("the report of the device being made", () => {
  it("hears a first device start the account: under way, then made in the Secure Enclave with Face ID first, with how long it took", async () => {
    const { app, server } = await firstDevice();
    expect(server.person("a@example.com").heads).toHaveLength(1);
    expect(app.heard.map((m) => m.kind)).toEqual(["making", "made"]);
    const [making, made] = app.heard;
    expect(making).toMatchObject({ kind: "making", how: "start" });
    expect(made).toMatchObject({
      kind: "made",
      how: "start",
      custody: { keys: { kind: "platform", level: "secure-enclave" }, approvals: "biometric", movable: false },
    });
    if (made?.kind !== "made" || making?.kind !== "making") {
      throw new Error("no device made");
    }
    expect(made.tookMs).toBe(made.at - making.since);
    // its keys were made as the sign-in named it, in this run, and the time they took is the device's that enrolled
    expect(made.keysMs).toBeGreaterThanOrEqual(0);
    expect(app.report.get()).toBe(made);
  });

  it("says what an approval asks for truly: the passcode on a phone with no biometrics set up", async () => {
    const calls: Calls = [];
    const module = keyModule(calls);
    phone.native = { ...module, biometrics: () => "not-enrolled" };
    const app = launch(memoryStore(), backend(), calls);
    expect(await (await app.signIn("p@example.com")).standing()).toBe("on");
    expect(app.report.get()).toMatchObject({ kind: "made", custody: { approvals: "passcode" } });
  });

  it("hears a second phone join with the words: made, as joined, and never a start", async () => {
    const server = backend();
    const otherCalls: Calls = [];
    phone.native = keyModule(otherCalls);
    const other = launch(memoryStore(), server, otherCalls);
    const c = await other.signIn("c@example.com");
    expect(await c.standing()).toBe("on");
    const shown = await c.recovery()?.show();
    expect(await shown?.save()).toEqual({ ok: true });

    const calls: Calls = [];
    phone.native = keyModule(calls);
    const app = launch(memoryStore(), server, calls);
    const onC = await app.signIn("c@example.com");
    expect(await onC.standing()).toBe("off");
    // an account another device started: no enrolment is tried here, so nothing is under way
    expect(app.heard).toEqual([]);
    expect(await onC.recovery()?.join(shown?.words.join(" ") ?? "")).toEqual({ ok: true });
    expect(app.heard.map((m) => m.kind)).toEqual(["made"]);
    expect(app.report.get()).toMatchObject({
      kind: "made",
      how: "join",
      custody: { keys: { kind: "platform", level: "secure-enclave" }, approvals: "biometric" },
    });
    expect(server.person("c@example.com").heads).toHaveLength(2);
  });

  it("hears a phone with no screen lock fail as enroll.ts says it, with its code, and nothing made", async () => {
    const calls: Calls = [];
    phone.native = keyModule(calls, { presence: false });
    const server = backend();
    const app = launch(memoryStore(), server, calls);
    const a = await app.signIn("a@example.com");
    expect(await a.standing()).toBe("unknown");
    expect(app.report.get()).toMatchObject({ kind: "failed", how: "start", failure: { ok: false, problem: "no_device", code: "no_check" } });
    expect(server.person("a@example.com").account).toBeUndefined();
  });

  it("hears an enrolment the network stopped fail as `network`, then made when it's tried again", async () => {
    const store = memoryStore();
    const server = backend();
    const calls: Calls = [];
    phone.native = keyModule(calls);
    const offline = launch(store, server, calls, { offline: true });
    expect(await (await offline.signIn("a@example.com")).standing()).toBe("unknown");
    expect(offline.report.get()).toMatchObject({ kind: "failed", failure: { problem: "network" } });

    // the next launch signs in again, a session of its own: the device the network stopped may have landed, so that sign-in names the spare and the
    // account is started with it (the same session's next try sends the same device again: signout-return.test.ts)
    const online = launch(store, server, calls);
    expect(await (await online.signIn("a@example.com")).standing()).toBe("on");
    expect(online.heard.map((m) => m.kind)).toEqual(["making", "made"]);
    expect(online.report.get()).toMatchObject({ kind: "made", how: "start" });
  });

  it("hears nothing on a sign-in again with a device kept from before: no genesis posted again, and the spare never told as made", async () => {
    const store = memoryStore();
    const server = backend();
    const calls: Calls = [];
    phone.native = keyModule(calls);
    const first = launch(store, server, calls);
    expect(await (await first.signIn("a@example.com")).standing()).toBe("on");
    calls.length = 0;
    const again = launch(store, server, calls);
    expect(await (await again.signIn("a@example.com")).standing()).toBe("on");
    expect(again.heard).toEqual([]);
    expect(again.report.get()).toEqual({ kind: "none" });
    expect(calls).not.toContain("POST /v1/bundle");
    // the sign-in names the spare a new person would start an account with (this-device.ts `identity`), made now and kept apart: it isn't
    // the account's device, and the report never says it was made for the account
    expect(calls.filter((call) => call.startsWith("generate"))).toHaveLength(4);
  });
});

describe("watching the report", () => {
  it("makes no call of its own: reading and watching a fresh device's report generates no key and reaches no backend", async () => {
    const calls: Calls = [];
    phone.native = keyModule(calls);
    const app = launch(memoryStore(), backend(), calls);
    for (let i = 0; i < 5; i += 1) {
      app.report.get();
    }
    const stop = app.report.watch(() => app.report.get());
    stop();
    await Promise.resolve();
    expect(calls).toEqual([]);
    expect(app.report.get()).toEqual({ kind: "none" });
  });

  it("leaves the device code's calls exactly as they are: the same keys made and the same requests, once each, with or without a watcher", async () => {
    const without = await firstDevice();
    const watched = await firstDevice((making) => {
      // a watcher that reads everything it can at each change
      JSON.stringify(making);
    });
    expect(watched.calls).toEqual(without.calls);
    expect(without.calls.filter((call) => call === "POST /v1/bundle")).toHaveLength(1);
    expect(without.calls.filter((call) => call.startsWith("generate"))).toEqual([
      "generate:background",
      "generate:biometric",
      "generate:passcode",
      "generate:vault",
    ]);
  });

  it("never reaches the device code when a watcher throws: the account starts as it would, and the report still hears it", async () => {
    const without = await firstDevice();
    const thrown = await firstDevice(() => {
      throw new Error("a watcher's own failure");
    });
    expect(thrown.calls).toEqual(without.calls);
    expect(thrown.server.person("a@example.com").heads).toHaveLength(1);
    expect(thrown.app.report.get()).toMatchObject({ kind: "made", how: "start" });
  });
});

describe("the report's own guarantees", () => {
  /** A second phone joining c@'s account with its words, with a watcher on its report: every call it made, and what the report says. */
  async function secondDevice(watcher?: (making: DeviceMaking) => unknown) {
    const server = backend();
    const otherCalls: Calls = [];
    phone.native = keyModule(otherCalls);
    const other = launch(memoryStore(), server, otherCalls);
    const c = await other.signIn("c@example.com");
    await c.standing();
    const shown = await c.recovery()?.show();
    await shown?.save();
    const calls: Calls = [];
    phone.native = keyModule(calls);
    const app = launch(memoryStore(), server, calls);
    if (watcher !== undefined) {
      app.report.watch(watcher as (making: DeviceMaking) => void);
    }
    const onC = await app.signIn("c@example.com");
    await onC.standing();
    expect(await onC.recovery()?.join(shown?.words.join(" ") ?? "")).toEqual({ ok: true });
    return { calls, app, server };
  }

  it("leaves a join's calls exactly as they are with a watcher that throws: the same keys, the same requests, and the same heads", async () => {
    const without = await secondDevice();
    const thrown = await secondDevice(() => {
      throw new Error("a watcher's own failure");
    });
    expect(thrown.calls).toEqual(without.calls);
    expect(thrown.server.person("c@example.com").heads).toHaveLength(2);
    expect(thrown.app.report.get()).toMatchObject({ kind: "made", how: "join" });
  });

  it("never waits on a watcher: one that never settles changes nothing, and one that rejects is dropped, unhandled nowhere", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      const without = await firstDevice();
      const pending = await firstDevice((() => new Promise<void>(() => undefined)) as unknown as (making: DeviceMaking) => void);
      const rejecting = await firstDevice((async () => {
        throw new Error("an async watcher's own failure");
      }) as unknown as (making: DeviceMaking) => void);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(pending.calls).toEqual(without.calls);
      expect(rejecting.calls).toEqual(without.calls);
      expect(rejecting.app.report.get()).toMatchObject({ kind: "made", how: "start" });
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("times a join from when it began making its device to when it was kept", () => {
    let now = 100;
    const report = new MakingReport(() => now);
    report.joining();
    now = 1340;
    report.joined({ id: new Uint8Array(16), custody: () => ({ keys: { kind: "dev" }, approvals: "none", movable: false }) });
    expect(report.get()).toMatchObject({ kind: "made", how: "join", at: 1340, tookMs: 1240 });
  });

  it("tells a device another device added apart from one the words added", () => {
    let now = 100;
    const report = new MakingReport(() => now);
    now = 1340;
    report.joined({ id: new Uint8Array(16), custody: () => ({ keys: { kind: "dev" }, approvals: "none", movable: false }) }, "pair");
    expect(report.get()).toMatchObject({ kind: "made", how: "pair", at: 1340 });
  });

  it("reads custody only from the device that enrolled, once, and only once it enrolled", () => {
    const report = new MakingReport(() => 10);
    const read: string[] = [];
    const device = (name: string) => ({
      id: new Uint8Array(16).fill(name.charCodeAt(0)),
      custody: () => {
        read.push(name);
        return { keys: { kind: "dev" }, approvals: "none", movable: false } as const;
      },
    });
    report.enrolled({ ok: false, problem: "network" }, report.enrolling(), device("a"));
    report.enrolled({ ok: false, problem: "no_device", code: "no_check" }, report.enrolling(), undefined);
    report.enrolled(undefined, report.enrolling(), device("b"));
    expect(read).toEqual([]);
    report.enrolled({ ok: true }, report.enrolling(), device("c"));
    expect(read).toEqual(["c"]);
    report.joining();
    report.joined(device("d"));
    expect(read).toEqual(["c", "d"]);
  });

  it("gives watchers no bytes, no function and no account: plain, content-free facts", async () => {
    const { app, server } = await firstDevice();
    const account = server.person("a@example.com").account;
    const seen: unknown[] = [];
    const walk = (value: unknown) => {
      seen.push(value);
      if (typeof value === "object" && value !== null) {
        for (const each of Object.values(value)) {
          walk(each);
        }
      }
    };
    for (const making of app.heard) {
      walk(making);
    }
    expect(seen.some((value) => value instanceof Uint8Array || ArrayBuffer.isView(value))).toBe(false);
    expect(seen.some((value) => typeof value === "function")).toBe(false);
    expect(account).toBeDefined();
    expect(JSON.stringify(app.heard)).not.toContain(String(account));
  });
});
