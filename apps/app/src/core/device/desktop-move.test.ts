// A Mac whose device was made under software keys (files) while its app could not use the system's key store, and whose app then gained
// it (the entitlement): the device moves to Secure Enclave keys inside the core with no approval and no Touch ID, keeps its account, name
// and Vault, and the device it replaced is removed only after the move is kept and nothing the old one signed still needs it. The keys are
// the desktop's, stood in for by Node's P-256 keys; the store's switch is the fake's options changing under the same device, as the
// Mac's does when the build gains the entitlement. The backend and both objects are test-backend.ts's, which check every head as they do.
import { SyloCrypto, type TapeMap } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { devicesRoutes } from "../devices/backend.ts";
import { readRecords, recordId, writeRecord } from "../devices/records.ts";
import { devicesWorld, EDGE, ORIGIN } from "../devices/test-backend.ts";
import { memoryStore } from "../platform/device-store.ts";
import { registerDevice } from "../recovery/backend.ts";
import { AppDevice } from "./app-device.ts";
import { DEVICE_KEY } from "./shelf.ts";
import { fakeKeys } from "./test-keys.ts";

const START = Date.UTC(2026, 10, 6, 12, 0, 0);
const DAY = 86_400_000;
const module = await loadModule();
const crypto = async () => SyloCrypto.instantiate(module, { environment: "staging" });

/** A Mac before the entitlement: keys in files (software, a `dev` device), no biometrics, the files' folder not empty. */
async function macWithFileKeys() {
  const clock = { at: START };
  const now = () => clock.at;
  const keys = fakeKeys({ level: "software", softwareFallback: true, marksSoftware: true, biometrics: "unavailable", legacy: true });
  const store = memoryStore();
  const before = await AppDevice.open(store, "staging", { now, crypto, keys });
  const checker = await crypto();
  const w = devicesWorld(checker, before.genesis, now);
  const token = w.session();
  const target = { origin: ORIGIN, backendToken: async () => token, fetch: w.fetch };
  expect(await registerDevice(target, before.id, "macos", (request) => before.requestProof({ ...request, account: before.account() }))).toBe(true);
  const retireTarget = { ...target, edgeOrigin: EDGE };
  const open = () => AppDevice.open(store, "staging", { now, crypto, keys });
  /** The build gains the entitlement: the system's store makes hardware keys, and the files stay beneath it. */
  const gainEntitlement = (biometrics: "available" | "not-enrolled" = "available") =>
    Object.assign(keys.options, { level: "secure-enclave", softwareFallback: false, biometrics });
  return { clock, now, keys, store, before, checker, w, target, retireTarget, open, gainEntitlement };
}

/** The entry `id` has in a head: the roles of its keys. */
function entryOf(checker: SyloCrypto, head: Uint8Array | undefined, id: Uint8Array): { roles: string[] } | undefined {
  const decoded = checker.decodeObject("bundle", head ?? new Uint8Array());
  const devices = decoded.ok && Array.isArray(decoded.object.devices) ? (decoded.object.devices as TapeMap[]) : [];
  const entry = devices.find((each) => encodeBase64url(each.id as Uint8Array) === encodeBase64url(id));
  if (entry === undefined) {
    return undefined;
  }
  const roles = (Array.isArray(entry.keys) ? (entry.keys as TapeMap[]) : []).map((key) => String(key.role)).sort();
  return { roles };
}

describe("a Mac whose device keeps software keys in files, once its app can make the system's", () => {
  it("opens the device it had, which is movable, and is not movable on a Mac whose store still makes software keys", async () => {
    const mac = await macWithFileKeys();
    expect(mac.before.movable).toBe(false);
    expect(mac.before.custody().keys).toEqual({ kind: "platform", level: "software" });
    mac.gainEntitlement();
    const reopened = await mac.open();
    expect(reopened.id).toEqual(mac.before.id);
    // The device kept under the files' aliases opens (its vault reads through the fallback), and is the one to move.
    expect(reopened.movable).toBe(true);
    // A development build keeps software keys for good: nothing moves.
    Object.assign(mac.keys.options, { softwareFallback: true });
    expect((await mac.open()).movable).toBe(false);
    // Nor does a store with no files beneath it have anything to move.
    Object.assign(mac.keys.options, { softwareFallback: false, legacy: false });
    expect((await mac.open()).movable).toBe(false);
  });

  it("moves to hardware keys with the same account, no approval and no check, and the device it replaced stays listed until it is removed", async () => {
    const mac = await macWithFileKeys();
    mac.gainEntitlement();
    const old = await mac.open();
    const moved = await AppDevice.move(old, mac.target, "macos");
    expect(moved.ok).toBe(true);
    if (!moved.ok) {
      return;
    }
    const device = moved.device;
    expect(device.id).not.toEqual(old.id);
    expect(device.identity).toEqual(old.identity);
    expect(device.account()).toEqual(old.account());
    expect(device.custody()).toMatchObject({ keys: { kind: "platform", level: "secure-enclave" }, movable: false });
    expect(device.retiring).toBe(true);
    expect(mac.keys.prompts, "the move asked nobody").toEqual([]);
    expect(mac.w.heads).toHaveLength(2);
    // The new entry has the hardware's keys, biometric among them, and no marker; the old one is as it was.
    const head = mac.w.heads.at(-1);
    expect(entryOf(mac.checker, head, device.id)).toEqual({ roles: ["background", "biometric", "passcode"] });
    expect(
      device
        .devices()
        .listed()
        .find((entry) => encodeBase64url(entry.id) === encodeBase64url(old.id))?.dev,
      "the old entry is still the dev one",
    ).toBe(true);
    expect(
      device
        .devices()
        .listed()
        .find((entry) => encodeBase64url(entry.id) === encodeBase64url(device.id))?.dev,
    ).toBe(false);
    expect(mac.w.registrations.has(encodeBase64url(device.id))).toBe(true);
    // The record kept in place is the new device, and a relaunch opens it, the old files untouched beneath it.
    const relaunched = await mac.open();
    expect(relaunched.id).toEqual(device.id);
    expect(relaunched.retiring).toBe(true);
    expect([...mac.keys.made.keys()].filter((alias) => alias.endsWith(".vault"))).toHaveLength(2);
  });

  it("lists biometric keys only when the store's biometrics are available", async () => {
    const mac = await macWithFileKeys();
    mac.gainEntitlement("not-enrolled");
    const moved = await AppDevice.move(await mac.open(), mac.target, "macos");
    expect(moved.ok).toBe(true);
    if (moved.ok) {
      expect(entryOf(mac.checker, mac.w.heads.at(-1), moved.device.id)?.roles).toEqual(["background", "passcode"]);
    }
  });

  it("makes no device when the system's store makes software keys here too, and does not try again", async () => {
    const mac = await macWithFileKeys();
    Object.assign(mac.keys.options, { softwareFallback: false });
    const old = await mac.open();
    expect(old.movable).toBe(true);
    const moved = await AppDevice.move(old, mac.target, "macos");
    expect(moved).toEqual({ ok: false, failure: "no_hardware" });
    expect(old.movable, "a failed try for lack of hardware is the last").toBe(false);
    expect(mac.w.heads).toHaveLength(1);
    expect([...mac.keys.made.keys()].filter((alias) => alias.endsWith(".vault"))).toHaveLength(1);
  });

  it("leaves the old device usable when the move stops, and goes on with the keys it made, never making a second device", async () => {
    const mac = await macWithFileKeys();
    mac.gainEntitlement();
    const old = await mac.open();
    // The backend can't be reached for the head: the move stops after its keys and vault are made.
    mac.w.headAnswer = { status: 503 };
    const failed = await AppDevice.move(old, mac.target, "macos");
    expect(failed.ok).toBe(false);
    expect(mac.w.heads).toHaveLength(1);
    const relaunched = await mac.open();
    expect(relaunched.id).toEqual(old.id);
    expect(relaunched.movable).toBe(true);
    expect(relaunched.signSession(encodeBase64url(mac.checker.createActivation().keyObject)), "the old device still signs").toBeDefined();
    // The next try stores a head that is stored but whose answer is lost, and the one after finds it listed: still one new device.
    mac.w.headAnswer = "lost";
    expect((await AppDevice.move(relaunched, mac.target, "macos")).ok).toBe(false);
    mac.w.headAnswer = "spec";
    const again = await mac.open();
    const moved = await AppDevice.move(again, mac.target, "macos");
    expect(moved.ok).toBe(true);
    expect(mac.w.heads).toHaveLength(2);
    expect([...mac.keys.made.keys()].filter((alias) => alias.endsWith(".vault"))).toHaveLength(2);
  });

  it("removes the device it replaced with the account's root key alone, names the new one as the old was, and erases the files last", async () => {
    const mac = await macWithFileKeys();
    const routes = devicesRoutes(mac.retireTarget);
    expect(
      (await writeRecord(mac.before.devices(), routes, { kind: "device", id: recordId(mac.before.id), version: 0 }, { label: "Mac mini on macOS 26" })).ok,
    ).toBe(true);
    mac.gainEntitlement();
    const old = await mac.open();
    const moved = await AppDevice.move(old, mac.target, "macos");
    if (!moved.ok) {
      throw new Error(moved.failure);
    }
    const device = moved.device;
    const oldAliases = [...mac.keys.made.keys()].filter((alias) => !alias.includes(`.${device.id}.`));
    expect(oldAliases.length).toBeGreaterThan(0);
    // An object that can't be reached holds the head back: the files stay, and the next try finishes it without signing another head.
    mac.w.keyrelease.reachable = false;
    expect(await AppDevice.retire(device, mac.retireTarget)).toEqual({ ok: false, failure: "retiring:pending" });
    expect(mac.w.heads).toHaveLength(3);
    expect(mac.keys.made.size, "nothing is erased before both objects took the head").toBeGreaterThan(oldAliases.length - 1);
    for (const alias of oldAliases) {
      expect(mac.keys.made.has(alias), alias).toBe(true);
    }
    mac.w.keyrelease.reachable = true;
    expect(await AppDevice.retire(device, mac.retireTarget)).toEqual({ ok: true });
    expect(mac.w.heads, "the removal was signed once").toHaveLength(3);
    expect(entryOf(mac.checker, mac.w.heads.at(-1), old.id)).toBeUndefined();
    expect(entryOf(mac.checker, mac.w.heads.at(-1), device.id)).toBeDefined();
    expect(mac.w.registrations.has(encodeBase64url(old.id))).toBe(false);
    expect(mac.keys.prompts, "no check was shown for any of it").toEqual([]);
    // No file of the old device is left, the new device's keys are, and nothing remains to retire.
    expect([...mac.keys.made.keys()].filter((alias) => alias.endsWith(".vault"))).toHaveLength(1);
    expect(device.retiring).toBe(false);
    expect((await mac.open()).retiring).toBe(false);
    expect(await AppDevice.retire(device, mac.retireTarget)).toEqual({ ok: true });
    // The Mac is listed once, under the name it had.
    const records = await readRecords(device.devices(), routes, "device");
    expect(records.ok && records.value.find((record) => record.id === recordId(device.id))?.names.label).toBe("Mac mini on macOS 26");
    // Its Vault opens as the same account's: a relaunch reads the same device from the keys the system holds.
    expect((await mac.open()).id).toEqual(device.id);
  });

  it("removes nothing and erases nothing on the word of a move note the files don't back, which anyone who can write the app's storage can plant", async () => {
    const mac = await macWithFileKeys();
    mac.gainEntitlement();
    const old = await mac.open();
    const moved = await AppDevice.move(old, mac.target, "macos");
    if (!moved.ok) {
      throw new Error(moved.failure);
    }
    const key = `${DEVICE_KEY}.moving`;
    const note = JSON.parse((await mac.store.get(key)) ?? "{}") as Record<string, unknown>;
    // The old tag rewritten to this device's own: retiring would erase the keys the Mac now signs with, and the next launch would make a new account.
    await mac.store.set(key, JSON.stringify({ ...note, fromTag: note.tag }));
    const tampered = await mac.open();
    expect(tampered.retiring).toBe(true);
    expect(await AppDevice.retire(tampered, mac.retireTarget)).toEqual({ ok: false, failure: "retiring:note" });
    expect(entryOf(mac.checker, mac.w.heads.at(-1), old.id), "nothing was removed").toBeDefined();
    expect((await mac.open()).id, "the device still opens from its keys").toEqual(moved.device.id);
    // A note naming a listed device under a tag whose files don't hold that device's key removes nothing either (another of the account's devices).
    await mac.store.set(key, JSON.stringify({ ...note, fromTag: "planted" }));
    expect(await AppDevice.retire(await mac.open(), mac.retireTarget)).toEqual({ ok: false, failure: "retiring:note" });
    expect(mac.w.heads).toHaveLength(2);
  });

  it("waits for a Chrome link the old device signed, up to a week, because a link ends with its signer", async () => {
    const mac = await macWithFileKeys();
    const browser = encodeBase64url(new Uint8Array([4, ...new Uint8Array(64).fill(7)]));
    await mac.store.set(
      `${DEVICE_KEY}.hands`,
      JSON.stringify([{ id: encodeBase64url(new Uint8Array(32).fill(1)), label: "Chrome", browser, exp: START + 100 * DAY }]),
    );
    mac.gainEntitlement();
    const moved = await AppDevice.move(await mac.open(), mac.target, "macos");
    if (!moved.ok) {
      throw new Error(moved.failure);
    }
    expect(await AppDevice.retire(moved.device, mac.retireTarget)).toEqual({ ok: false, failure: "retiring:chrome" });
    expect(mac.w.heads, "the old device is still listed").toHaveLength(2);
    mac.clock.at = START + 6 * DAY;
    expect(await AppDevice.retire(moved.device, mac.retireTarget)).toEqual({ ok: false, failure: "retiring:chrome" });
    mac.clock.at = START + 8 * DAY;
    expect(await AppDevice.retire(moved.device, mac.retireTarget)).toEqual({ ok: true });
    expect(mac.w.heads).toHaveLength(3);
  });
  it("waits for the Mac's host link to follow it, up to a week, because removing the old device ends the link it was made under", async () => {
    const mac = await macWithFileKeys();
    mac.gainEntitlement();
    const moved = await AppDevice.move(await mac.open(), mac.target, "macos");
    if (!moved.ok) {
      throw new Error(moved.failure);
    }
    let followed = false;
    const asked: number[] = [];
    const target = {
      ...mac.retireTarget,
      hostFollowed: async () => {
        asked.push(mac.clock.at);
        return followed;
      },
    };
    expect(await AppDevice.retire(moved.device, target)).toEqual({ ok: false, failure: "retiring:host" });
    expect(mac.w.heads, "the old device is still listed, so the host's link under it still works").toHaveLength(2);
    mac.clock.at = START + 6 * DAY;
    expect(await AppDevice.retire(moved.device, target)).toEqual({ ok: false, failure: "retiring:host" });
    // A predicate that throws is a link that has not followed.
    expect(await AppDevice.retire(moved.device, { ...target, hostFollowed: () => Promise.reject(new Error("no")) })).toEqual({
      ok: false,
      failure: "retiring:host",
    });
    // The host caught up: the removal goes ahead.
    followed = true;
    expect(await AppDevice.retire(moved.device, target)).toEqual({ ok: true });
    expect(mac.w.heads).toHaveLength(3);
    expect(asked.length).toBeGreaterThan(0);
  });

  it("goes ahead after a week when the host link never followed, and with no predicate at all (no hands to wait for)", async () => {
    const stuck = await macWithFileKeys();
    stuck.gainEntitlement();
    const movedStuck = await AppDevice.move(await stuck.open(), stuck.target, "macos");
    if (!movedStuck.ok) {
      throw new Error(movedStuck.failure);
    }
    const never = { ...stuck.retireTarget, hostFollowed: async () => false };
    expect(await AppDevice.retire(movedStuck.device, never)).toEqual({ ok: false, failure: "retiring:host" });
    stuck.clock.at = START + 8 * DAY;
    expect(await AppDevice.retire(movedStuck.device, never)).toEqual({ ok: true });
    expect(stuck.w.heads).toHaveLength(3);
    const free = await macWithFileKeys();
    free.gainEntitlement();
    const movedFree = await AppDevice.move(await free.open(), free.target, "macos");
    if (!movedFree.ok) {
      throw new Error(movedFree.failure);
    }
    expect(await AppDevice.retire(movedFree.device, free.retireTarget)).toEqual({ ok: true });
  });

  it("tells the page about its move, read-only, and only as far as the files back the note", async () => {
    const mac = await macWithFileKeys();
    expect((await mac.open()).moving).toEqual({ retiring: false, at: undefined });
    mac.gainEntitlement();
    const moved = await AppDevice.move(await mac.open(), mac.target, "macos");
    if (!moved.ok) {
      throw new Error(moved.failure);
    }
    expect(moved.device.moving).toEqual({ retiring: true, at: START });
    expect(moved.device.hostDevice()?.moving).toEqual({ retiring: true, at: START });
    // A note the files don't back is still a move to finish, but its time is nothing the host's link acts on.
    const key = `${DEVICE_KEY}.moving`;
    const note = JSON.parse((await mac.store.get(key)) ?? "{}") as Record<string, unknown>;
    await mac.store.set(key, JSON.stringify({ ...note, fromTag: "planted" }));
    expect((await mac.open()).moving).toEqual({ retiring: true, at: undefined });
    // Nothing of the old device is in what the page reads.
    expect(JSON.stringify(moved.device.moving)).not.toContain("planted");
  });
});
