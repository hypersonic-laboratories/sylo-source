// A computer joining as a web device through a phone signed in, both cores against the relay of the backend's routes, with the real crypto core
// on the phone and the computer's keys made by WebCrypto (crypto objects spec, rules 246 to 259): what the approving sheet is asked of the person
// and says, the entry the head adds and the sealed record it is named by, the secrets the transfer carries, the fifth computer that is never
// offered, and a hostile approver's web transfer to a phone that joins as a device.
import { type Pairing, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { PAIRING_CODE_MS } from "@sylo/protocol/api/pairing";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { writeCode } from "@sylo/protocol/pairing-code";
import { describe, expect, it, vi } from "vitest";
import { AppDevice } from "../device/app-device.ts";
import { fakeKeys } from "../device/test-keys.ts";
import type { DevicesRoutes } from "../devices/backend.ts";
import { resendRecords } from "../devices/pending-records.ts";
import { browserOf, webOffered } from "../devices/test-web.ts";
import { type DeviceStore, memoryStore } from "../platform/device-store.ts";
import { ApproveCore } from "./approver.ts";
import type { Answered, ClaimedSession, Polled } from "./backend.ts";
import { type Relay, relay } from "./test-relay.ts";
import { PROMPTS, webDeviceAskingWords } from "./words.ts";

const START = Date.UTC(2026, 9, 15, 12, 0, 0);
const module = await loadModule();
const crypto = async () => SyloCrypto.instantiate(module, { environment: "staging" });
const ALL = ["connectors", "conversation", "core", "files", "profile", "vault"];
const LABEL = "Chrome on MacBook Pro";

function clock() {
  let at = START;
  return {
    now: () => at,
    wait: async (ms: number) => {
      at += ms;
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
  };
}

async function until(ready: () => boolean, turns = 600): Promise<void> {
  for (let turn = 0; turn < turns; turn += 1) {
    if (ready()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error("never got there");
}

interface World {
  readonly time: ReturnType<typeof clock>;
  readonly between: Relay;
  readonly approverDevice: AppDevice;
  readonly approve: ApproveCore;
  readonly keys: ReturnType<typeof fakeKeys>;
  readonly store: DeviceStore;
  /** While true the backend refuses every changeset, as a dropped connection would. */
  readonly down: { changesets: boolean; heads: boolean };
  /** Each approval the backend was sent: `web` when its body said so. */
  readonly approvals: string[];
}

interface Wrapping {
  /** The web device ids the backend serves as registered, from the look this many calls in. */
  ids: string[];
  readonly after: number;
  readonly paid: Uint8Array[];
  /** What the paid wraps saw of the registrations when they were put. */
  readonly seen: number[];
  calls: number;
}

/** What the build's talk wraps (core/people/talk-wraps.ts) were asked for: each browser, and the step the sheet was at then. */
interface Talking {
  readonly browsers: string[];
  readonly steps: string[];
}

async function world(wrapping?: Wrapping, talking?: Talking): Promise<World> {
  const time = clock();
  const keys = fakeKeys();
  const store = memoryStore();
  const down: World["down"] = { changesets: false, heads: false };
  const approvals: string[] = [];
  const approverDevice = await AppDevice.open(store, "staging", { now: time.now, crypto, keys });
  const between = relay(await crypto(), approverDevice.genesis, time.now);
  const backend: typeof between.approver = {
    ...between.approver,
    approve: async (pairing, body, prove) => {
      approvals.push("web" in body && body.web === true ? "web" : "plain");
      return between.approver.approve(pairing, body, prove);
    },
    postHead: async (head) => (down.heads ? "failed" : between.approver.postHead(head)),
    changeset: async (changes, prove) => (down.changesets ? { ok: false, code: "offline" } : between.approver.changeset(changes, prove)),
  };
  const wrapRoutes =
    wrapping === undefined
      ? undefined
      : () =>
          ({
            devices: async () => {
              wrapping.calls += 1;
              const devices = (wrapping.calls >= wrapping.after ? wrapping.ids : []).map((device) => ({
                device: decodeBase64url(device) ?? new Uint8Array(),
                platform: "web",
              }));
              return { ok: true, value: { devices, logins: [] } };
            },
          }) as unknown as DevicesRoutes;
  const approve: ApproveCore = new ApproveCore({
    device: async () => {
      const plain = approverDevice.approver();
      // a device that wraps talk secrets: a phone's native core of change `web-talk`
      const device = talking === undefined ? plain : { ...plain, wrapsTalk: true };
      return wrapping === undefined
        ? device
        : {
            ...device,
            owePaysWraps: async (head) => {
              wrapping.paid.push(head);
              wrapping.seen.push(wrapping.calls);
              return true;
            },
          };
    },
    backend,
    now: time.now,
    wait: time.wait,
    ...(wrapRoutes === undefined ? {} : { wrapRoutes }),
    ...(talking === undefined
      ? {}
      : {
          talkWraps: () => async (browser: Uint8Array) => {
            talking.browsers.push(encodeBase64url(browser));
            talking.steps.push(approve.getSnapshot().step);
            return { ok: true as const, count: 1 };
          },
        }),
  });
  return { time, between, approverDevice, approve, keys, store, down, approvals };
}

/** Polls the relay, a half second of the world's clock apart, until `ready` takes what it answered. */
async function polled<T>(w: World, poll: () => Promise<Answered<Polled>>, ready: (each: Polled) => T | undefined): Promise<Polled> {
  for (;;) {
    const answered = await poll();
    if (answered.ok && ready(answered.value) !== undefined) {
      return answered.value;
    }
    await w.time.wait(500);
  }
}

/** What a computer's key page does to join: a code posted for the person to type, then the answer, the offer and the claim awaited. */
async function computerShows(w: World, input: { readonly be: boolean; readonly bs: boolean; readonly scopes?: readonly string[]; readonly label?: string }) {
  const browser = await crypto();
  const made = browserOf(browser, w.time.now() + PAIRING_CODE_MS);
  const ticket = new Uint8Array(32).fill(7);
  const posted = await w.between.joiner.post({ id: made.id, kind: "device", exp: w.time.now() + PAIRING_CODE_MS, share: made.share, ticket });
  if (!posted.ok) {
    throw new Error(posted.code);
  }
  const written = writeCode(posted.value.lookup, made.secret);
  if (!written.ok) {
    throw new Error("code");
  }
  const run = async () => {
    await polled(
      w,
      () => w.between.joiner.poll(made.id, ticket),
      (each) => (each.state === "answered" && each.share !== undefined ? each : undefined),
    ).then((each) => made.pairing.finish({ peer: each.share ?? new Uint8Array(), now: w.time.now() }));
    const offer = await webOffered(made.pairing, { label: input.label ?? LABEL, scopes: input.scopes ?? ALL, now: w.time.now(), be: input.be, bs: input.bs });
    const place = await w.between.joiner.place();
    if (!place.ok) {
      throw new Error(place.code);
    }
    await w.between.joiner.offer(made.id, { ticket, offer: offer.box, place: place.value });
    const claimed = await polled(
      w,
      () => w.between.joiner.poll(made.id, ticket),
      (each) => (each.transfer !== undefined && each.session !== undefined ? each : undefined),
    );
    return { transfer: claimed.transfer ?? new Uint8Array(), session: claimed.session as ClaimedSession, entry: offer.entry, pairing: made.pairing };
  };
  return { code: written.display, run };
}

/** One computer approved on the phone, start to finish; the joining computer opens its transfer and stores the head, as its key page does. */
async function approved(
  w: World,
  input: { readonly be: boolean; readonly bs: boolean; readonly scopes?: readonly string[] },
  onEntry?: (id: Uint8Array) => void,
) {
  const shown = await computerShows(w, input);
  w.approve.type();
  w.approve.setTyped(shown.code);
  w.approve.submit();
  const claim = shown.run();
  await until(() => w.approve.getSnapshot().step === "asking");
  const asking = w.approve.getSnapshot().asking;
  w.approve.approve();
  const claimed = await claim;
  onEntry?.(claimed.entry.id as Uint8Array);
  const opened = claimed.pairing.openTransfer({ box: claimed.transfer, heads: [...w.between.heads] });
  if (!opened.ok || opened.joined !== "web") {
    throw new Error(opened.ok ? opened.joined : opened.code);
  }
  const stored = await w.between.joiner.postHead(claimed.session.backendToken, opened.head);
  expect(stored.ok).toBe(true);
  await until(() => w.approve.getSnapshot().step === "added");
  return { asking, joined: opened, entry: claimed.entry };
}

describe("a computer joining as a web device through the phone signed in", () => {
  it("is asked of the person with its scopes and its passkey's flags, adds the entry with one check, and the transfer holds the secrets and never the key", async () => {
    const w = await world();
    const done = await approved(w, { be: true, bs: true });
    // the sheet's facts are what the core checked in the passkey's join: scopes, BE and BS, the end
    expect(done.asking?.web).toMatchObject({ scopes: ALL, be: true, bs: true });
    expect(done.asking?.label).toBe(LABEL);
    expect(w.keys.holds).toEqual([{ prompt: PROMPTS.webStatement, signed: 1, ended: true }]);
    expect(w.between.heads).toHaveLength(2);
    expect(done.joined.scopes.map((each) => each.scope)).toEqual(ALL);
    // the head lists a web entry: the phone's count of them is one
    expect(w.approverDevice.approver().webEntries()).toBe(1);
    // the sealed record names the computer, where it joined, whether its passkey syncs, and the scopes
    const id = encodeBase64url(done.entry.id as Uint8Array);
    const sealed = w.between.records.get(`device/${id}`);
    const seam = w.approverDevice.devices();
    const opened = sealed === undefined ? undefined : seam.openRecord("core", { use: "record", scope: "core", kind: "device", id, version: 1 }, sealed);
    const value = opened === undefined ? undefined : seam.decodeValue(opened, 4096);
    expect(value).toEqual({ label: LABEL, synced: true, scopes: ALL, place: { country: "MX", region: "Mexico City", city: "Mexico City" } });
    done.joined.webDevice.drop();
    done.joined.chain.drop();
  });

  it("owes_and_pays_the_wraps_once_the_new_web_entry_is_registered: the phone waits for the registration, then puts what the head owes", async () => {
    const wrapping: Wrapping = { calls: 0, after: 3, ids: [], paid: [], seen: [] };
    const w = await world(wrapping);
    await approved(w, { be: true, bs: true }, (id) => wrapping.ids.push(encodeBase64url(id)));
    // not before the third look, which is the first that lists the entry
    expect(wrapping.paid.length).toBe(1);
    expect(wrapping.seen[0]).toBeGreaterThanOrEqual(3);
  });

  it("gives the computer the person's chats by default: the sheet's line is on, the record says talk, and every record is wrapped before it counts done", async () => {
    const talking: Talking = { browsers: [], steps: [] };
    const w = await world(undefined, talking);
    const shown = await computerShows(w, { be: false, bs: false });
    w.approve.type();
    w.approve.setTyped(shown.code);
    w.approve.submit();
    const claim = shown.run();
    await until(() => w.approve.getSnapshot().step === "asking");
    expect(w.approve.getSnapshot().talk).toBe(true);
    w.approve.approve();
    const claimed = await claim;
    const opened = claimed.pairing.openTransfer({ box: claimed.transfer, heads: [...w.between.heads] });
    if (!opened.ok || opened.joined !== "web") {
      throw new Error(opened.ok ? opened.joined : opened.code);
    }
    expect((await w.between.joiner.postHead(claimed.session.backendToken, opened.head)).ok).toBe(true);
    await until(() => w.approve.getSnapshot().step === "added");
    const id = encodeBase64url(claimed.entry.id as Uint8Array);
    expect(talking.browsers).toEqual([id]);
    // asked while the pairing was still being finished, never after it said done
    expect(talking.steps).toEqual(["adding"]);
    const sealed = w.between.records.get(`device/${id}`);
    const seam = w.approverDevice.devices();
    const plain = sealed === undefined ? undefined : seam.openRecord("core", { use: "record", scope: "core", kind: "device", id, version: 1 }, sealed);
    expect(plain === undefined ? undefined : seam.decodeValue(plain, 4096)).toMatchObject({ label: LABEL, talk: true });
  });

  it("gives it none when the person turns the line off: the record says talk false, and nothing is wrapped", async () => {
    const talking: Talking = { browsers: [], steps: [] };
    const w = await world(undefined, talking);
    const shown = await computerShows(w, { be: false, bs: false });
    w.approve.type();
    w.approve.setTyped(shown.code);
    w.approve.submit();
    const claim = shown.run();
    await until(() => w.approve.getSnapshot().step === "asking");
    w.approve.chooseTalk(false);
    expect(w.approve.getSnapshot().talk).toBe(false);
    w.approve.approve();
    const claimed = await claim;
    const opened = claimed.pairing.openTransfer({ box: claimed.transfer, heads: [...w.between.heads] });
    if (!opened.ok || opened.joined !== "web") {
      throw new Error(opened.ok ? opened.joined : opened.code);
    }
    expect((await w.between.joiner.postHead(claimed.session.backendToken, opened.head)).ok).toBe(true);
    await until(() => w.approve.getSnapshot().step === "added");
    expect(talking.browsers).toEqual([]);
    const id = encodeBase64url(claimed.entry.id as Uint8Array);
    const sealed = w.between.records.get(`device/${id}`);
    const seam = w.approverDevice.devices();
    const plain = sealed === undefined ? undefined : seam.openRecord("core", { use: "record", scope: "core", kind: "device", id, version: 1 }, sealed);
    expect(plain === undefined ? undefined : seam.decodeValue(plain, 4096)).toMatchObject({ label: LABEL, talk: false });
  });

  it("offers no chats line where the device wraps nothing, and its record says nothing of talk", async () => {
    const w = await world();
    const seen: unknown[] = [];
    w.approve.subscribe(() => {
      const now = w.approve.getSnapshot();
      if (now.step === "asking") {
        seen.push(now.talk);
      }
    });
    const done = await approved(w, { be: false, bs: false });
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((each) => each === undefined)).toBe(true);
    const id = encodeBase64url(done.entry.id as Uint8Array);
    const sealed = w.between.records.get(`device/${id}`);
    const seam = w.approverDevice.devices();
    const plain = sealed === undefined ? undefined : seam.openRecord("core", { use: "record", scope: "core", kind: "device", id, version: 1 }, sealed);
    expect(plain === undefined ? undefined : seam.decodeValue(plain, 4096)).not.toHaveProperty("talk");
    done.joined.webDevice.drop();
    done.joined.chain.drop();
  });

  it("web_flag_sent: the approval of a web computer says web: true", async () => {
    const w = await world();
    const done = await approved(w, { be: true, bs: true });
    expect(w.approvals).toEqual(["web"]);
    done.joined.webDevice.drop();
    done.joined.chain.drop();
  });

  it("keeps a passkey that stays on its computer as one: synced false in the record", async () => {
    const w = await world();
    const done = await approved(w, { be: false, bs: false, scopes: ["core", "vault"] });
    expect(done.asking?.web).toMatchObject({ scopes: ["core", "vault"], be: false, bs: false });
    const id = encodeBase64url(done.entry.id as Uint8Array);
    const seam = w.approverDevice.devices();
    const sealed = w.between.records.get(`device/${id}`);
    const opened = sealed === undefined ? undefined : seam.openRecord("core", { use: "record", scope: "core", kind: "device", id, version: 1 }, sealed);
    expect(opened === undefined ? undefined : seam.decodeValue(opened, 4096)).toMatchObject({ synced: false, scopes: ["core", "vault"] });
    done.joined.webDevice.drop();
    done.joined.chain.drop();
  });

  it("fifth_web_device_not_offered: with four computers listed, a fifth is turned away, and nothing is asked or signed", async () => {
    const w = await world();
    for (let each = 0; each < 4; each += 1) {
      const done = await approved(w, { be: false, bs: false });
      done.joined.webDevice.drop();
      done.joined.chain.drop();
      w.approve.dispose();
      w.approve.type();
    }
    expect(w.approverDevice.approver().webEntries()).toBe(4);
    const heads = w.between.heads.length;
    const checks = w.keys.holds.length;
    const shown = await computerShows(w, { be: false, bs: false });
    w.approve.type();
    w.approve.setTyped(shown.code);
    w.approve.submit();
    void shown.run().catch(() => undefined);
    await until(() => w.approve.getSnapshot().step === "ended");
    expect(w.approve.getSnapshot().ended?.code).toBe("web_limit");
    expect(w.approve.getSnapshot().asking).toBeUndefined();
    expect(w.keys.holds).toHaveLength(checks);
    expect(w.between.heads).toHaveLength(heads);
  });
});

describe("a web device's record that the backend did not take", () => {
  const Pending = "sylo.pending-records";

  it("is kept on the phone and written at the next look, so the computer's scopes are not lost", async () => {
    const w = await world();
    w.down.changesets = true;
    const done = await approved(w, { be: true, bs: true, scopes: ["core", "vault"] });
    const id = encodeBase64url(done.entry.id as Uint8Array);
    expect(w.between.records.has(`device/${id}`)).toBe(false);
    expect(await w.store.get(Pending)).toBeDefined();
    // the next look, with the backend back
    w.down.changesets = false;
    const seam = w.approverDevice.devices();
    await resendRecords(seam, w.between.approver, w.store);
    const sealed = w.between.records.get(`device/${id}`);
    const opened = sealed === undefined ? undefined : seam.openRecord("core", { use: "record", scope: "core", kind: "device", id, version: 1 }, sealed);
    expect(opened === undefined ? undefined : seam.decodeValue(opened, 4096)).toMatchObject({ synced: true, scopes: ["core", "vault"] });
    expect(await w.store.get(Pending)).toBeUndefined();
    done.joined.webDevice.drop();
    done.joined.chain.drop();
  });

  it("stays kept while the backend keeps refusing it, and is let go once its device is no longer listed", async () => {
    const w = await world();
    w.down.changesets = true;
    const done = await approved(w, { be: true, bs: true });
    const seam = w.approverDevice.devices();
    await resendRecords(seam, { changeset: async () => ({ ok: false, code: "offline" }) }, w.store);
    // still down: nothing written, the record still kept
    expect(await w.store.get(Pending)).toBeDefined();
    // a record for a device the chain doesn't list is dropped, never written
    const stranger = encodeBase64url(new Uint8Array(32).fill(7));
    const kept = JSON.parse((await w.store.get(Pending)) ?? "[]");
    await w.store.set(Pending, JSON.stringify([...kept, { ...kept[0], id: stranger }]));
    w.down.changesets = false;
    await resendRecords(seam, w.between.approver, w.store);
    expect(w.between.records.has(`device/${stranger}`)).toBe(false);
    expect(w.between.records.has(`device/${encodeBase64url(done.entry.id as Uint8Array)}`)).toBe(true);
    expect(await w.store.get(Pending)).toBeUndefined();
    done.joined.webDevice.drop();
    done.joined.chain.drop();
  });

  it("keeps nothing when the write goes", async () => {
    const w = await world();
    const done = await approved(w, { be: true, bs: true });
    expect(await w.store.get(Pending)).toBeUndefined();
    expect(w.between.records.has(`device/${encodeBase64url(done.entry.id as Uint8Array)}`)).toBe(true);
    done.joined.webDevice.drop();
    done.joined.chain.drop();
  });
});

describe("a computer whose days ran out", () => {
  const Day = 86_400_000;
  const idsOf = async (w: World) => {
    const opened = (await crypto()).openChain({ heads: [...w.between.heads], pinned: null });
    if (!opened.ok) {
      throw new Error(opened.code);
    }
    const ids = opened.chain.last().devices.map((entry) => encodeBase64url(entry.id));
    opened.chain.drop();
    return ids;
  };

  it("lapsed_web_entry_does_not_block_other_heads: approving another computer drops it first, in a head of its own", async () => {
    const w = await world();
    const first = await approved(w, { be: true, bs: true, scopes: ["core", "vault"] });
    await w.time.wait(10 * Day);
    const second = await approved(w, { be: true, bs: true, scopes: ["core", "vault"] });
    // 30 days after the first was approved: its entry has lapsed, the second's has not
    await w.time.wait(20 * Day + 1000);
    const before = w.between.heads.length;
    const third = await approved(w, { be: true, bs: true, scopes: ["core", "vault"] });
    // the lapse head, then the approval's
    expect(w.between.heads).toHaveLength(before + 2);
    const listed = await idsOf(w);
    expect(listed).not.toContain(encodeBase64url(first.entry.id as Uint8Array));
    expect(listed).toContain(encodeBase64url(second.entry.id as Uint8Array));
    expect(listed).toContain(encodeBase64url(third.entry.id as Uint8Array));
    for (const each of [first, second, third]) {
      each.joined.webDevice.drop();
      each.joined.chain.drop();
    }
  });

  it("a lapse head the backend will not take ends the approval with nothing added", async () => {
    const w = await world();
    const first = await approved(w, { be: true, bs: true, scopes: ["core", "vault"] });
    await w.time.wait(30 * Day + 1000);
    w.down.heads = true;
    const before = w.between.heads.length;
    const shown = await computerShows(w, { be: true, bs: true });
    w.approve.type();
    w.approve.setTyped(shown.code);
    w.approve.submit();
    const claim = shown.run();
    await until(() => w.approve.getSnapshot().step === "asking");
    w.approve.approve();
    await until(() => w.approve.getSnapshot().step === "ended");
    expect(w.approve.getSnapshot().ended?.code).toBe("lapsed");
    expect(w.between.heads).toHaveLength(before);
    claim.catch(() => undefined);
    first.joined.webDevice.drop();
    first.joined.chain.drop();
  });

  it("recovery_drops_lapsed_web_entry: the words alone sign the head dropping it, ahead of the head adding the new device", async () => {
    const w = await world();
    const first = await approved(w, { be: true, bs: true, scopes: ["core", "vault"] });
    await w.time.wait(30 * Day + 1000);
    const kept = w.approverDevice.recoveryWords();
    expect(kept).toBeDefined();
    const made = await AppDevice.join(
      memoryStore(),
      "staging",
      { heads: [...w.between.heads], words: kept?.words ?? "", wrap: kept?.wrap ?? new Uint8Array() },
      { now: w.time.now, crypto, keys: fakeKeys() },
    );
    expect(made.ok).toBe(true);
    if (made.ok) {
      expect(made.joining.lead).toBeDefined();
      const opened = (await crypto()).openChain({ heads: [...w.between.heads, made.joining.lead ?? new Uint8Array(), made.joining.head], pinned: null });
      expect(opened.ok).toBe(true);
      if (opened.ok) {
        const ids = opened.chain.last().devices.map((entry) => encodeBase64url(entry.id));
        expect(ids).not.toContain(encodeBase64url(first.entry.id as Uint8Array));
        expect(ids).toContain(encodeBase64url(made.joining.id));
        opened.chain.drop();
      }
      made.joining.drop();
    }
    first.joined.webDevice.drop();
    first.joined.chain.drop();
  });
});

describe("the approving sheet's words", () => {
  const place = { country: "MX", region: "Mexico City", city: "Mexico City" };
  const web = (be: boolean, bs: boolean, scopes: readonly string[] = ALL) => ({ scopes, be, bs, until: START + 29 * 86_400_000 });
  const textOf = (words: ReturnType<typeof webDeviceAskingWords>) => JSON.stringify(words);

  it("approving_sheet_names_vault_and_synced: names the Vault, that it can sign in for you, the 30 days, and whether the passkey is synced", () => {
    const synced = webDeviceAskingWords(LABEL, place, web(true, true));
    const text = textOf(synced);
    expect(synced.what).toContain("Vault");
    expect(synced.what).toContain("sign in for you");
    // the Vault sentence, then Transcendence's own (a sentence the person can read), and the scopes listed with "and"
    expect(synced.what).toContain("At Transcendence it signs in without asking you about each site.");
    expect(synced.what).not.toContain("with no ask");
    expect(synced.what).toContain("It will also hold your connected accounts, chats, settings, files and profile.");
    expect(synced.ending).toContain("A browser extension allowed to read Sylo's pages on that computer can see what it holds while it's unlocked");
    expect(synced.ending).toContain("30 days");
    expect(synced.ending).toContain("is synced to your other computers");
    expect(synced.ending).toContain("extension");
    expect(text).toContain(LABEL);
    expect(textOf(webDeviceAskingWords(LABEL, place, web(true, false)))).toContain("may be synced");
    const bound = webDeviceAskingWords(LABEL, place, web(false, false));
    expect(bound.ending).toContain("stays on this computer");
    expect(bound.ending).not.toContain("synced to your other computers");
  });

  it("never says agent, assistant or bot, and has no em dash", () => {
    for (const each of [web(true, true), web(true, false), web(false, false), web(false, false, ["core"])]) {
      const text = textOf(webDeviceAskingWords(LABEL, place, each));
      expect(text).not.toMatch(/\b(agent|assistant|bot)s?\b/i);
      expect(text).not.toContain("—");
    }
    expect(PROMPTS.webStatement).not.toContain("—");
  });

  it("leaves the Vault out of what it says when the join doesn't ask for it", () => {
    const words = webDeviceAskingWords(LABEL, place, web(false, false, ["core"]));
    expect(words.what).not.toContain("Vault");
  });
});

describe("a web transfer sent to a phone that joins as a device", () => {
  it("is refused as invalid_object, and the web device and chain it opened are dropped", async () => {
    const joiner = await AppDevice.pairingJoiner(memoryStore(), "staging", { now: () => START, crypto, keys: fakeKeys() });
    const webDevice = { drop: vi.fn() };
    const chain = { drop: vi.fn() };
    const hostile = {
      openTransfer: () => ({ ok: true, joined: "web", webDevice, chain, summary: {}, head: new Uint8Array(), scopes: [] }),
    } as unknown as Pairing;
    expect(joiner.open(hostile, new Uint8Array(), [])).toEqual({ ok: false, code: "invalid_object" });
    expect(webDevice.drop).toHaveBeenCalledOnce();
    expect(chain.drop).toHaveBeenCalledOnce();
    joiner.drop();
  });
});
