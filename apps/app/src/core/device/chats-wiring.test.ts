// The person's chats as the app wires them on this phone (this-device.ts, `chats`, behind `RELEASE.chats`), with every key where it is for real: the phone's
// own line and talk keys made in the crypto core and kept at the backend (core/people/test-talk.ts), its proofs checked by its chain, and what it keeps
// sealed by its device's keys. The other person and the chat's object are the ones of core/chats/test-server.ts.
import type { SyloCrypto } from "@sylo/crypto";
import { encodeSessionClaims, joinSessionToken } from "@sylo/protocol/api/session-token";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { CHATS_PROOF_HEADER } from "@sylo/protocol/chat";
import { afterEach, describe, expect, test, vi } from "vitest";
import { type ChatsInput, chatsHere, type OwnChats } from "../chats/chats.ts";
import type { ChatRow } from "../chats/face.ts";
import type { OpenSocket } from "../chats/live-socket.ts";
import { Presence } from "../chats/test-phone.ts";
import { ChatServer, EDGE } from "../chats/test-server.ts";
import { type Published, World } from "../chats/test-world.ts";
import { Mismatched } from "../people/mismatched.ts";
import { PinFollows } from "../people/pin-follows.ts";
import { notePin } from "../people/pin-history.ts";
import { TalkBackend } from "../people/test-talk.ts";
import { memoryStore } from "../platform/device-store.ts";
import { AppDevice } from "./app-device.ts";
import type { FetchFn } from "./enroll.ts";
import { noPhoneCore, phoneCore } from "./test-core.ts";
import { type FakeKeys, fakeKeys } from "./test-keys.ts";
import { type ThisDevice, thisDevice } from "./this-device.ts";

const phone = vi.hoisted(() => ({ keys: undefined as unknown, disks: new Map<string, Map<string, unknown>>() }));

// biome-ignore lint/style/useNamingConvention: React Native's own names.
vi.mock("react-native", () => ({ Platform: { OS: "ios" }, AppState: { currentState: "active" } }));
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
  readonly backend: TalkBackend;
  readonly keys: FakeKeys;
  readonly server: ChatServer;
  readonly presence: Presence;
  /** What the phone's proofs came to when its own chain checked them. */
  readonly proofs: string[];
  readonly me: Uint8Array;
  readonly input: ChatsInput;
}

/** A phone whose talk keys stand, and somebody it pinned who opened a chat with it. */
async function rig(): Promise<Rig> {
  const [store, keys, core] = [memoryStore(), fakeKeys(), await phoneCore()];
  phone.keys = keys;
  const made = await AppDevice.open(store, "staging", { crypto: () => phoneCore(), keys });
  const backend = new TalkBackend(await phoneCore(), made.genesis);
  const me = made.account();
  backend.registered.set(encodeBase64url(made.id), 5);
  made.close();
  const device = thisDevice(store, "staging", ORIGIN, { peers: true, lockOut: true, talkKeys: true, edgeOrigin: EDGE, fetch: backend.fetch });
  const token = async (): Promise<string> => tokenOf(encodeBase64url(me));
  await device.signer(token);
  await vi.waitFor(async () => expect(await device.talk?.(token)?.seen()).toMatchObject({ state: "ready" }), { timeout: 5000 });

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
  const open: OpenSocket = (ask) => {
    check("GET", ask.url, new Headers(ask.headers), "");
    return server.open(ask);
  };
  const source = device.chats?.(token, EDGE);
  if (source === undefined) {
    throw new Error("this device gives chats nothing");
  }
  const presence = new Presence();
  return {
    device,
    backend,
    keys,
    server,
    presence,
    proofs,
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
  vi.restoreAllMocks();
});

const started = (input: ChatsInput): { readonly chats: OwnChats; readonly end: () => void } => {
  const { fetch, open, presence, follow, mismatched, ...source } = input;
  const chats = chatsHere({
    enabled: true,
    place: "phone",
    source: () => source,
    open,
    presence,
    follow,
    mismatched,
    ...(fetch === undefined ? {} : { fetch }),
  });
  if (chats === undefined) {
    throw new Error("no chats on a phone");
  }
  const end = chats.start();
  ends.push(end);
  return { chats, end };
};

describe.skipIf(noPhoneCore)("this phone's chats", () => {
  test("are read with its own keys, asked for with its own proofs, and lie sealed on its disk for the next start", async () => {
    const { server, input, proofs, backend } = await rig();
    const { other } = server.world;
    const sam = encodeBase64url(other.account);
    server.say(other, "Are you coming on Friday?");
    const first = started(input);
    first.chats.watch();
    const chat = first.chats.open(sam);
    await vi.waitFor(() => expect(short(chat?.view.rows)).toEqual(["Are you coming on Friday?"]), { timeout: 5000 });
    server.say(other, "At eight");
    expect(short(chat?.view.rows)).toEqual(["Are you coming on Friday?", "At eight"]);
    expect(chat?.view.writing).toEqual({ may: true });
    await vi.waitFor(() => expect(first.chats.view.shown).toMatchObject([{ account: sam, last: { words: "At eight" }, unread: 2 }]));
    // the list, its socket and the pass were each asked with a proof of this device's that its account's chain bears out, for this account
    expect(proofs.length).toBeGreaterThanOrEqual(3);
    expect(new Set(proofs)).toEqual(new Set(["ok"]));
    first.end();

    const disk = [...phone.disks.values()].flatMap((each) => [...each.entries()]).map(([key, value]) => `${key}=${seen(value)}`);
    expect(disk.length).toBeGreaterThan(0);
    expect(disk.join("\n")).not.toMatch(/Friday|eight/);

    // the next start has nobody to ask
    server.answer = () => Response.error();
    backend.answer = () => Response.error();
    const again = started(input).chats;
    const kept = again.open(sam);
    await vi.waitFor(() => expect(short(kept?.view.rows)).toEqual(["Are you coming on Friday?", "At eight"]), { timeout: 5000 });
    expect(again.view.shown).toMatchObject([{ account: sam, last: { words: "At eight" } }]);
  });

  test("send what the person writes, signed and sealed with this phone's own talk keys in the core, kept sealed until the chain it checked holds it", async () => {
    const { server, input } = await rig();
    const { other } = server.world;
    server.say(other, "Are you coming on Friday?");
    const { chats } = started(input);
    const chat = chats.open(encodeBase64url(other.account));
    await vi.waitFor(() => expect(short(chat?.view.rows)).toEqual(["Are you coming on Friday?"]), { timeout: 5000 });
    server.answer = (what) => (what === "messages" ? Response.error() : undefined);
    expect(chat?.send("Yes, at eight")).toBe(true);
    await vi.waitFor(() => expect(chat?.view.rows.at(-1)).toMatchObject({ words: "Yes, at eight", state: "waiting" }), { timeout: 5000 });
    // what waits lies sealed on the disk, and nothing of it in the clear
    const disk = [...phone.disks.values()].flatMap((each) => [...each.entries()]).map(([key, value]) => `${key}=${seen(value)}`);
    expect(disk.join("\n")).not.toMatch(/at eight|Friday/);
    server.answer = undefined;
    await vi.waitFor(() => expect(chat?.view.rows.at(-1)).toMatchObject({ words: "Yes, at eight", state: "sent" }), { timeout: 15_000 });
    // its own entry went in first, as the other person's device opened the chat (rule 14)
    expect(server.posted.map(({ route }) => route)).toEqual(["log", "messages"]);
    const [sent] = server.posted.filter(({ route }) => route === "messages");
    expect(Object.keys(sent?.body ?? {}).sort()).toEqual(["alert", "card", "count", "envelope", "epoch", "id", "log"]);
    expect(JSON.stringify(sent?.body)).not.toMatch(/eight/);
    // the other person opens it with the chat's secret, and the alert has the size every alert has
    const row = server.world.rows.at(-1);
    const opened = row?.envelope === undefined ? undefined : server.world.opener.open({ ...row, envelope: row.envelope, card: server.world.me.card.bytes });
    expect(opened).toMatchObject({ ok: true, message: { words: "Yes, at eight" } });
    expect(decodeBase64url(String(sent?.body.alert))?.length).toBe(2304);
    expect(chats.view.unsent).toBe(0);
  }, 30_000);

  test("put the card its talk keys noted into the chat with nobody writing, then note it as owed no more, and hear of each look at the keys", async () => {
    const { device, server, input, me } = await rig();
    // the look at the talk keys noted the account's first card, which no chat has yet
    expect(await input.cardOwed(me)).toEqual({ rotations: 0, n: 1 });
    started(input);
    await vi.waitFor(() => expect(server.posted.map(({ route }) => route)).toEqual(["log"]), { timeout: 10_000 });
    await vi.waitFor(async () => expect(await input.cardOwed(me)).toBeUndefined(), { timeout: 10_000 });
    expect(server.world.entries).toHaveLength(3);
    const looked = vi.fn();
    const stop = input.cardLooked(looked);
    await device.talk?.(async () => tokenOf(encodeBase64url(me)))?.look();
    expect(looked).toHaveBeenCalledTimes(1);
    stop();
  }, 30_000);

  test("ask nothing of the person's own object while the app is signed in to another account", async () => {
    const { device, server, input } = await rig();
    server.say(server.world.other, "Hello?");
    const other = device.chats?.(async () => tokenOf(encodeBase64url(new Uint8Array(32).fill(7))), EDGE);
    const { chats } = started({ ...input, ...(other ?? input) });
    const chat = chats.open(encodeBase64url(server.world.other.account));
    await vi.waitFor(() => expect(chat?.view.isOffline).toBe(true), { timeout: 5000 });
    expect([server.asked, server.sockets]).toEqual([[], []]);
  });
});

function seen(value: unknown): string {
  return typeof value === "string" ? value : new TextDecoder("latin1").decode(value as ArrayBuffer);
}
