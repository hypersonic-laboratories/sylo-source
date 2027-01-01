// A phone another device removed from an account it keeps a device for, signed in to that account again: it isn't on the account, so it is asked to join,
// and once it joined it is on it for good. Built as core/device/signout-return.test.ts builds a phone (the real core and device code, the key module's
// stand-in, a backend of several people), with the device list's own core finding the removal from the chain, as in the app.
import { type InstanceOptions, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHost } from "../../session/host.ts";
import { SessionRefusals } from "../auth/refusals.ts";
import { SessionTokenSource } from "../auth/session-tokens.ts";
import { enrollOrSignInAgain } from "../auth/sign-in-again.ts";
import { SignInClient } from "../auth/sign-in-client.ts";
import { AppDevice } from "../device/app-device.ts";
import type { FetchFn } from "../device/enroll.ts";
import type { KeyPurpose } from "../device/key-store.ts";
import { DEVICE_KEY, shelve, slotsOf } from "../device/shelf.ts";
import { accountsBackend } from "../device/test-accounts.ts";
import { fakeKeys } from "../device/test-keys.ts";
import { thisDevice } from "../device/this-device.ts";
import { type DeviceStore, memoryStore } from "../platform/device-store.ts";
import { asOnPhone, withWebCrypto } from "../platform/test-hermes.ts";
import { knownStanding, type Standing, standingOf } from "../recovery/standing.ts";
import type { DevicesDevice } from "./device.ts";
import { DevicesCore } from "./devices-core.ts";
import { markRemoved, removedAt } from "./removed.ts";

const phone = vi.hoisted(() => ({ module: undefined as object | undefined, native: undefined as object | undefined }));

// biome-ignore lint/style/useNamingConvention: React Native's own names.
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("@sentry/react-native", () => ({ init: () => undefined, captureException: () => "a".repeat(32) }));
vi.mock("../errors/reporting.ts", () => ({ reportError: () => undefined }));
// As Metro builds the app for a phone: the native seams, not the web build's.
vi.mock("../device/crypto", () => import("../device/crypto.native.ts"));
vi.mock("../device/platform-keys", () => import("../device/platform-keys.native.ts"));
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
const EDGE = "https://edge.example.com";
const MINE = "mine@example.com";
const OTHER = "other@example.com";
phone.module = await loadModule();

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** The key module as an iPhone answers it. */
function keyModule() {
  const keys = fakeKeys();
  return {
    generate: (alias: string, purpose: KeyPurpose) => keys.generate(alias, purpose),
    publicKey: (alias: string) => keys.publicKey(alias) ?? null,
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

/** The backend, with the edge's heads route beside it, which takes no session (backend API spec, rule 94); `offline` fails every request, `ended` refuses every session. */
function world() {
  phone.native = keyModule();
  const server = accountsBackend(withWebCrypto(() => SyloCrypto.instantiate(phone.module ?? {}, { environment: "staging" })));
  const net: { offline: boolean; ended: boolean } = { offline: false, ended: false };
  const fetch: FetchFn = async (url, init) => {
    if (net.offline) {
      throw new TypeError("Network request failed");
    }
    const at = new URL(url);
    if (net.ended && at.pathname === "/auth/token") {
      return Response.json({ error: "unauthenticated" }, { status: 401 });
    }
    if (at.origin !== EDGE) {
      return server.fetch(url, init);
    }
    const account = at.pathname.split("/").at(-1);
    const heads = [MINE, OTHER].map((email) => server.person(email)).find((person) => person.account === account)?.heads ?? [];
    return Response.json({ heads: heads.slice(Number(at.searchParams.get("from"))).map(encodeBase64url) });
  };
  return { server, net, fetch };
}
type World = ReturnType<typeof world>;

/** A launch of the app on the phone whose store is `store`, and sign-ins on it. */
function launch(store: DeviceStore, w: World) {
  asOnPhone();
  vi.stubGlobal("fetch", w.fetch);
  const refusals = new SessionRefusals();
  const fetch = refusals.watching(w.fetch);
  const device = thisDevice(store, "staging", ORIGIN, { fetch, edgeOrigin: EDGE });
  const client = new SignInClient(ORIGIN, fetch);
  const enroll = enrollOrSignInAgain(device.enroll, { store, identity: () => device.identity(), signInAgain: () => undefined });
  const signIn = async (email: string) => {
    const { session, user } = w.server.signIn(email, await device.identity());
    const tokens = new SessionTokenSource(client, session, { enroll });
    const backendToken = () => tokens.backendToken();
    const sources = {
      account: () => device.account(),
      edgeToken: () => tokens.edgeToken(),
      useAccount: (account: string) => device.useAccount(account),
      isRemoved: () => device.isRemoved(),
    };
    const source = device.devices(backendToken, EDGE);
    if (source === undefined) {
      throw new Error("no device list");
    }
    return {
      user,
      sources,
      source: { ...source, label: () => "A phone", refusals },
      backendToken,
      standing: () => knownStanding(store, user, sources),
      recovery: (joined: () => void = () => undefined) => device.recovery(backendToken, joined),
      signer: () => device.signer(backendToken),
    };
  };
  return { device, signIn };
}

function must<T extends object>(result: ({ readonly ok: true } & T) | { readonly ok: false; readonly code: string }): { readonly ok: true } & T {
  if (!result.ok) {
    throw new Error(result.code);
  }
  return result;
}

/** Another phone that started `email`'s account and saved its words, and removes a device of it as Settings › Devices does. */
async function starter(w: World, email: string) {
  const { device, signIn } = launch(memoryStore(), w);
  const session = await signIn(email);
  expect(await session.standing()).toBe("on");
  const shown = await session.recovery()?.show();
  expect(await shown?.save()).toEqual({ ok: true });
  return {
    words: shown?.words.join(" ") ?? "",
    /** Approves the new phone `app`, as its new-device page's code typed here does, and keeps the joined device there. */
    approve: async (app: ReturnType<typeof launch>) => {
      const { heads } = w.server.person(email);
      const pairing = app.device.pairing();
      const [joiner, approver] = [await pairing?.joiner(), await device.pairing()?.approver(session.backendToken)];
      if (joiner === undefined || approver === undefined) {
        throw new Error("no device to pair");
      }
      expect(await approver.adoptChain(heads)).toBe(true);
      const exp = Date.now() + 60_000;
      const made = joiner.create(exp);
      const met = approver.join({ kind: "device", initiator: "joiner", exp, pairing: made.id, secret: made.secret });
      expect(made.pairing.finish({ peer: met.share, now: Date.now() }).ok).toBe(true);
      const offer = must(await joiner.offer(made.pairing, "A phone"));
      expect(met.pairing.finish({ peer: made.share, now: Date.now() }).ok).toBe(true);
      const shownTo = must(approver.openOffer(met.pairing, offer.box));
      const approved = must(await approver.approveDevice(met.pairing, shownTo.device ?? offer.entry, approver.check("Add")));
      const opened = must(joiner.open(made.pairing, approved.transfer, [...heads]));
      heads.push(opened.head);
      await pairing?.joined(must(opened.bind(opened.head)).joining);
    },
    remove: async (id: Uint8Array) => {
      const own = await session.source.device();
      const { heads } = w.server.person(email);
      expect(await own?.adoptChain(heads)).toBe(true);
      const signed = await own?.signRemoval(id, "Remove");
      if (signed?.ok !== true) {
        throw new Error("the removal wasn't signed");
      }
      heads.push(signed.head);
    },
  };
}

/** The phone of the report: on MINE, joined with the words, then signed in to OTHER, when MINE's other device removes it. */
async function removedPhone() {
  const w = world();
  const first = await starter(w, MINE);
  const store = memoryStore();
  const app = launch(store, w);
  const mine = await app.signIn(MINE);
  expect(await mine.standing()).toBe("off");
  expect(await mine.recovery()?.join(first.words)).toEqual({ ok: true });
  expect(await mine.standing()).toBe("on");
  const old = (await mine.source.current())?.id ?? new Uint8Array();
  expect(await (await app.signIn(OTHER)).standing()).toBe("on");
  await first.remove(old);
  return { w, first, store, app, old };
}

/** What the session's owner runs of a sign-in: its standing, and the device list's core, which tells it of a removal. */
function run(session: Awaited<ReturnType<ReturnType<typeof launch>["signIn"]>>, store: DeviceStore) {
  const seen: { standing: Standing; joined: () => void; lookAgain: () => void } = { standing: "checking", joined: () => undefined, lookAgain: () => undefined };
  const host = createHost((h) => void Object.assign(seen, standingOf(h, { user: session.user, store, sources: session.sources })));
  host.run();
  const core = new DevicesCore({ ...session.source, onRemoved: () => seen.lookAgain() });
  const end = () => {
    core.dispose();
    host.dispose();
  };
  /** The backend refusing the removed device's first proof, which is the cue to read the chain; then what the looks come to. */
  const refused = async () => {
    await core.start();
    session.source.refusals.tell();
    await core.refresh();
    await settle();
  };
  return { seen, core, refused, end };
}

const settle = async () => {
  for (let turn = 0; turn < 20; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

/** The removal found on the phone in a run of MINE's session, which has ended since. */
async function knownRemoved() {
  const made = await removedPhone();
  const { seen, refused, end } = run(await made.app.signIn(MINE), made.store);
  await vi.waitFor(() => expect(seen.standing).not.toBe("checking"));
  await refused();
  expect(await removedAt(made.store, made.old)).toBeDefined();
  end();
  return made;
}

const idOf = async (session: { source: { current(): Promise<{ readonly id: Uint8Array } | undefined> } }) => (await session.source.current())?.id;

describe("a phone another device removed, signed in to the account again", () => {
  it("is off the account when it already knew it was removed, in that run and after a relaunch", async () => {
    const { w, store, app, old } = await knownRemoved();
    const again = await app.signIn(MINE);
    expect(await again.standing()).toBe("off");
    // still the device the list tells of, and erases when the person says so
    expect(await idOf(again)).toEqual(old);
    expect(await (await launch(store, w).signIn(MINE)).standing()).toBe("off");
  });

  it("is off the account once the removal is found after the sign-in, in the same run", async () => {
    const { store, app, old } = await removedPhone();
    const { seen, refused, end } = run(await app.signIn(MINE), store);
    await vi.waitFor(() => expect(seen.standing).toBe("on"));
    expect(await removedAt(store, old)).toBeUndefined();
    await refused();
    expect(seen.standing).toBe("off");
    end();
  });

  it("stays on when a refusal comes but its chain still lists it", async () => {
    const w = world();
    const first = await starter(w, MINE);
    const store = memoryStore();
    const app = launch(store, w);
    const mine = await app.signIn(MINE);
    await mine.standing();
    expect(await mine.recovery()?.join(first.words)).toEqual({ ok: true });
    w.server.signIn(OTHER, undefined);
    const { seen, refused, end } = run(mine, store);
    await refused();
    seen.lookAgain();
    await settle();
    expect(seen.standing).toBe("on");
    end();
  });
});

describe("joining again", () => {
  it.each(["the recovery words", "another device's approval"])(
    "with %s puts the phone on the account for good, its old keys kept and never taken up",
    async (way) => {
      const { w, first, store, app, old } = await knownRemoved();
      const again = await app.signIn(MINE);
      const { seen, end } = run(again, store);
      await vi.waitFor(() => expect(seen.standing).toBe("off"));
      if (way === "the recovery words") {
        expect(await again.recovery(() => seen.joined())?.join(first.words)).toEqual({ ok: true });
        await settle();
        expect(seen.standing).toBe("on");
      } else {
        await first.approve(app);
      }
      end();
      const fresh = await idOf(again);
      expect(fresh).not.toEqual(old);
      const account = w.server.person(MINE).account ?? "";
      // the removed device waits aside with its keys: nothing of it was erased or written over
      const [aside] = await slotsOf(store, account);
      expect(aside).toBeDefined();
      expect(await removedAt(store, old)).toBeDefined();

      for (const current of [app, launch(store, w)]) {
        for (const email of [MINE, OTHER, MINE]) {
          const back = await current.signIn(email);
          expect(await back.standing()).toBe("on");
          expect(await back.signer()).toBeDefined();
          expect(w.server.person(email).account).toBe(encodeBase64url((await current.device.account()) ?? new Uint8Array()));
        }
        const session = await current.signIn(MINE);
        expect(await session.standing()).toBe("on");
        expect(await idOf(session)).toEqual(fresh);
        expect(await slotsOf(store, account)).toContain(aside);
      }
    },
  );

  it("is found on the phone ahead of the removed device, wherever each is kept", async () => {
    const { first, store, app, old } = await knownRemoved();
    const again = await app.signIn(MINE);
    expect(await again.standing()).toBe("off");
    expect(await again.recovery()?.join(first.words)).toEqual({ ok: true });
    const fresh = await idOf(again);
    expect(await (await app.signIn(OTHER)).standing()).toBe("on");
    // the removed device put last on the shelf, which is read newest first
    const index = JSON.parse((await store.get("sylo.devices")) ?? "[]");
    await store.set("sylo.devices", JSON.stringify(index.reverse()));
    const back = await app.signIn(MINE);
    expect(await back.standing()).toBe("on");
    expect(await idOf(back)).toEqual(fresh);
    expect(fresh).not.toEqual(old);
  });

  it("leaves the phone on the account with a look at the removal still under way", async () => {
    const { first, store, app } = await removedPhone();
    const again = await app.signIn(MINE);
    const { seen, refused, end } = run(again, store);
    await refused();
    seen.lookAgain();
    expect(await again.recovery(() => seen.joined())?.join(first.words)).toEqual({ ok: true });
    await settle();
    expect(seen.standing).toBe("on");
    end();
  });
});

describe("the device list, once the phone joined again with the words in the same run", () => {
  it("says no more of the removed device though it can't be read, erases nothing of the new one, and tells of a removal of that one too", async () => {
    const { w, first, store, app, old } = await knownRemoved();
    const again = await app.signIn(MINE);
    const { seen, core, refused, end } = run(again, store);
    await vi.waitFor(() => expect(seen.standing).toBe("off"));
    await core.start();
    expect(core.getSnapshot().state).toBe("removed");
    let isListed: Promise<void> | undefined;
    const joined = () => {
      w.net.offline = true;
      seen.joined();
      isListed = core.joined();
    };
    expect(await again.recovery(joined)?.join(first.words)).toEqual({ ok: true });
    await isListed;
    expect(core.getSnapshot().state).not.toBe("removed");
    expect(core.getSnapshot().removed).toBeUndefined();
    w.net.offline = false;

    const fresh = (await idOf(again)) ?? new Uint8Array();
    expect(fresh).not.toEqual(old);
    await core.eraseRemoved();
    expect(await idOf(again)).toEqual(fresh);
    expect(await again.signer()).toBeDefined();

    await first.remove(fresh);
    await refused();
    expect(await removedAt(store, fresh)).toBeDefined();
    expect(core.getSnapshot().state).toBe("removed");
    expect(seen.standing).toBe("off");
    end();
  });

  it("is read again for the new one", async () => {
    const { first, store, app } = await knownRemoved();
    const again = await app.signIn(MINE);
    const device = vi.fn(again.source.device);
    const { seen, core, end } = run({ ...again, source: { ...again.source, device } }, store);
    await vi.waitFor(() => expect(seen.standing).toBe("off"));
    await core.start();
    expect(await again.recovery(() => seen.joined())?.join(first.words)).toEqual({ ok: true });
    device.mockClear();
    await core.joined();
    expect(device).toHaveBeenCalled();
    expect(core.getSnapshot().state).not.toBe("removed");
    end();
  });

  it("erases nothing of the new device when asked before it was told of the join", async () => {
    const { first, store, app } = await knownRemoved();
    const again = await app.signIn(MINE);
    const { seen, core, end } = run(again, store);
    await vi.waitFor(() => expect(seen.standing).toBe("off"));
    await core.start();
    expect(await again.recovery(() => seen.joined())?.join(first.words)).toEqual({ ok: true });
    const fresh = await idOf(again);
    expect(core.getSnapshot().state).toBe("removed");
    await core.eraseRemoved();
    expect(await idOf(again)).toEqual(fresh);
    expect(await again.signer()).toBeDefined();
    expect(await (await app.signIn(MINE)).standing()).toBe("on");
    end();
  });
});

/**
 * A phone with two devices of MINE: `earlier`, which didn't open at a launch and was kept aside, and `later`, which joined meanwhile and is current.
 * Both are on the account's chain.
 */
async function twoDevices() {
  const w = world();
  const first = await starter(w, MINE);
  const store = memoryStore();
  const joinedOn = async (launched: ReturnType<typeof launch>) => {
    const session = await launched.signIn(MINE);
    expect(await session.standing()).toBe("off");
    expect(await session.recovery()?.join(first.words)).toEqual({ ok: true });
    return (await idOf(session)) ?? new Uint8Array();
  };
  const earlier = await joinedOn(launch(store, w));
  const record = (await store.get(DEVICE_KEY)) ?? "";
  await store.delete(DEVICE_KEY);
  const app = launch(store, w);
  const later = await joinedOn(app);
  expect(later).not.toEqual(earlier);
  const account = w.server.person(MINE).account ?? "";
  await shelve(store, account, (slot) => store.set(slot, record));
  /** Another device removes `id`, which is this phone's current one, and the phone finds it in a run of MINE's session. */
  const removed = async (id: Uint8Array) => {
    await first.remove(id);
    const session = await app.signIn(MINE);
    const { seen, refused, end } = run(session, store);
    await vi.waitFor(() => expect(seen.standing).toBe("on"));
    await refused();
    expect(await removedAt(store, id)).toBeDefined();
    end();
    return { session, standing: seen.standing };
  };
  return { w, store, app, account, earlier, later, removed };
}

describe("a phone that keeps two devices for the account", () => {
  it("takes the newest at a sign-in while nobody removed either", async () => {
    const { app, later } = await twoDevices();
    expect(await (await app.signIn(OTHER)).standing()).toBe("on");
    const back = await app.signIn(MINE);
    expect(await back.standing()).toBe("on");
    expect(await idOf(back)).toEqual(later);
  });

  it("goes on with the other, still on the account, once the current one is removed: there is nothing to join", async () => {
    const { store, account, earlier, later, removed } = await twoDevices();
    const { session, standing } = await removed(later);
    expect(standing).toBe("on");
    expect(await idOf(session)).toEqual(earlier);
    expect(await session.signer()).toBeDefined();
    expect(await slotsOf(store, account)).toHaveLength(1);
  });

  it("joins once both are removed, keeping the current one in place, and the newest after another account had the phone", async () => {
    const { store, app, account, earlier, later, removed } = await twoDevices();
    await removed(later);
    const { session, standing } = await removed(earlier);
    expect(standing).toBe("off");
    expect(await idOf(session)).toEqual(earlier);
    expect(await app.device.useAccount(account)).toBe(true);
    expect(await idOf(session)).toEqual(earlier);
    expect(await slotsOf(store, account)).toHaveLength(1);
    expect(await (await app.signIn(OTHER)).standing()).toBe("on");
    const back = await app.signIn(MINE);
    expect(await back.standing()).toBe("off");
    expect(await idOf(back)).toEqual(earlier);
  });

  it("keeps the one whose own rotation can't be read now: it isn't known to be removed, and may hold the account's new root key", async () => {
    const { store, app, later } = await twoDevices();
    await markRemoved(store, later, Date.now());
    const real = AppDevice.prototype.devices;
    vi.spyOn(AppDevice.prototype, "devices").mockImplementation(function (this: AppDevice) {
      const own = real.call(this);
      const pending = () => Promise.reject(new Error("rotation_unread"));
      return encodeBase64url(this.id) === encodeBase64url(later) ? ({ ...own, rotation: () => ({ pending }) } as unknown as DevicesDevice) : own;
    });
    expect(await (await app.signIn(OTHER)).standing()).toBe("on");
    const back = await app.signIn(MINE);
    expect(await back.standing()).toBe("on");
    expect(await idOf(back)).toEqual(later);
  });
});

describe("what never sends a phone to join", () => {
  it("is no connection, for a healthy phone: it stays on, without asking", async () => {
    const { w, store, app } = await removedPhone();
    const other = await app.signIn(OTHER);
    expect(await other.standing()).toBe("on");
    w.net.offline = true;
    const { seen, refused, end } = run(other, store);
    await refused();
    seen.lookAgain();
    await settle();
    expect(seen.standing).toBe("on");
    end();
  });

  it("is no connection or an ended session, for a removed one: it can't join with either, and is asked once it can", async () => {
    const { w, store, app } = await knownRemoved();
    const again = await app.signIn(MINE);
    w.net.offline = true;
    const { seen, end } = run(again, store);
    await vi.waitFor(() => expect(seen.standing).toBe("unknown"));
    w.net.offline = false;
    seen.lookAgain();
    await vi.waitFor(() => expect(seen.standing).toBe("off"));
    end();
    const ended = await app.signIn(MINE);
    w.net.ended = true;
    expect(await ended.standing()).toBe("unknown");
  });

  it.each(["still to be seen through", "that kept this device", "whose record doesn't read"])("is a rotation %s", async (rotation) => {
    const { app } = await knownRemoved();
    const real = AppDevice.prototype.devices;
    vi.spyOn(AppDevice.prototype, "devices").mockImplementation(function (this: AppDevice) {
      const own = real.call(this);
      const pending = async () => {
        if (rotation === "whose record doesn't read") {
          throw new Error("rotation_unread");
        }
        return rotation === "still to be seen through" ? { head: new Uint8Array(32) } : undefined;
      };
      return { ...own, rotation: () => ({ pending }), keptByRotation: () => rotation === "that kept this device" } as unknown as DevicesDevice;
    });
    expect(await (await app.signIn(MINE)).standing()).toBe("on");
  });
});
