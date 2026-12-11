// A device that "Remove and lock out" on another device signed out (crypto objects spec, rule 343), as the device list's core meets it: its
// session ended, so it reads its chain from the edge's heads route, finds the chain moved to an identity it doesn't hold, says so, and
// erases what it kept at once. The device and the edge stand in; whether a chain holds a rotation is the crypto core's to say.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { beforeEach, describe, expect, test } from "vitest";
import type { DevicesDevice } from "../devices/device.ts";
import { DevicesCore, type DevicesSource } from "../devices/devices-core.ts";
import { removedAt } from "../devices/removed.ts";
import { memoryStore } from "../platform/device-store.ts";
import { clearLockedOut, loadLockedOut, lockedOutNotice, onLockedOut, resetLockedOutForTests, seedLockedOut } from "./locked-out.ts";
import { placeOf, standingOf } from "./standing.ts";
import { lockOutBlockLine } from "./words.ts";

const ACCOUNT = new Uint8Array(32).fill(4);
const ID = new Uint8Array(16).fill(1);
const NOW = 1_800_000_000_000;

interface Made {
  readonly core: DevicesCore;
  readonly source: DevicesSource;
  readonly erased: string[];
  /** Whether the device was still kept each time its host's link was let go. */
  letGo: boolean[];
  removedTold: number;
  signedOut: number;
  adopted: number;
}

/** A phone whose session ended: `device()` gives nothing, and `current()` the device as it is kept, with what the chain it adopts says of it. */
function phone(says: {
  listed: boolean;
  lockedOut: boolean;
  readonly rotating?: boolean;
  readonly platform?: string;
  /** The chain's kept entry carries this device's own keys: its own rotation. */
  readonly own?: boolean;
  /** Where the chain says the Sylo lives, on a build that offers a lock-out; left out, the build offers none. */
  readonly home?: "here" | "elsewhere" | "cloud";
  /** What letting the host's link go does: resolves when left out. */
  readonly letGo?: () => void | Promise<void>;
  /** How many erases fail before one goes through. */
  eraseFails?: number;
  /** The record of a rotation it keeps doesn't read. */
  readonly unread?: boolean;
}): Made {
  const store = memoryStore();
  const made: Made = {
    erased: [],
    letGo: [],
    removedTold: 0,
    signedOut: 0,
    adopted: 0,
    core: undefined as unknown as DevicesCore,
    source: undefined as unknown as DevicesSource,
  };
  let isKept = true;
  const device = {
    id: ID,
    account: () => ACCOUNT,
    pin: () => ({ seq: 3, head: Uint8Array.of(3) }),
    heads: () => [Uint8Array.of(0)],
    adoptChain: async () => {
      made.adopted += 1;
      return true;
    },
    listed: () => (says.listed ? [{ id: ID, dev: false }] : [{ id: new Uint8Array(16).fill(2), dev: false }]),
    lockedOut: () => says.lockedOut && says.own !== true,
    keptByRotation: () => says.own === true,
    home: () => ({ here: ID, elsewhere: new Uint8Array(16).fill(5), cloud: null })[says.home ?? "cloud"],
    rotation: () => ({
      pending: async () => {
        if (says.unread === true) {
          throw Object.assign(new Error("the kept rotation doesn't read"), { code: "rotation_unread" });
        }
        return says.rotating === true ? { head: Uint8Array.of(9), wrap: undefined, stage: "made" } : undefined;
      },
    }),
  } as unknown as DevicesDevice;
  const source: DevicesSource = {
    device: async () => undefined,
    current: async () => (isKept ? device : undefined),
    target: {
      origin: "https://api.example.com",
      edgeOrigin: "https://edge.example.com",
      backendToken: async () => "token",
      fetch: async (url) =>
        String(url).startsWith("https://edge.example.com/v1/heads/")
          ? Response.json({ heads: [encodeBase64url(Uint8Array.of(7))] })
          : Response.json({ error: "unauthenticated" }, { status: 401 }),
    },
    store,
    platform: says.platform ?? "ios",
    label: () => "A phone",
    erase: async (account) => {
      if ((says.eraseFails ?? 0) > 0) {
        says.eraseFails = (says.eraseFails ?? 0) - 1;
        throw new Error("the keychain refused");
      }
      made.erased.push(account);
      isKept = false;
    },
    onRemoved: () => {
      made.removedTold += 1;
    },
    onLockedOut: () => {
      // told before the keys go: the device is still here then
      made.letGo.push(isKept);
      return says.letGo?.();
    },
    letGoWithin: 40,
    ...(says.home === undefined ? {} : { offersLockOut: true }),
    onErased: () => {
      made.signedOut += 1;
    },
    now: () => NOW,
  };
  return Object.assign(made, { source, core: new DevicesCore(source) });
}

beforeEach(() => {
  resetLockedOutForTests();
});

describe("a device a rotation on another device removed", () => {
  test("says it was signed out, drops what it kept and its keys at once, and signs the person out", async () => {
    const p = phone({ listed: false, lockedOut: true });
    let told = 0;
    onLockedOut(() => {
      told += 1;
    });
    await p.core.refresh();
    expect(p.core.getSnapshot()).toMatchObject({ state: "removed", removed: { at: NOW, isErased: true, byRotation: true }, devices: [], logins: [] });
    expect(lockedOutNotice()).toEqual({ at: NOW, erased: true });
    expect(told).toBe(2);
    expect(p.erased).toEqual([encodeBase64url(ACCOUNT)]);
    expect(p.removedTold).toBe(1);
    expect(p.signedOut).toBe(1);
    // nothing is kept as a plain removal's is: there is no device left here to say it of
    expect(await removedAt(p.source.store, ID)).toBeUndefined();
  });

  test("never loops: a second look finds no device, erases nothing more and signs nobody out again", async () => {
    const p = phone({ listed: false, lockedOut: true });
    await p.core.refresh();
    await p.core.refresh();
    await p.core.refresh();
    expect(p.erased).toHaveLength(1);
    expect(p.signedOut).toBe(1);
    expect(p.removedTold).toBe(1);
    expect(p.core.getSnapshot().state).toBe("removed");
  });

  test("the note is kept for the next launch, and goes once the person goes on to pair again", async () => {
    const p = phone({ listed: false, lockedOut: true });
    await p.core.refresh();
    resetLockedOutForTests();
    expect(lockedOutNotice()).toBeUndefined();
    await loadLockedOut(p.source.store);
    expect(lockedOutNotice()).toEqual({ at: NOW, erased: true });
    expect(await clearLockedOut(p.source.store)).toBe(true);
    resetLockedOutForTests();
    await loadLockedOut(p.source.store);
    expect(lockedOutNotice()).toBeUndefined();
  });

  test("a plain removal stays as it was: the person is told, and the keys wait for their word", async () => {
    const p = phone({ listed: false, lockedOut: false });
    await p.core.refresh();
    expect(p.core.getSnapshot()).toMatchObject({ state: "removed", removed: { at: NOW, isErased: false } });
    expect(p.core.getSnapshot().removed?.byRotation).toBeUndefined();
    expect(lockedOutNotice()).toBeUndefined();
    expect(p.erased).toEqual([]);
    expect(p.signedOut).toBe(0);
    expect(await removedAt(p.source.store, ID)).toBe(NOW);
  });

  test("a browser's own device is signed out the same way", async () => {
    const p = phone({ listed: false, lockedOut: true, platform: "web" });
    await p.core.refresh();
    expect(p.core.getSnapshot().removed).toEqual({ at: NOW, isErased: true, byRotation: true });
    expect(lockedOutNotice()).toEqual({ at: NOW, erased: true });
  });

  test("an erase that fails is never said done: nobody is signed out, the way on stays shut, and the next look erases", async () => {
    const p = phone({ listed: false, lockedOut: true, eraseFails: 1 });
    await p.core.refresh();
    expect(p.core.getSnapshot().removed).toEqual({ at: NOW, isErased: false, byRotation: true });
    expect(lockedOutNotice()).toEqual({ at: NOW, account: encodeBase64url(ACCOUNT), erased: false });
    expect(p.signedOut).toBe(0);
    // the cover's button does nothing yet: the note stays, and the cover with it
    expect(await clearLockedOut(p.source.store)).toBe(false);
    expect(lockedOutNotice()).toBeDefined();
    // the next launch: the note is read from the store, and the erase goes through
    resetLockedOutForTests();
    await p.core.refresh();
    expect(p.erased).toEqual([encodeBase64url(ACCOUNT)]);
    expect(p.core.getSnapshot().removed).toEqual({ at: NOW, isErased: true, byRotation: true });
    expect(p.signedOut).toBe(1);
    expect(await clearLockedOut(p.source.store)).toBe(true);
  });

  test("across a relaunch: the quick copy seeded first names no account, the store's does, and the erase is tried again and frees the way on", async () => {
    const p = phone({ listed: false, lockedOut: true, eraseFails: 1 });
    await p.core.refresh();
    expect(lockedOutNotice()?.erased).toBe(false);
    // the app starts again: the cover is seeded from its quick copy, which keeps only when and whether the erase finished
    resetLockedOutForTests();
    seedLockedOut({ at: NOW, erased: false });
    expect(lockedOutNotice()).toEqual({ at: NOW, erased: false });
    expect(await clearLockedOut(p.source.store)).toBe(false);
    await p.core.refresh();
    expect(p.erased).toEqual([encodeBase64url(ACCOUNT)]);
    expect(lockedOutNotice()).toEqual({ at: NOW, erased: true });
    expect(p.signedOut).toBe(1);
    expect(await clearLockedOut(p.source.store)).toBe(true);
  });

  test("a note whose write to the store failed names no account: the device still here says whose, and the erase runs", async () => {
    const p = phone({ listed: false, lockedOut: true, eraseFails: 1 });
    const set = p.source.store.set.bind(p.source.store);
    p.source.store.set = async (key, value) => {
      if (key === "sylo.rotation.locked-out") {
        throw new Error("the store didn't take it");
      }
      await set(key, value);
    };
    await p.core.refresh();
    expect(p.erased).toEqual([]);
    // the app starts again with only its quick copy: no account anywhere but on the device
    resetLockedOutForTests();
    seedLockedOut({ at: NOW, erased: false });
    await p.core.refresh();
    expect(p.erased).toEqual([encodeBase64url(ACCOUNT)]);
    expect(lockedOutNotice()?.erased).toBe(true);
  });

  test("a look that throws is said on the list, not lost", async () => {
    const p = phone({ listed: false, lockedOut: false, unread: true });
    await p.core.refresh();
    expect(p.core.getSnapshot().problem?.code).toBe("rotation_unread");
    expect(p.erased).toEqual([]);
  });

  test("a seeded notice whose erase finished is left as it is", async () => {
    const p = phone({ listed: false, lockedOut: true });
    await p.core.refresh();
    resetLockedOutForTests();
    seedLockedOut({ at: NOW, erased: true });
    await loadLockedOut(p.source.store);
    expect(lockedOutNotice()).toEqual({ at: NOW, erased: true });
  });

  test("a phone removed first and rotated out later moves to the signed-out path once its chain shows the rotation", async () => {
    const says = { listed: false, lockedOut: false };
    const p = phone(says);
    await p.core.refresh();
    expect(p.core.getSnapshot().removed).toEqual({ at: NOW, isErased: false });
    expect(p.erased).toEqual([]);
    says.lockedOut = true;
    await p.core.refresh();
    expect(p.core.getSnapshot().removed).toEqual({ at: NOW, isErased: true, byRotation: true });
    expect(lockedOutNotice()).toEqual({ at: NOW, erased: true });
    expect(await removedAt(p.source.store, ID)).toBeUndefined();
  });

  test("its own rotation is never its removal, even with nothing kept of it: the kept entry carries its keys, and nothing is erased", async () => {
    const p = phone({ listed: false, lockedOut: true, own: true });
    await p.core.refresh();
    await p.core.refresh();
    expect(p.core.getSnapshot().state).toBe("unavailable");
    expect(lockedOutNotice()).toBeUndefined();
    expect(p.erased).toEqual([]);
    expect(p.signedOut).toBe(0);
    expect(await removedAt(p.source.store, ID)).toBeUndefined();
  });

  test("the desktop app is signed out the same way: its host's link is let go first, then its keys, with no question", async () => {
    for (const platform of ["macos", "windows", "linux"]) {
      resetLockedOutForTests();
      const p = phone({ listed: false, lockedOut: true, platform });
      await p.core.refresh();
      expect(p.core.getSnapshot().removed).toEqual({ at: NOW, isErased: true, byRotation: true });
      expect(lockedOutNotice()).toEqual({ at: NOW, erased: true });
      expect(p.erased).toEqual([encodeBase64url(ACCOUNT)]);
      // the link went while the device was still here, once
      expect(p.letGo).toEqual([true]);
      expect(p.signedOut).toBe(1);
      expect(await removedAt(p.source.store, ID)).toBeUndefined();
    }
  });

  test("a desktop whose keys didn't go lets its host's link go again at each look, until they have", async () => {
    const p = phone({ listed: false, lockedOut: true, platform: "macos", eraseFails: 1 });
    await p.core.refresh();
    expect(p.core.getSnapshot().removed).toEqual({ at: NOW, isErased: false, byRotation: true });
    expect(p.letGo).toEqual([true]);
    expect(p.signedOut).toBe(0);
    await p.core.refresh();
    expect(p.core.getSnapshot().removed).toEqual({ at: NOW, isErased: true, byRotation: true });
    expect(p.letGo).toEqual([true, true]);
    // erased: nothing is let go again, and nothing more is asked of the keys
    await p.core.refresh();
    expect(p.letGo).toEqual([true, true]);
    expect(p.erased).toEqual([encodeBase64url(ACCOUNT)]);
  });

  test("the erase waits for the host's link to be let go, and goes ahead when that hangs or fails", async () => {
    // it resolves: the keys go only after it has
    const order: string[] = [];
    const waited = phone({
      listed: false,
      lockedOut: true,
      platform: "macos",
      letGo: async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        order.push("unlinked");
      },
    });
    const erase = waited.source.erase;
    Object.assign(waited.source, {
      erase: async (account: string) => {
        order.push("erased");
        await erase(account);
      },
    });
    await waited.core.refresh();
    expect(order).toEqual(["unlinked", "erased"]);
    expect(waited.core.getSnapshot().removed).toEqual({ at: NOW, isErased: true, byRotation: true });
    // it never answers: the keys go once the bound has passed
    resetLockedOutForTests();
    const hung = phone({ listed: false, lockedOut: true, platform: "macos", letGo: () => new Promise<void>(() => undefined) });
    const began = Date.now();
    await hung.core.refresh();
    expect(Date.now() - began).toBeGreaterThanOrEqual(35);
    expect(hung.erased).toEqual([encodeBase64url(ACCOUNT)]);
    expect(hung.signedOut).toBe(1);
    // it rejects, or throws outright: the keys go all the same
    for (const letGo of [
      () => Promise.reject(new Error("the host refused")),
      () => {
        throw new Error("no host here");
      },
    ]) {
      resetLockedOutForTests();
      const failed = phone({ listed: false, lockedOut: true, platform: "macos", letGo });
      await failed.core.refresh();
      expect(failed.letGo).toEqual([true]);
      expect(failed.erased).toEqual([encodeBase64url(ACCOUNT)]);
      expect(failed.core.getSnapshot().removed).toEqual({ at: NOW, isErased: true, byRotation: true });
    }
  });

  test("a desktop that another device removed the plain way keeps its keys for the person's word, as a phone does", async () => {
    const p = phone({ listed: false, lockedOut: false, platform: "macos" });
    await p.core.refresh();
    expect(p.core.getSnapshot().removed).toEqual({ at: NOW, isErased: false });
    expect(lockedOutNotice()).toBeUndefined();
    expect(p.erased).toEqual([]);
    expect(p.letGo).toEqual([]);
  });

  test("a device still listed is neither", async () => {
    const p = phone({ listed: true, lockedOut: false });
    await p.core.refresh();
    expect(p.core.getSnapshot().state).toBe("unavailable");
    expect(p.erased).toEqual([]);
  });

  test("a device that kept a rotation of its own is never taken for removed: its new entry has a new id", async () => {
    const p = phone({ listed: false, lockedOut: true, rotating: true });
    await p.core.refresh();
    expect(p.core.getSnapshot().state).toBe("unavailable");
    expect(lockedOutNotice()).toBeUndefined();
    expect(p.erased).toEqual([]);
    expect(await removedAt(p.source.store, ID)).toBeUndefined();
  });
});

describe("who can lock a device out, and from where", () => {
  const signers = { committed: true, biometric: true, homeElsewhere: false, wrapNamed: true };

  test("only a phone: a browser and the desktop app say where to do it", () => {
    expect(placeOf("ios")).toBe("phone");
    expect(placeOf("android")).toBe("phone");
    expect(placeOf("web")).toBe("web");
    expect(placeOf("macos")).toBe("desktop");
    expect(placeOf("windows")).toBe("desktop");
    expect(standingOf("web", signers, true)).toEqual({ can: false, why: "web" });
    expect(standingOf("desktop", signers, true)).toEqual({ can: false, why: "desktop" });
  });

  test("the desktop app on an account whose Sylo lives on a computer says to move it back first, then use the phone", async () => {
    for (const home of ["here", "elsewhere"] as const) {
      const hosted = phone({ listed: true, lockedOut: false, platform: "macos", home });
      expect(await hosted.core.lockOutStanding()).toEqual({ can: false, why: "desktop_home" });
    }
    const cloud = phone({ listed: true, lockedOut: false, platform: "windows", home: "cloud" });
    expect(await cloud.core.lockOutStanding()).toEqual({ can: false, why: "desktop" });
    // the two lines name the same route: back to Sylo's cloud first, then the phone
    for (const why of ["desktop_home", "home_elsewhere"] as const) {
      expect(lockOutBlockLine(why)).toContain("move your Sylo back to Sylo's cloud first");
      expect(lockOutBlockLine(why)).not.toContain("from that computer");
    }
  });

  test("a trusted biometric key signs, and the words are asked for where the account has any", () => {
    expect(standingOf("phone", signers, undefined)).toEqual({ can: true, way: "biometric", words: "ask" });
    expect(standingOf("phone", { ...signers, committed: false, wrapNamed: false }, true)).toEqual({ can: true, way: "biometric", words: "ask" });
    // unknown whether the account has a wrap: asked, never guessed
    expect(standingOf("phone", { ...signers, committed: false, wrapNamed: false }, undefined)).toEqual({ can: true, way: "biometric", words: "ask" });
    expect(standingOf("phone", { ...signers, committed: false, wrapNamed: false }, false)).toEqual({ can: true, way: "biometric", words: "new" });
  });

  test("without one, the committed words sign; with neither, nothing does", () => {
    expect(standingOf("phone", { ...signers, biometric: false }, true)).toEqual({ can: true, way: "words" });
    expect(standingOf("phone", { ...signers, biometric: false, committed: false }, true)).toEqual({ can: false, why: "no_signer" });
  });

  test("a Sylo on another computer, keys still moving and a device with no rotation each say why", () => {
    expect(standingOf("phone", { ...signers, homeElsewhere: true }, true)).toEqual({ can: false, why: "home_elsewhere" });
    expect(standingOf("phone", { blocked: "keys_moving" }, true)).toEqual({ can: false, why: "keys_moving" });
    expect(standingOf("phone", { blocked: "unavailable" }, true)).toEqual({ can: false, why: "unavailable" });
    expect(standingOf("phone", undefined, true)).toEqual({ can: false, why: "unavailable" });
  });
});
