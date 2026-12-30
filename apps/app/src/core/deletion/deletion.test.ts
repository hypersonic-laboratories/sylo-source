// Deleting an account from a phone, as the app does it (backend API spec, rules 117 to 124): this device built as on a phone (the crypto
// core's binding stood in for by the WebAssembly module, the key module by Node's keys), on a phone that holds two accounts' devices, and a
// second phone of the deleted account joined with the recovery words, against a backend of several people (core/device/test-accounts.ts).
import { type InstanceOptions, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionRefusals } from "../auth/refusals.ts";
import { SessionTokenSource } from "../auth/session-tokens.ts";
import { enrollOrSignInAgain } from "../auth/sign-in-again.ts";
import { SignInClient } from "../auth/sign-in-client.ts";
import { openKeptChats } from "../chats/chat-shelf.ts";
import type { KeptChats } from "../chats/kept-chats.ts";
import { plainDevice } from "../chats/test-store.ts";
import { AppDevice } from "../device/app-device.ts";
import type { KeyPurpose } from "../device/key-store.ts";
import { shelved } from "../device/shelf.ts";
import { type AccountsBackend, accountsBackend, DELETION_WAIT_MS } from "../device/test-accounts.ts";
import { fakeKeys } from "../device/test-keys.ts";
import { thisDevice } from "../device/this-device.ts";
import { notePin } from "../people/pin-history.ts";
import { type DeviceStore, memoryStore } from "../platform/device-store.ts";
import { asOnPhone, withWebCrypto } from "../platform/test-hermes.ts";
import { platformKitStore } from "../recovery/kit-store.ts";
import { knownStanding } from "../recovery/standing.ts";
import { fakeNativeKitStore } from "../recovery/test-kit-store.ts";
import { takeDeletedNotice } from "./deleted-notice.ts";
import { DeletionCore } from "./deletion-core.ts";
import { DELETION_WORDS, problemWords } from "./words.ts";

const phone = vi.hoisted(() => ({ module: undefined as object | undefined, native: undefined as object | undefined }));

// biome-ignore lint/style/useNamingConvention: React Native's own names.
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("@sentry/react-native", () => ({ init: () => undefined, captureException: () => "a".repeat(32) }));
vi.mock("../errors/reporting.ts", () => ({ reportError: () => undefined }));
// As Metro builds the app for a phone: the native seams, not the web build's.
vi.mock("../device/crypto", () => import("../device/crypto.native.ts"));
vi.mock("../device/platform-keys", () => import("../device/platform-keys.native.ts"));
vi.mock("../cache/private-folder", () => import("../cache/private-folder.native.ts"));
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
const NOW = Date.UTC(2026, 9, 13, 9, 0, 0);
phone.module = await loadModule();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** The key module as an iPhone answers it; while `checking` says no, the person cancels Face ID's sheet. */
function keyModule(checking: { allow: boolean } = { allow: true }) {
  const keys = fakeKeys();
  return {
    keys,
    generate: (alias: string, purpose: KeyPurpose) => keys.generate(alias, purpose),
    publicKey: (alias: string) => keys.publicKey(alias) ?? null,
    signNow: (alias: string, message: Uint8Array) => keys.signNow(alias, message),
    sign: async (alias: string, message: Uint8Array) => {
      if (!checking.allow) {
        throw Object.assign(new Error("cancelled"), { code: "ERR_CANCELLED" });
      }
      return keys.signNow(alias, message);
    },
    agree: (alias: string, point: Uint8Array) => keys.agree(alias, point),
    remove: (alias: string) => keys.remove(alias),
    privateFolder: (name: string) => `/private/${name}`,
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

/**
 * A launch of the app on a phone, as SessionBridge wires it: this device, and sign-ins on it, each with its deletion's core, which hears every
 * 401 the session's renewals and this device's calls get, and what the chat's connection tells `refusals`.
 */
function launch(store: DeviceStore, server: AccountsBackend, kit?: ReturnType<typeof platformKitStore>) {
  asOnPhone();
  vi.stubGlobal("fetch", server.fetch);
  const refusals = new SessionRefusals();
  const device = thisDevice(store, "staging", ORIGIN, { fetch: refusals.watching(), talkKeys: true, ...(kit === undefined ? {} : { kit }) });
  const client = new SignInClient(ORIGIN, refusals.watching(server.fetch));
  const enroll = enrollOrSignInAgain(device.enroll, { store, identity: () => device.identity(), signInAgain: () => undefined });
  const signIn = async (email: string) => {
    const { session, user } = server.signIn(email, await device.identity());
    const tokens = new SessionTokenSource(client, session, { enroll });
    const backendToken = () => tokens.backendToken();
    const sources = { account: () => device.account(), edgeToken: () => tokens.edgeToken(), useAccount: (account: string) => device.useAccount(account) };
    const signedOut = vi.fn();
    const source = device.deletion(backendToken, signedOut);
    if (source === undefined) {
      throw new Error("a phone build with a backend can delete its account");
    }
    return {
      standing: () => knownStanding(store, user, sources),
      recovery: () => device.recovery(backendToken, () => undefined),
      deletion: new DeletionCore({ ...source, refusals }),
      // what a removed phone erases through (devices-core's eraseRemoved), the account living on for the person's other devices
      devices: () => device.devices(backendToken, "https://edge.example.com"),
      signedOut,
    };
  };
  return { device, signIn, refusals };
}

/** Notes of a contact the account `me` has: where their pin stood, as a build that keeps talk keys notes it, and one a link leaves. */
async function noteContacts(store: DeviceStore, me: string): Promise<void> {
  await notePin(store, me, "contact", { first: Uint8Array.of(1), n: 0, line: Uint8Array.of(1) });
  await store.set(`sylo.people.notices.${me}`, "[]");
}

/** Which of them, and of the list that finds them, are kept for `me`. */
async function notesOf(store: DeviceStore, me: string): Promise<string[]> {
  const names = [`pins.${me}.contact`, `noted.${me}`, `notices.${me}`];
  const kept = await Promise.all(names.map((name) => store.get(`sylo.people.${name}`)));
  return ["pins", "noted", "notices"].filter((_, index) => kept[index] !== undefined);
}

const CHAT = "d.a-chat-with-sam";
const WAITING = [{ id: new Uint8Array(16), words: "See you on Friday", at: NOW, with: "QmVu" }];

/** Whether anything of `me`'s chats lies on this phone. */
async function keepsChatsOf(me: string): Promise<boolean> {
  return ((await openKeptChats(plainDevice(decodeBase64url(me) ?? new Uint8Array(), new Uint8Array(16))))?.waitingChats().length ?? 0) > 0;
}

/** Chats of the account `me` on this phone, with something in one that waits to be sent. */
async function keepChats(me: string): Promise<KeptChats> {
  const store = await openKeptChats(plainDevice(decodeBase64url(me) ?? new Uint8Array(), new Uint8Array(16)));
  if (store === undefined || !(await store.keepWaiting(CHAT, WAITING))) {
    throw new Error("this phone keeps no chats");
  }
  return store;
}

async function accountOn(app: { readonly device: { account(): Promise<Uint8Array | undefined> } }): Promise<string> {
  return encodeBase64url((await app.device.account()) ?? new Uint8Array());
}

describe("deleting an account from a phone", () => {
  it("asks with Face ID, shows the wait on every device of the account, and is kept by another of them with its own check", async () => {
    const server = backend();
    phone.native = keyModule();
    const app = launch(memoryStore(), server);
    const a = await app.signIn("a@example.com");
    expect(await a.standing()).toBe("on");
    const words = await a.recovery()?.show();
    expect(await words?.save()).toEqual({ ok: true });

    // A's second phone joins with the words.
    const second = launch(memoryStore(), server);
    const onSecond = await second.signIn("a@example.com");
    expect(await onSecond.standing()).toBe("off");
    expect(await onSecond.recovery()?.join(words?.words.join(" ") ?? "")).toEqual({ ok: true });

    expect(await a.deletion.ask()).toEqual({ ok: true });
    const due = NOW + DELETION_WAIT_MS;
    expect(a.deletion.getSnapshot()).toEqual({ status: "pending", requested: NOW, due, started: false });
    // The second phone shows it only once the proof, signed on the first phone, checks out against its own chain.
    await onSecond.deletion.refresh();
    expect(onSecond.deletion.getSnapshot()).toEqual({ status: "pending", requested: NOW, due, started: false });

    expect(await onSecond.deletion.cancel()).toEqual({ ok: true });
    expect(server.person("a@example.com").deletion).toBeUndefined();
    await a.deletion.refresh();
    expect(a.deletion.getSnapshot()).toEqual({ status: "none" });
    expect(server.answered.filter((line) => line.includes("/v1/deletion"))).toEqual([
      "POST /v1/deletion 200",
      "GET /v1/deletion 200",
      "DELETE /v1/deletion 200",
      "GET /v1/deletion 200",
    ]);
  });

  it("sends nothing when the person cancels the phone's check, and says nothing of it", async () => {
    const server = backend();
    const checking = { allow: false };
    phone.native = keyModule(checking);
    const a = await launch(memoryStore(), server).signIn("a@example.com");
    expect(await a.standing()).toBe("on");
    expect(await a.deletion.ask()).toEqual({ ok: false, problem: "cancelled" });
    expect(problemWords("cancelled")).toBeUndefined();
    expect(server.answered.filter((line) => line.includes("/v1/deletion"))).toEqual([]);
    expect(a.deletion.getSnapshot()).toMatchObject({ status: "unknown", problem: "cancelled" });
  });

  it("once purged, erases the deleted account's device and keys alone, keeps the other account's, and signs out", async () => {
    const store = memoryStore();
    const server = backend();
    const keys = keyModule();
    phone.native = keys;
    const app = launch(store, server);
    const b = await app.signIn("b@example.com");
    expect(await b.standing()).toBe("on");
    const bAccount = await accountOn(app);
    const a = await app.signIn("a@example.com");
    expect(await a.standing()).toBe("on");
    const aAccount = await accountOn(app);
    const aTag = JSON.parse((await store.get("sylo.device")) ?? "{}").platform as string;
    expect((await shelved(store)).map((entry) => entry.account)).toEqual([bAccount]);
    await noteContacts(store, aAccount);
    await noteContacts(store, bAccount);
    const chats = await keepChats(aAccount);

    expect(await a.deletion.ask()).toEqual({ ok: true });
    // A session that ends before the wait does erases nothing: it ended some other way, and there is no deletion to tell of.
    server.purge("a@example.com");
    await a.deletion.refresh();
    expect(a.signedOut).not.toHaveBeenCalled();
    expect(await store.get("sylo.device")).toBeDefined();
    expect(await notesOf(store, aAccount)).toEqual(["pins", "noted", "notices"]);
    expect(chats.waiting(CHAT)).toEqual(WAITING);
    expect(await takeDeletedNotice(store)).toBe(false);

    vi.setSystemTime(NOW + DELETION_WAIT_MS);
    await a.deletion.refresh();
    expect(a.deletion.getSnapshot()).toEqual({ status: "deleted" });
    expect(a.signedOut).toHaveBeenCalledOnce();
    // The person is told once, where they land after the sign-out, then never again; the note says nothing of whose account it was.
    expect(await store.get("sylo.deletion.notice")).toBe("deleted");
    expect(DELETION_WORDS.deleted).toBe("Your account was deleted.");
    expect(await takeDeletedNotice(store)).toBe(true);
    expect(await takeDeletedNotice(store)).toBe(false);
    expect(await store.get("sylo.device")).toBeUndefined();
    expect(keys.keys.publicKey(`sylo.${aTag}.background`)).toBeUndefined();
    expect(keys.keys.load(`sylo.vault.${aTag}`)).toBeUndefined();
    // and nothing here says whom A knew: an iPhone's Keychain outlives the app
    expect(await notesOf(store, aAccount)).toEqual([]);
    expect(chats.isOpen).toBe(false);
    expect(await keepsChatsOf(aAccount)).toBe(false);
    expect(await notesOf(store, bAccount)).toEqual(["pins", "noted", "notices"]);
    // B's device is where it was, the index names it alone, and B's sign-in takes it up with no words.
    expect((await shelved(store)).map((entry) => entry.account)).toEqual([bAccount]);
    const bAgain = await app.signIn("b@example.com");
    expect(await bAgain.standing()).toBe("on");
    expect(await accountOn(app)).toBe(bAccount);
    expect(aAccount).not.toBe(bAccount);
  });

  it("erases an account it left before the purge at a later launch, and only once the backend has the purge on record", async () => {
    const store = memoryStore();
    const server = backend();
    const keys = keyModule();
    phone.native = keys;
    const app = launch(store, server);
    const a = await app.signIn("a@example.com");
    expect(await a.standing()).toBe("on");
    const aAccount = await accountOn(app);
    const aTag = JSON.parse((await store.get("sylo.device")) ?? "{}").platform as string;
    expect(await a.deletion.ask()).toEqual({ ok: true });
    // Another account takes the phone while a's deletion waits: a's device is kept aside, and nothing reads a's deletion any more.
    const b = await app.signIn("b@example.com");
    expect(await b.standing()).toBe("on");
    const bAccount = await accountOn(app);
    const sweep = () => launch(store, server).device.sweepPurged?.({ signedIn: true });

    server.answered.length = 0;
    await sweep();
    expect(server.answered).toEqual([]);
    vi.setSystemTime(NOW + DELETION_WAIT_MS);
    await sweep();
    expect(server.answered).toEqual(["GET /v1/purged/{account} 200"]);
    expect((await shelved(store)).map((entry) => entry.account)).toEqual([aAccount]);

    server.purge("a@example.com");
    expect(await sweep()).toBe(false);
    expect(await shelved(store)).toEqual([]);
    expect(keys.keys.publicKey(`sylo.${aTag}.background`)).toBeUndefined();
    expect(await store.get(`sylo.deletion.${aAccount}`)).toBeUndefined();
    // b's is where it was; b is told nothing of an account that was a's.
    expect(await accountOn(app)).toBe(bAccount);
    expect(await takeDeletedNotice(store)).toBe(false);
    server.answered.length = 0;
    await sweep();
    expect(server.answered).toEqual([]);
  });

  it("erases the account it was signed out of before the purge, and keeps that it was deleted for the person to be told", async () => {
    const store = memoryStore();
    const server = backend();
    phone.native = keyModule();
    const a = await launch(store, server).signIn("a@example.com");
    expect(await a.standing()).toBe("on");
    expect(await a.deletion.ask()).toEqual({ ok: true });
    server.purge("a@example.com");
    vi.setSystemTime(NOW + DELETION_WAIT_MS);
    // Signed in, the deletion's own core sees to the account the phone is on.
    expect(await launch(store, server).device.sweepPurged?.({ signedIn: true })).toBe(false);
    expect(await store.get("sylo.device")).toBeDefined();
    expect(await launch(store, server).device.sweepPurged?.({ signedIn: false })).toBe(true);
    expect(await store.get("sylo.device")).toBeUndefined();
    expect(await takeDeletedNotice(store)).toBe(true);
  });

  it("opens no device and makes none at a launch with nothing to look at, so the one a sign-in names is made then", async () => {
    const store = memoryStore();
    const server = backend();
    const keys = keyModule();
    // a phone with no screen lock yet: its key module makes no key
    const generate = vi.fn((_alias: string, _purpose: KeyPurpose): ReturnType<typeof keys.generate> => {
      throw Object.assign(new Error("no lock"), { code: "ERR_NO_CHECK" });
    });
    phone.native = { ...keys, generate };
    const { device } = launch(store, server);
    expect(await device.sweepPurged?.({ signedIn: false })).toBe(false);
    expect(generate).not.toHaveBeenCalled();
    expect(await store.get("sylo.device")).toBeUndefined();
    generate.mockImplementation(keys.generate);
    expect(await device.identity()).toBeDefined();
  });

  it("makes no device in place of none when it erases one kept aside", async () => {
    const store = memoryStore();
    const server = backend();
    phone.native = keyModule();
    const app = launch(store, server);
    expect(await (await app.signIn("a@example.com")).standing()).toBe("on");
    const a = await app.signIn("a@example.com");
    expect(await a.deletion.ask()).toEqual({ ok: true });
    expect(await (await app.signIn("b@example.com")).standing()).toBe("on");
    await store.delete("sylo.device");
    server.purge("a@example.com");
    vi.setSystemTime(NOW + DELETION_WAIT_MS);
    await launch(store, server).device.sweepPurged?.({ signedIn: false });
    expect(await shelved(store)).toEqual([]);
    expect(await store.get("sylo.device")).toBeUndefined();
  });

  it("leaves a purged account's device that doesn't open at this launch where it is, and erases it at one where it does", async () => {
    const store = memoryStore();
    const server = backend();
    const keys = keyModule();
    phone.native = keys;
    const a = await launch(store, server).signIn("a@example.com");
    expect(await a.standing()).toBe("on");
    expect(await a.deletion.ask()).toEqual({ ok: true });
    server.purge("a@example.com");
    vi.setSystemTime(NOW + DELETION_WAIT_MS);
    const record = await store.get("sylo.device");
    phone.native = { ...keys, load: () => null };
    await launch(store, server)
      .device.sweepPurged?.({ signedIn: false })
      .catch(() => undefined);
    expect(await store.get("sylo.device")).toBe(record);
    expect(await takeDeletedNotice(store)).toBe(false);
    phone.native = keys;
    expect(await launch(store, server).device.sweepPurged?.({ signedIn: false })).toBe(true);
    expect(await store.get("sylo.device")).toBeUndefined();
  });

  it("erases an account kept aside that the standing still names: another account took the phone, and the app ended before its own was kept", async () => {
    const store = memoryStore();
    const server = backend();
    const keys = keyModule();
    phone.native = keys;
    const app = launch(store, server);
    const a = await app.signIn("a@example.com");
    expect(await a.standing()).toBe("on");
    const aTag = JSON.parse((await store.get("sylo.device")) ?? "{}").platform as string;
    const aStanding = (await store.get("sylo.standing")) ?? "";
    expect(await a.deletion.ask()).toEqual({ ok: true });
    expect(await (await app.signIn("b@example.com")).standing()).toBe("on");
    const bRecord = await store.get("sylo.device");
    await store.set("sylo.standing", aStanding);
    server.purge("a@example.com");
    vi.setSystemTime(NOW + DELETION_WAIT_MS);

    expect(await launch(store, server).device.sweepPurged?.({ signedIn: false })).toBe(false);
    expect(await shelved(store)).toEqual([]);
    expect(keys.keys.publicKey(`sylo.${aTag}.background`)).toBeUndefined();
    // b's device holds the phone, so nobody is told of an account that was a's
    expect(await store.get("sylo.device")).toBe(bRecord);
    expect(await takeDeletedNotice(store)).toBe(false);
    server.answered.length = 0;
    await launch(store, server).device.sweepPurged?.({ signedIn: false });
    expect(server.answered).toEqual([]);
  });

  it("tells the person at the next launch when the app ended between the erase and the note of it", async () => {
    const store = memoryStore();
    const server = backend();
    phone.native = keyModule();
    const a = await launch(store, server).signIn("a@example.com");
    expect(await a.standing()).toBe("on");
    expect(await a.deletion.ask()).toEqual({ ok: true });
    server.purge("a@example.com");
    vi.setSystemTime(NOW + DELETION_WAIT_MS);
    await store.delete("sylo.device");
    expect(await launch(store, server).device.sweepPurged?.({ signedIn: false })).toBe(true);
    expect(await store.get("sylo.device")).toBeUndefined();
    expect(await takeDeletedNotice(store)).toBe(true);
    expect(await launch(store, server).device.sweepPurged?.({ signedIn: false })).toBe(false);
  });

  it("keeps an account whose deletion another phone cancelled while this one was offline, though its session has ended since", async () => {
    const store = memoryStore();
    const server = backend();
    phone.native = keyModule();
    const app = launch(store, server);
    const a = await app.signIn("a@example.com");
    expect(await a.standing()).toBe("on");
    const account = await accountOn(app);
    expect(await a.deletion.ask()).toEqual({ ok: true });
    server.person("a@example.com").deletion = undefined;
    server.endSessions("a@example.com");
    vi.setSystemTime(NOW + DELETION_WAIT_MS);
    await a.deletion.refresh();
    expect(a.signedOut).not.toHaveBeenCalled();
    expect(await launch(store, server).device.sweepPurged?.({ signedIn: false })).toBe(false);
    expect(await accountOn(app)).toBe(account);
    // Signed in again, it reads that nothing waits, and forgets the deletion it kept.
    const again = await app.signIn("a@example.com");
    expect(await again.standing()).toBe("on");
    await again.deletion.refresh();
    expect(again.deletion.getSnapshot()).toEqual({ status: "none" });
    expect(await store.get(`sylo.deletion.${account}`)).toBeUndefined();
  });

  it("once purged, deletes the Emergency Kit saved for the deleted account, and keeps the other account's", async () => {
    const store = memoryStore();
    const server = backend();
    phone.native = keyModule();
    const kitStore = fakeNativeKitStore();
    const app = launch(store, server, platformKitStore(kitStore));
    // each account saves its Kit through its own session, as "Save it for me" does: under the account's id
    const kept = async (email: string) => {
      const session = await app.signIn(email);
      expect(await session.standing()).toBe("on");
      const shown = await session.recovery()?.show();
      expect(await shown?.save()).toEqual({ ok: true });
      expect(await shown?.keep?.()).toEqual({ ok: true, keeping: "synced" });
      return { session, account: await accountOn(app), words: shown?.words.join(" ") };
    };
    const b = await kept("b@example.com");
    const a = await kept("a@example.com");
    expect([...kitStore.items].sort()).toEqual(
      [
        [a.account, a.words],
        [b.account, b.words],
      ].sort(),
    );

    expect(await a.session.deletion.ask()).toEqual({ ok: true });
    server.purge("a@example.com");
    vi.setSystemTime(NOW + DELETION_WAIT_MS);
    await a.session.deletion.refresh();
    expect(a.session.signedOut).toHaveBeenCalledOnce();
    expect([...kitStore.items]).toEqual([[b.account, b.words]]);
  });

  it("keeps the Emergency Kit when only a removed phone erases its keys: the item is synced to every phone on the Apple or Google account", async () => {
    const store = memoryStore();
    const server = backend();
    phone.native = keyModule();
    const kitStore = fakeNativeKitStore();
    const app = launch(store, server, platformKitStore(kitStore));
    const session = await app.signIn("a@example.com");
    expect(await session.standing()).toBe("on");
    const shown = await session.recovery()?.show();
    expect(await shown?.save()).toEqual({ ok: true });
    expect(await shown?.keep?.()).toEqual({ ok: true, keeping: "synced" });
    const account = await accountOn(app);
    await session.devices()?.erase(account);
    expect(kitStore.items.get(account)).toBe(shown?.words.join(" "));
    expect(kitStore.calls.some((call) => call.startsWith("forget:"))).toBe(false);
  });

  it("a phone that was removed or locked out keeps none of the account's chats once it erases its keys, and keeps them while it can't", async () => {
    const store = memoryStore();
    phone.native = keyModule();
    const app = launch(store, backend());
    const session = await app.signIn("a@example.com");
    expect(await session.standing()).toBe("on");
    const account = await accountOn(app);
    const chats = await keepChats(account);
    // an erase that is refused leaves the device, and what it keeps, as they are
    const kept = await store.get("sylo.device");
    const refused = vi.spyOn(AppDevice.prototype, "forget").mockRejectedValueOnce(new Error("rotation_kept"));
    await expect(session.devices()?.erase(account)).rejects.toThrow("rotation_kept");
    refused.mockRestore();
    expect(await store.get("sylo.device")).toBe(kept);
    expect(chats.waiting(CHAT)).toEqual(WAITING);
    await session.devices()?.erase(account);
    expect(await store.get("sylo.device")).toBeUndefined();
    expect(chats.isOpen).toBe(false);
    expect(await keepsChatsOf(account)).toBe(false);
  });

  it("a removed phone that erases its keys keeps nothing its chats with contacts went by", async () => {
    const store = memoryStore();
    phone.native = keyModule();
    const app = launch(store, backend());
    const session = await app.signIn("a@example.com");
    expect(await session.standing()).toBe("on");
    const account = await accountOn(app);
    await noteContacts(store, account);
    await session.devices()?.erase(account);
    expect(await store.get("sylo.device")).toBeUndefined();
    expect(await notesOf(store, account)).toEqual(["notices"]);
  });

  it("once purged, is told by the first of the app's calls the backend refuses, and lands there without waiting for its timer", async () => {
    const store = memoryStore();
    const server = backend();
    phone.native = keyModule();
    const app = launch(store, server);
    const a = await app.signIn("a@example.com");
    expect(await a.standing()).toBe("on");
    expect(await a.deletion.ask()).toEqual({ ok: true });
    a.deletion.start();
    try {
      // The read it starts with, joined: the next is its timer's, a minute away.
      await a.deletion.refresh();
      expect(a.deletion.getSnapshot()).toMatchObject({ status: "pending" });
      const reads = () => server.answered.filter((line) => line.startsWith("GET /v1/deletion")).length;
      const before = reads();

      // The wait ends, the backend purges, and the next thing the app asks of it, keeping the recovery words here, is refused.
      const words = await a.recovery()?.show();
      server.purge("a@example.com");
      vi.setSystemTime(NOW + DELETION_WAIT_MS);
      expect(await words?.save()).not.toEqual({ ok: true });
      await vi.waitFor(() => expect(a.deletion.getSnapshot()).toEqual({ status: "deleted" }));
      expect(reads()).toBeGreaterThan(before);
      expect(a.signedOut).toHaveBeenCalledOnce();
      expect(await store.get("sylo.device")).toBeUndefined();
      expect(await takeDeletedNotice(store)).toBe(true);
    } finally {
      a.deletion.dispose();
    }
  });

  it("once purged, is told by your Sylo that the backend holds no such account, and lands there without waiting for its timer", async () => {
    const store = memoryStore();
    const server = backend();
    phone.native = keyModule();
    const app = launch(store, server);
    const a = await app.signIn("a@example.com");
    expect(await a.standing()).toBe("on");
    expect(await a.deletion.ask()).toEqual({ ok: true });
    a.deletion.start();
    try {
      await a.deletion.refresh();
      expect(a.deletion.getSnapshot()).toMatchObject({ status: "pending" });
      server.purge("a@example.com");
      vi.setSystemTime(NOW + DELETION_WAIT_MS);
      // What SessionBridge does when the chat's connection hears `unknown_account` (client protocol, rule 262): no call of the app's was refused.
      app.refusals.tell();
      await vi.waitFor(() => expect(a.deletion.getSnapshot()).toEqual({ status: "deleted" }));
      expect(a.signedOut).toHaveBeenCalledOnce();
      expect(await store.get("sylo.device")).toBeUndefined();
    } finally {
      a.deletion.dispose();
    }
  });
});
