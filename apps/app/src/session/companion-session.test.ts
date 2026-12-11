// A browser under the switch, logged in through a phone, as the web build's session takes it: its chat connects with the kept login and
// chats; "End it" on a device, or the grant's end, logs it out within seconds, its key and login gone, and the session sends it back to its
// sign-in page. The grant's end comes by the browser's own clock too, for a page left open while your Sylo can't say so.
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatStore } from "../core/chat/store.ts";
import { CompanionCore } from "../core/companion/companion-core.ts";
import { indexedDbShelf } from "../core/companion/session-key.ts";
import { accountAndSylo, browserCrypto, fakeIndexedDb, HOURS_12, T0 } from "../core/companion/test-companion.ts";
import { FakeSylo } from "../core/companion/test-sylo.ts";
import { type DeviceStore, memoryStore } from "../core/platform/device-store.ts";
import { type SessionState, sessionPhase, signedOutRoute, useSession, WEB_LOGIN_ROUTE } from "./session.ts";

const subtle = globalThis.crypto.subtle;
const PROFILE = { name: "Pip", character: "hedgehog", isHeld: true } as const;

afterEach(() => {
  vi.useRealTimers();
});

/** The session as the web build publishes it for this browser's login, at this moment. */
function phaseOf(core: CompanionCore): ReturnType<typeof sessionPhase> {
  const state: SessionState = { ...useSession.getState(), loaded: true, companion: core.getSnapshot(), profile: PROFILE };
  return sessionPhase(state);
}

/** A browser that kept a login for a grant a device signed, until `exp`, and its chat with your Sylo through the fake server. */
async function loggedIn(options: { readonly now?: () => number; readonly exp?: number } = {}) {
  const now = options.now ?? (() => T0 + 60_000);
  const indexedDb = fakeIndexedDb();
  const store: DeviceStore = memoryStore();
  const core = new CompanionCore({ store, shelf: indexedDbShelf(indexedDb.factory), crypto: browserCrypto, subtle, now });
  const key = await core.newSessionKey();
  const account = accountAndSylo();
  // the grant as the device signed it; the login's end is what the browser keeps of it, and goes by
  const grant = account.grant(key.publicKey);
  await core.keep(account.login(grant, options.exp ?? T0 + HOURS_12));
  const sylo = new FakeSylo(account, now);
  const chat = new ChatStore({
    url: "wss://edge.example.com/connect",
    token: () => Promise.resolve("t".repeat(40)),
    companion: { prove: (activationKey, challenge) => core.prove(activationKey, challenge), ended: (how) => void core.end(how) },
    socket: sylo.socket,
    random: () => 0.5,
    now,
  });
  return { core, chat, sylo, store, indexedDb, grant };
}

describe("a browser's session under the switch", () => {
  it("opens the chat under its login, and chats", async () => {
    const { core, chat } = await loggedIn();
    expect(phaseOf(core)).toBe("ready");
    chat.start();
    await vi.waitFor(() => expect(chat.getSnapshot()).toMatchObject({ isOpen: true, isSynced: true, isCompanion: true }));
    chat.send("hello from the browser");
    await vi.waitFor(() => expect(chat.getSnapshot().items.some((item) => item.kind === "person" && item.status === "sent")).toBe(true));
    chat.stop();
  });

  it("is logged out within seconds of End on a device, and goes back to its sign-in page", async () => {
    const { core, chat, sylo, store, indexedDb } = await loggedIn();
    chat.start();
    await vi.waitFor(() => expect(chat.getSnapshot().isSynced).toBe(true));
    // "within seconds" in virtual time: two seconds of the clock, and the login is gone, however slow a loaded runner is at getting there
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    sylo.endAll("ended");
    await vi.advanceTimersByTimeAsync(2000);
    expect(core.getSnapshot()).toEqual({ state: "none", ended: { reason: "ended" } });
    vi.useRealTimers();
    expect(phaseOf(core)).toBe("web-login");
    expect(signedOutRoute({ companion: core.getSnapshot() })).toBe(WEB_LOGIN_ROUTE);
    expect(await store.get("sylo.companion")).toBeUndefined();
    expect(indexedDb.records()).toEqual([]);
    await vi.waitFor(() => expect(chat.getSnapshot().hasEnded).toBe(true));
  });

  it("is logged out when its grant runs out, by its own clock, with your Sylo out of reach", async () => {
    const start = Date.now();
    const { core, store } = await loggedIn({ now: () => Date.now(), exp: start + 5000 });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: start });
    const stop = core.watchExpiry();
    await vi.advanceTimersByTimeAsync(4000);
    expect(core.getSnapshot()).toMatchObject({ state: "kept" });
    await vi.advanceTimersByTimeAsync(1500);
    expect(core.getSnapshot()).toEqual({ state: "none", ended: { reason: "expired" } });
    expect(await store.get("sylo.companion")).toBeUndefined();
    expect(phaseOf(core)).toBe("web-login");
    stop();
  });

  it("waits out a 30-day login, longer than a browser's timer, and ends it at its end", async () => {
    const start = Date.now();
    const days30 = 2_592_000_000;
    const { core } = await loggedIn({ now: () => Date.now(), exp: start + days30 });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: start });
    const stop = core.watchExpiry();
    await vi.advanceTimersByTimeAsync(days30 - 60_000);
    expect(core.getSnapshot()).toMatchObject({ state: "kept" });
    await vi.advanceTimersByTimeAsync(61_000);
    expect(core.getSnapshot()).toEqual({ state: "none", ended: { reason: "expired" } });
    stop();
  });

  it("ends nothing once it stops watching", async () => {
    const start = Date.now();
    const { core } = await loggedIn({ now: () => Date.now(), exp: start + 5000 });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: start });
    core.watchExpiry()();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(core.getSnapshot()).toMatchObject({ state: "kept" });
  });
});
