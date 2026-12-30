// Removing a web device from the phone, and the wraps that go with it, against the stand-in of the backend and the edge (test-backend.ts) with
// the real crypto core on the phone and the computers' keys made by WebCrypto (crypto objects spec, rules 256 to 259; backend API spec, rules 149
// and 150): the removal head that rotates all six scopes, the wraps the web devices that stay are given for the new epochs before the removal counts
// done, and the entries that are given none: one retired, one past its `until`, and a scope its record doesn't name.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { AppDevice } from "../device/app-device.ts";
import { fakeKeys } from "../device/test-keys.ts";
import { writeTalkOff } from "../people/talk-routes.ts";
import { memoryStore } from "../platform/device-store.ts";
import { postHead, registerDevice } from "../recovery/backend.ts";
import { devicesRoutes } from "./backend.ts";
import { DevicesCore } from "./devices-core.ts";
import { payWraps } from "./lapsed-wraps.ts";
import { readRecords, writeRecord } from "./records.ts";
import { removeDevice, resumeRemoval } from "./removal.ts";
import { devicesWorld, EDGE, ORIGIN } from "./test-backend.ts";
import { browserOf, webOffered } from "./test-web.ts";

const START = Date.UTC(2026, 9, 15, 12, 0, 0);
const DAY = 86_400_000;
const module = await loadModule();
const crypto = async () => SyloCrypto.instantiate(module, { environment: "staging" });
const SIX = ["connectors", "conversation", "core", "files", "profile", "vault"];

async function started() {
  const clock = { at: START };
  const now = () => clock.at;
  // the device and the device list share one store, as the app's do
  const store = memoryStore();
  const device = await AppDevice.open(store, "staging", { now, crypto, keys: fakeKeys() });
  const checker = await crypto();
  const w = devicesWorld(checker, device.genesis, now);
  const token = w.session();
  const target = { origin: ORIGIN, edgeOrigin: EDGE, backendToken: async () => token, fetch: w.fetch };
  expect(await registerDevice(target, device.id, "ios", (request) => device.requestProof({ ...request, account: device.account() }))).toBe(true);
  const routes = devicesRoutes(target);

  /** A computer approved as a web device: its head stored and kept, its registration and its sealed record written. */
  async function addWeb(input: {
    readonly label: string;
    readonly scopes?: readonly string[];
    readonly named?: readonly string[];
    readonly be?: boolean;
    readonly talk?: boolean;
  }) {
    const browser = await crypto();
    const exp = now() + 90_000;
    const made = browserOf(browser, exp);
    const approver = device.approver();
    const joined = approver.join({ kind: "device", initiator: "joiner", exp, pairing: made.id, secret: made.secret });
    joined.pairing.finish({ peer: made.share, now: now() });
    made.pairing.finish({ peer: joined.share, now: now() });
    const scopes = input.scopes ?? SIX;
    const offer = await webOffered(made.pairing, { label: input.label, scopes, now: now(), be: input.be ?? false, bs: false });
    const opened = approver.openOffer(joined.pairing, offer.box);
    if (!opened.ok || opened.device === null) {
      throw new Error(opened.ok ? "no device" : opened.code);
    }
    const check = approver.check("Confirm it's you to let this computer sign in for you");
    const approved = await approver.approveWebDevice(joined.pairing, opened.device, check);
    check.end();
    if (!approved.ok) {
      throw new Error(approved.code);
    }
    expect(await postHead(target, approved.head)).toBe("stored");
    expect(await device.adoptChain([...w.heads])).toBe(true);
    const id = encodeBase64url(approved.device);
    w.registrations.set(id, { platform: "web", at: now() });
    const written = await writeRecord(
      device.devices(),
      routes,
      { kind: "device", id, version: 0 },
      { label: input.label, synced: input.be ?? false, scopes: input.named ?? scopes, ...(input.talk === undefined ? {} : { talk: input.talk }) },
    );
    expect(written.ok).toBe(true);
    joined.pairing.drop();
    return { id, bytes: approved.device };
  }

  const lastScopes = () => {
    const opened = checker.openChain({ heads: [...w.heads], pinned: null });
    if (!opened.ok) {
      throw new Error(opened.code);
    }
    const last = opened.chain.last();
    opened.chain.drop();
    return {
      scopes: last.scopes.map((entry) => ({ scope: entry.scope, epoch: entry.epoch })),
      devices: last.devices.map((entry) => encodeBase64url(entry.id)),
    };
  };
  const remove = (target_: Uint8Array) => removeDevice({ device: device.devices(), routes, store, target: target_, prompt: "Remove it" });
  const resume = () => resumeRemoval(device.devices(), routes, store);
  return { clock, w, device, addWeb, lastScopes, remove, resume, store, routes, target, id: encodeBase64url(device.id) };
}

const epochOf = (scopes: readonly { scope: string; epoch: number }[], scope: string) =>
  Math.max(...scopes.filter((each) => each.scope === scope).map((each) => each.epoch));

describe("removing a web device", () => {
  it("removal_head_rotates_vault: the head that drops it adds a new epoch of all six scopes, the Vault's among them, and the chain opens on it", async () => {
    const world = await started();
    const gone = await world.addWeb({ label: "Chrome on Work Mac" });
    world.clock.at += DAY;
    const before = world.lastScopes();
    expect(before.devices).toContain(gone.id);
    expect(await world.remove(gone.bytes)).toEqual({ ok: true, state: "removed" });
    const after = world.lastScopes();
    expect(after.devices).not.toContain(gone.id);
    for (const scope of SIX) {
      expect(epochOf(after.scopes, scope)).toBe(epochOf(before.scopes, scope) + 1);
    }
    expect(epochOf(after.scopes, "vault")).toBeGreaterThan(epochOf(before.scopes, "vault"));
    // nothing is wrapped for the computer that was removed, and none stays for the others when there are none
    expect([...world.w.scopeWraps.keys()]).toEqual([]);
  });

  it("leaves an epoch of talk-box as it is, and gives no computer a wrap of it (crypto objects rules 257 and 371)", async () => {
    const world = await started();
    const gone = await world.addWeb({ label: "Chrome on Work Mac" });
    const stays = await world.addWeb({ label: "Chrome on Home Mac" });
    world.clock.at += DAY;
    const added = world.device.headAddingEpochs(["talk-box"]);
    expect(added !== undefined && (await postHead(world.target, added.head))).toBe("stored");
    await added?.keep();
    world.clock.at += DAY;
    expect(await world.remove(gone.bytes)).toEqual({ ok: true, state: "removed" });
    const after = world.lastScopes();
    expect(after.scopes.filter((entry) => entry.scope === "talk-box")).toEqual([{ scope: "talk-box", epoch: 1 }]);
    // The computer that stays holds all six scopes, and is given the new epoch of each and of nothing else.
    expect([...world.w.scopeWraps.keys()].sort()).toEqual(SIX.map((scope) => `${stays.id}/${scope}/${epochOf(after.scopes, scope)}`));
    // A record is still read under its own scope, with the name listed beside it.
    const kept = await readRecords(world.device.devices(), world.routes, "device");
    expect(kept.ok && kept.value.map((record) => record.id)).toContain(stays.id);
  });

  it("wraps_posted_before_head_counts_done: the computers that stay get a wrap of each new epoch they hold, and the removal is done only once they are stored", async () => {
    const world = await started();
    const gone = await world.addWeb({ label: "Chrome on Work Mac" });
    const stays = await world.addWeb({ label: "Chrome on Home Mac", scopes: ["core", "vault"] });
    world.clock.at += DAY;
    const before = world.lastScopes();
    world.w.wrapAnswer = { status: 503 };
    // the backend can't take a wrap: the head is stored and sent, and the removal is not done
    expect(await world.remove(gone.bytes)).toEqual({ ok: true, state: "pending" });
    expect(world.w.scopeWraps.size).toBe(0);
    expect(await world.resume()).toEqual({ ok: true, state: "pending" });
    world.w.wrapAnswer = "spec";
    expect(await world.resume()).toEqual({ ok: true, state: "removed" });
    expect(await world.resume()).toBeUndefined();
    const after = world.lastScopes();
    // only the scopes its sealed record names, each at the epoch the head added
    expect([...world.w.scopeWraps.keys()].sort()).toEqual(
      [`${stays.id}/core/${epochOf(after.scopes, "core")}`, `${stays.id}/vault/${epochOf(after.scopes, "vault")}`].sort(),
    );
    expect(epochOf(after.scopes, "vault")).toBe(epochOf(before.scopes, "vault") + 1);
    // the wraps were put before the removal that finished them counted done: the last push of the head answered after the last wrap
    const puts = world.w.asked.flatMap((each, at) => (each.startsWith("PUT /v1/scope-wraps") && each.endsWith("200") ? [at] : []));
    const pushes = world.w.asked.flatMap((each, at) => (each.startsWith("POST /v1/cancel") && each.endsWith("200") ? [at] : []));
    expect(puts).toHaveLength(2);
    expect(Math.max(...puts)).toBeLessThan(Math.max(...pushes));
  });

  it("wrap_not_posted_to_retired_entry: a computer retired at the backend, still listed and well within its days, is given no wrap", async () => {
    const world = await started();
    const gone = await world.addWeb({ label: "Chrome on Work Mac" });
    const retired = await world.addWeb({ label: "Chrome on Retired Mac" });
    const stays = await world.addWeb({ label: "Chrome on Home Mac", named: ["vault"] });
    world.clock.at += DAY;
    // retired at the backend (rule 150): its registration is gone, though the head still lists it and its `until` is 28 days off
    world.w.registrations.delete(retired.id);
    expect(await world.remove(gone.bytes)).toEqual({ ok: true, state: "removed" });
    const after = world.lastScopes();
    expect(after.devices).toContain(retired.id);
    expect([...world.w.scopeWraps.keys()]).toEqual([`${stays.id}/vault/${epochOf(after.scopes, "vault")}`]);
  });

  it("wrap_not_posted_to_retired_or_expired_entry: an entry with no registration, one past its end, or a scope its record doesn't name, is given no wrap", async () => {
    const world = await started();
    const gone = await world.addWeb({ label: "Chrome on Work Mac" });
    const retired = await world.addWeb({ label: "Chrome on Retired Mac" });
    const lapsing = await world.addWeb({ label: "Chrome on Old Mac" });
    // joined 20 days on, so it ends 20 days after the others
    world.clock.at += 20 * DAY;
    const stays = await world.addWeb({ label: "Chrome on New Mac", named: ["core"] });
    world.clock.at += DAY;
    // retired at the backend (rule 150): its registration is gone, though the head still lists it
    world.w.registrations.delete(retired.id);
    world.w.wrapAnswer = { status: 503 };
    expect(await world.remove(gone.bytes)).toEqual({ ok: true, state: "pending" });
    // 29 days after the first joined, the removal still waiting for its wraps: the three that joined first have ended
    world.clock.at += 8 * DAY;
    world.w.wrapAnswer = "spec";
    expect(await world.resume()).toEqual({ ok: true, state: "removed" });
    const after = world.lastScopes();
    // only the computer that is listed, unexpired, registered and named for the scope is given a wrap, for that scope alone
    expect([...world.w.scopeWraps.keys()]).toEqual([`${stays.id}/core/${epochOf(after.scopes, "core")}`]);
    expect([...world.w.scopeWraps.keys()].some((each) => each.startsWith(lapsing.id) || each.startsWith(retired.id))).toBe(false);
  });
});

describe("a computer whose days ran out", () => {
  /** A joined at the start, C 10 days on, D 20 days on; 30 days after A, A has lapsed and the other two have not. */
  async function lapsedWorld() {
    const world = await started();
    const lapsed = await world.addWeb({ label: "Chrome on Old Mac" });
    world.clock.at += 10 * DAY;
    const gone = await world.addWeb({ label: "Chrome on Work Mac" });
    world.clock.at += 10 * DAY;
    const stays = await world.addWeb({ label: "Chrome on Home Mac", scopes: ["core", "vault"] });
    const extra = await world.addWeb({ label: "Chrome on Extra Mac", scopes: ["core"] });
    world.clock.at += 10 * DAY;
    return { world, lapsed, gone, stays, extra };
  }
  const headsAt = (world: Awaited<ReturnType<typeof started>>) => world.w.heads.length;

  it("lapsed_web_entry_does_not_block_other_heads: removing another computer drops it first, in a head of its own, and no wrap goes to it", async () => {
    const { world, lapsed, gone, stays } = await lapsedWorld();
    const before = headsAt(world);
    const scopesBefore = world.lastScopes();
    expect(await world.remove(gone.bytes)).toEqual({ ok: true, state: "removed" });
    // the lapse head, then the removal head
    expect(headsAt(world)).toBe(before + 2);
    const after = world.lastScopes();
    expect(after.devices).not.toContain(lapsed.id);
    expect(after.devices).not.toContain(gone.id);
    expect(after.devices).toContain(stays.id);
    for (const scope of SIX) {
      expect(epochOf(after.scopes, scope)).toBe(epochOf(scopesBefore.scopes, scope) + 2);
    }
    const keys = [...world.w.scopeWraps.keys()];
    expect(keys.some((each) => each.startsWith(`${lapsed.id}/`))).toBe(false);
    // the computer that stays holds a wrap of the lapse head's epochs and of the removal head's
    for (const scope of ["core", "vault"]) {
      expect(keys).toContain(`${stays.id}/${scope}/${epochOf(after.scopes, scope) - 1}`);
      expect(keys).toContain(`${stays.id}/${scope}/${epochOf(after.scopes, scope)}`);
    }
  });

  it("lapse_head_counts_done_only_when_wrapped: wraps the backend refused stay owed, and the next look puts them", async () => {
    const { world, stays, extra: gone } = await lapsedWorld();
    world.w.wrapAnswer = { status: 503 };
    expect(await world.remove(gone.bytes)).toEqual({ ok: true, state: "pending" });
    expect(await world.store.get("sylo.lapsed.wraps")).toBeDefined();
    expect(world.w.scopeWraps.size).toBe(0);
    world.w.wrapAnswer = "spec";
    expect(await payWraps(world.device.devices(), world.routes, world.store)).toBe(true);
    expect(await world.store.get("sylo.lapsed.wraps")).toBeUndefined();
    const after = world.lastScopes();
    expect([...world.w.scopeWraps.keys()]).toContain(`${stays.id}/vault/${epochOf(after.scopes, "vault") - 1}`);
  });

  it("nothing_lapsed_signs_no_extra_head: with every computer within its days, a removal is one head", async () => {
    const world = await started();
    const gone = await world.addWeb({ label: "Chrome on Work Mac" });
    world.clock.at += DAY;
    const before = headsAt(world);
    expect(await world.remove(gone.bytes)).toEqual({ ok: true, state: "removed" });
    expect(headsAt(world)).toBe(before + 1);
    expect(await world.store.get("sylo.lapsed.wraps")).toBeUndefined();
  });

  it("the flows that hold only the backend's address drop it the same way (dropLapsedAt)", async () => {
    const { world, lapsed, stays } = await lapsedWorld();
    const before = headsAt(world);
    expect(await world.device.dropLapsedAt(world.target)).toBe(true);
    expect(headsAt(world)).toBe(before + 1);
    expect(world.lastScopes().devices).not.toContain(lapsed.id);
    expect(world.lastScopes().devices).toContain(stays.id);
    // nothing left to drop: the next call signs nothing
    expect(await world.device.dropLapsedAt(world.target)).toBe(true);
    expect(headsAt(world)).toBe(before + 1);
    // the wraps of the head's epochs are owed to the next look, which has the routes
    expect(await payWraps(world.device.devices(), world.routes, world.store)).toBe(true);
    expect([...world.w.scopeWraps.keys()].some((each) => each.startsWith(`${stays.id}/vault/`))).toBe(true);
  });

  it("a lapse head the backend will not take stops the removal, and signs no removal head", async () => {
    const { world, gone } = await lapsedWorld();
    world.w.headAnswer = { status: 503 };
    const before = headsAt(world);
    expect(await world.remove(gone.bytes)).toEqual({ ok: false, code: "lapsed" });
    expect(headsAt(world)).toBe(before);
  });
});

describe("a browser's chats on Devices (the chats spec, rule 55, item 1)", () => {
  /** The device list of the world's phone, with a source that takes chats back as this-device.ts gives one: writing the record, as the real one does first. */
  function listOf(world: Awaited<ReturnType<typeof started>>, talk: { taken: Uint8Array[]; again: number }) {
    const core = new DevicesCore({
      device: async () => world.device.devices(),
      current: async () => world.device.devices(),
      target: world.target,
      store: world.store,
      platform: "ios",
      label: () => "iPhone",
      erase: async () => undefined,
      now: () => world.clock.at,
      takeChatsBack: async (browser) => {
        talk.taken.push(browser);
        return writeTalkOff(world.target, world.device, browser);
      },
      talkAgain: () => {
        talk.again += 1;
      },
    });
    return core;
  }

  it("offers to take back a browser's chats only where its record says it has them, and taking them back writes its record no", async () => {
    const world = await started();
    const given = await world.addWeb({ label: "Chrome on Work Mac", talk: true });
    const not = await world.addWeb({ label: "Chrome on Home Mac" });
    const talk = { taken: [] as Uint8Array[], again: 0 };
    const core = listOf(world, talk);
    await core.refresh();
    const web = (id: string) => core.getSnapshot().devices.find((each) => each.id === id)?.web;
    expect(web(given.id)).toMatchObject({ talk: true, canTakeChats: true });
    expect(web(not.id)?.talk).toBeUndefined();
    expect(web(not.id)?.canTakeChats).toBeUndefined();
    expect(await core.takeChatsBack(not.id)).toBe(false);
    expect(await core.takeChatsBack(given.id)).toBe(true);
    expect(talk.taken.map((each) => encodeBase64url(each))).toEqual([given.id]);
    // its record says no now, with every other fact it held, and it stays on the account
    const kept = await readRecords(world.device.devices(), world.routes, "device");
    const record = kept.ok ? kept.value.find((each) => each.id === given.id) : undefined;
    expect(record?.names).toEqual({ label: "Chrome on Work Mac", synced: false, scopes: SIX, talk: false });
    expect(web(given.id)).toBeDefined();
    expect(web(given.id)?.canTakeChats).toBeUndefined();
    expect(world.lastScopes().devices).toContain(given.id);
    core.dispose();
  });

  it("asks for the card's turn after it removes a browser, without waiting for it", async () => {
    const world = await started();
    const gone = await world.addWeb({ label: "Chrome on Work Mac", talk: true });
    const talk = { taken: [] as Uint8Array[], again: 0 };
    const core = listOf(world, talk);
    await core.refresh();
    world.clock.at += DAY;
    expect(await core.remove(gone.id)).toBe(true);
    expect(talk.again).toBe(1);
    core.dispose();
  });

  it("one that didn't finish says what is true: once the record says no, the rest finishes by itself; before, try again", async () => {
    const world = await started();
    const given = await world.addWeb({ label: "Chrome on Work Mac", talk: true });
    const core = (writes: boolean) =>
      new DevicesCore({
        device: async () => world.device.devices(),
        current: async () => world.device.devices(),
        target: world.target,
        store: world.store,
        platform: "ios",
        label: () => "iPhone",
        erase: async () => undefined,
        now: () => world.clock.at,
        takeChatsBack: async (browser) => {
          if (writes) {
            expect(await writeTalkOff(world.target, world.device, browser)).toEqual({ ok: true });
          }
          return { ok: false, code: writes ? "not_turned" : "network" };
        },
      });
    const before = core(false);
    await before.refresh();
    expect(await before.takeChatsBack(given.id)).toBe(false);
    expect(before.getSnapshot().problem?.line).toBe("Can't reach Sylo right now. Check your connection and try again.");
    expect(before.getSnapshot().devices.find((each) => each.id === given.id)?.web?.canTakeChats).toBe(true);
    before.dispose();
    const after = core(true);
    await after.refresh();
    expect(await after.takeChatsBack(given.id)).toBe(false);
    expect(after.getSnapshot().problem?.line).toBe("Sylo will finish this shortly. To cut it off now, remove this browser.");
    expect(after.getSnapshot().devices.find((each) => each.id === given.id)?.web?.canTakeChats).toBeUndefined();
    after.dispose();
  });

  it("without a source that takes chats back, offers none", async () => {
    const world = await started();
    const given = await world.addWeb({ label: "Chrome on Work Mac", talk: true });
    const core = new DevicesCore({
      device: async () => world.device.devices(),
      current: async () => world.device.devices(),
      target: world.target,
      store: world.store,
      platform: "ios",
      label: () => "iPhone",
      erase: async () => undefined,
      now: () => world.clock.at,
    });
    await core.refresh();
    const web = core.getSnapshot().devices.find((each) => each.id === given.id)?.web;
    expect(web?.talk).toBe(true);
    expect(web?.canTakeChats).toBeUndefined();
    expect(await core.takeChatsBack(given.id)).toBe(false);
    core.dispose();
  });
});
