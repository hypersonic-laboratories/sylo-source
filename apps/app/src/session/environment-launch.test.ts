// A build of one environment started on a phone that holds another's state, as the app starts: the kept device's early open, the kept sign-in's
// read, this device and the session's tokens as SessionBridge wires them, over the phone's store as its build sees it
// (core/platform/environment-store.ts), against each environment's own backend (core/device/test-accounts.ts). The store is seeded by a real sign-up through a
// store with no marker, which is how every build before the marker left a phone.
import { type InstanceOptions, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { edgeTokens, saveCredential, sessionTokens } from "../core/auth/credentials.ts";
import { savePhoneChecked } from "../core/auth/phone-step.ts";
import { enrollOrSignInAgain } from "../core/auth/sign-in-again.ts";
import { SignInClient } from "../core/auth/sign-in-client.ts";
import { type CacheShelf, SealedCache } from "../core/cache/sealed-cache.ts";
import type { Environment } from "../core/config/endpoints.ts";
import { DeletionCore } from "../core/deletion/deletion-core.ts";
import { dropEarlyOpen, earlyDeps, startEarlyOpen } from "../core/device/early-open.ts";
import type { FetchFn } from "../core/device/enroll.ts";
import type { KeyPurpose } from "../core/device/key-store.ts";
import { DEVICE_KEY } from "../core/device/shelf.ts";
import { accountsBackend } from "../core/device/test-accounts.ts";
import { fakeKeys } from "../core/device/test-keys.ts";
import { thisDevice } from "../core/device/this-device.ts";
import { saveProfile } from "../core/onboarding/profile.ts";
import type { DeviceStore } from "../core/platform/device-store.ts";
import { environmentStore, MARKER_KEY } from "../core/platform/environment-store.ts";
import { asOnPhone, withWebCrypto } from "../core/platform/test-hermes.ts";
import { knownStanding } from "../core/recovery/standing.ts";
import { readKept, settleKept } from "./kept.ts";
import { sessionPhase, useSession } from "./session.ts";

const phone = vi.hoisted(() => ({
  module: undefined as object | undefined,
  native: undefined as object | undefined,
  reported: [] as string[],
}));

vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("@sentry/react-native", () => ({ init: () => undefined, captureException: () => "a".repeat(32) }));
vi.mock("../core/errors/reporting.ts", () => ({
  reportError: (_error: unknown, site: string) => {
    phone.reported.push(site);
  },
}));
// As Metro builds the app for a phone: the native seams, not the web build's.
vi.mock("../core/device/crypto", () => import("../core/device/crypto.native.ts"));
vi.mock("../core/device/platform-keys", () => import("../core/device/platform-keys.native.ts"));
vi.mock("@sylo/crypto-mobile", () => ({
  createSyloCrypto: (options: InstanceOptions): SyloCrypto => withWebCrypto(() => SyloCrypto.instantiate(phone.module ?? {}, options)),
}));
vi.mock("../../modules/sylo-keys/index.ts", () => ({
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
  dropEarlyOpen();
  vi.unstubAllGlobals();
});

/** The key module as an iPhone answers it, and what it was asked to do with a key. */
function keyModule() {
  const keys = fakeKeys();
  const used: string[] = [];
  return {
    used,
    keys,
    generate: (alias: string, purpose: KeyPurpose) => keys.generate(alias, purpose),
    publicKey: (alias: string) => keys.publicKey(alias) ?? null,
    signNow: (alias: string, message: Uint8Array) => {
      used.push(`sign ${alias}`);
      return keys.signNow(alias, message);
    },
    sign: async (alias: string, message: Uint8Array) => {
      used.push(`sign ${alias}`);
      return keys.signNow(alias, message);
    },
    agree: (alias: string, point: Uint8Array) => {
      used.push(`agree ${alias}`);
      return keys.agree(alias, point);
    },
    remove: (alias: string) => {
      used.push(`remove ${alias}`);
      return keys.remove(alias);
    },
    store: (name: string, bytes: Uint8Array) => keys.store(name, bytes),
    load: (name: string) => keys.load(name) ?? null,
    erase: (name: string) => {
      used.push(`erase ${name}`);
      return keys.erase(name);
    },
    biometrics: () => "available",
    softwareFallback: () => false,
  };
}

/** The phone's store itself, under whatever the build sees of it: every name it holds, and what was asked of it. */
function keychain(seed: Record<string, string> = {}) {
  const values = new Map(Object.entries(seed));
  const asked: string[] = [];
  const raw: DeviceStore = {
    get: async (key) => {
      asked.push(`get ${key}`);
      return values.get(key);
    },
    set: async (key, value) => {
      asked.push(`set ${key}`);
      values.set(key, value);
    },
    delete: async (key) => {
      asked.push(`delete ${key}`);
      values.delete(key);
    },
  };
  return { raw, asked, kept: () => Object.fromEntries([...values].sort()) };
}

/**
 * One environment's backend, and every request that reached it. A session's secret is 32 bytes, as the app keeps it; the stand-in backend's own
 * names for its sessions are mapped here.
 */
function environmentBackend(environment: Environment) {
  const server = accountsBackend(withWebCrypto(() => SyloCrypto.instantiate(phone.module ?? {}, { environment })));
  const secrets = new Map<string, string>();
  const requests: string[] = [];
  const bodies: string[] = [];
  const fetch: FetchFn = async (url, init) => {
    const { pathname } = new URL(url);
    const body = typeof init.body === "string" ? init.body : "";
    requests.push(`${init.method ?? "GET"} ${pathname}`);
    bodies.push(`${body} ${JSON.stringify(init.headers ?? {})}`);
    if (pathname.startsWith("/auth/")) {
      const session = String(JSON.parse(body).session);
      return server.fetch(url, { ...init, body: JSON.stringify({ session: secrets.get(session) ?? "unknown" }) });
    }
    return server.fetch(url, init);
  };
  const startSession = (email: string, identity: string | undefined) => {
    const made = server.signIn(email, identity);
    const session = encodeBase64url(Uint8Array.from({ length: 32 }, (_, at) => (at * 7 + environment.length * 31 + secrets.size * 13) % 256));
    secrets.set(session, made.session);
    return { session, user: made.user };
  };
  return { server, fetch, startSession, requests, bodies };
}

type Backend = ReturnType<typeof environmentBackend>;

/** The app started on `store` by a build for `environment`: what SessionBridge reads and wires before any screen, and what it then holds. */
async function launch(store: DeviceStore, environment: Environment, backend: Backend) {
  asOnPhone();
  vi.stubGlobal("fetch", backend.fetch);
  // The entry's early open ends long before the first screen reads anything: here it is waited for, so each launch asks in one order.
  const early = earlyDeps(async () => store, environment);
  const opened = Promise.withResolvers<void>();
  startEarlyOpen(environment, {
    readCredential: async () => {
      const credential = await early.readCredential().catch(() => undefined);
      if (credential?.kind !== "session") {
        opened.resolve();
      }
      return credential;
    },
    reopen: () => early.reopen().finally(() => opened.resolve()),
  });
  await opened.promise;
  const kept = await readKept(store, { isCompanion: false, pause: async () => undefined });
  await settleKept(store, kept);
  const device = thisDevice(store, environment, ORIGIN, { fetch: backend.fetch });
  const client = new SignInClient(ORIGIN, backend.fetch);
  const enroll = enrollOrSignInAgain(device.enroll, { store, identity: () => device.identity(), signInAgain: () => undefined });
  const credential = kept.credential;
  const sessions = sessionTokens(credential, client, enroll);
  if (credential?.kind !== "session" || sessions === undefined) {
    dropEarlyOpen();
    const phase = sessionPhase({ ...useSession.getState(), loaded: true, credential, standing: "unknown" });
    return { kept, device, client, enroll, sessions, phase, standing: undefined, account: undefined, owner: undefined, signs: false };
  }
  const sources = { account: () => device.account(), edgeToken: () => sessions.edgeToken(), useAccount: (named: string) => device.useAccount(named) };
  const standing = await knownStanding(store, credential.user, sources);
  const cache = await device.cache();
  const signer = await device.signer(() => sessions.backendToken());
  const account = encodeBase64url((await device.account()) ?? new Uint8Array());
  const phase = sessionPhase({ ...useSession.getState(), loaded: true, credential, standing, profile: kept.profile });
  return { kept, device, client, enroll, sessions, phase, standing, account, owner: cache === "removed" ? cache : cache?.owner, signs: signer !== undefined };
}

/** A sign-in on a launch, as the sign-in page and SessionBridge do it: the identity named, the sign-in kept, the device enrolled or taken up. */
async function signIn(app: Awaited<ReturnType<typeof launch>>, store: DeviceStore, backend: Backend, email: string) {
  const { session, user } = backend.startSession(email, await app.device.identity());
  const credential = { kind: "session", session, user } as const;
  await saveCredential(store, credential);
  const sessions = sessionTokens(credential, app.client, app.enroll);
  if (sessions === undefined) {
    throw new Error("no session");
  }
  const sources = { account: () => app.device.account(), edgeToken: () => sessions.edgeToken(), useAccount: (a: string) => app.device.useAccount(a) };
  const standing = await knownStanding(store, user, sources);
  const sealer = await app.device.cache();
  return { standing, sessions, sealer, account: encodeBase64url((await app.device.account()) ?? new Uint8Array()), user };
}

function shelf(): CacheShelf & { readonly bytes: Map<string, Uint8Array>; readonly texts: Map<string, string> } {
  const bytes = new Map<string, Uint8Array>();
  const texts = new Map<string, string>();
  return {
    bytes,
    texts,
    getBytes: (key) => bytes.get(key),
    setBytes: (key, value) => bytes.set(key, value),
    getText: (key) => texts.get(key),
    setText: (key, value) => texts.set(key, value),
    remove: (key) => {
      bytes.delete(key);
      texts.delete(key);
    },
    clear: () => {
      bytes.clear();
      texts.clear();
    },
  };
}

const isText = (value: unknown): value is string => typeof value === "string";

/**
 * A phone as a staging build from before the marker leaves it: signed up and on its account, with a sign-in, a device, a standing, a profile, a
 * phone check and a sealed cache, launched once more so nothing is left to settle, and no marker.
 */
async function stagingPhone() {
  phone.native = keyModule();
  const native = phone.native as ReturnType<typeof keyModule>;
  const chain = keychain();
  const staging = environmentBackend("staging");
  const first = await launch(chain.raw, "staging", staging);
  const signedUp = await signIn(first, chain.raw, staging, "a@example.com");
  expect(signedUp.standing).toBe("on");
  await saveProfile(chain.raw, { name: "Mo", character: "hedgehog", isHeld: true });
  await savePhoneChecked(chain.raw, signedUp.user);
  const cache = shelf();
  if (typeof signedUp.sealer !== "object") {
    throw new Error("no sealer");
  }
  new SealedCache(cache, signedUp.sealer).write("chat", "what was said on staging");
  dropEarlyOpen();
  const settled = await launch(chain.raw, "staging", staging);
  expect(settled.standing).toBe("on");
  dropEarlyOpen();
  expect(chain.kept()[MARKER_KEY]).toBeUndefined();
  return { chain, staging, native, cache, account: signedUp.account, user: signedUp.user };
}

const without = (lines: readonly string[], key: string) => lines.filter((line) => !line.endsWith(` ${key}`));

describe("a staging build on a phone an earlier staging build left signed in", () => {
  it("starts exactly as it did before the marker: the same reads and writes, the same requests, the same device, session and screen", async () => {
    const seeded = await stagingPhone();
    const at = { asked: seeded.chain.asked.length, requests: seeded.staging.requests.length, used: seeded.native.used.length };
    const state = seeded.chain.kept();

    // before: the phone's store handed to the app as it is, which is all a build before the marker did
    const before = await launch(seeded.chain.raw, "staging", seeded.staging);
    dropEarlyOpen();
    const was = {
      asked: seeded.chain.asked.slice(at.asked),
      requests: seeded.staging.requests.slice(at.requests),
      used: seeded.native.used.slice(at.used),
      kept: seeded.chain.kept(),
    };
    expect(was.kept).toEqual(state);
    expect(before.kept.credential).toMatchObject({ kind: "session", user: seeded.user });
    expect(before.standing).toBe("on");
    expect(before.phase).toBe("ready");
    expect(was.requests).toContain("POST /auth/token");

    // after: the same phone under the store this build hands the app
    const now = { asked: seeded.chain.asked.length, requests: seeded.staging.requests.length, used: seeded.native.used.length };
    const after = await launch(environmentStore(seeded.chain.raw, "staging").store, "staging", seeded.staging);
    dropEarlyOpen();
    const asked = seeded.chain.asked.slice(now.asked);

    expect(after.kept).toEqual(before.kept);
    expect({ ...after, kept: 0, device: 0, client: 0, enroll: 0, sessions: 0 }).toEqual({ ...before, kept: 0, device: 0, client: 0, enroll: 0, sessions: 0 });
    expect(after.account).toBe(seeded.account);
    expect(after.signs).toBe(true);
    expect(seeded.staging.requests.slice(now.requests)).toEqual(was.requests);
    expect(seeded.native.used.slice(now.used)).toEqual(was.used);
    // the marker is read first and written once; every other read and write is the one it was, in the order it was
    expect(asked[0]).toBe(`get ${MARKER_KEY}`);
    expect(asked.filter((line) => line.endsWith(` ${MARKER_KEY}`))).toEqual([`get ${MARKER_KEY}`, `set ${MARKER_KEY}`]);
    expect(without(asked, MARKER_KEY)).toEqual(was.asked);
    expect(seeded.chain.kept()).toEqual({ ...state, [MARKER_KEY]: "staging" });
    expect(phone.reported).toEqual([]);

    // and the launch after that, with the marker kept, is the same again but for one read
    const later = { asked: seeded.chain.asked.length, requests: seeded.staging.requests.length };
    const again = await launch(environmentStore(seeded.chain.raw, "staging").store, "staging", seeded.staging);
    expect(again.kept).toEqual(before.kept);
    expect(seeded.chain.asked.slice(later.asked)).toEqual([`get ${MARKER_KEY}`, ...was.asked]);
    expect(seeded.staging.requests.slice(later.requests)).toEqual(was.requests);
  });
});

describe("a production build installed over a signed-in staging build", () => {
  it("without the marker reads the staging sign-in as its own and sends its secret to production", async () => {
    const seeded = await stagingPhone();
    const production = environmentBackend("production");
    const secret = JSON.parse(seeded.chain.kept()["sylo.credential"] ?? "{}").session as string;
    // the store as a build before the marker hands it to the app: what the marker is for
    const app = await launch(seeded.chain.raw, "production", production);
    expect(app.kept.credential).toMatchObject({ kind: "session", user: seeded.user });
    expect(production.requests).toContain("POST /auth/token");
    expect(production.bodies.some((sent) => sent.includes(secret))).toBe(true);
  });

  it("starts signed out: nothing is sent, nothing kept changes, no key is used, and the cache is not opened", async () => {
    const seeded = await stagingPhone();
    const production = environmentBackend("production");
    const state = seeded.chain.kept();
    const cached = { bytes: new Map(seeded.cache.bytes), texts: new Map(seeded.cache.texts) };
    const used = seeded.native.used.length;
    const stagingRequests = seeded.staging.requests.length;
    const kept = environmentStore(seeded.chain.raw, "production");

    const app = await launch(kept.store, "production", production);

    expect(app.kept).toEqual({ credential: undefined, profile: undefined, phoneCheckedFor: undefined, hasStood: false });
    expect(app.sessions).toBeUndefined();
    expect(app.phase).toBe("signed-out");
    await expect(edgeTokens(app.kept.credential, app.sessions)()).rejects.toThrow();
    expect(production.requests).toEqual([]);
    expect(seeded.staging.requests.slice(stagingRequests)).toEqual([]);
    // not even the marker is written: the phone's store is as the staging build left it
    expect(seeded.chain.kept()).toEqual(state);
    expect(seeded.chain.asked.filter((line) => line.startsWith("set ") || line.startsWith("delete ")).slice(-1)).not.toEqual([`set ${MARKER_KEY}`]);
    expect(seeded.native.used.slice(used)).toEqual([]);
    expect(seeded.cache.bytes).toEqual(cached.bytes);
    expect(seeded.cache.texts).toEqual(cached.texts);
    // SessionBridge wipes nothing the phone keeps outside the store at this launch
    expect(await kept.leavesKept()).toBe(true);
    expect(phone.reported).toEqual([]);
  });

  /** A backend whose record says every account was purged, and which so refuses every session. */
  const purged: FetchFn = async (url) =>
    url.includes("/v1/purged/") ? Response.json({ purged: true }) : Response.json({ error: "unauthenticated" }, { status: 401 });

  it("acts on no deletion the staging account kept, due or not, when production refuses a session", async () => {
    const seeded = await stagingPhone();
    const production = environmentBackend("production");
    const due = JSON.stringify({ requested: 1, due: 2, proof: "AA" });
    await seeded.chain.raw.set(`sylo.deletion.${seeded.account}`, due);
    const state = seeded.chain.kept();
    const used = seeded.native.used.length;
    const deleted = vi.fn();

    const app = await launch(environmentStore(seeded.chain.raw, "production").store, "production", production);
    const signedIn = await signIn(app, environmentStore(seeded.chain.raw, "production").store, production, "a@example.com");
    expect(signedIn.standing).toBe("on");
    const here = thisDevice(environmentStore(seeded.chain.raw, "production").store, "production", ORIGIN, { fetch: purged });
    const source = here.deletion(async () => "token", deleted);
    if (source === undefined) {
      throw new Error("no deletion");
    }
    const core = new DeletionCore(source);
    await core.refresh();

    expect(core.getSnapshot().status).toBe("unknown");
    expect(deleted).not.toHaveBeenCalled();
    expect(seeded.native.used.slice(used).filter((line) => line.startsWith("remove ") || line.startsWith("erase "))).toEqual([]);
    for (const [key, value] of Object.entries(state)) {
      expect(seeded.chain.kept()[key]).toBe(value);
    }
  });

  it("the same refusal with no marker erases the staging account's keys", async () => {
    const seeded = await stagingPhone();
    await seeded.chain.raw.set(`sylo.deletion.${seeded.account}`, JSON.stringify({ requested: 1, due: 2, proof: "AA" }));
    asOnPhone();
    const here = thisDevice(seeded.chain.raw, "production", ORIGIN, { fetch: purged });
    const source = here.deletion(
      async () => "token",
      () => undefined,
    );
    if (source === undefined) {
      throw new Error("no deletion");
    }
    const core = new DeletionCore(source);
    await core.refresh();
    expect(core.getSnapshot().status).toBe("deleted");
    expect(seeded.chain.kept()[DEVICE_KEY]).toBeUndefined();
  });

  it("a sign-in to production starts its account with keys of its own, and the staging device stays where it was, whole", async () => {
    const seeded = await stagingPhone();
    const production = environmentBackend("production");
    const state = seeded.chain.kept();
    const stagingAliases = [...seeded.native.keys.made.keys()];
    const stagingIdentity = encodeBase64url(seeded.staging.server.person("a@example.com").heads[0] ?? new Uint8Array());
    const kept = environmentStore(seeded.chain.raw, "production");

    const app = await launch(kept.store, "production", production);
    const signedIn = await signIn(app, kept.store, production, "a@example.com");
    await kept.signedIn();

    expect(signedIn.standing).toBe("on");
    const person = production.server.person("a@example.com");
    expect(person.account).toBe(signedIn.account);
    expect(person.account).not.toBe(seeded.account);
    expect(person.heads).toHaveLength(1);
    expect(encodeBase64url(person.heads[0] ?? new Uint8Array())).not.toBe(stagingIdentity);
    // keys the phone made for it now: none of the staging device's is used, removed or written over
    const made = [...seeded.native.keys.made.keys()].filter((alias) => !stagingAliases.includes(alias));
    expect(made.length).toBeGreaterThan(0);
    expect(stagingAliases.every((alias) => seeded.native.keys.publicKey(alias) !== undefined)).toBe(true);
    // nothing derived from the staging state reached production: no secret, no account, no user
    const secret = JSON.parse(state["sylo.credential"] ?? "{}").session as string;
    expect(production.bodies.some((sent) => sent.includes(secret) || sent.includes(seeded.account))).toBe(false);
    // every name the staging build kept holds what it held, and production's are beside them under its own
    const after = seeded.chain.kept();
    for (const [key, value] of Object.entries(state)) {
      expect(after[key]).toBe(value);
    }
    const added = Object.keys(after).filter((key) => !(key in state));
    expect(added.length).toBeGreaterThan(0);
    expect(added.every((key) => key.startsWith("production."))).toBe(true);
    expect(after[`production.${DEVICE_KEY}`]).not.toBe(state[DEVICE_KEY]);
    expect(after[`production.${MARKER_KEY}`]).toBe("production");
    // the staging cache opens nothing under production's device: it is gone before anything is read
    if (typeof signedIn.sealer !== "object") {
      throw new Error("no sealer");
    }
    expect(signedIn.sealer.owner).not.toContain(seeded.account);
    expect(new SealedCache(seeded.cache, signedIn.sealer).read("chat", isText)).toBeUndefined();
    expect(phone.reported).toEqual([]);
    dropEarlyOpen();

    // the next production launch is signed in, on production's own device
    const productionRequests = production.requests.length;
    const next = await launch(environmentStore(seeded.chain.raw, "production").store, "production", production);
    expect(next.kept.credential).toMatchObject({ kind: "session", user: signedIn.user });
    expect(next.standing).toBe("on");
    expect(next.account).toBe(signedIn.account);
    expect(production.requests.slice(productionRequests)).toContain("POST /auth/token");
    expect(await environmentStore(seeded.chain.raw, "production").leavesKept()).toBe(false);
    dropEarlyOpen();

    // and a staging build put back on the phone finds its sign-in and its device as it left them
    const stagingRequests = seeded.staging.requests.length;
    const back = await launch(environmentStore(seeded.chain.raw, "staging").store, "staging", seeded.staging);
    expect(back.kept.credential).toMatchObject({ kind: "session", user: seeded.user });
    expect(back.standing).toBe("on");
    expect(back.account).toBe(seeded.account);
    expect(back.signs).toBe(true);
    expect(seeded.staging.requests.slice(stagingRequests)).toContain("POST /auth/token");
  });

  it("a staging build over a phone production marked is signed out the same way, and production's state stays", async () => {
    phone.native = keyModule();
    const chain = keychain();
    const production = environmentBackend("production");
    const staging = environmentBackend("staging");
    const first = await launch(environmentStore(chain.raw, "production").store, "production", production);
    const signedUp = await signIn(first, environmentStore(chain.raw, "production").store, production, "a@example.com");
    expect(signedUp.standing).toBe("on");
    dropEarlyOpen();
    const state = chain.kept();
    expect(state[MARKER_KEY]).toBe("production");
    expect(state[DEVICE_KEY]).toBeDefined();

    const app = await launch(environmentStore(chain.raw, "staging").store, "staging", staging);
    expect(app.kept.credential).toBeUndefined();
    expect(app.phase).toBe("signed-out");
    expect(staging.requests).toEqual([]);
    expect(chain.kept()).toEqual(state);
  });
});
