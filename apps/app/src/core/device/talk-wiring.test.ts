// The account's talk keys as the app wires them on this device (this-device.ts, behind `RELEASE.talkKeys`), against the real crypto core on the phone and
// at the backend (core/people/test-talk.ts): a phone makes them once its line stands, with nobody asked; with the switch off, for another account's
// session, on a computer, and on a core from before them, nothing of them is made.
import { SyloCrypto } from "@sylo/crypto";
import { encodeSessionClaims, joinSessionToken } from "@sylo/protocol/api/session-token";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, test, vi } from "vitest";
import { owedToChats } from "../people/talk-owed.ts";
import { TalkBackend } from "../people/test-talk.ts";
import { memoryStore } from "../platform/device-store.ts";
import { AppDevice } from "./app-device.ts";
import { noPhoneCore, phoneCore } from "./test-core.ts";
import { type FakeKeys, fakeKeys } from "./test-keys.ts";
import { type ThisDevice, thisDevice } from "./this-device.ts";

const phone = vi.hoisted(() => ({ keys: undefined as unknown }));

// biome-ignore lint/style/useNamingConvention: React Native's own names.
vi.mock("react-native", () => ({ Platform: { OS: "ios" }, AppState: { currentState: "active" } }));
vi.mock("@sentry/react-native", () => ({ init: () => undefined, captureException: () => "a".repeat(32) }));
vi.mock("../errors/reporting.ts", () => ({ reportError: () => undefined }));
vi.mock("./crypto", () => ({ openCrypto: () => phoneCore() }));
vi.mock("./platform-keys", () => ({ platformKeys: () => phone.keys }));

const ORIGIN = "https://api.example.com";
const EDGE = "https://edge.example.com";

/** A session token that names `account`, as far as the device reads one: its signature is the edge's to check. */
function tokenOf(account: string): string {
  const [iat, sid] = [Date.now(), encodeBase64url(new Uint8Array(16))];
  const claims = encodeSessionClaims({ sid, sub: "user", acct: account, slot: "main", aud: "backend", env: "staging", iat, exp: iat + 60_000 });
  return joinSessionToken("k", claims, new Uint8Array(64));
}

interface Rig {
  readonly device: ThisDevice;
  readonly backend: TalkBackend;
  readonly keys: FakeKeys;
  readonly store: ReturnType<typeof memoryStore>;
  readonly me: string;
  readonly token: () => Promise<string>;
}

async function rig(options: { readonly talkKeys?: boolean; readonly session?: string } = {}): Promise<Rig> {
  const [store, keys] = [memoryStore(), fakeKeys()];
  phone.keys = keys;
  const made = await AppDevice.open(store, "staging", { crypto: () => phoneCore(), keys });
  const backend = new TalkBackend(await phoneCore(), made.genesis);
  const me = encodeBase64url(made.account());
  backend.registered.set(encodeBase64url(made.id), 5);
  made.close();
  const device = thisDevice(store, "staging", ORIGIN, {
    peers: true,
    lockOut: true,
    edgeOrigin: EDGE,
    fetch: backend.fetch,
    ...(options.talkKeys === false ? {} : { talkKeys: true }),
  });
  return { device, backend, keys, store, me, token: async () => tokenOf(options.session ?? me) };
}

/** The device asked for as a connection asks for it, and whatever that set going seen through. */
async function connect({ device, token }: Rig): Promise<void> {
  await device.signer(token);
  await vi.waitFor(async () => expect(await device.talk?.(token)?.seen()).toBeDefined(), { timeout: 3000 });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe.skipIf(noPhoneCore)("this device's talk keys", () => {
  test("a phone makes them by itself once its line stands, in the same start, and notes that its chats don't have the card yet", async () => {
    const app = await rig();
    await connect(app);
    expect(await app.device.talk?.(app.token)?.seen()).toMatchObject({ state: "ready", number: { rotations: 0, n: 1 } });
    expect(app.backend.line).toHaveLength(1);
    expect(app.backend.served).toMatchObject({ rotations: 0, n: 1 });
    expect(await owedToChats(app.store, app.me)).toEqual({ rotations: 0, n: 1 });
    // the one check a new account's line asks for, and none more
    expect(app.keys.prompts.length).toBeLessThanOrEqual(1);
  });

  test("a lock-out is given the talk card served with the line, only where the switch is on", async () => {
    const app = await rig();
    await connect(app);
    const opened = await AppDevice.open(app.store, "staging", { crypto: () => phoneCore(), keys: app.keys });
    const taken = await app.device.line(app.token)?.(opened, true);
    expect(taken).toMatchObject({ ok: true, talk: app.backend.served?.card });
    const off = thisDevice(app.store, "staging", ORIGIN, { peers: true, lockOut: true, fetch: app.backend.fetch });
    expect(await off.line(app.token)?.(opened, true)).not.toHaveProperty("talk");
  });

  test("with the switch off there is no part in them, and no epoch, record or card is made", async () => {
    const app = await rig({ talkKeys: false });
    await app.device.signer(app.token);
    await vi.waitFor(() => expect(app.backend.card).toBeDefined(), { timeout: 3000 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(app.device.talk?.(app.token)).toBeUndefined();
    expect(app.backend.epochs("talk-box")).toBe(0);
    expect(app.backend.live).toEqual([]);
    expect(app.backend.talk).toEqual([]);
  });

  test("signed in to another account, nothing of this one's is asked for or sent", async () => {
    const app = await rig({ session: encodeBase64url(new Uint8Array(32).fill(7)) });
    expect(await app.device.talk?.(app.token)?.look()).toBeUndefined();
    expect(app.backend.log).toEqual([]);
  });

  test("a phone whose core is older than they are says to update, and makes nothing", async () => {
    vi.spyOn(SyloCrypto.prototype, "coreVersion", "get").mockReturnValue(4);
    const app = await rig();
    await connect(app);
    expect(await app.device.talk?.(app.token)?.seen()).toEqual({ state: "update" });
    expect(app.backend.epochs("talk-box")).toBe(0);
    expect(app.backend.talk).toEqual([]);
  });
});
