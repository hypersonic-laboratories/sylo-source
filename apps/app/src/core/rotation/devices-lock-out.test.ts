// "Remove and lock out" as the device list's core runs it (core/devices/devices-core.ts): new recovery words stay in its memory until the
// person has them, and are said lost when the app stopped first; a phone another device removed still locks the others out, before
// anything of it is erased; and a biometric key a new face or finger ended leaves the recovery words to sign. The device, the backend
// and the edge stand in.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { beforeEach, describe, expect, test } from "vitest";
import type { DevicesDevice } from "../devices/device.ts";
import { DevicesCore, type DevicesSource } from "../devices/devices-core.ts";
import { markRemoved } from "../devices/removed.ts";
import { type DeviceStore, memoryStore } from "../platform/device-store.ts";
import { readAfter } from "./after.ts";
import type { PendingRotation, RotatingDevice, RotationMade, RotationSigners } from "./device.ts";
import { resetLockedOutForTests } from "./locked-out.ts";

const ACCOUNT = new Uint8Array(32).fill(4);
const ID = new Uint8Array(16).fill(1);
const GENESIS = Uint8Array.of(1);
const ROTATION = Uint8Array.of(9, 9);
const NOW = 1_800_000_000_000;
const WORDS = Array.from({ length: 24 }, (_, index) => `word${index}`).join(" ");
const TRUSTED: RotationSigners = { committed: false, biometric: true, homeElsewhere: false, wrapNamed: false };

function phone(options: { store?: DeviceStore; onAccount?: boolean; makes?: RotationMade; signers?: RotationSigners; down?: boolean; off?: boolean } = {}) {
  const store = options.store ?? memoryStore();
  const served: Uint8Array[] = [GENESIS];
  const state = {
    adopted: [GENESIS] as Uint8Array[],
    pending: undefined as PendingRotation | undefined,
    begun: 0,
    rotated: 0,
    posts: 0,
    erased: 0,
    /** The backend stores what it is sent and answers nothing: every answer is lost. With `options.down`, from the moment the head is made. */
    down: false as boolean,
    /** Once its rotation is finished the phone is on the account again. */
    finished: false as boolean,
  };
  const turning: RotatingDevice = {
    signers: () => options.signers ?? TRUSTED,
    begin: async () => {
      state.begun += 1;
      state.down = options.down === true;
      const made = options.makes ?? { ok: true, head: ROTATION, wrap: undefined, words: WORDS };
      if (made.ok) {
        state.pending = { head: made.head, wrap: made.wrap, stage: "made", ...(made.words === undefined ? {} : { newWords: true as const }) };
      }
      return made;
    },
    pending: async () => state.pending,
    complete: async () => {
      state.pending = undefined;
      state.finished = true;
      return true;
    },
    abandon: async () => {
      state.pending = undefined;
    },
  };
  const device = {
    id: ID,
    account: () => ACCOUNT,
    pin: () => ({ seq: state.adopted.length - 1, head: state.adopted.at(-1) }),
    heads: () => state.adopted,
    adoptChain: async (heads: readonly Uint8Array[]) => {
      state.adopted = [...heads];
      return true;
    },
    headOf: (head: Uint8Array) => ({ seq: 1, id: head }),
    listed: () => [{ id: ID, dev: false }],
    lockedOut: () => false,
    keptByRotation: () => false,
    rotation: () => turning,
  } as unknown as DevicesDevice;
  // once its rotation is finished the phone is the kept device: opened again under a new id, its chain listing its own keys
  const kept = { ...device, id: new Uint8Array(16).fill(2), keptByRotation: () => true } as unknown as DevicesDevice;
  const now = (): DevicesDevice => (state.finished ? kept : device);
  const answer = (request: string, body: unknown): Response => {
    if (state.down) {
      if (request === "POST https://api.example.com/v1/bundle") {
        served.push(ROTATION);
      }
      throw new Error("no answer");
    }
    if (request.startsWith("GET https://api.example.com/v1/bundle")) {
      return Response.json({ heads: served.map((head) => encodeBase64url(head)) });
    }
    if (request === "POST https://api.example.com/v1/bundle") {
      state.posts += 1;
      served.push(ROTATION);
      return Response.json({ seq: 1, id: encodeBase64url(new Uint8Array(32)), sent: body });
    }
    if (request === "GET https://api.example.com/v1/ark-wrap") {
      return Response.json({ error: "wrap_not_found" }, { status: 404 });
    }
    return Response.json({ error: "unauthenticated" }, { status: 401 });
  };
  const source: DevicesSource = {
    // a phone with no session it can use (removed, offline, its token refused) is given no device, whatever its rotation came to
    device: async () => (options.onAccount === false ? undefined : now()),
    current: async () => now(),
    target: {
      origin: "https://api.example.com",
      edgeOrigin: "https://edge.example.com",
      backendToken: async () => "token",
      fetch: async (url, init) => answer(`${init?.method ?? "GET"} ${String(url)}`, init?.body),
    },
    store,
    platform: "ios",
    label: () => "A phone",
    erase: async () => {
      state.erased += 1;
    },
    reopen: async () => now(),
    // the build offers it (RELEASE.lockOut), but where a test says it doesn't
    ...(options.off === true ? {} : { offersLockOut: true }),
    onRotated: () => {
      state.rotated += 1;
    },
    now: () => NOW,
  };
  /** Another head takes the place of whatever this phone posted. */
  const lose = (): void => {
    served.splice(1, served.length, Uint8Array.of(6, 6));
  };
  return { core: new DevicesCore(source), store, state, source, lose };
}

beforeEach(() => {
  resetLockedOutForTests();
});

describe("new recovery words a rotation made", () => {
  test("are given once, stay with the device list until the person says they have them, and are never written", async () => {
    const p = phone();
    const result = await p.core.lockOut({ way: "biometric", newWords: true });
    expect(result).toMatchObject({ ok: true, words: WORDS });
    expect(p.state.rotated).toBe(1);
    // the page was left without Done: the list still shows them
    expect(p.core.getSnapshot().rotated).toEqual({ at: NOW, words: WORDS.split(" ") });
    expect(await readAfter(p.store)).toMatchObject({ wordsUnseen: true });
    expect(await p.store.get("sylo.rotation.after")).not.toContain("word3");
    await p.core.seenWords();
    expect(p.core.getSnapshot().rotated).toEqual({ at: NOW });
    expect((await readAfter(p.store))?.wordsUnseen).toBeUndefined();
  });

  test("lost when the app stopped before they were seen are said lost at the next launch, until the person puts the note away", async () => {
    const first = phone();
    await first.core.lockOut({ way: "biometric", newWords: true });
    // another run of the app, on what the phone kept: nothing in memory
    const next = phone({ store: first.store });
    await next.core.refresh().catch(() => undefined);
    expect(next.core.getSnapshot().rotated).toEqual({ at: NOW, wordsLost: true });
    await next.core.dismissRotated();
    expect(next.core.getSnapshot().rotated).toBeUndefined();
    await next.core.refresh().catch(() => undefined);
    expect(next.core.getSnapshot().rotated).toBeUndefined();
  });

  test("a rotation that made none says nothing of words", async () => {
    const p = phone({ makes: { ok: true, head: ROTATION, wrap: undefined, words: undefined } });
    expect(await p.core.lockOut({ way: "biometric" })).toEqual({ ok: true, state: "pending" });
    expect(p.core.getSnapshot().rotated).toEqual({ at: NOW });
  });
});

describe("a phone another device removed", () => {
  test("still locks the other devices out, with its keys kept: its trusted key or its words sign", async () => {
    const p = phone({ onAccount: false });
    await markRemoved(p.store, ID, NOW);
    expect(await p.core.lockOutStanding()).toEqual({ can: true, way: "biometric", words: "new" });
    expect(await p.core.lockOut({ way: "biometric" })).toMatchObject({ ok: true });
    expect(p.state.begun).toBe(1);
    expect(p.state.posts).toBe(1);
  });

  test("a phone that is simply not on the session's account is offered nothing", async () => {
    const p = phone({ onAccount: false });
    expect(await p.core.lockOutStanding()).toEqual({ can: false, why: "unavailable" });
    expect(await p.core.lockOut({ way: "biometric" })).toEqual({ ok: false, code: "unavailable_here" });
    expect(p.state.begun).toBe(0);
  });
});

describe("a removed phone whose lock-out was stored with its answer lost", () => {
  test("erases nothing while the rotation is kept, says why, and finishes it at the next look instead", async () => {
    const p = phone({ onAccount: false, down: true });
    await markRemoved(p.store, ID, NOW);
    // the head reaches the backend; the answer and the chain read after it don't come back
    expect(await p.core.lockOut({ way: "biometric" })).toMatchObject({ ok: false, code: "network", kept: true });
    expect(p.state.pending).toBeDefined();
    expect(p.core.getSnapshot().removed).toMatchObject({ isErased: false, rotationKept: true });
    // "Erase this device's keys", still offline: refused, with the reason
    await p.core.eraseRemoved();
    expect(p.state.erased).toBe(0);
    expect(p.state.pending).toBeDefined();
    expect(p.core.getSnapshot().problem?.code).toBe("rotation_kept");
    // back online: the erase press sees the rotation through, and there is nothing left to erase, since this phone is the kept device
    p.state.down = false;
    await p.core.eraseRemoved();
    expect(p.state.erased).toBe(0);
    expect(p.state.pending).toBeUndefined();
    expect(p.state.finished).toBe(true);
    expect(p.state.rotated).toBe(1);
  });

  test("found lost to another head, the rotation is dropped and the erase goes on in the same tap", async () => {
    const p = phone({ onAccount: false, down: true });
    await markRemoved(p.store, ID, NOW);
    await p.core.lockOut({ way: "biometric" });
    // back online, and another head holds the rotation's place: it can never land
    p.state.down = false;
    p.lose();
    await p.core.eraseRemoved();
    expect(p.state.pending).toBeUndefined();
    expect(p.state.finished).toBe(false);
    expect(p.state.erased).toBe(1);
    expect(p.core.getSnapshot().removed).toMatchObject({ isErased: true });
  });

  test("the head already in the chain and the session refused: Erase finishes the rotation and erases nothing, though no device is given", async () => {
    const p = phone({ onAccount: false, down: true });
    await markRemoved(p.store, ID, NOW);
    await p.core.lockOut({ way: "biometric" });
    // the chain can be read again and holds this phone's own head; its session still gives no device
    p.state.down = false;
    await p.core.eraseRemoved();
    expect(p.state.finished).toBe(true);
    expect(p.state.erased).toBe(0);
    // and a second press, on the device that now holds the account's new root key, erases nothing either
    await p.core.eraseRemoved();
    expect(p.state.erased).toBe(0);
  });

  test("a plain refresh sees it through too, with no second tap", async () => {
    const p = phone({ onAccount: false, down: true });
    await markRemoved(p.store, ID, NOW);
    await p.core.lockOut({ way: "biometric" });
    p.state.down = false;
    await p.core.refresh().catch(() => undefined);
    expect(p.state.finished).toBe(true);
    expect(p.state.begun).toBe(1);
    expect(p.state.erased).toBe(0);
  });

  test("a removed phone with no rotation kept still erases when told", async () => {
    const p = phone({ onAccount: false });
    await markRemoved(p.store, ID, NOW);
    await p.core.eraseRemoved();
    expect(p.state.erased).toBe(1);
    expect(p.core.getSnapshot().removed).toMatchObject({ isErased: true });
  });
});

describe("a build that doesn't offer it (RELEASE.lockOut off)", () => {
  test("offers none on a device's page, and begins none if asked", async () => {
    const p = phone({ off: true });
    expect(await p.core.lockOutStanding()).toEqual({ can: false, why: "off" });
    expect(await p.core.lockOut({ way: "biometric" })).toEqual({ ok: false, code: "unavailable_here" });
    expect(p.state.begun).toBe(0);
    expect(p.state.posts).toBe(0);
  });

  test("offers none on a removed phone either", async () => {
    const p = phone({ off: true, onAccount: false });
    await markRemoved(p.store, ID, NOW);
    expect(await p.core.lockOutStanding()).toEqual({ can: false, why: "off" });
    expect(await p.core.lockOut({ way: "biometric" })).toEqual({ ok: false, code: "unavailable_here" });
    expect(p.state.begun).toBe(0);
  });

  test("asked while it keeps one, sees that one through and begins none: not even when it lost its place to another head", async () => {
    const kept = phone({ off: true });
    kept.state.pending = { head: ROTATION, wrap: undefined, stage: "made" };
    expect(await kept.core.lockOut({ way: "biometric" })).toMatchObject({ ok: true });
    expect(kept.state.finished).toBe(true);
    expect(kept.state.begun).toBe(0);
    const lost = phone({ off: true });
    lost.state.pending = { head: ROTATION, wrap: undefined, stage: "made" };
    lost.lose();
    expect(await lost.core.lockOut({ way: "biometric" })).toEqual({ ok: false, code: "head_conflict" });
    expect(lost.state.pending).toBeUndefined();
    expect(lost.state.begun).toBe(0);
    expect(lost.state.posts).toBe(0);
  });

  test("still sees through a rotation whose new key the phone already keeps, and still won't erase over it", async () => {
    const p = phone({ off: true, onAccount: false });
    await markRemoved(p.store, ID, NOW);
    p.state.pending = { head: ROTATION, wrap: undefined, stage: "made" };
    // kept from a build that offered it, its head not yet posted: Erase finishes it instead, and erases nothing
    await p.core.eraseRemoved();
    expect(p.state.finished).toBe(true);
    expect(p.state.erased).toBe(0);
    expect(p.state.begun).toBe(0);
  });
});

describe("a biometric key a new face or finger ended", () => {
  test("leaves the committed recovery words to sign from then on", async () => {
    const p = phone({ makes: { ok: false, code: "invalidated" }, signers: { ...TRUSTED, committed: true } });
    expect(await p.core.lockOutStanding()).toEqual({ can: true, way: "biometric", words: "ask" });
    expect(await p.core.lockOut({ way: "biometric", words: WORDS })).toEqual({ ok: false, code: "invalidated" });
    expect(await p.core.lockOutStanding()).toEqual({ can: true, way: "words" });
  });

  test("with no words on record, nothing on this device signs any more, and it says so", async () => {
    const p = phone({ makes: { ok: false, code: "invalidated" } });
    await p.core.lockOut({ way: "biometric" });
    expect(await p.core.lockOutStanding()).toEqual({ can: false, why: "no_signer" });
  });
});
