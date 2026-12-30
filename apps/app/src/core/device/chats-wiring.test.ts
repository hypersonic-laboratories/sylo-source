// The person's chats as the app wires them on this phone (this-device.ts, `chats`, behind `RELEASE.chats`), with every key where it is for real: the phone's
// own line and talk keys made in the crypto core and kept at the backend (core/people/test-talk.ts), its proofs checked by its chain, and what it keeps
// sealed by its device's keys. The other person and the chat's object are the ones of core/chats/test-server.ts.
//
// The same in the desktop app's window (behind `RELEASE.chatsDesktop` too; the chats spec, rule 54): the page as the window has it, its core and its
// platform keys taken where crypto.ts and platform-keys.ts take them there (here the phone's core and the same keys, as the computer is a full device
// holding the account's root key), its store the app's own through the scheme's `shelf/` routes (core/cache/window-shelf.ts), and its sockets opened as its
// web view opens them, the pass or proof offered as a subprotocol (core/chats/phone-socket.ts `openWindowSocket`). The account's talk card is a phone's.
import { SyloCrypto } from "@sylo/crypto";
import { encodeSessionClaims, joinSessionToken } from "@sylo/protocol/api/session-token";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { CHAT_PASS_HEADER, CHAT_PASS_OFFER, CHAT_SUBPROTOCOL, CHATS_PROOF_HEADER, CHATS_PROOF_OFFER } from "@sylo/protocol/chat";
import { afterEach, describe, expect, test, vi } from "vitest";
import { type ChatsInput, chatsHere, type OwnChats } from "../chats/chats.ts";
import type { ChatRow } from "../chats/face.ts";
import type { OpenSocket } from "../chats/live-socket.ts";
import { openWindowSocket } from "../chats/phone-socket.ts";
import { Presence } from "../chats/test-phone.ts";
import { ChatServer, EDGE } from "../chats/test-server.ts";
import { type Published, World } from "../chats/test-world.ts";
import { Mismatched } from "../people/mismatched.ts";
import { PinFollows } from "../people/pin-follows.ts";
import { notePin } from "../people/pin-history.ts";
import { TALK_BOX } from "../people/talk-keys.ts";
import { talkRoutes } from "../people/talk-routes.ts";
import { TalkBackend } from "../people/test-talk.ts";
import type { DeviceStore } from "../platform/device-store.ts";
import { memoryStore } from "../platform/device-store.ts";
import { AppDevice } from "./app-device.ts";
import type { FetchFn } from "./enroll.ts";
import { noPhoneCore, phoneCore } from "./test-core.ts";
import { type FakeKeys, fakeKeys } from "./test-keys.ts";
import { type ThisDevice, thisDevice } from "./this-device.ts";

const phone = vi.hoisted(() => ({
  keys: undefined as unknown,
  disks: new Map<string, Map<string, unknown>>(),
  platform: { OS: "ios" },
  /** The desktop app's store of the chats, as its scheme keeps it: the values of its one shelf, by key. */
  window: new Map<string, Uint8Array>(),
}));

// biome-ignore lint/style/useNamingConvention: React Native's own names.
vi.mock("react-native", () => ({ Platform: phone.platform, AppState: { currentState: "active" } }));
vi.mock("@sentry/react-native", () => ({ init: () => undefined, captureException: () => "a".repeat(32) }));
vi.mock("../errors/reporting.ts", () => ({ reportError: () => undefined }));
vi.mock("./crypto", () => ({ openCrypto: () => phoneCore() }));
vi.mock("./platform-keys", () => ({ platformKeys: () => phone.keys }));
vi.mock("../cache/private-folder", () => ({ privateFolder: () => "/private/sylo-chats" }));
vi.mock("react-native-mmkv", () => ({
  // biome-ignore lint/style/useNamingConvention: the module's own name
  createMMKV: ({ id }: { readonly id: string }) => {
    const disk = phone.disks.get(id) ?? new Map<string, unknown>();
    phone.disks.set(id, disk);
    return {
      getBuffer: (key: string) => disk.get(key),
      getString: (key: string) => disk.get(key),
      set: (key: string, value: unknown) => void disk.set(key, value),
      remove: (key: string) => void disk.delete(key),
      clearAll: () => disk.clear(),
    };
  },
}));

const ORIGIN = "https://api.example.com";
/** The last version of the core before change `talk`, as a phone built before it reports. */
const OLDER_CORE = 4;

type Place = "phone" | "desktop";
const PLACES: readonly Place[] = ["phone", "desktop"];

/** The app's scheme as the window's page reaches it with synchronous requests: the store's `shelf/` routes, as native.rs answers them, and no other. */
class AppScheme {
  #path = "";
  status = 0;
  responseText = "";
  open(_method: "POST", url: string): void {
    this.#path = url.replace("sylo://localhost/", "");
  }
  send(body: Uint8Array | string): void {
    const [scope, act = "", shelf, key = "", more] = this.#path.split("/");
    const answer = scope === "shelf" && shelf === "sylo-chats" && more === undefined ? shelfAnswer(act, key, body) : undefined;
    this.status = answer === undefined ? 404 : 200;
    this.responseText = answer ?? "";
  }
}

/** What the store's route `act` answers for `key` (none for a shelf's act), as native.rs does; undefined for no such route. */
function shelfAnswer(act: string, key: string, body: Uint8Array | string): string | undefined {
  const value = phone.window.get(key);
  switch (act) {
    case "open":
      return "1";
    case "get":
      return value === undefined ? "0" : `1${encodeBase64url(value)}`;
    case "set":
      phone.window.set(key, typeof body === "string" ? new TextEncoder().encode(body) : body.slice());
      return "1";
    case "remove":
      phone.window.delete(key);
      return "1";
    case "clear":
      phone.window.clear();
      return "1";
    default:
      return;
  }
}

/** Where the app runs from now on: a phone, or the desktop app's window on a Mac. */
function runsOn(place: Place): void {
  vi.unstubAllGlobals();
  phone.platform.OS = place === "phone" ? "ios" : "web";
  if (place === "desktop") {
    vi.stubGlobal("location", { protocol: "tauri:", hostname: "localhost" });
    vi.stubGlobal("navigator", { platform: "MacIntel" });
    vi.stubGlobal("document", {});
    vi.stubGlobal("__TAURI_INTERNALS__", { invoke: () => Promise.resolve(undefined) });
    vi.stubGlobal("XMLHttpRequest", AppScheme);
  }
}

/** What the person's device keeps of its chats, as whoever has its files would read it. */
function keptOn(place: Place): string[] {
  const values: [string, unknown][] = place === "phone" ? [...phone.disks.values()].flatMap((each) => [...each.entries()]) : [...phone.window.entries()];
  return values.map(([key, value]) => `${key}=${seen(value)}`);
}

/** A session token that names `account`, as far as the device reads one: its signature is the edge's to check. */
function tokenOf(account: string): string {
  const [iat, sid] = [Date.now(), encodeBase64url(new Uint8Array(16))];
  const claims = encodeSessionClaims({ sid, sub: "user", acct: account, slot: "main", aud: "backend", env: "staging", iat, exp: iat + 600_000 });
  return joinSessionToken("k", claims, new Uint8Array(64));
}

/** What the backend shows of the phone's account. */
function published(core: SyloCrypto, backend: TalkBackend, account: Uint8Array): Published {
  const line = backend.line.map((bytes, n) => {
    const read = core.decodeObject("peer-line", bytes);
    if (!read.ok) {
      throw new Error(read.code);
    }
    return { n, id: read.id, bytes };
  });
  const { served } = backend;
  if (served === undefined) {
    throw new Error("the phone published no talk card");
  }
  return { account, line, rotations: served.rotations, card: { rotations: served.rotations, n: served.n, bytes: served.card } };
}

interface Rig {
  readonly device: ThisDevice;
  /** What the person's device keeps, the window's and the phone's alike. */
  readonly store: DeviceStore;
  readonly backend: TalkBackend;
  readonly keys: FakeKeys;
  readonly server: ChatServer;
  readonly presence: Presence;
  /** What the phone's proofs came to when its own chain checked them. */
  readonly proofs: string[];
  /** What each socket the window opened offered as its subprotocols. */
  readonly offers: (readonly string[])[];
  readonly me: Uint8Array;
  readonly input: ChatsInput;
}

/**
 * A phone whose talk keys stand, and somebody it pinned who opened a chat with it. On `desktop`, the same store and keys then stand for the person's
 * computer, whose window runs the chats.
 */
async function rig(place: Place = "phone"): Promise<Rig> {
  runsOn("phone");
  const [store, keys, core] = [memoryStore(), fakeKeys(), await phoneCore()];
  phone.keys = keys;
  const made = await AppDevice.open(store, "staging", { crypto: () => phoneCore(), keys });
  const backend = new TalkBackend(await phoneCore(), made.genesis);
  const me = made.account();
  backend.registered.set(encodeBase64url(made.id), 5);
  made.close();
  const options = { peers: true, lockOut: true, talkKeys: true, edgeOrigin: EDGE, fetch: backend.fetch } as const;
  const token = async (): Promise<string> => tokenOf(encodeBase64url(me));
  const handset = thisDevice(store, "staging", ORIGIN, options);
  await handset.signer(token);
  await vi.waitFor(async () => expect(await handset.talk?.(token)?.seen()).toMatchObject({ state: "ready" }), { timeout: 5000 });
  runsOn(place);
  const device = place === "phone" ? handset : thisDevice(store, "staging", ORIGIN, options);
  await device.signer(token);

  const server = new ChatServer(core, World.openedWith(core, published(core, backend, me)));
  const { other } = server.world;
  const sam = encodeBase64url(other.account);
  backend.answer = (what) =>
    what === `GET /v1/people/${sam}` ? Response.json({ account: sam, line: other.line.map(({ bytes }) => encodeBase64url(bytes)) }) : undefined;
  const { id, statement } = other.known();
  await notePin(store, encodeBase64url(me), sam, { first: id, n: statement?.n ?? 0, line: statement?.id ?? id });

  const proofs: string[] = [];
  const check = (method: string, url: string, headers: Headers, body: string): void => {
    const proof = headers.get(CHATS_PROOF_HEADER);
    if (proof !== null) {
      const request = core.requestDigest({ method, target: `${new URL(url).pathname}${new URL(url).search}`, body: new TextEncoder().encode(body) });
      const checked = backend.chain().verifyRequestProof({ proof: decodeBase64url(proof) ?? new Uint8Array(), request, presence: false });
      proofs.push(checked.ok ? "ok" : checked.code);
    }
  };
  const fetch: FetchFn = (url, init) => {
    check(init.method ?? "GET", url, new Headers(init.headers), typeof init.body === "string" ? init.body : "");
    return server.fetch(url, init);
  };
  const serve: OpenSocket = (ask) => {
    check("GET", ask.url, new Headers(ask.headers), "");
    return server.open(ask);
  };
  // the window's web view takes no header: what it offers beside `sylo.chat` is the header the edge turns it into (rule 37)
  const offers: (readonly string[])[] = [];
  class WindowSocket {
    constructor(url: string, protocols: readonly string[]) {
      offers.push(protocols);
      const offered = (prefix: string): string | undefined => protocols.find((each) => each.startsWith(prefix))?.slice(prefix.length);
      const [pass, proof] = [offered(CHAT_PASS_OFFER), offered(CHATS_PROOF_OFFER)];
      const headers = { ...(pass === undefined ? {} : { [CHAT_PASS_HEADER]: pass }), ...(proof === undefined ? {} : { [CHATS_PROOF_HEADER]: proof }) };
      // biome-ignore lint/correctness/noConstructorReturn: the stand-in for the web view's socket is the test server's own
      return serve({ url, headers });
    }
  }
  if (place === "desktop") {
    vi.stubGlobal("WebSocket", WindowSocket);
  }
  const open = place === "phone" ? serve : openWindowSocket;
  const source = device.chats?.(token, EDGE);
  if (source === undefined) {
    throw new Error("this device gives chats nothing");
  }
  const presence = new Presence();
  return {
    device,
    store,
    backend,
    keys,
    server,
    presence,
    proofs,
    offers,
    me,
    input: { ...source, fetch, open, presence, follow: new PinFollows().follow, mismatched: new Mismatched() },
  };
}

const short = (rows: readonly ChatRow[] | undefined): readonly string[] => (rows ?? []).map((row) => (row.is === "words" ? row.words : `(${row.is})`));
const ends: (() => void)[] = [];

afterEach(() => {
  for (const end of ends.splice(0)) {
    end();
  }
  phone.disks.clear();
  phone.window.clear();
  vi.restoreAllMocks();
  runsOn("phone");
});

const started = (input: ChatsInput, place: Place = "phone"): { readonly chats: OwnChats; readonly end: () => void } => {
  const { fetch, open, presence, follow, mismatched, ...source } = input;
  const chats = chatsHere({
    enabled: true,
    desktop: true,
    place,
    source: () => source,
    open,
    presence,
    follow,
    mismatched,
    ...(fetch === undefined ? {} : { fetch }),
  });
  if (chats === undefined) {
    throw new Error(`no chats on the ${place}`);
  }
  const end = chats.start();
  ends.push(end);
  return { chats, end };
};

describe.skipIf(noPhoneCore).for(PLACES)("the person's chats on the %s", (place) => {
  test("are read with its own keys, asked for with its own proofs, and lie sealed on its disk for the next start", async () => {
    const { server, input, proofs, backend } = await rig(place);
    const { other } = server.world;
    const sam = encodeBase64url(other.account);
    server.say(other, "Are you coming on Friday?");
    const first = started(input, place);
    first.chats.watch();
    const chat = first.chats.open(sam);
    await vi.waitFor(() => expect(short(chat?.view.rows)).toEqual(["Are you coming on Friday?"]), { timeout: 5000 });
    server.say(other, "At eight");
    // the frame is taken once the core opened its message, which answers by promise
    await vi.waitFor(() => expect(short(chat?.view.rows)).toEqual(["Are you coming on Friday?", "At eight"]));
    expect(chat?.view.writing).toEqual({ may: true });
    await vi.waitFor(() => expect(first.chats.view.shown).toMatchObject([{ account: sam, last: { words: "At eight" }, unread: 2 }]));
    // the list, its socket and the pass were each asked with a proof of this device's that its account's chain bears out, for this account
    expect(proofs.length).toBeGreaterThanOrEqual(3);
    expect(new Set(proofs)).toEqual(new Set(["ok"]));
    first.end();

    const disk = keptOn(place);
    expect(disk.length).toBeGreaterThan(0);
    expect(disk.join("\n")).not.toMatch(/Friday|eight/);
    // in the window, in the app's own store alone: none of it lies in the page's storage
    expect(place === "phone" || phone.disks.get("sylo-chats") === undefined).toBe(true);

    // the next start has nobody to ask
    server.answer = () => Response.error();
    backend.answer = () => Response.error();
    const again = started(input, place).chats;
    const kept = again.open(sam);
    await vi.waitFor(() => expect(short(kept?.view.rows)).toEqual(["Are you coming on Friday?", "At eight"]), { timeout: 5000 });
    expect(again.view.shown).toMatchObject([{ account: sam, last: { words: "At eight" } }]);
  });

  test("send what the person writes, signed and sealed with this phone's own talk keys in the core, kept sealed until the chain it checked holds it", async () => {
    const { server, input } = await rig(place);
    const { other } = server.world;
    server.say(other, "Are you coming on Friday?");
    const { chats } = started(input, place);
    const chat = chats.open(encodeBase64url(other.account));
    await vi.waitFor(() => expect(short(chat?.view.rows)).toEqual(["Are you coming on Friday?"]), { timeout: 5000 });
    server.answer = (what) => (what === "messages" ? Response.error() : undefined);
    expect(chat?.send("Yes, at eight")).toBe(true);
    await vi.waitFor(() => expect(chat?.view.rows.at(-1)).toMatchObject({ words: "Yes, at eight", state: "waiting" }), { timeout: 5000 });
    // what waits lies sealed on the disk, and nothing of it in the clear
    expect(keptOn(place).join("\n")).not.toMatch(/at eight|Friday/);
    server.answer = undefined;
    await vi.waitFor(() => expect(chat?.view.rows.at(-1)).toMatchObject({ words: "Yes, at eight", state: "sent" }), { timeout: 15_000 });
    // its own entry went in first, as the other person's device opened the chat (rule 14)
    expect(server.posted.map(({ route }) => route)).toEqual(["log", "messages"]);
    const [sent] = server.posted.filter(({ route }) => route === "messages");
    expect(Object.keys(sent?.body ?? {}).sort()).toEqual(["alert", "card", "count", "envelope", "epoch", "id", "log"]);
    expect(JSON.stringify(sent?.body)).not.toMatch(/eight/);
    // the other person opens it with the chat's secret, and the alert has the size every alert has
    const row = server.world.rows.at(-1);
    const opened =
      row?.envelope === undefined ? undefined : await server.world.opener.open({ ...row, envelope: row.envelope, card: server.world.me.card.bytes });
    expect(opened).toMatchObject({ ok: true, message: { words: "Yes, at eight" } });
    expect(decodeBase64url(String(sent?.body.alert))?.length).toBe(2304);
    expect(chats.view.unsent).toBe(0);
  }, 30_000);

  test("put the card its talk keys noted into the chat with nobody writing, then note it as owed no more, and hear of each look at the keys", async () => {
    const { device, server, input, me } = await rig(place);
    // the look at the talk keys noted the account's first card, which no chat has yet
    expect(await input.cardOwed(me)).toEqual({ rotations: 0, n: 1 });
    started(input, place);
    await vi.waitFor(() => expect(server.posted.map(({ route }) => route)).toEqual(["log"]), { timeout: 10_000 });
    await vi.waitFor(async () => expect(await input.cardOwed(me)).toBeUndefined(), { timeout: 10_000 });
    expect(server.world.entries).toHaveLength(3);
    if (place === "desktop") {
      // the card is a phone's: the window makes none and looks at none (rule 54.5), and finishes putting it in, as any full device does (rule 18)
      expect(device.talk?.(async () => tokenOf(encodeBase64url(me)))).toBeUndefined();
      return;
    }
    const looked = vi.fn();
    const stop = input.cardLooked(looked);
    await device.talk?.(async () => tokenOf(encodeBase64url(me)))?.look();
    expect(looked).toHaveBeenCalledTimes(1);
    stop();
  }, 30_000);

  test("ask nothing of the person's own object while the app is signed in to another account", async () => {
    const { device, server, input } = await rig(place);
    server.say(server.world.other, "Hello?");
    const other = device.chats?.(async () => tokenOf(encodeBase64url(new Uint8Array(32).fill(7))), EDGE);
    const { chats } = started({ ...input, ...(other ?? input) }, place);
    const chat = chats.open(encodeBase64url(server.world.other.account));
    await vi.waitFor(() => expect(chat?.view.isOffline).toBe(true), { timeout: 5000 });
    expect([server.asked, server.sockets]).toEqual([[], []]);
  });

  test("keep a contact's chat in the list before a Sylo on the person's computer forgets them, asked with this device's own proof", async () => {
    const { server, input, proofs } = await rig(place);
    const sam = encodeBase64url(server.world.other.account);
    const { chats } = started(input, place);
    await vi.waitFor(() => expect(chats.view.stand).toBe("open"), { timeout: 5000 });
    // a Sylo in the cloud is told by the own object itself: nothing is asked
    const asked = server.asked.length;
    expect(await chats.keepListed(sam)).toBe(true);
    expect(server.asked).toHaveLength(asked);
    // one on the person's computer waits for the own object's answer
    vi.spyOn(AppDevice.prototype, "livesAtHome").mockReturnValue(true);
    server.changes({ hidden: true });
    proofs.splice(0);
    expect(await chats.keepListed(sam)).toBe(true);
    expect(server.row.hidden).toBe(false);
    expect(proofs).toEqual(["ok"]);
    server.answer = () => Response.error();
    expect(await chats.keepListed(sam)).toBe(false);
  });

  test.runIf(place === "desktop")("offer the pass or the proof beside `sylo.chat` on every socket, as the window's web view sets no header", async () => {
    const { server, input, offers } = await rig(place);
    server.say(server.world.other, "Hello?");
    const { chats } = started(input, place);
    chats.watch();
    const chat = chats.open(encodeBase64url(server.world.other.account));
    await vi.waitFor(() => expect(short(chat?.view.rows)).toEqual(["Hello?"]), { timeout: 5000 });
    // the list's socket with the proof, the chat's with its pass, and nothing else offered
    expect(offers.length).toBeGreaterThanOrEqual(2);
    for (const offer of offers) {
      expect(offer).toHaveLength(2);
      expect(offer[0]).toBe(CHAT_SUBPROTOCOL);
    }
    const offered = (prefix: string): number => offers.filter((offer) => offer[1]?.startsWith(prefix) === true).length;
    expect(offered(CHAT_PASS_OFFER)).toBeGreaterThan(0);
    expect(offered(CHATS_PROOF_OFFER)).toBeGreaterThan(0);
    expect(offered(CHAT_PASS_OFFER) + offered(CHATS_PROOF_OFFER)).toBe(offers.length);
  });
});

// Older builds beside the window (multiplayer phase 3, PR 14i). A phone of a build before chats (core version 4, before change `talk`) keeps no talk keys up and
// signs heads of its own by copying the last head's scopes: the window, which keeps none up either (rule 54.5), reads and writes on through the chain it moved.
// The phone's other part beside the window, its lock-out with no card made, is core/chats/older-builds.test.ts's and core/people/older-builds.test.ts's.
describe.skipIf(noPhoneCore)("the window beside a phone of a build before chats", () => {
  test("reads and writes on after that phone signs a head of its own, which keeps the epoch of talk-box, and makes no card and looks at none", async () => {
    const { device, store, backend, keys, server, input, me } = await rig("desktop");
    const { other } = server.world;
    server.say(other, "Are you coming on Friday?");
    const card = backend.served?.card;
    // the older phone: this account's device, opened on what it holds, with a core that reports the version before chats
    const oldCore = await phoneCore();
    const reported = Object.getOwnPropertyDescriptor(SyloCrypto.prototype, "coreVersion")?.get;
    vi.spyOn(SyloCrypto.prototype, "coreVersion", "get").mockImplementation(function (this: SyloCrypto) {
      return this === oldCore ? OLDER_CORE : reported?.call(this);
    });
    const kept = memoryStore();
    await kept.set("sylo.device", (await store.get("sylo.device")) ?? "");
    const oldPhone = await AppDevice.reopen(kept, "staging", { crypto: async () => oldCore, keys });
    expect([oldPhone?.coreVersion, oldPhone?.talkDevice(), oldPhone?.phoneChats()]).toEqual([OLDER_CORE, undefined, undefined]);
    backend.log.splice(0);
    // it adds a scope's first epoch, as an older build does: its head carries talk-box's epoch as it was
    const head = oldPhone?.headAddingEpochs(["logins"]);
    const target = { origin: ORIGIN, backendToken: async () => tokenOf(encodeBase64url(me)), fetch: backend.fetch };
    expect(await talkRoutes(target, oldPhone as AppDevice, "ios").postHead(head?.head ?? new Uint8Array())).toBe("stored");
    await head?.keep();
    oldPhone?.close();
    expect(backend.epochs(TALK_BOX)).toBe(1);

    // the window, on the chain that phone moved: it reads and writes with the card a phone of this build made before, and makes none of its own
    const { chats } = started(input, "desktop");
    const chat = chats.open(encodeBase64url(other.account));
    await vi.waitFor(() => expect(short(chat?.view.rows)).toEqual(["Are you coming on Friday?"]), { timeout: 5000 });
    expect(chat?.send("Yes, at eight")).toBe(true);
    await vi.waitFor(() => expect(chat?.view.rows.at(-1)).toMatchObject({ words: "Yes, at eight", state: "sent" }), { timeout: 15_000 });
    expect(device.talk?.(async () => tokenOf(encodeBase64url(me)))).toBeUndefined();
    expect([backend.served?.card, backend.epochs(TALK_BOX)]).toEqual([card, 1]);
    expect(backend.log.filter((what) => !what.startsWith("GET ") && what.includes("talk-card"))).toEqual([]);
  }, 30_000);
});

function seen(value: unknown): string {
  return typeof value === "string" ? value : new TextDecoder("latin1").decode(value as ArrayBuffer);
}
