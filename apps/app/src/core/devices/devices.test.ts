// The device list and removing a device, as two phones of one account do it against a stand-in of the backend and the edge that decides each
// request by the spec (test-backend.ts), with the real crypto core on both phones and the phones' key modules stood in for by Node's P-256
// keys. Listing with names and places from sealed records, the notice, a removal with the person's presence and what it ends, the removed
// phone that can't open a session, sign an intent or read history and erases its keys only when told, and the removals that are refused.
import { type DevDevice, SyloCrypto, type TapeMap } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { DevicesFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DevicesEvent } from "../chat/store.ts";
import type { WebLoginEnding } from "../companion/end-login.ts";
import { AppDevice } from "../device/app-device.ts";
import { DEVICE_KEY } from "../device/shelf.ts";
import { type FakeKeys, fakeKeys } from "../device/test-keys.ts";
import { HomeRecords, routeRecordsThrough } from "../home/records.ts";
import { type DeviceStore, memoryStore } from "../platform/device-store.ts";
import { postHead, registerDevice } from "../recovery/backend.ts";
import { devicesRoutes } from "./backend.ts";
import { DevicesCore, type DevicesSource } from "./devices-core.ts";
import { linkDevices } from "./link.ts";
import { keepRecord } from "./pending-records.ts";
import { namesOf, readRecords, recordId, writeRecord } from "./records.ts";
import { removedAt } from "./removed.ts";
import { type DevicesWorld, devicesWorld, EDGE, ORIGIN } from "./test-backend.ts";
import { deviceName, endLine, readLine, removalLine, removalPrompt, renameLine } from "./words.ts";

const START = Date.UTC(2026, 9, 15, 12, 0, 0);
const DAY = 86_400_000;
const module = await loadModule();
const crypto = async () => SyloCrypto.instantiate(module, { environment: "staging" });
const A_LABEL = "iPhone 17 on iOS 26";
const B_LABEL = "Pixel 9 on Android 17";

interface Phone {
  readonly device: AppDevice;
  readonly keys: FakeKeys;
  readonly store: DeviceStore;
  readonly token: string;
  readonly core: DevicesCore;
  readonly erased: string[];
  signedOut: number;
  /** How many times the phone was told, as the cache is wiped, that it was removed. */
  removedTold: number;
  loginsEnded: string[];
  /** The session can't sign for the moment (`session`), or no request gets through (`network`). */
  down: false | "session" | "network";
  /** Tells the core the backend refused the session's tokens, as core/auth/refusals.ts does. */
  refused(): void;
}

interface World {
  readonly w: DevicesWorld;
  readonly a: Phone;
  readonly checker: SyloCrypto;
  readonly now: () => number;
}

/** A phone's core as this-device.ts gives it one: nothing for a removed device, or once the session ended. */
function phoneOf(w: DevicesWorld, device: AppDevice, place: { readonly store: DeviceStore; readonly keys: FakeKeys }, options: PhoneOptions): Phone {
  const token = options.token;
  const listeners = new Set<() => void>();
  const erased: string[] = [];
  const made: Phone = {
    device,
    keys: place.keys,
    store: place.store,
    token,
    erased,
    signedOut: 0,
    removedTold: 0,
    loginsEnded: [],
    down: false,
    refused: () => {
      for (const listener of listeners) {
        listener();
      }
    },
    core: undefined as unknown as DevicesCore,
  };
  const source: DevicesSource = {
    device: async () => ((await removedAt(place.store, device.id)) !== undefined || !w.isLive(token) || made.down === "session" ? undefined : device.devices()),
    current: async () => device.devices(),
    target: {
      origin: ORIGIN,
      edgeOrigin: EDGE,
      backendToken: async () => {
        if (!w.isLive(token)) {
          throw new Error("unauthenticated");
        }
        return token;
      },
      fetch: (url, init) => (made.down === "network" ? Promise.reject(new Error("offline")) : w.fetch(url, init)),
    },
    store: place.store,
    platform: options.platform,
    label: () => options.label,
    erase: async (account) => {
      erased.push(account);
      await device.forget();
    },
    refusals: {
      listen: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    onErased: () => {
      made.signedOut += 1;
    },
    onRemoved: () => {
      made.removedTold += 1;
    },
    onLoginEnded: (grant) => {
      made.loginsEnded.push(grant);
    },
    now: options.now,
    ...(options.endLogin === undefined ? {} : { endLogin: options.endLogin }),
  };
  return Object.assign(made, { core: new DevicesCore(source) });
}

interface PhoneOptions {
  readonly token: string;
  readonly platform: string;
  readonly label: string;
  readonly now: () => number;
  readonly endLogin?: (grant: string) => Promise<WebLoginEnding>;
}

async function register(w: DevicesWorld, device: AppDevice, token: string, platform: "ios" | "android"): Promise<void> {
  const target = { origin: ORIGIN, backendToken: async () => token, fetch: w.fetch };
  expect(await registerDevice(target, device.id, platform, (request) => device.requestProof({ ...request, account: device.account() }))).toBe(true);
}

/** A phone that started the account, registered, and the backend and edge behind it. */
async function started(options: { readonly endLogin?: PhoneOptions["endLogin"]; readonly checks?: Parameters<typeof fakeKeys>[0] } = {}): Promise<World> {
  const now = () => START;
  const keys = fakeKeys(options.checks);
  const store = memoryStore();
  const device = await AppDevice.open(store, "staging", { now, crypto, keys });
  const checker = await crypto();
  const w = devicesWorld(checker, device.genesis, now);
  const token = w.session();
  await register(w, device, token, "ios");
  const a = phoneOf(
    w,
    device,
    { store, keys },
    { token, platform: "ios", label: A_LABEL, now, ...(options.endLogin === undefined ? {} : { endLogin: options.endLogin }) },
  );
  return { w, a, checker, now };
}

/** A second phone joining with the recovery words (backend API spec, rule 98): its head stored, kept, registered. */
async function joinWithWords(world: World, label: string, platform: "ios" | "android" = "android"): Promise<Phone> {
  const { w, a, now } = world;
  const recovery = a.device.recoveryWords();
  if (recovery === undefined) {
    throw new Error("no recovery words");
  }
  const store = memoryStore();
  const keys = fakeKeys();
  const joined = await AppDevice.join(store, "staging", { heads: [...w.heads], words: recovery.words, wrap: recovery.wrap }, { now, crypto, keys });
  if (!joined.ok) {
    throw new Error(joined.code);
  }
  const token = w.session();
  expect(await postHead({ origin: ORIGIN, backendToken: async () => token, fetch: w.fetch }, joined.joining.head)).toBe("stored");
  const device = await joined.joining.keep();
  await register(w, device, token, platform);
  return phoneOf(w, device, { store, keys }, { token, platform, label, now });
}

function byteOrder(left: Uint8Array, right: Uint8Array): number {
  for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) {
      return difference;
    }
  }
  return left.length - right.length;
}

function idOf(phone: Phone): string {
  return encodeBase64url(phone.device.id);
}

/** A session intent `phone` signs for a fresh activation, and the chain your Sylo pinned, to check it against. */
function sessionOf(world: World, phone: Phone) {
  const activation = world.checker.createActivation();
  const signed = phone.device.signSession(encodeBase64url(activation.keyObject));
  if (signed === undefined) {
    throw new Error("no session signed");
  }
  const pinned = world.w.pinned(world.w.sylo);
  if (!pinned.ok) {
    throw new Error(pinned.code);
  }
  return { intent: signed.intent, activation, chain: pinned.chain };
}

describe("the device list", () => {
  it("seals a cache slot for this device alone, and opens it only as that slot", async () => {
    const world_ = await started();
    const b = await joinWithWords(world_, B_LABEL);
    const text = new TextEncoder().encode("what the first frames show");
    const sealed = world_.a.device.sealCache("feed", text);
    expect(sealed).toBeDefined();
    expect(new TextDecoder().decode(sealed)).not.toContain("first frames");
    expect(world_.a.device.openCache("feed", sealed ?? new Uint8Array())).toEqual(text);
    // another slot, or another device of the account, opens nothing of it
    expect(world_.a.device.openCache("tasks", sealed ?? new Uint8Array())).toBeUndefined();
    expect(b.device.openCache("feed", sealed ?? new Uint8Array())).toBeUndefined();
  });

  it("lists every device with its own name and type, this one first and marked; each writes its own record, sealed, the first time", async () => {
    const world_ = await started();
    const b = await joinWithWords(world_, B_LABEL);
    await world_.a.core.refresh();
    await b.core.refresh();
    await world_.a.core.refresh();

    const listed = world_.a.core.getSnapshot();
    expect(listed.state).toBe("ready");
    expect(listed.devices).toMatchObject([
      { id: idOf(world_.a), name: A_LABEL, label: A_LABEL, platform: "ios", isThis: true, canRemove: false },
      { id: idOf(b), name: B_LABEL, label: B_LABEL, platform: "android", isThis: false, canRemove: true, isRemoving: false },
    ]);
    expect(listed.devices[1]?.lastUse).toBe(Math.floor(START / 3_600_000) * 3_600_000);
    expect(b.core.getSnapshot().devices.map((each) => [each.name, each.isThis])).toEqual([
      [B_LABEL, true],
      [A_LABEL, false],
    ]);
    // Sealed authenticated at each record's own address (the stand-in checked each envelope's context), never in the clear.
    const sealed = world_.w.records.get(`device/${idOf(b)}`)?.envelope ?? "";
    expect(new TextDecoder().decode(decodeBase64url(sealed))).not.toContain(B_LABEL);
    expect(world_.w.records.get(`device/${idOf(world_.a)}`)?.version).toBe(1);
    // The first look shows what is there as it is: no notice.
    expect(listed.notices).toEqual([]);
  });

  it("reads a label stored before the friendly names as people say it, in every device's name", async () => {
    const world_ = await started();
    await world_.a.core.refresh();
    const raw = "SM-F976U1 on samsung/q8quew/q8q:17/CP2A.260605.016/F976U1UEU3A";
    const b = await joinWithWords(world_, raw);
    await b.core.refresh();
    await world_.a.core.refresh();
    const listed = world_.a.core.getSnapshot().devices.find((each) => !each.isThis);
    expect(listed?.name).toBe("Galaxy Z Fold8 Ultra on Android 17");
    // the name a rename starts from is the same one: a person edits what they read
    expect(listed?.label).toBe("Galaxy Z Fold8 Ultra on Android 17");
  });

  it("gives a notice for a device added and a browser logged in since the last look, with End it for the login, until the person saw it", async () => {
    const ended: string[] = [];
    const answers: WebLoginEnding[] = ["kept", "ended"];
    const endLogin = async (named: string): Promise<WebLoginEnding> => {
      ended.push(named);
      return answers.shift() ?? "failed";
    };
    const world_ = await started({ endLogin });
    await world_.a.core.refresh();
    const b = await joinWithWords(world_, B_LABEL);
    await b.core.refresh();
    const grant = new Uint8Array(32).fill(7);
    world_.w.addLogin({ grant, by: world_.a.device.id, at: START, exp: START + 30 * DAY });
    const place = { country: "MX", region: "Jalisco", city: "Guadalajara" };
    const records = devicesRoutes({ origin: ORIGIN, edgeOrigin: EDGE, backendToken: async () => world_.a.token, fetch: world_.w.fetch });
    expect(
      await writeRecord(world_.a.device.devices(), records, { kind: "login", id: recordId(grant), version: 0 }, { label: "Chrome on macOS", place }),
    ).toEqual({
      ok: true,
      version: 1,
    });
    await world_.a.core.refresh();

    const { notices, logins } = world_.a.core.getSnapshot();
    expect(notices).toEqual([
      { kind: "device", id: idOf(b), name: B_LABEL, canEnd: false },
      { kind: "login", id: encodeBase64url(grant), name: "Chrome on Mac", place, at: START, canEnd: true },
    ]);
    expect(logins).toMatchObject([{ grant: encodeBase64url(grant), name: "Chrome on Mac", by: idOf(world_.a), canEnd: true, isEnding: false }]);
    world_.a.core.seen(idOf(b));
    await world_.a.core.refresh();
    expect(world_.a.core.getSnapshot().notices.map((notice) => notice.kind)).toEqual(["login"]);
    await world_.a.core.end(encodeBase64url(grant));
    expect(world_.a.core.getSnapshot().problem).toEqual({ code: "kept", line: endLine("kept") });
    await world_.a.core.end(encodeBase64url(grant));
    expect(ended).toEqual([encodeBase64url(grant), encodeBase64url(grant)]);
    expect(world_.a.loginsEnded).toContain(encodeBase64url(grant));
    expect(world_.a.core.getSnapshot().problem).toBeUndefined();
  });

  it("lists logins it can't end where the web companion's core isn't here, and says so when asked to", async () => {
    const world_ = await started();
    const grant = new Uint8Array(32).fill(3);
    world_.w.addLogin({ grant, by: world_.a.device.id, at: START, exp: START + DAY });
    await world_.a.core.refresh();
    expect(world_.a.core.getSnapshot().logins).toMatchObject([{ name: "A browser", canEnd: false }]);
    await world_.a.core.end(encodeBase64url(grant));
    expect(world_.a.core.getSnapshot().problem?.code).toBe("unavailable_here");
  });

  it("takes your Sylo's live list for last use and open logins, and reads again for a device it doesn't know", async () => {
    const world_ = await started();
    const b = await joinWithWords(world_, B_LABEL);
    const grant = new Uint8Array(32).fill(4);
    world_.w.addLogin({ grant, by: b.device.id, at: START, exp: START + DAY });
    await world_.a.core.refresh();
    const frame: DevicesFrame = {
      type: "devices",
      devices: [
        { device: idOf(world_.a), seen: START },
        { device: idOf(b), seen: START + 5000 },
      ],
      logins: [{ grant: encodeBase64url(grant), device: idOf(b), exp: START + DAY, first: START, open: 1 }],
    };
    world_.a.core.live(frame);
    const snapshot = world_.a.core.getSnapshot();
    expect(snapshot.devices.find((each) => each.id === idOf(b))?.lastUse).toBe(START + 5000);
    expect(snapshot.logins).toMatchObject([{ isOpen: true, lastUse: START }]);
    const asked = world_.w.asked.length;
    world_.a.core.live({ ...frame, devices: [...frame.devices, { device: encodeBase64url(new Uint8Array(16).fill(9)) }] });
    await world_.a.core.refresh();
    expect(world_.w.asked.slice(asked)).toContain("GET /v1/devices 200");
  });
});

describe("the list stays true", () => {
  it("keeps the last list when a read fails, whether the network is down or the session can't sign for a moment, and says so", async () => {
    const world_ = await started();
    const b = await joinWithWords(world_, B_LABEL);
    const grant = new Uint8Array(32).fill(6);
    world_.w.addLogin({ grant, by: b.device.id, at: START, exp: START + DAY });
    await world_.a.core.refresh();
    const good = world_.a.core.getSnapshot();
    expect(good.devices).toHaveLength(2);
    expect(good.logins).toHaveLength(1);
    for (const down of ["network", "session"] as const) {
      world_.a.down = down;
      await world_.a.core.refresh();
      const kept = world_.a.core.getSnapshot();
      expect(kept.state).toBe("ready");
      expect(kept.devices).toEqual(good.devices);
      expect(kept.logins).toEqual(good.logins);
      expect(kept.problem?.line).toContain("what this device saw last");
    }
    world_.a.down = false;
    await world_.a.core.refresh();
    expect(world_.a.core.getSnapshot().problem).toBeUndefined();
  });

  it("is unavailable, not empty, only when it never read a list", async () => {
    const world_ = await started();
    world_.a.down = "session";
    await world_.a.core.refresh();
    expect(world_.a.core.getSnapshot()).toMatchObject({ state: "unavailable", devices: [] });
  });

  it("drops a login this device ended at once, before the backend's row says it ended", async () => {
    const ended: WebLoginEnding[] = ["ended"];
    const world_ = await started({ endLogin: async () => ended[0] ?? "failed" });
    const b = await joinWithWords(world_, B_LABEL);
    const grant = new Uint8Array(32).fill(7);
    world_.w.addLogin({ grant, by: b.device.id, at: START, exp: START + DAY });
    await world_.a.core.refresh();
    expect(world_.a.core.getSnapshot().logins[0]?.ended).toBeUndefined();
    await world_.a.core.end(encodeBase64url(grant));
    expect(world_.a.core.getSnapshot().logins).toMatchObject([{ ended: { how: "cancelled" }, canEnd: false, isEnding: false }]);
    // an ending that did not go leaves the login on
    const other = new Uint8Array(32).fill(8);
    world_.w.addLogin({ grant: other, by: b.device.id, at: START, exp: START + DAY });
    ended[0] = "failed";
    await world_.a.core.end(encodeBase64url(other));
    expect(world_.a.core.getSnapshot().logins.find((login) => login.grant === encodeBase64url(other))?.ended).toBeUndefined();
  });

  it("ends several logins in turn, and says the first that did not end after the list is read, undoing none that did", async () => {
    const answers = new Map<string, WebLoginEnding>();
    const asked: string[] = [];
    const world_ = await started({
      endLogin: async (named) => {
        asked.push(named);
        return answers.get(named) ?? "failed";
      },
    });
    const b = await joinWithWords(world_, B_LABEL);
    const grants = [11, 12, 13].map((byte) => new Uint8Array(32).fill(byte));
    for (const grant of grants) {
      world_.w.addLogin({ grant, by: b.device.id, at: START, exp: START + DAY });
    }
    const [one, two, three] = grants.map((grant) => encodeBase64url(grant));
    if (one === undefined || two === undefined || three === undefined) {
      throw new Error("three grants");
    }
    answers.set(one, "ended");
    answers.set(two, "kept");
    answers.set(three, "ended");
    await world_.a.core.refresh();
    await world_.a.core.endAll([one, two, three]);
    expect(asked).toEqual([one, two, three]);
    const { logins, problem } = world_.a.core.getSnapshot();
    expect(problem).toEqual({ code: "kept", line: endLine("kept") });
    expect(logins.find((login) => login.grant === one)?.ended).toMatchObject({ how: "cancelled" });
    expect(logins.find((login) => login.grant === three)?.ended).toMatchObject({ how: "cancelled" });
    expect(logins.find((login) => login.grant === two)?.ended).toBeUndefined();
    // all of them ending leaves no problem
    answers.set(two, "ended");
    await world_.a.core.endAll([two]);
    expect(world_.a.core.getSnapshot().problem).toBeUndefined();
  });

  it("shows a login ended on another device when your Sylo's list says so, and a device removed there when it says that", async () => {
    const world_ = await started();
    const b = await joinWithWords(world_, B_LABEL);
    const c = await joinWithWords(world_, "Galaxy S26 on Android 17");
    const grant = new Uint8Array(32).fill(9);
    world_.w.addLogin({ grant, by: b.device.id, at: START, exp: START + DAY });
    await c.core.refresh();
    await b.core.refresh();
    await world_.a.core.refresh();
    expect(c.core.getSnapshot().devices).toHaveLength(3);
    expect(c.core.getSnapshot().logins[0]?.ended).toBeUndefined();

    const [mine, theirs, third] = [{ device: idOf(world_.a) }, { device: idOf(b) }, { device: idOf(c) }];
    const everyone = [mine, theirs, third];
    const login = { grant: encodeBase64url(grant), device: idOf(b), exp: START + DAY, first: START, open: 0 };
    c.core.live({ type: "devices", devices: everyone, logins: [{ ...login, last: START, ended: START + 5000, reason: "ended" }] });
    expect(c.core.getSnapshot().logins).toMatchObject([{ ended: { at: START + 5000, how: "ended" }, canEnd: false }]);

    await world_.a.core.remove(idOf(b));
    c.core.live({ type: "devices", devices: [mine, third], logins: [] });
    await vi.waitFor(() => expect(c.core.getSnapshot().devices.map((each) => each.id)).toEqual([idOf(c), idOf(world_.a)]));
  });

  it("serves a read asked for while one waits its turn with that read", async () => {
    const world_ = await started();
    await world_.a.core.refresh();
    const before = world_.w.asked.filter((each) => each.startsWith("GET /v1/devices")).length;
    await Promise.all([world_.a.core.refresh(), world_.a.core.refresh(), world_.a.core.refresh()]);
    expect(world_.w.asked.filter((each) => each.startsWith("GET /v1/devices")).length - before).toBe(1);
    await world_.a.core.refresh();
    expect(world_.w.asked.filter((each) => each.startsWith("GET /v1/devices")).length - before).toBe(2);
  });
});

describe("a Chrome linked to your Sylo", () => {
  async function linked() {
    const world_ = await started();
    await world_.a.core.refresh();
    const grant = new Uint8Array(32).fill(8);
    const hour = Math.floor(START / 3_600_000) * 3_600_000;
    // set up an hour before it was used: the backend only keeps the hour its companion session was made
    world_.w.addLogin({ grant, by: world_.a.device.id, at: START - 40 * 60_000, exp: START + 7 * DAY, kind: "hands", seen: hour - 3_600_000 });
    const records = devicesRoutes({ origin: ORIGIN, edgeOrigin: EDGE, backendToken: async () => world_.a.token, fetch: world_.w.fetch });
    await writeRecord(world_.a.device.devices(), records, { kind: "login", id: recordId(grant), version: 0 }, { label: "Work Mac" });
    await world_.a.core.refresh();
    return { world: world_, grant: encodeBase64url(grant), hour };
  }

  it("is named for its computer, and is not announced as a browser logged in when this phone approved it", async () => {
    const { world: world_, grant } = await linked();
    const { logins, notices } = world_.a.core.getSnapshot();
    expect(logins).toMatchObject([{ grant, name: "Chrome on Work Mac", isChrome: true }]);
    expect(notices).toEqual([]);
  });

  it("is still announced when another of the person's devices approved it", async () => {
    const world_ = await started();
    await world_.a.core.refresh();
    const b = await joinWithWords(world_, B_LABEL);
    await b.core.refresh();
    const grant = new Uint8Array(32).fill(9);
    world_.w.addLogin({ grant, by: b.device.id, at: START, exp: START + DAY, kind: "hands" });
    await world_.a.core.refresh();
    expect(world_.a.core.getSnapshot().notices.map((notice) => notice.kind)).toContain("login");
  });

  it("is last used when its link was: now while connected, then when it went quiet, not the hour it was set up", async () => {
    const { world: world_, grant, hour } = await linked();
    const link = { hostId: grant, platform: "chrome", linkedAt: START - 40 * 60_000 } as const;
    expect(world_.a.core.getSnapshot().logins[0]?.lastUse).toBe(hour - 3_600_000);
    world_.a.core.hosts([{ ...link, state: "ready", since: START - 30 * 60_000 }]);
    expect(world_.a.core.getSnapshot().logins[0]?.lastUse).toBe(START);
    world_.a.core.hosts([{ ...link, state: "offline", since: START - 5 * 60_000 }]);
    expect(world_.a.core.getSnapshot().logins[0]?.lastUse).toBe(START - 5 * 60_000);
  });

  it("is not told again of a host listing that says what the list already read (a host's `acting` token changes with each request it serves)", async () => {
    const { world: world_, grant } = await linked();
    const link = { hostId: grant, platform: "chrome", linkedAt: START - 40 * 60_000, state: "ready", since: START - 30 * 60_000 } as const;
    world_.a.core.hosts([link]);
    let told = 0;
    const stop = world_.a.core.subscribe(() => {
      told += 1;
    });
    const was = world_.a.core.getSnapshot();
    for (const acting of ["a".repeat(32), "b".repeat(32), "c".repeat(32)]) {
      world_.a.core.hosts([{ ...link, ...{ acting } }]);
    }
    expect(told).toBe(0);
    expect(world_.a.core.getSnapshot()).toBe(was);
    // a change of what it reads still reaches the screens
    world_.a.core.hosts([{ ...link, state: "offline", since: START }]);
    expect(told).toBe(1);
    stop();
  });

  it("takes another host's entry for nothing of its own", async () => {
    const { world: world_, grant, hour } = await linked();
    const link = { hostId: grant, platform: "chrome", linkedAt: START - 40 * 60_000 } as const;
    world_.a.core.hosts([{ ...link, hostId: encodeBase64url(new Uint8Array(32).fill(1)), state: "ready", since: START }]);
    world_.a.core.hosts([]);
    expect(world_.a.core.getSnapshot().logins[0]?.lastUse).toBe(hour - 3_600_000);
  });

  it("keeps the last use of its link when the link is gone, never falling back to the hour it was set up", async () => {
    const { world: world_, grant, hour } = await linked();
    const link = { hostId: grant, platform: "chrome", linkedAt: START - 40 * 60_000 } as const;
    // connected, then ended: the link is gone from your Sylo's hosts, and the row is still last used when it was last connected
    world_.a.core.hosts([{ ...link, state: "ready", since: START - 30 * 60_000 }]);
    world_.a.core.hosts([]);
    expect(world_.a.core.getSnapshot().logins[0]?.lastUse).toBe(START);
    // quiet for a while, then ended: last used when it went quiet
    world_.a.core.hosts([{ ...link, state: "offline", since: START - 5 * 60_000 }]);
    world_.a.core.hosts([]);
    expect(world_.a.core.getSnapshot().logins[0]?.lastUse).toBe(START - 5 * 60_000);
    expect(world_.a.core.getSnapshot().logins[0]?.lastUse).toBeGreaterThan(hour - 3_600_000);
  });

  it("is last used when it ended, for a Chrome the phone did not watch end, and not when it expired", async () => {
    const world_ = await started();
    await world_.a.core.refresh();
    const hour = Math.floor(START / 3_600_000) * 3_600_000;
    const left = new Uint8Array(32).fill(5);
    const lapsed = new Uint8Array(32).fill(6);
    world_.w.addLogin({
      grant: left,
      by: world_.a.device.id,
      at: START - 40 * 60_000,
      exp: START + 7 * DAY,
      kind: "hands",
      seen: hour - 3_600_000,
      ended: START - 2 * 60_000,
      end: "cancelled",
    });
    world_.w.addLogin({ grant: lapsed, by: world_.a.device.id, at: START - 9 * DAY, exp: START - 2 * DAY, kind: "hands", seen: hour - 3_600_000 });
    await world_.a.core.refresh();
    const byGrant = new Map(world_.a.core.getSnapshot().logins.map((login) => [login.grant, login]));
    expect(byGrant.get(encodeBase64url(left))?.lastUse).toBe(START - 2 * 60_000);
    expect(byGrant.get(encodeBase64url(lapsed))?.lastUse).toBe(hour - 3_600_000);
  });

  it("follows your Sylo's hosts through the chat's connection", async () => {
    const { world: world_, grant } = await linked();
    let listener: () => void = () => undefined;
    let hosts: readonly { hostId: string; platform: "chrome"; state: "ready" | "offline"; since: number; linkedAt: number }[] = [];
    const chat = {
      devices: undefined,
      onDevices: () => () => undefined,
      subscribe: (each: () => void) => {
        listener = each;
        return () => undefined;
      },
      getSnapshot: () => ({ hosts }),
    };
    const unlink = linkDevices(chat as never, world_.a.core);
    hosts = [{ hostId: grant, platform: "chrome", state: "ready", since: START - 60_000, linkedAt: START - 3_600_000 }];
    listener();
    expect(world_.a.core.getSnapshot().logins[0]?.lastUse).toBe(START);
    unlink();
  });
});

describe("renaming a device or a browser", () => {
  const Place = { country: "MX", region: "Jalisco", city: "Guadalajara" };
  const routesOf = (world_: World) => devicesRoutes({ origin: ORIGIN, edgeOrigin: EDGE, backendToken: async () => world_.a.token, fetch: world_.w.fetch });

  /** Phone A, phone B (its record written by A with a place), and a Chrome A approved, all read. */
  async function renamable() {
    const world_ = await started();
    const b = await joinWithWords(world_, B_LABEL);
    const routes = routesOf(world_);
    expect(await writeRecord(world_.a.device.devices(), routes, { kind: "device", id: idOf(b), version: 0 }, { label: B_LABEL, place: Place })).toEqual({
      ok: true,
      version: 1,
    });
    const grant = new Uint8Array(32).fill(8);
    world_.w.addLogin({ grant, by: world_.a.device.id, at: START - 40 * 60_000, exp: START + 7 * DAY, kind: "hands" });
    await writeRecord(world_.a.device.devices(), routes, { kind: "login", id: recordId(grant), version: 0 }, { label: "Work Mac", place: Place });
    await world_.a.core.refresh();
    return { world: world_, b, routes, grant: encodeBase64url(grant) };
  }

  const stored = async (world_: World, routes: ReturnType<typeof routesOf>, kind: "device" | "login", id: string) => {
    const read = await readRecords(world_.a.device.devices(), routes, kind);
    return read.ok ? read.value.find((record) => record.id === id) : undefined;
  };

  it("writes a device's record again at the next version with the new label and the place it had, and the list says the new name at once", async () => {
    const { world: world_, b, routes } = await renamable();
    expect(await world_.a.core.rename({ kind: "device", id: idOf(b) }, "Kitchen Pixel")).toEqual({ ok: true });
    expect(await stored(world_, routes, "device", idOf(b))).toMatchObject({ version: 2, names: { label: "Kitchen Pixel", place: Place } });
    expect(world_.a.core.getSnapshot().devices.find((each) => each.id === idOf(b))).toMatchObject({
      name: "Kitchen Pixel",
      label: "Kitchen Pixel",
      place: Place,
    });
    // and it stays so when the list is read again from the backend
    await world_.a.core.refresh();
    expect(world_.a.core.getSnapshot().devices.find((each) => each.id === idOf(b))?.name).toBe("Kitchen Pixel");
  });

  it("keeps the computer a device's record names through a rename, and lists it", async () => {
    const world_ = await started();
    const b = await joinWithWords(world_, B_LABEL);
    const routes = routesOf(world_);
    const machine = "machine-bison";
    await writeRecord(world_.a.device.devices(), routes, { kind: "device", id: idOf(b), version: 0 }, { label: "Sylo on Mac", place: Place, machine });
    await world_.a.core.refresh();
    expect(world_.a.core.getSnapshot().devices.find((each) => each.id === idOf(b))?.machine).toBe(machine);
    expect(await world_.a.core.rename({ kind: "device", id: idOf(b) }, "Bison")).toEqual({ ok: true });
    expect(await stored(world_, routes, "device", idOf(b))).toMatchObject({ version: 2, names: { label: "Bison", place: Place, machine } });
    await world_.a.core.refresh();
    expect(world_.a.core.getSnapshot().devices.find((each) => each.id === idOf(b))).toMatchObject({ name: "Bison", machine });
  });

  it("writes the computer into this device's own record once, and writes nothing more when the record already says it", async () => {
    const world_ = await started();
    const routes = routesOf(world_);
    const mine = idOf(world_.a);
    const machine = "machine-bison";
    // before the first read there is no record to write into: it is for the caller to try again
    expect(await world_.a.core.reportMachine(machine)).toBe(false);
    await world_.a.core.refresh();
    expect(await world_.a.core.reportMachine("not an id!")).toBe(false);
    expect(await world_.a.core.reportMachine(machine)).toBe(true);
    const written = await stored(world_, routes, "device", mine);
    expect(written?.names).toMatchObject({ machine });
    expect(world_.a.core.getSnapshot().devices.find((each) => each.id === mine)).toMatchObject({ isThis: true, machine });
    expect(await world_.a.core.reportMachine(machine)).toBe(true);
    expect((await stored(world_, routes, "device", mine))?.version).toBe(written?.version);
    // the label it had stays, and a different computer replaces the old one
    expect(await world_.a.core.reportMachine("machine-studio")).toBe(true);
    expect((await stored(world_, routes, "device", mine))?.names).toMatchObject({ label: written?.names.label, machine: "machine-studio" });
  });

  it("reads a machine that isn't an id as none, and still opens the record", () => {
    expect(namesOf({ label: "Sylo on Mac", machine: "not an id!" })).toEqual({ label: "Sylo on Mac" });
    expect(namesOf({ label: "Sylo on Mac", machine: 7 })).toEqual({ label: "Sylo on Mac" });
    expect(namesOf({ label: "Sylo on Mac", machine: "machine-bison" })).toEqual({ label: "Sylo on Mac", machine: "machine-bison" });
    expect(namesOf({ label: "", machine: "machine-bison" })).toBeUndefined();
  });

  it("renames this device too, and trims what was typed", async () => {
    const { world: world_ } = await renamable();
    expect(await world_.a.core.rename({ kind: "device", id: idOf(world_.a) }, "  My phone \n".trimEnd())).toEqual({ ok: true });
    expect(world_.a.core.getSnapshot().devices[0]).toMatchObject({ isThis: true, name: "My phone" });
  });

  it("renames a Chrome's login record, so it is Chrome on the new name, and rewrites no grant: the login's own facts do not move", async () => {
    const { world: world_, routes, grant } = await renamable();
    const before = world_.a.core.getSnapshot().logins[0];
    expect(before).toMatchObject({ name: "Chrome on Work Mac", isChrome: true, canRename: true });
    const asked = world_.w.asked.length;
    expect(await world_.a.core.rename({ kind: "login", id: grant }, "Studio Mac")).toEqual({ ok: true });
    // the only thing sent is the record's changeset: no grant, no head, no approval
    expect(world_.w.asked.slice(asked)).toEqual(["POST /v1/changesets 200"]);
    expect(await stored(world_, routes, "login", grant)).toMatchObject({ version: 2, names: { label: "Studio Mac", place: Place } });
    const after = world_.a.core.getSnapshot().logins[0];
    expect(after).toMatchObject({ name: "Chrome on Studio Mac", label: "Studio Mac", place: Place });
    expect({ at: after?.at, exp: after?.exp, by: after?.by, grant: after?.grant }).toEqual({
      at: before?.at,
      exp: before?.exp,
      by: before?.by,
      grant: before?.grant,
    });
  });

  describe("a web login that says which computer it runs on (rule 1103)", () => {
    /** A web login of B whose record carries the label its browser wrote, read by A. */
    async function webLogin(label: string) {
      const base = await renamable();
      const grant = new Uint8Array(32).fill(6);
      base.world.w.addLogin({ grant, by: base.b.device.id, at: START - 60_000, exp: START + 7 * DAY });
      await writeRecord(base.world.a.device.devices(), base.routes, { kind: "login", id: recordId(grant), version: 0 }, { label, place: Place });
      await base.world.a.core.refresh();
      const id = encodeBase64url(grant);
      const frame = (extra: { machine?: string; computer?: string }): DevicesFrame => ({
        type: "devices",
        devices: [{ device: idOf(base.world.a) }, { device: idOf(base.b) }],
        logins: [{ grant: id, device: idOf(base.b), exp: START + 7 * DAY, first: START, open: 1, ...extra }],
      });
      return { ...base, id, frame };
    }
    const loginOf = (world_: World, id: string) => world_.a.core.getSnapshot().logins.find((login) => login.grant === id);

    it("is written into its sealed record with the computer's id and name, and its label becomes Chrome on that computer", async () => {
      const { world: world_, routes, id, frame } = await webLogin("Chrome on macOS");
      world_.a.core.live(frame({ machine: "Mac_Bison-1", computer: "Bison" }));
      await vi.waitFor(() => expect(loginOf(world_, id)).toMatchObject({ name: "Chrome on Bison", machine: "Mac_Bison-1" }));
      expect(await stored(world_, routes, "login", id)).toMatchObject({
        version: 2,
        names: { label: "Chrome on Bison", machine: "Mac_Bison-1", computer: "Bison", place: Place },
      });
      // told again, it writes nothing more
      const asked = world_.w.asked.length;
      world_.a.core.live(frame({ machine: "Mac_Bison-1", computer: "Bison" }));
      await world_.a.core.refresh();
      expect(world_.w.asked.slice(asked).filter((line) => line.startsWith("POST /v1/changesets"))).toEqual([]);
    });

    it("never lets a computer's name replace what the person named it: their rename always wins", async () => {
      const { world: world_, routes, id, frame } = await webLogin("Chrome on macOS");
      world_.a.core.live(frame({ machine: "Mac_Bison-1", computer: "Bison" }));
      await vi.waitFor(() => expect(loginOf(world_, id)?.name).toBe("Chrome on Bison"));
      expect(await world_.a.core.rename({ kind: "login", id }, "Jack's desk")).toEqual({ ok: true });
      expect(await stored(world_, routes, "login", id)).toMatchObject({
        names: { label: "Jack's desk", own: true, machine: "Mac_Bison-1", computer: "Bison" },
      });
      world_.a.core.live(frame({ machine: "Mac_Bison-1", computer: "Bison Pro" }));
      await vi.waitFor(async () => expect(await stored(world_, routes, "login", id)).toMatchObject({ names: { computer: "Bison Pro" } }));
      expect(await stored(world_, routes, "login", id)).toMatchObject({ names: { label: "Jack's desk", own: true, machine: "Mac_Bison-1" } });
      expect(loginOf(world_, id)?.name).toBe("Jack's desk");
    });

    it("leaves a label a person typed before this existed, and a browser that says no name keeps today's label", async () => {
      const typed = await webLogin("Studio Mac");
      typed.world.a.core.live(typed.frame({ machine: "Mac_Bison-1", computer: "Bison" }));
      await vi.waitFor(() => expect(loginOf(typed.world, typed.id)).toMatchObject({ machine: "Mac_Bison-1" }));
      expect(loginOf(typed.world, typed.id)?.name).toBe("Studio Mac");
      const bare = await webLogin("Chrome on macOS");
      bare.world.a.core.live(bare.frame({ machine: "Mac_Bison-1" }));
      await vi.waitFor(() => expect(loginOf(bare.world, bare.id)).toMatchObject({ machine: "Mac_Bison-1" }));
      expect(loginOf(bare.world, bare.id)?.name).toBe("Chrome on Mac");
    });
  });

  it("tells the device the name each Chrome link's record carries, when it reads and after a rename, so what it shows follows", async () => {
    const { world: world_, grant } = await renamable();
    const told: ReadonlyMap<string, string>[] = [];
    const real = world_.a.device.devices.bind(world_.a.device);
    vi.spyOn(world_.a.device, "devices").mockImplementation(() => ({
      ...real(),
      chromeNames: (names) => {
        told.push(names);
      },
    }));
    await world_.a.core.refresh();
    expect(told.at(-1)).toEqual(new Map([[grant, "Work Mac"]]));
    expect(await world_.a.core.rename({ kind: "login", id: grant }, "Studio Mac")).toEqual({ ok: true });
    expect(told.at(-1)).toEqual(new Map([[grant, "Studio Mac"]]));
    // A device's own rename is no Chrome's: the names told stay the Chrome links'.
    expect(await world_.a.core.rename({ kind: "device", id: idOf(world_.a) }, "My phone")).toEqual({ ok: true });
    expect(told.at(-1)).toEqual(new Map([[grant, "Studio Mac"]]));
  });

  it("writes a record at version 0 for a device that has none yet", async () => {
    const world_ = await started();
    const b = await joinWithWords(world_, B_LABEL);
    await world_.a.core.refresh();
    const routes = routesOf(world_);
    expect(await stored(world_, routes, "device", idOf(b))).toBeUndefined();
    expect(await world_.a.core.rename({ kind: "device", id: idOf(b) }, "Pixel")).toEqual({ ok: true });
    expect(await stored(world_, routes, "device", idOf(b))).toMatchObject({ version: 1, names: { label: "Pixel" } });
  });

  it("refuses a name that is empty, blank, over 64 code points or holds a control character, before anything is written", async () => {
    const { world: world_, b } = await renamable();
    const asked = world_.w.asked.length;
    const breaks = ["\n", "\u0007", "\t", "\u2028"].map((mark) => `a${mark}b`);
    for (const bad of ["", "   ", "x".repeat(65), ...breaks]) {
      const result = await world_.a.core.rename({ kind: "device", id: idOf(b) }, bad);
      expect(result).toMatchObject({ ok: false, code: "invalid" });
    }
    expect(world_.w.asked.slice(asked)).toEqual([]);
    expect(world_.a.core.getSnapshot().devices.find((each) => each.id === idOf(b))?.name).toBe(B_LABEL);
    // 64 code points are fine, counted as code points and not as UTF-16 units
    expect(await world_.a.core.rename({ kind: "device", id: idOf(b) }, "🙂".repeat(64))).toEqual({ ok: true });
  });

  it("refuses what the list does not hold, without a write", async () => {
    const { world: world_ } = await renamable();
    const asked = world_.w.asked.length;
    expect(await world_.a.core.rename({ kind: "device", id: encodeBase64url(new Uint8Array(16).fill(5)) }, "Ghost")).toMatchObject({
      ok: false,
      code: "not_listed",
    });
    expect(await world_.a.core.rename({ kind: "login", id: encodeBase64url(new Uint8Array(32).fill(5)) }, "Ghost")).toMatchObject({
      ok: false,
      code: "not_listed",
    });
    expect(world_.w.asked.slice(asked)).toEqual([]);
  });

  it("reads a record another device moved first, and writes the new name over what it says now, once, keeping its other facts", async () => {
    const { world: world_, b, routes } = await renamable();
    // another device writes it first, with the computer it is: this one still holds version 1, which doesn't say it
    const machine = "machine-bison";
    const moved = { label: "Their name", place: Place, machine };
    expect(await writeRecord(world_.a.device.devices(), routes, { kind: "device", id: idOf(b), version: 1 }, moved)).toEqual({ ok: true, version: 2 });
    const asked = world_.w.asked.length;
    expect(await world_.a.core.rename({ kind: "device", id: idOf(b) }, "Mine")).toEqual({ ok: true });
    expect(world_.w.asked.slice(asked)).toEqual(["POST /v1/changesets 409 version_conflict", "GET /v1/records/{scope}/{kind} 200", "POST /v1/changesets 200"]);
    expect(await stored(world_, routes, "device", idOf(b))).toEqual({ id: idOf(b), version: 3, names: { label: "Mine", place: Place, machine } });
    expect(world_.a.core.getSnapshot().devices.find((each) => each.id === idOf(b))).toMatchObject({ name: "Mine", machine });
  });

  it("writes the computer into its own record as it is now, when another device renamed it since the read", async () => {
    const { world: world_, routes } = await renamable();
    const mine = idOf(world_.a);
    const kept = await stored(world_, routes, "device", mine);
    expect(
      await writeRecord(world_.a.device.devices(), routes, { kind: "device", id: mine, version: kept?.version ?? 0 }, { label: "Renamed elsewhere" }),
    ).toMatchObject({
      ok: true,
    });
    expect(await world_.a.core.reportMachine("machine-bison")).toBe(true);
    expect((await stored(world_, routes, "device", mine))?.names).toEqual({ label: "Renamed elsewhere", machine: "machine-bison" });
  });

  it("writes this device's own label over a deletion only once no move back may bring the record back", async () => {
    const world_ = await started();
    const { w, a } = world_;
    // the backend's newest is a deletion, which may be a move's: no live record is listed, and nothing the device sees says whose it is
    w.records.set(`device/${idOf(a)}`, { version: 3, envelope: undefined });
    const posts = (from: number) => w.asked.slice(from).filter((each) => each.startsWith("POST /v1/changesets"));
    // the cloud's word still counts a record set aside, as after this account's move back: taken as it is, written over by nothing
    a.core.reach({ where: "cloud", state: "offline", channel: "none", back: { at: 1, package: "BQUFBQUFBQUFBQUFBQUFBQ", left: 0, aside: 1 } });
    let asked = w.asked.length;
    await a.core.refresh();
    expect(w.records.get(`device/${idOf(a)}`)).toEqual({ version: 3, envelope: undefined });
    expect(posts(asked)).toEqual(["POST /v1/changesets 409 version_conflict"]);
    expect(await a.core.rename({ kind: "device", id: idOf(a) }, "My phone")).toMatchObject({ ok: false, code: "unavailable_here" });
    expect(w.records.get(`device/${idOf(a)}`)).toEqual({ version: 3, envelope: undefined });
    // and while it puts back
    a.core.reach({ where: "cloud", state: "offline", channel: "none", steps: { stage: "putting_back", at: 1, taken: "move", left: 1, aside: 0 } });
    asked = w.asked.length;
    await a.core.refresh();
    expect(posts(asked)).toEqual(["POST /v1/changesets 409 version_conflict"]);
    // none may: an ordinary deletion (an old delete, a device removed and enrolled again) is written over at the version after it
    a.core.reach({ where: "cloud", state: "offline", channel: "none", back: { at: 1, package: "BQUFBQUFBQUFBQUFBQUFBQ", left: 0, aside: 0 } });
    await a.core.refresh();
    expect(w.records.get(`device/${idOf(a)}`)?.version).toBe(4);
    expect(a.core.getSnapshot().devices.find((each) => each.isThis)).toMatchObject({ name: A_LABEL });
  });

  it("takes the record as it is when it already says the computer, after another device moved it since the read", async () => {
    const { world: world_, routes } = await renamable();
    const mine = idOf(world_.a);
    const kept = await stored(world_, routes, "device", mine);
    const written = { label: "Renamed elsewhere", machine: "machine-bison" };
    expect(await writeRecord(world_.a.device.devices(), routes, { kind: "device", id: mine, version: kept?.version ?? 0 }, written)).toMatchObject({
      ok: true,
    });
    const asked = world_.w.asked.length;
    expect(await world_.a.core.reportMachine("machine-bison")).toBe(true);
    expect(world_.w.asked.slice(asked).filter((each) => each.startsWith("POST"))).toEqual(["POST /v1/changesets 409 version_conflict"]);
    expect(world_.a.core.getSnapshot().devices.find((each) => each.id === mine)).toMatchObject({ name: "Renamed elsewhere", machine: "machine-bison" });
  });

  it("gives up with a sentence after a second conflict, and changes nothing on the list", async () => {
    const { world: world_, b } = await renamable();
    // every changeset hits a newer version: the backend always has one more
    const real = world_.w.fetch;
    let bump = 10;
    const racing: typeof real = async (input, init) => {
      if (input.endsWith("/v1/changesets") && init?.method === "POST") {
        bump += 1;
        return new Response(JSON.stringify({ error: "version_conflict", conflicts: [{ scope: "core", kind: "device", id: idOf(b), version: bump }] }), {
          status: 409,
          headers: { "content-type": "application/json" },
        });
      }
      return real(input, init);
    };
    const w2 = { ...world_, w: { ...world_.w, fetch: racing } } as World;
    const phone = phoneOf(
      w2.w,
      world_.a.device,
      { store: world_.a.store, keys: world_.a.keys },
      { token: world_.a.token, platform: "ios", label: A_LABEL, now: world_.now },
    );
    await phone.core.refresh();
    const result = await phone.core.rename({ kind: "device", id: idOf(b) }, "Never");
    expect(result).toMatchObject({ ok: false });
    expect(phone.core.getSnapshot().devices.find((each) => each.id === idOf(b))?.name).toBe(B_LABEL);
  });
});

describe("removing a device", () => {
  it("asks for the person's presence, and the backend and both objects take the head: the device's registration, sessions, logins and record go", async () => {
    const world_ = await started();
    const { w, a } = world_;
    const b = await joinWithWords(world_, B_LABEL);
    await b.core.refresh();
    const grant = new Uint8Array(32).fill(5);
    w.addLogin({ grant, by: b.device.id, at: START, exp: START + DAY });
    await a.core.refresh();
    // Your Sylo and the per-person object pinned only the genesis: the device sends them the head that added B first.
    expect(w.sylo.heads).toHaveLength(1);

    await a.core.remove(idOf(b));
    expect(a.keys.prompts).toEqual([removalPrompt()]);
    expect(w.heads).toHaveLength(3);
    const opened = world_.checker.openChain({ heads: [...w.heads], pinned: null });
    expect(opened.ok && opened.chain.last().devices.map((entry) => encodeBase64url(entry.id))).toEqual([idOf(a)]);
    const statement = world_.checker.decodeObject("bundle", w.heads[2] ?? new Uint8Array());
    const change = statement.ok ? world_.checker.decodeObject("device-change", (statement.object.ext as { change: Uint8Array }).change) : statement;
    expect(change).toMatchObject({ ok: true, object: { remove: b.device.id, seq: 2 } });
    // The backend (rule 140): the registration and its sessions gone, the logins it approved ended as removed.
    expect(w.registrations.has(idOf(b))).toBe(false);
    expect(w.isLive(b.token)).toBe(false);
    expect(w.logins).toMatchObject([{ end: "removed", ended: START }]);
    // Both objects pin it, the heads before it sent first (rule 22).
    expect(w.sylo.heads).toHaveLength(3);
    expect(w.keyrelease.heads).toHaveLength(3);
    expect(w.asked.filter((each) => each.startsWith("POST /v1/cancel"))).toEqual([
      "POST /v1/cancel/{account} 400 cancel_refused",
      "POST /v1/cancel/{account} 200",
      "POST /v1/cancel/{account} 200",
    ]);
    // Its record is deleted, and the list shows the device gone and the login ended.
    expect(w.records.get(`device/${idOf(b)}`)?.envelope).toBeUndefined();
    const snapshot = a.core.getSnapshot();
    expect(snapshot.devices.map((each) => each.id)).toEqual([idOf(a)]);
    expect(snapshot.logins).toMatchObject([{ ended: { at: START, how: "removed" }, canEnd: false }]);
    // A computer's grant that ended with the device that approved it is told on, so no view is offered to it any more.
    expect(a.loginsEnded).toContain(encodeBase64url(grant));
    // done, and said plainly: a removed phone keeps the account's keys, so a lost one isn't locked out yet
    expect(snapshot.problem).toEqual({ code: "keeps_keys", line: removalLine("keeps_keys") });
    expect(snapshot.problem?.line).toContain("doesn't lock it out yet");
    expect(a.device.headsAfter(1)).toEqual([w.heads[2]]);
  });

  it("leaves a removed device unable to open a session, sign an intent or read history", async () => {
    const world_ = await started();
    const b = await joinWithWords(world_, B_LABEL);
    await b.core.refresh();
    const before = sessionOf(world_, b);
    // Your Sylo learns of B's head when B proves a connection naming it: it takes B's sessions before the removal.
    world_.w.sylo.heads.push(...world_.w.heads.slice(1));
    const control = world_.w.pinned(world_.w.sylo);
    expect(
      control.ok && control.chain.verifyIntent({ intent: before.intent, now: START, as: "activation", activation: before.activation.id, cancelled: [] }),
    ).toMatchObject({
      ok: true,
    });
    await world_.a.core.refresh();
    await world_.a.core.remove(idOf(b));

    const after = sessionOf(world_, b);
    const verify = (as: "activation" | "reader") =>
      after.chain.verifyIntent({ intent: after.intent, now: START, as, activation: after.activation.id, cancelled: [] });
    expect(verify("activation")).toEqual({ ok: false, code: "unknown_key" });
    expect(verify("reader")).toEqual({ ok: false, code: "unknown_key" });
    // Its sessions ended at the backend: nothing it asks for is served, its history included.
    const asked = devicesRoutes({ origin: ORIGIN, edgeOrigin: EDGE, backendToken: async () => b.token, fetch: world_.w.fetch });
    expect(await asked.records("device")).toEqual({ ok: false, code: "unauthenticated" });
    expect(await asked.chain()).toEqual({ ok: false, code: "unauthenticated" });
  });

  it("the removed phone sees it through the edge once its session ended, sends nothing more, and erases its keys only when told", async () => {
    const world_ = await started();
    const b = await joinWithWords(world_, B_LABEL);
    await b.core.refresh();
    await world_.a.core.refresh();
    await world_.a.core.remove(idOf(b));

    // A refusal of its session's tokens is its cue: the per-person object's heads, which take no session, show the removal.
    b.refused();
    await b.core.refresh();
    const seen = b.core.getSnapshot();
    expect(seen).toMatchObject({ state: "removed", removed: { at: START, isErased: false }, devices: [] });
    expect(await removedAt(b.store, b.device.id)).toBe(START);
    expect(b.removedTold).toBe(1);
    expect(world_.w.asked).toContain("GET /v1/heads/{account} 200");
    // Until the person says so its keys stay: the one holding it may be the person.
    expect(await b.store.get(DEVICE_KEY)).toBeDefined();
    expect(b.erased).toEqual([]);
    await b.core.eraseRemoved();
    expect(b.erased).toEqual([encodeBase64url(b.device.account())]);
    expect(await b.store.get(DEVICE_KEY)).toBeUndefined();
    expect(b.core.getSnapshot().removed).toEqual({ at: START, isErased: true });
    expect(b.signedOut).toBe(1);
    // erasing a phone already known removed doesn't tell it again
    expect(b.removedTold).toBe(1);
    expect(await removedAt(b.store, b.device.id)).toBeUndefined();
  });

  it("hears, through the chat, your Sylo's live list and the removal it tells this phone, and stops listening when unlinked", async () => {
    const world_ = await started();
    const b = await joinWithWords(world_, B_LABEL);
    await b.core.refresh();
    const listeners = new Set<(event: DevicesEvent) => void>();
    const frame: DevicesFrame = { type: "devices", devices: [{ device: idOf(world_.a), seen: START + 7000 }, { device: idOf(b) }], logins: [] };
    const chat = {
      devices: frame,
      onDevices: (listener: (event: DevicesEvent) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      subscribe: () => () => undefined,
      getSnapshot: () => ({ hosts: [] }),
    };
    const unlink = linkDevices(chat as never, b.core);
    expect(b.core.getSnapshot().devices.find((each) => each.id === idOf(world_.a))?.lastUse).toBe(START + 7000);
    await world_.a.core.refresh();
    await world_.a.core.remove(idOf(b));
    for (const listener of listeners) {
      listener({ kind: "device_removed", removed: { type: "device_removed", device: idOf(b), at: START } });
    }
    await vi.waitFor(() => expect(b.core.getSnapshot().state).toBe("removed"));
    // the phone is told once, as it hears it, so what it kept of the account is wiped then and not at its next launch
    expect(b.removedTold).toBe(1);
    unlink();
    expect(listeners.size).toBe(0);
  });

  it("signs nothing when the check is dismissed, and never removes this device or one it doesn't list", async () => {
    const world_ = await started({ checks: { checks: ["cancelled"] } });
    const b = await joinWithWords(world_, B_LABEL);
    await world_.a.core.refresh();
    await world_.a.core.remove(idOf(b));
    expect(world_.a.core.getSnapshot().problem).toEqual({ code: "cancelled", line: removalLine("cancelled") });
    expect(world_.a.core.getSnapshot().devices.map((each) => [each.id, each.isRemoving])).toEqual([
      [idOf(world_.a), false],
      [idOf(b), false],
    ]);
    expect(world_.w.heads).toHaveLength(2);
    const seam = world_.a.device.devices();
    expect(await seam.signRemoval(world_.a.device.id, "x")).toEqual({ ok: false, code: "this_device" });
    expect(await seam.signRemoval(new Uint8Array(16).fill(1), "x")).toEqual({ ok: false, code: "not_listed" });
    expect(world_.a.keys.prompts).toHaveLength(1);
  });

  it("keeps a head the backend didn't take, sends it to both objects anyway, and posts it at the next look; a lost answer is found stored", async () => {
    const world_ = await started();
    const b = await joinWithWords(world_, B_LABEL);
    await world_.a.core.refresh();
    world_.w.headAnswer = { status: 503 };
    await world_.a.core.remove(idOf(b));
    expect(world_.a.core.getSnapshot().problem).toEqual({ code: "pending", line: removalLine("pending") });
    expect(world_.w.heads).toHaveLength(2);
    expect(world_.w.sylo.heads).toHaveLength(3);
    expect(world_.a.core.getSnapshot().devices.map((each) => each.id)).toEqual([idOf(world_.a)]);

    world_.w.headAnswer = "spec";
    await world_.a.core.refresh();
    expect(world_.w.heads).toHaveLength(3);
    expect(world_.w.registrations.has(idOf(b))).toBe(false);
    expect(world_.a.core.getSnapshot().problem).toBeUndefined();

    const lost = await started();
    const c = await joinWithWords(lost, B_LABEL);
    await lost.a.core.refresh();
    lost.w.headAnswer = "lost";
    await lost.a.core.remove(idOf(c));
    expect(lost.w.heads).toHaveLength(3);
    expect(lost.a.core.getSnapshot().problem).toEqual({ code: "keeps_keys", line: removalLine("keeps_keys") });
  });

  /** A third phone, joined with the words on the chain the backend serves now, which keeps its head to itself: the head and the phone. */
  async function thirdPhone(world: World): Promise<{ readonly head: Uint8Array; readonly device: AppDevice }> {
    const recovery = world.a.device.recoveryWords();
    const third = await AppDevice.join(
      memoryStore(),
      "staging",
      { heads: [...world.w.heads], words: recovery?.words ?? "", wrap: recovery?.wrap ?? new Uint8Array() },
      { now: world.now, crypto, keys: fakeKeys() },
    );
    if (!third.ok) {
      throw new Error(third.code);
    }
    return { head: third.joining.head, device: await third.joining.keep() };
  }

  /** Another chain from the backend's: a third phone's head at the next `seq`, and a later one it signs removing `b`. */
  async function forkOf(world: World, b: Phone): Promise<{ readonly joined: Uint8Array; readonly later: Uint8Array }> {
    const third = await thirdPhone(world);
    const later = await third.device.devices().signRemoval(b.device.id, "x");
    if (!later.ok) {
      throw new Error(later.code);
    }
    return { joined: third.head, later: later.head };
  }

  /** The pushes of heads to both objects so far. */
  const pushesOf = (w: DevicesWorld) => w.asked.filter((each) => each.startsWith("POST /v1/cancel"));
  const Unfinished = { code: "unfinished", line: removalLine("unfinished") };

  it("ends a removal both objects answer `bundle_fork`, as they pin a later head of another chain, and sends it no more", async () => {
    const world_ = await started();
    const { w, a } = world_;
    const b = await joinWithWords(world_, B_LABEL);
    // A fork: a third phone's heads reached both objects, never the backend, which then stores this removal at the same `seq`.
    const fork = await forkOf(world_, b);
    for (const object of [w.sylo, w.keyrelease]) {
      object.heads.push(w.heads[1] ?? new Uint8Array(), fork.joined, fork.later);
    }
    await a.core.refresh();
    await a.core.remove(idOf(b));

    expect(w.heads).toHaveLength(3);
    expect(w.registrations.has(idOf(b))).toBe(false);
    // Both pins are past the head, but neither chain holds it, and the edge refuses it for both: it can't finish, and the person is told.
    expect(pushesOf(w)).toEqual(["POST /v1/cancel/{account} 400 cancel_refused"]);
    expect(w.sylo.heads.at(-1)).toEqual(fork.later);
    expect(a.core.getSnapshot().problem).toEqual(Unfinished);
    expect(a.core.getSnapshot().devices.map((each) => each.id)).toEqual([idOf(a)]);
    // Nothing of it is kept: the next look sends nothing, and says nothing more of it.
    await a.core.refresh();
    expect(pushesOf(w)).toHaveLength(1);
    expect(a.core.getSnapshot().problem).toBeUndefined();
  });

  it("ends a removal one object takes and the other answers `bundle_fork`", async () => {
    const world_ = await started();
    const { w, a } = world_;
    const b = await joinWithWords(world_, B_LABEL);
    const fork = await forkOf(world_, b);
    w.keyrelease.heads.push(w.heads[1] ?? new Uint8Array(), fork.joined, fork.later);
    await a.core.refresh();
    await a.core.remove(idOf(b));

    // Your Sylo pins the head; the per-person object pins a later one of another chain.
    expect(w.sylo.heads.at(-1)).toEqual(w.heads[2]);
    expect(w.keyrelease.heads.at(-1)).toEqual(fork.later);
    expect(pushesOf(w).at(-1)).toBe("POST /v1/cancel/{account} 200");
    expect(a.core.getSnapshot().problem).toEqual(Unfinished);
    const pushed = pushesOf(w).length;
    await a.core.refresh();
    expect(pushesOf(w)).toHaveLength(pushed);
  });

  it("ends a removal it kept sending once a later look finds the objects answer it `bundle_fork`, and tells the person then", async () => {
    const world_ = await started();
    const { w, a } = world_;
    const b = await joinWithWords(world_, B_LABEL);
    const fork = await forkOf(world_, b);
    await a.core.refresh();
    w.sylo.reachable = false;
    await a.core.remove(idOf(b));
    expect(a.core.getSnapshot().problem).toEqual({ code: "pending", line: removalLine("pending") });

    // The third phone's heads reach both objects while this removal waits; the next look finds the fork.
    for (const object of [w.sylo, w.keyrelease]) {
      object.heads.push(w.heads[1] ?? new Uint8Array(), fork.joined, fork.later);
    }
    w.sylo.reachable = true;
    await a.core.refresh();
    expect(pushesOf(w).at(-1)).toBe("POST /v1/cancel/{account} 400 cancel_refused");
    expect(a.core.getSnapshot().problem).toEqual(Unfinished);
    const pushed = pushesOf(w).length;
    await a.core.refresh();
    expect(pushesOf(w)).toHaveLength(pushed);
    expect(a.core.getSnapshot().problem).toBeUndefined();
  });

  it("counts a removal done once both objects take its head with a later pin, as their chain holds it", async () => {
    const world_ = await started();
    const { w, a } = world_;
    const b = await joinWithWords(world_, B_LABEL);
    await a.core.refresh();
    w.sylo.reachable = false;
    await a.core.remove(idOf(b));
    expect(a.core.getSnapshot().problem).toEqual({ code: "pending", line: removalLine("pending") });
    expect(w.heads).toHaveLength(3);

    // Another phone joins on top of the removal and sends both objects the chain through its own head.
    const later = await thirdPhone(world_);
    for (const object of [w.sylo, w.keyrelease]) {
      object.heads.push(...w.heads.slice(1), later.head);
    }
    w.sylo.reachable = true;
    const asked = w.asked.length;
    await a.core.refresh();
    expect(w.asked.slice(asked).filter((each) => each.startsWith("POST /v1/cancel"))).toEqual(["POST /v1/cancel/{account} 200"]);
    expect(w.sylo.heads).toHaveLength(4);
    // Done: the next look sends nothing more.
    await a.core.refresh();
    expect(w.asked.slice(asked).filter((each) => each.startsWith("POST /v1/cancel"))).toHaveLength(1);
  });

  it("gives up a removal another device's head overtook, takes that head, and leaves the device listed", async () => {
    const world_ = await started();
    const b = await joinWithWords(world_, B_LABEL);
    await world_.a.core.refresh();
    // A third phone joins with the words just as the removal goes: its head lands first.
    const recovery = world_.a.device.recoveryWords();
    const third = await AppDevice.join(
      memoryStore(),
      "staging",
      { heads: [...world_.w.heads], words: recovery?.words ?? "", wrap: recovery?.wrap ?? new Uint8Array() },
      {
        now: world_.now,
        crypto,
        keys: fakeKeys(),
      },
    );
    if (!third.ok) {
      throw new Error(third.code);
    }
    const inner = world_.w.fetch;
    let isFirst = true;
    const racing: DevicesWorld = {
      ...world_.w,
      fetch: async (url, init) => {
        if (isFirst && init.method === "POST" && new URL(url).pathname === "/v1/bundle") {
          isFirst = false;
          await inner(url, { ...init, body: JSON.stringify({ head: encodeBase64url(third.joining.head) }) });
        }
        return inner(url, init);
      },
    };
    const a = phoneOf(
      racing,
      world_.a.device,
      { store: world_.a.store, keys: world_.a.keys },
      { token: world_.a.token, platform: "ios", label: A_LABEL, now: world_.now },
    );
    await a.core.refresh();
    await a.core.remove(idOf(b));
    expect(a.core.getSnapshot().problem?.code).toBe("head_conflict");
    expect(world_.w.heads).toHaveLength(3);
    expect(a.device.headsAfter(1)).toEqual([third.joining.head]);
    expect(a.core.getSnapshot().devices.map((each) => each.id)).toContain(idOf(b));
  });
});

describe("removals the backend and both objects refuse", () => {
  /** An account a dev device started, with a second entry listed, and the stand-in behind it: the heads a device's code would never sign. */
  async function rawAccount() {
    const checker = await crypto();
    const signer = checker.createDevDevice();
    const genesis = signer.genesis({ at: START, epochs: [{ scope: "core", epoch: 1, from: START }] });
    if (!genesis.ok) {
      throw new Error(genesis.code);
    }
    const other = checker.createDevDevice();
    const opened = checker.openChain({ heads: [genesis.head], pinned: null });
    if (!opened.ok) {
      throw new Error(opened.code);
    }
    const decoded = checker.decodeObject("bundle", genesis.head);
    const last = opened.chain.last();
    const listed = (decoded.ok ? decoded.object.devices : []) as TapeMap[];
    const devices = [...listed, other.deviceEntry()].sort((x, y) => byteOrder(x.id as Uint8Array, y.id as Uint8Array));
    const added = signer.signHead({ seq: 1, account: last.account, prev: last.head, at: START, devices, scopes: decoded.ok ? decoded.object.scopes : [] });
    if (!added.ok) {
      throw new Error(added.code);
    }
    const w = devicesWorld(await crypto(), genesis.head, () => START);
    w.sylo.heads.push(added.head);
    w.keyrelease.heads.push(added.head);
    const token = w.session();
    expect(await postHead({ origin: ORIGIN, backendToken: async () => token, fetch: w.fetch }, added.head)).toBe("stored");
    const chain = checker.openChain({ heads: [genesis.head, added.head], pinned: null });
    if (!chain.ok) {
      throw new Error(chain.code);
    }
    return { checker, signer, other, w, token, chain: chain.chain, heads: [genesis.head, added.head] };
  }

  /** The head after `chain`'s last removing `other`, carrying `statement` as its change, signed by the account's identity key. */
  function removalHead(account: Awaited<ReturnType<typeof rawAccount>>, statement: Uint8Array): Uint8Array {
    const { signer, other, chain, checker, heads } = account;
    const decoded = checker.decodeObject("bundle", heads[1] ?? new Uint8Array());
    const last = chain.last();
    const otherId = other.info().id;
    const devices = ((decoded.ok ? decoded.object.devices : []) as { id: Uint8Array }[]).filter(
      (entry) => encodeBase64url(entry.id) !== encodeBase64url(otherId),
    );
    const scopes = decoded.ok ? decoded.object.scopes : [];
    const signed = signer.signHead({ seq: 2, account: last.account, prev: last.head, at: START, devices, scopes, ext: { change: statement } });
    if (!signed.ok) {
      throw new Error(signed.code);
    }
    return signed.head;
  }

  async function refusedEverywhere(account: Awaited<ReturnType<typeof rawAccount>>, head: Uint8Array, code: string): Promise<void> {
    const routes = devicesRoutes({ origin: ORIGIN, edgeOrigin: EDGE, backendToken: async () => account.token, fetch: account.w.fetch });
    expect(await routes.postHead(head)).toMatchObject({ refused: "bundle_refused" });
    expect(account.w.asked.at(-1)).toBe("POST /v1/bundle 400 bundle_refused");
    const pushed = await routes.pushHead(account.chain.last().account, head);
    expect(pushed).toMatchObject({ ok: true, value: { refused: code } });
    expect(account.w.heads).toHaveLength(2);
    expect(account.w.sylo.heads).toHaveLength(2);
    expect(account.w.keyrelease.heads).toHaveLength(2);
  }

  function statementBy(signer: DevDevice, account: Awaited<ReturnType<typeof rawAccount>>, role: "background" | "passcode"): Uint8Array {
    const members = account.chain.changeMembers({ remove: account.other.info().id, at: START });
    if (!members.ok) {
      throw new Error(members.code);
    }
    const statement = signer.sign("device-change", members.members, role);
    if (!statement.ok) {
      throw new Error(statement.code);
    }
    return statement.signed;
  }

  it("refuses a removal signed with a background key", async () => {
    const account = await rawAccount();
    await refusedEverywhere(account, removalHead(account, statementBy(account.signer, account, "background")), "wrong_key_role");
    // The core signs no such head itself.
    const refused = account.signer.signChangeHead({ chain: account.chain, statement: statementBy(account.signer, account, "background"), at: START });
    expect(refused).toEqual({ ok: false, code: "wrong_key_role" });
  });

  it("refuses a removal a device of another account signed, and a phone of another account can't remove a device it doesn't list", async () => {
    const account = await rawAccount();
    const stranger = account.checker.createDevDevice();
    await refusedEverywhere(account, removalHead(account, statementBy(stranger, account, "passcode")), "unknown_key");

    const elsewhere = await started();
    await elsewhere.a.core.refresh();
    expect(await elsewhere.a.device.devices().signRemoval(account.other.info().id, "x")).toEqual({ ok: false, code: "not_listed" });
    await elsewhere.a.core.remove(encodeBase64url(account.other.info().id));
    expect(elsewhere.a.core.getSnapshot().problem?.code).toBe("unavailable_here");
    expect(elsewhere.w.heads).toHaveLength(1);
  });
});

/** An open channel to the person's computer, as the chat's own asks go through one (core/home/records.ts): each answered by `w.computer`. */
function channelTo(w: DevicesWorld): HomeRecords {
  let next = 0;
  const newId = (): string => {
    next += 1;
    return `ask-${next}`;
  };
  const records = new HomeRecords({ newId, isHome: () => true });
  records.attach({
    send: (frame) => {
      const body = frame.body === undefined ? undefined : new TextDecoder().decode(decodeBase64url(frame.body));
      const headers: Record<string, string> = frame.proof === undefined ? {} : { "sylo-proof": frame.proof };
      void w.computer(`${ORIGIN}${frame.target}`, { method: frame.method, headers, ...(body === undefined ? {} : { body }) }).then(async (answer) =>
        records.answered({
          type: "record_answer",
          requestId: frame.requestId,
          status: answer.status,
          body: encodeBase64url(new Uint8Array(await answer.arrayBuffer())),
        }),
      );
    },
  });
  return records;
}

const AT_HOME = { where: "home", state: "online", channel: "open" } as const;

describe("a Sylo that lives on the person's computer", () => {
  afterEach(() => routeRecordsThrough(() => undefined));

  /** Two phones whose records were written in the cloud, then a Sylo that moved to the computer: the backend refuses them from now on. */
  async function movedHome(): Promise<{ readonly world: World; readonly b: Phone; readonly from: number }> {
    const world_ = await started();
    const b = await joinWithWords(world_, B_LABEL);
    await b.core.refresh();
    await world_.a.core.refresh();
    world_.w.livesAtHome = true;
    return { world: world_, b, from: world_.w.asked.length };
  }

  it("reads and writes the names at the computer, through the chat's channel, and lists every device by its own name", async () => {
    const world_ = await started();
    const b = await joinWithWords(world_, B_LABEL);
    await b.core.refresh();
    const { w, a } = world_;
    w.livesAtHome = true;
    const from = w.asked.length;
    const home = channelTo(w);
    routeRecordsThrough(() => home);
    a.core.reach(AT_HOME);
    await a.core.refresh();

    const listed = a.core.getSnapshot();
    expect(listed.state).toBe("ready");
    expect(listed.problem).toBeUndefined();
    expect(listed.devices.map((each) => [each.name, each.canRename])).toEqual([
      [A_LABEL, true],
      [B_LABEL, true],
    ]);
    // this phone's own record, which it had none of, written at the computer; the backend asked only for what it keeps
    expect(w.records.get(`device/${idOf(a)}`)?.version).toBe(1);
    const asked = w.asked.slice(from);
    expect(asked).toContain("home GET /v1/records/{scope}/{kind} 200");
    expect(asked).toContain("home POST /v1/changesets 200");
    expect(asked).toContain("GET /v1/devices 200");
    expect(asked.filter((each) => each.includes("home_account"))).toEqual([]);
  });

  it("renames at the computer, and deletes a removed device's record there", async () => {
    const { world: world_, b, from } = await movedHome();
    const { w, a } = world_;
    const home = channelTo(w);
    routeRecordsThrough(() => home);
    a.core.reach(AT_HOME);
    await a.core.refresh();

    expect(await a.core.rename({ kind: "device", id: idOf(b) }, "Kitchen Pixel")).toEqual({ ok: true });
    expect(a.core.getSnapshot().devices.find((each) => each.id === idOf(b))?.name).toBe("Kitchen Pixel");
    expect(w.records.get(`device/${idOf(b)}`)?.version).toBe(2);

    expect(await a.core.remove(idOf(b))).toBe(true);
    expect(w.records.get(`device/${idOf(b)}`)).toEqual({ version: 3, envelope: undefined });
    expect(a.core.getSnapshot().devices.map((each) => each.id)).toEqual([idOf(a)]);
    expect(w.asked.slice(from).filter((each) => each.includes("home_account"))).toEqual([]);
  });

  it("lists every device by type before a channel opens, says the names wait for the computer, and reads them once one opens", async () => {
    const { world: world_, b, from } = await movedHome();
    const { w, a } = world_;
    // no chat yet: the records go to the backend, which refuses them on a home account
    await a.core.refresh();

    const waiting = a.core.getSnapshot();
    expect(waiting.state).toBe("ready");
    expect(waiting.problem).toEqual({ code: "home_waiting", line: readLine("home_waiting") });
    expect(waiting.devices.map((each) => [each.id, each.name, each.canRename])).toEqual([
      [idOf(a), A_LABEL, false],
      [idOf(b), B_LABEL, false],
    ]);
    expect(w.asked.slice(from)).toContain("GET /v1/records/{scope}/{kind} 409 home_account");
    expect(await a.core.rename({ kind: "device", id: idOf(b) }, "Kitchen Pixel")).toEqual({
      ok: false,
      code: "unavailable_here",
      line: renameLine("unavailable_here"),
    });

    const home = channelTo(w);
    routeRecordsThrough(() => home);
    a.core.reach({ ...AT_HOME, channel: "opening" });
    a.core.reach(AT_HOME);
    await vi.waitFor(() => expect(a.core.getSnapshot().problem).toBeUndefined());
    expect(a.core.getSnapshot().devices.map((each) => each.canRename)).toEqual([true, true]);
    expect(w.asked.slice(from)).toContain("home GET /v1/records/{scope}/{kind} 200");
  });

  it("names each device by what it runs on when this phone never read a name, and writes none of its own until the computer answers", async () => {
    const world_ = await started();
    await joinWithWords(world_, B_LABEL);
    const { w, a } = world_;
    w.livesAtHome = true;
    await a.core.refresh();

    expect(a.core.getSnapshot().devices.map((each) => each.name)).toEqual([deviceName("ios"), deviceName("android")]);
    // tidying waits for a read of the records: nothing written, nothing deleted
    expect(w.asked.filter((each) => each.startsWith("POST /v1/changesets") || each.startsWith("home POST"))).toEqual([]);
    expect(w.records.get(`device/${idOf(a)}`)).toBeUndefined();
  });

  it("asks a computer that is away nothing, keeps the names it read last, and says it is away until it answers again", async () => {
    const { world: world_, from } = await movedHome();
    const { w, a } = world_;
    const home = channelTo(w);
    routeRecordsThrough(() => home);
    a.core.reach(AT_HOME);
    await a.core.refresh();

    a.core.reach({ where: "home", state: "asleep", channel: "none" });
    const asleep = w.asked.length;
    await a.core.refresh();
    const away = a.core.getSnapshot();
    expect(away.state).toBe("ready");
    expect(away.problem).toEqual({ code: "home_away", line: readLine("home_away") });
    expect(away.devices.map((each) => [each.name, each.canRename])).toEqual([
      [A_LABEL, false],
      [B_LABEL, false],
    ]);
    expect(w.asked.slice(asleep).filter((each) => each.includes("records") || each.includes("changesets"))).toEqual([]);
    // the line follows the computer: starting up, it isn't away, and its names come once the channel opens
    a.core.reach({ where: "home", state: "starting", channel: "none" });
    expect(a.core.getSnapshot().problem?.code).toBe("home_waiting");
    a.core.reach(AT_HOME);
    await vi.waitFor(() => expect(a.core.getSnapshot().problem).toBeUndefined());
    expect(a.core.getSnapshot().devices.map((each) => each.name)).toEqual([A_LABEL, B_LABEL]);
    expect(w.asked.slice(from).filter((each) => each.includes("home_account"))).toEqual([]);
  });

  it("removes a device while the computer is away and leaves its record for the next look there", async () => {
    const { world: world_, b } = await movedHome();
    const { w, a } = world_;
    a.core.reach({ where: "home", state: "offline", channel: "none" });
    await a.core.refresh();
    expect(await a.core.remove(idOf(b))).toBe(true);
    expect(a.core.getSnapshot().devices.map((each) => each.id)).toEqual([idOf(a)]);
    expect(w.records.get(`device/${idOf(b)}`)?.version).toBe(1);

    const home = channelTo(w);
    routeRecordsThrough(() => home);
    a.core.reach(AT_HOME);
    await vi.waitFor(() => expect(w.records.get(`device/${idOf(b)}`)).toEqual({ version: 2, envelope: undefined }));
  });

  it("reads nothing when a channel opens before anything asked the list to read", async () => {
    const { w, a } = await started();
    w.livesAtHome = true;
    const asked = w.asked.length;
    a.core.reach({ ...AT_HOME, channel: "none" });
    a.core.reach(AT_HOME);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(w.asked.length).toBe(asked);
    expect(a.core.getSnapshot().state).toBe("loading");
  });

  it("follows where the chat reaches your Sylo, and reads the names once a channel to the computer opens", async () => {
    const { world: world_ } = await movedHome();
    const { w, a } = world_;
    let listener: () => void = () => undefined;
    let home: { where: "home"; state: "online"; channel: "none" | "open" } = { where: "home", state: "online", channel: "none" };
    const chat = {
      devices: undefined,
      onDevices: () => () => undefined,
      subscribe: (each: () => void) => {
        listener = each;
        return () => undefined;
      },
      getSnapshot: () => ({ hosts: [], home }),
    };
    const unlink = linkDevices(chat as never, a.core);
    await a.core.refresh();
    expect(a.core.getSnapshot().problem?.code).toBe("home_waiting");
    const records = channelTo(w);
    routeRecordsThrough(() => records);
    home = { ...home, channel: "open" };
    listener();
    await vi.waitFor(() => expect(a.core.getSnapshot().problem).toBeUndefined());
    expect(a.core.getSnapshot().devices.map((each) => each.name)).toEqual([A_LABEL, B_LABEL]);
    unlink();
  });
});

describe("while the cloud puts back a move back", () => {
  afterEach(() => routeRecordsThrough(() => undefined));

  it("holds every write of the names, keeps what it meant to write, and writes it once the cloud says it is done", async () => {
    const world_ = await started();
    const { w, a } = world_;
    const grant = new Uint8Array(32).fill(21);
    w.addLogin({ grant, by: a.device.id, at: START, exp: START + DAY });
    await keepRecord(a.store, { kind: "login", id: recordId(grant), names: { label: "Chrome on Mac" } });
    // the chat heard `putting_back`: this phone's own record and the kept one wait, and a rename says it can't go just now
    const records = new HomeRecords({ newId: () => "ask", isHome: () => false });
    records.holdWrites(true);
    routeRecordsThrough(() => records);
    const asked = w.asked.length;
    await a.core.refresh();
    expect(await a.core.rename({ kind: "device", id: idOf(a) }, "My phone")).toMatchObject({ ok: false, code: "unavailable_here" });
    expect(w.asked.slice(asked).filter((each) => each.includes("changesets"))).toEqual([]);
    expect([w.records.has(`device/${idOf(a)}`), w.records.has(`login/${recordId(grant)}`)]).toEqual([false, false]);
    expect(await a.store.get("sylo.pending-records")).toBeDefined();
    // done: the next look writes both
    records.holdWrites(false);
    await a.core.refresh();
    expect([w.records.get(`device/${idOf(a)}`)?.version, w.records.get(`login/${recordId(grant)}`)?.version]).toEqual([1, 1]);
    expect(await a.store.get("sylo.pending-records")).toBeUndefined();
  });
});

describe("records kept to write again", () => {
  const Pending = "sylo.pending-records";

  it("lets go of a kept login's record once the login ended or the backend no longer keeps it, and writes a live one's", async () => {
    const { w, a } = await started();
    const [live, ended, gone] = [11, 12, 13].map((fill) => new Uint8Array(32).fill(fill)) as [Uint8Array, Uint8Array, Uint8Array];
    w.addLogin({ grant: live, by: a.device.id, at: START, exp: START + DAY });
    w.addLogin({ grant: ended, by: a.device.id, at: START, exp: START + DAY, ended: START + 1000, end: "cancelled" });
    for (const grant of [live, ended, gone]) {
      await keepRecord(a.store, { kind: "login", id: recordId(grant), names: { label: "Chrome on Mac" } });
    }
    await a.core.refresh();

    expect(w.records.get(`login/${recordId(live)}`)?.version).toBe(1);
    expect(w.records.has(`login/${recordId(ended)}`)).toBe(false);
    expect(w.records.has(`login/${recordId(gone)}`)).toBe(false);
    expect(await a.store.get(Pending)).toBeUndefined();
  });

  it("takes a record already there as it is, so writing a kept one again never undoes a rename made since", async () => {
    const world_ = await started();
    const { w, a } = world_;
    const b = await joinWithWords(world_, B_LABEL);
    await b.core.refresh();
    await a.core.refresh();
    expect(await a.core.rename({ kind: "device", id: idOf(b) }, "Kitchen Pixel")).toEqual({ ok: true });
    // the name its approval meant to write, kept as if that write's answer had been lost though it landed
    await keepRecord(a.store, { kind: "device", id: idOf(b), names: { label: B_LABEL } });
    await a.core.refresh();

    expect(w.records.get(`device/${idOf(b)}`)?.version).toBe(2);
    expect(a.core.getSnapshot().devices.find((each) => each.id === idOf(b))?.name).toBe("Kitchen Pixel");
    expect(await a.store.get(Pending)).toBeUndefined();
  });
});

describe("a removal that changes who may hand the account on, sent with no answer", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /**
   * Two phones, and the first's removals made as on an account that has a line: each head comes with a line statement (the core's
   * on-line call is a native instance's alone, so the statement is stood in for by its bytes).
   */
  async function onLine() {
    const world_ = await started();
    const b = await joinWithWords(world_, B_LABEL);
    await world_.a.core.refresh();
    const devices = AppDevice.prototype.devices;
    vi.spyOn(AppDevice.prototype, "devices").mockImplementation(function (this: AppDevice) {
      const own = devices.call(this);
      return {
        ...own,
        signRemoval: async (device, prompt, line) => {
          const signed = await own.signRemoval(device, prompt, line);
          return signed.ok ? { ...signed, line: Uint8Array.of(0x51, 1) } : signed;
        },
      };
    });
    return { ...world_, b };
  }

  it("is not confirmed yet: the device stays listed, its record stays, and nothing says it was removed", async () => {
    const { w, a, b } = await onLine();
    const records = JSON.stringify([...w.records]);
    a.down = "network";
    expect(await a.core.remove(idOf(b))).toBe(false);
    a.down = false;
    const snapshot = a.core.getSnapshot();
    expect(snapshot.problem).toEqual({ code: "unconfirmed", line: removalLine("unconfirmed") });
    expect(snapshot.problem?.line).toContain("still on your account");
    expect(snapshot.devices.map((each) => each.id)).toContain(idOf(b));
    // the record is as it was, nothing reached the objects, and this device's own chain doesn't hold the head
    expect(JSON.stringify([...w.records])).toBe(records);
    expect(snapshot.problem?.line).not.toBe(removalLine("keeps_keys"));
    expect(w.heads).toHaveLength(2);
    expect(w.sylo.heads).toHaveLength(1);
    expect(a.device.headsAfter(1)).toEqual([]);
  });

  it("the next look sends it again; stored, the device is gone", async () => {
    const { w, a, b } = await onLine();
    a.down = "network";
    await a.core.remove(idOf(b));
    a.down = false;
    await a.core.refresh();
    expect(w.heads).toHaveLength(3);
    expect(a.core.getSnapshot().devices.map((each) => each.id)).toEqual([idOf(a)]);
    // one check in all: the same bytes went again
    expect(a.keys.prompts).toEqual([removalPrompt()]);
  });

  it("the next look, still with no answer, says it isn't confirmed yet", async () => {
    const { a, b } = await onLine();
    a.down = "network";
    await a.core.remove(idOf(b));
    await a.core.refresh();
    expect(a.core.getSnapshot().problem?.code).toBe("unconfirmed");
  });

  it("a refusal at the next look is shown, not dropped: the device is still there, and nothing is kept to try again", async () => {
    const { w, a, b } = await onLine();
    a.down = "network";
    await a.core.remove(idOf(b));
    a.down = false;
    w.headAnswer = { status: 400 };
    await a.core.refresh();
    const snapshot = a.core.getSnapshot();
    expect(snapshot.problem).toBeDefined();
    expect(snapshot.problem?.code).not.toBe("unconfirmed");
    expect(snapshot.problem?.line).toBe(removalLine(snapshot.problem?.code ?? ""));
    expect(snapshot.devices.map((each) => each.id)).toContain(idOf(b));
    expect(await a.store.get("sylo.devices.pending")).toBeUndefined();
    expect(w.heads).toHaveLength(2);
  });
});
