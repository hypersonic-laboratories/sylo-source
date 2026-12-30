// A lock-out from the computer that hosts the person's Sylo (the desktop app at home, `RELEASE.lockOutAtHome`) makes the account's next talk card, as
// a phone's does (crypto objects spec, rule 383; the chats spec, rule 18): the rotation is begun with word of the card, and the home computer's own look
// sees through the keys it made and notes the card owed to the chats. It never makes a first card, and nothing of it runs on a computer that isn't the
// home, nor in a browser. The app's wiring (this-device.ts) against the real crypto core and a backend that checks with it (core/people/test-talk.ts);
// the home is where the chain says it is, which the device list reads.
import { encodeSessionClaims, joinSessionToken } from "@sylo/protocol/api/session-token";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, test, vi } from "vitest";
import { devicesRoutes } from "../devices/backend.ts";
import { TALK_BOX, type TalkLook } from "../people/talk-keys.ts";
import { owedToChats } from "../people/talk-owed.ts";
import { type Ending, Life, lockOutInput, look, newPhone, opensServed, type Phone, start, TalkBackend } from "../people/test-talk.ts";
import { type DeviceStore, memoryStore } from "../platform/device-store.ts";
import { rotationRoutes } from "../rotation/backend.ts";
import { type LockedOut, lockOut, resumeLockOut } from "../rotation/lock-out.ts";
import { AppDevice } from "./app-device.ts";
import { noPhoneCore, phoneCore } from "./test-core.ts";
import { type FakeKeys, fakeKeys } from "./test-keys.ts";
import { lookAtHome, type ThisDevice, thisDevice } from "./this-device.ts";

const app = vi.hoisted(() => ({ keys: undefined as unknown, platform: { OS: "ios" } }));

// biome-ignore lint/style/useNamingConvention: React Native's own names.
vi.mock("react-native", () => ({ Platform: app.platform, AppState: { currentState: "active" } }));
vi.mock("@sentry/react-native", () => ({ init: () => undefined, captureException: () => "a".repeat(32) }));
vi.mock("../errors/reporting.ts", () => ({ reportError: () => undefined }));
vi.mock("./crypto", () => ({ openCrypto: () => phoneCore() }));
vi.mock("./platform-keys", () => ({ platformKeys: () => app.keys }));

const ORIGIN = "https://api.example.com";
const EDGE = "https://edge.example.com";
/** Another computer of the account, where the chain says the Sylo lives instead. */
const ELSEWHERE = new Uint8Array(16).fill(5);

/** A session token that names `account`, as far as the device reads one: its signature is the edge's to check. */
function tokenOf(of: string): string {
  const [iat, sid] = [Date.now(), encodeBase64url(new Uint8Array(16))];
  const claims = encodeSessionClaims({ sid, sub: "user", acct: of, slot: "main", aud: "backend", env: "staging", iat, exp: iat + 60_000 });
  return joinSessionToken("k", claims, new Uint8Array(64));
}

/** Where the app runs from now on: a phone, the desktop app's window on a Mac, or a browser tab. */
function runsOn(place: "phone" | "desktop" | "browser"): void {
  vi.unstubAllGlobals();
  app.platform.OS = place === "phone" ? "ios" : "web";
  if (place !== "phone") {
    vi.stubGlobal("location", place === "desktop" ? { protocol: "tauri:", hostname: "localhost" } : { protocol: "https:", hostname: "sylo.im" });
    vi.stubGlobal("navigator", { platform: "MacIntel" });
  }
}

/** Where the last head names the account's home, as the device list reads it: this device, or another computer. */
function homeIs(where: "here" | "elsewhere"): void {
  const devices = AppDevice.prototype.devices;
  vi.spyOn(AppDevice.prototype, "devices").mockImplementation(function (this: AppDevice) {
    return { ...devices.call(this), home: () => (where === "here" ? this.id : ELSEWHERE) };
  });
}

interface Account {
  readonly backend: TalkBackend;
  readonly keys: FakeKeys;
  readonly store: ReturnType<typeof memoryStore>;
  readonly me: string;
  readonly token: () => Promise<string>;
}

/**
 * An account begun on a phone, with its line and peer card, and with its first talk card unless `talk` is false: a phone makes that one. The same
 * store and keys then stand for the person's computer, which holds the root key as every full device does.
 */
async function account(options: { readonly talk?: false } = {}): Promise<Account> {
  runsOn("phone");
  const [store, keys] = [memoryStore(), fakeKeys()];
  app.keys = keys;
  const made = await AppDevice.open(store, "staging", { crypto: () => phoneCore(), keys });
  const backend = new TalkBackend(await phoneCore(), made.genesis);
  const me = encodeBase64url(made.account());
  backend.registered.set(encodeBase64url(made.id), 5);
  made.close();
  const token = async (): Promise<string> => tokenOf(me);
  const phone = thisDevice(store, "staging", ORIGIN, {
    peers: true,
    lockOut: true,
    edgeOrigin: EDGE,
    fetch: backend.fetch,
    ...(options.talk === false ? {} : { talkKeys: true }),
  });
  await phone.signer(token);
  await vi.waitFor(() => expect(options.talk === false ? backend.card : backend.served).toBeDefined(), { timeout: 5000 });
  await settle();
  backend.log.splice(0);
  keys.prompts.splice(0);
  return { backend, keys, store, me, token };
}

/** The app on the person's computer (or in a browser), in a build that keeps talk keys up and offers a lock-out at the home. */
function computer(on: Account, place: "desktop" | "browser" = "desktop"): ThisDevice {
  runsOn(place);
  app.keys = on.keys;
  return thisDevice(on.store, "staging", ORIGIN, {
    peers: true,
    lockOut: true,
    lockOutAtHome: true,
    talkKeys: true,
    edgeOrigin: EDGE,
    fetch: on.backend.fetch,
  });
}

/** "Remove and lock out" as the device list runs it (core/devices/devices-core.ts), on `device`, with new words its Touch ID key signs. */
async function lockOutOn(device: ThisDevice, on: Account): Promise<LockedOut> {
  const source = device.devices(on.token, EDGE);
  const here = await source?.current();
  const take = source?.takeLine;
  const check = here?.checkLine;
  if (source?.reopen === undefined || here === undefined || take === undefined || check === undefined) {
    throw new Error("this device offers no lock-out");
  }
  const reopen = source.reopen;
  return lockOut(
    {
      device: here,
      routes: devicesRoutes(source.target),
      rotation: rotationRoutes(source.target),
      store: source.store,
      reopen: () => reopen(),
      now: Date.now,
      line: (forLockOut) => take({ account: () => here.account(), checkLine: (statements) => check(statements) }, forLockOut),
      cardOwed: () => source.lookAgain?.(),
    },
    { way: "biometric", newWords: true },
    "prompt",
  );
}

/** Whatever a start or a connection set going, given time to end. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 150));
}

/** The talk keys a lock-out left waiting in the device's kept record, as the app opened again finds them: their record's id, or none. */
async function waiting(on: Account): Promise<string | undefined> {
  const opened = await AppDevice.reopen(on.store, "staging", { crypto: () => phoneCore(), keys: on.keys });
  const rotated = opened?.talkDevice()?.rotated();
  opened?.close();
  if (rotated?.ok !== true) {
    throw new Error(`the kept record doesn't say: ${JSON.stringify(rotated)}`);
  }
  return rotated.made?.id;
}

const cardsOf = (backend: TalkBackend): number[][] => backend.talk.map((each) => [each.rotations, each.n]);

afterEach(() => {
  vi.restoreAllMocks();
  runsOn("phone");
});

const PUTS: ReadonlySet<string> = new Set(["PUT /v1/people/talk-card", "POST /v1/changesets"]);
/** What was sent of talk keys: a card, or a record. */
const sent = (backend: TalkBackend): string[] => backend.log.filter((what) => PUTS.has(what));

describe.skipIf(noPhoneCore)("a lock-out at the computer that hosts the person's Sylo", () => {
  test("makes the next talk card, signed by the new identity, sends it by itself and notes it owed to the person's chats", async () => {
    const on = await account();
    const before = [...on.backend.heads];
    homeIs("here");
    const desk = computer(on);
    // started there, with no lock-out of its own owing one, it makes no card
    await desk.signer(on.token);
    await settle();
    expect(sent(on.backend)).toEqual([]);
    expect(await lockOutOn(desk, on)).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(on.backend.served).toMatchObject({ rotations: 1, n: 1 }), { timeout: 5000 });
    // one card a rotation, one record for each, and the record the card's keys are in is the new one
    expect(cardsOf(on.backend)).toEqual([
      [0, 1],
      [1, 1],
    ]);
    expect(on.backend.live).toHaveLength(2);
    // the new card is the new identity's: the chain as it was before the lock-out doesn't take it
    const card = on.backend.served?.card ?? new Uint8Array();
    expect(on.backend.chain().verifyOwnTalkCard(card)).toMatchObject({ ok: true, rotations: 1, n: 1 });
    expect(on.backend.chain(before).verifyOwnTalkCard(card).ok).toBe(false);
    // owed to every chat of the person until they all have it, and gone from the device's kept record
    await vi.waitFor(async () => expect(await owedToChats(on.store, on.me)).toEqual({ rotations: 1, n: 1 }));
    expect(await waiting(on)).toBeUndefined();
  });

  test("asks the person for no more than a lock-out there did before", async () => {
    const [owing, plain] = [await account(), await account({ talk: false })];
    homeIs("here");
    expect(await lockOutOn(computer(owing), owing)).toMatchObject({ ok: true });
    expect(await lockOutOn(computer(plain), plain)).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(owing.backend.served).toMatchObject({ rotations: 1 }), { timeout: 5000 });
    expect(owing.keys.prompts).toEqual(plain.keys.prompts);
  });

  test("never makes a first card: on an account with none it sends none, and makes the next once a phone made one", async () => {
    const on = await account({ talk: false });
    homeIs("here");
    const desk = computer(on);
    expect(await lockOutOn(desk, on)).toMatchObject({ ok: true });
    await desk.signer(on.token);
    await settle();
    expect(on.backend.talk).toEqual([]);
    expect(on.backend.live).toEqual([]);
    expect(sent(on.backend)).toEqual([]);
    expect(await owedToChats(on.store, on.me)).toBeUndefined();
    // the first card is a phone's, made at its start
    runsOn("phone");
    await thisDevice(on.store, "staging", ORIGIN, { peers: true, lockOut: true, talkKeys: true, edgeOrigin: EDGE, fetch: on.backend.fetch }).signer(on.token);
    await vi.waitFor(() => expect(on.backend.served).toMatchObject({ rotations: 1, n: 1 }), { timeout: 5000 });
    // from then on a lock-out at the home makes the next
    expect(await lockOutOn(computer(on), on)).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(on.backend.served).toMatchObject({ rotations: 2, n: 1 }), { timeout: 5000 });
    expect(cardsOf(on.backend)).toEqual([
      [1, 1],
      [2, 1],
    ]);
  });
});

describe.skipIf(noPhoneCore)("away from the home", () => {
  test("a computer the chain doesn't name as the home sends nothing for keys that wait, until it is the home at a later start", async () => {
    const on = await account();
    homeIs("elsewhere");
    const desk = computer(on);
    expect(await lockOutOn(desk, on)).toMatchObject({ ok: true });
    await desk.signer(on.token);
    await settle();
    // the keys wait in the device's own record, and nothing of them went out
    expect(cardsOf(on.backend)).toEqual([[0, 1]]);
    expect(sent(on.backend)).toEqual([]);
    expect(await waiting(on)).toEqual(expect.any(String));
    // the same keys go out from the home, at its next start
    vi.restoreAllMocks();
    homeIs("here");
    const id = await waiting(on);
    await computer(on).signer(on.token);
    await vi.waitFor(() => expect(on.backend.served).toMatchObject({ rotations: 1, n: 1 }), { timeout: 5000 });
    expect(on.backend.live).toContain(id);
  });

  test("the talk card is taken for the desktop app's lock-out alone: not another act's, not in a build without talk keys, never in a browser", async () => {
    const on = await account();
    homeIs("here");
    const opened = await AppDevice.open(on.store, "staging", { crypto: () => phoneCore(), keys: on.keys });
    const desk = computer(on);
    expect(await desk.line(on.token)?.(opened, true)).toMatchObject({ ok: true, talk: on.backend.served?.card });
    expect(await desk.line(on.token)?.(opened, false)).not.toHaveProperty("talk");
    // the screens' words of the account's talk keys stay a phone's
    expect(desk.talk?.(on.token)).toBeUndefined();
    const off = thisDevice(on.store, "staging", ORIGIN, { peers: true, lockOut: true, lockOutAtHome: true, fetch: on.backend.fetch });
    expect(await off.line(on.token)?.(opened, true)).not.toHaveProperty("talk");
    const tab = computer(on, "browser");
    const taken = await tab.line(on.token)?.(opened, true);
    expect(taken).toMatchObject({ ok: true });
    expect(taken).not.toHaveProperty("talk");
    expect(tab.talk?.(on.token)).toBeUndefined();
    opened.close();
  });
});

describe.skipIf(noPhoneCore)("a lock-out at the home that stops at any step", () => {
  /** The home computer's look, as its start runs it, on the app running on `phone` now: what it writes of the card owed is a step of that run. */
  const homeLook = (phone: Phone): Promise<TalkLook | undefined> => {
    const store: DeviceStore = {
      get: (key) => phone.store.get(key),
      set: (key, value) => phone.life.does(() => phone.store.set(key, value)),
      delete: (key) => phone.life.does(() => phone.store.delete(key)),
    };
    const target = { ...phone.target, backendToken: async () => tokenOf(encodeBase64url(phone.device.account())) };
    return lookAtHome(store, phone.device, target, "macos");
  };
  const locked = (phone: Phone): Promise<LockedOut> => lockOut(lockOutInput(phone), { way: "biometric", newWords: true }, "prompt");

  /** An account whose first talk card a phone made; the same device then runs as the home computer. */
  async function talking(): Promise<Phone> {
    const phone = await newPhone();
    expect(await look(phone)).toMatchObject({ state: "ready", number: { rotations: 0, n: 1 } });
    return phone;
  }

  async function stopAt(last: number, ending: Ending): Promise<void> {
    const phone = await talking();
    const stopped = await start(phone, new Life(last, ending));
    await locked(stopped)
      .then(() => homeLook(stopped))
      .catch(() => "ended");
    const where = `${ending} step ${last}`;
    expect(stopped.life.ended, where).toBe(true);
    // the app started again: the device list sees a kept rotation through, then the start's look
    const again = await start(phone);
    await resumeLockOut(lockOutInput(again));
    await homeLook(again);
    if (phone.backend.served?.rotations === 0) {
      // it stopped before the rotation was kept: the person, who saw it not happen, locks out again
      expect(await locked(again), where).toMatchObject({ ok: true });
      await homeLook(again);
    }
    await expectSettled(again, where);
  }

  /** The account as one lock-out leaves it: one card and one record for each identity, the new card served and noted owed, nothing waiting. */
  async function expectSettled(phone: Phone, where?: string): Promise<void> {
    expect(cardsOf(phone.backend), where).toEqual([
      [0, 1],
      [1, 1],
    ]);
    expect(phone.backend.live, where).toHaveLength(2);
    expect(phone.backend.epochs(TALK_BOX), where).toBe(2);
    expect(opensServed(phone), where).toBe(true);
    expect(await owedToChats(phone.store, encodeBase64url(phone.device.account())), where).toEqual({ rotations: 1, n: 1 });
    const rotated = phone.device.talkDevice()?.rotated();
    expect(rotated?.ok === true ? rotated.made : rotated, where).toBeNull();
  }

  test("loses no key, stores one record and one card, and notes the card, however it ends", async () => {
    homeIs("here");
    const counted = await start(await talking());
    await locked(counted);
    const rotated = counted.life.steps;
    expect(await homeLook(counted)).toMatchObject({ state: "ready", number: { rotations: 1, n: 1 } });
    expect(counted.life.steps).toBeGreaterThan(rotated + 4);
    for (const ending of ["before", "after", "torn"] as const) {
      for (let last = 1; last <= counted.life.steps; last += 1) {
        await stopAt(last, ending);
      }
    }
  }, 480_000);
});
