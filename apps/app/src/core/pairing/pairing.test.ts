// Pairing a new phone through one signed in, both cores against a relay of the backend's routes, with the real crypto core on both phones and
// the phones' key modules stood in for by Node's P-256 keys: either phone showing the code, the other typing it; a relay that swaps a
// share, an offer or a transfer refused on every path; a code that lapsed, a mismatched one, one answered twice, a pairing declined; a
// new phone that stores the head adding it as it claims and opens nothing until the backend serves that head; and a pairing never claimed,
// which adds no device.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { PAIRING_APPROVAL_MS } from "@sylo/protocol/api/pairing";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { STAGING_LINK_HOST } from "@sylo/protocol/deployments";
import { readCode, writeCode } from "@sylo/protocol/pairing-code";
import { describe, expect, it, vi } from "vitest";
import { AppDevice, type JoiningDevice } from "../device/app-device.ts";
import { DEVICE_KEY } from "../device/shelf.ts";
import { type FakeKeys, fakeKeys } from "../device/test-keys.ts";
import { resendRecords } from "../devices/pending-records.ts";
import { memoryStore } from "../platform/device-store.ts";
import { APPROVE_STALL_MS, ApproveCore } from "./approver.ts";
import type { ClaimedSession } from "./backend.ts";
import { handOffCode, takeHandedCode, typeHandedCode } from "./handoff.ts";
import type { AskAnswer } from "./join-notice.ts";
import { JoinCore } from "./joiner.ts";
import { type Relay, relay, USER } from "./test-relay.ts";
import { endLine, PROMPTS } from "./words.ts";

const START = Date.UTC(2026, 9, 15, 12, 0, 0);
const cachedModule = await loadModule();
const crypto = async () => SyloCrypto.instantiate(cachedModule, { environment: "staging" });
const LABEL = "Pixel 9 on Android 17";

/** One clock for both phones and the relay, moved on by each poll's wait, which also lets timers run. */
function clock() {
  let at = START;
  return {
    now: () => at,
    wait: async (ms: number) => {
      at += ms;
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
    skip: (ms: number) => {
      at += ms;
    },
  };
}

interface World {
  readonly relay: Relay;
  readonly join: JoinCore;
  readonly approve: ApproveCore;
  readonly approverKeys: FakeKeys;
  readonly approverDevice: AppDevice;
  readonly joinerStore: ReturnType<typeof recordingStore>;
  readonly joinerKeys: FakeKeys;
  readonly signedIn: ClaimedSession[];
  readonly kept: AppDevice[];
  readonly time: ReturnType<typeof clock>;
  /** What the approving phone keeps: a record that didn't go waits there for the device list's next look. */
  readonly approverStore: ReturnType<typeof memoryStore>;
  /** How often the approving phone said its devices changed: the device list reads again then. */
  readonly changed: { count: number; ids: string[] };
}

/** A store that also keeps every value written to it, so a test can say what never was. */
function recordingStore(): ReturnType<typeof memoryStore> & { readonly written: string[] } {
  const store = memoryStore();
  const written: string[] = [];
  return {
    ...store,
    written,
    set: async (key, value) => {
      written.push(`${key}=${value}`);
      await store.set(key, value);
    },
  };
}

interface JoinerParts {
  readonly time: ReturnType<typeof clock>;
  readonly between: Relay;
  readonly store: ReturnType<typeof memoryStore>;
  readonly keys: FakeKeys;
  readonly signedIn: ClaimedSession[];
  readonly kept: AppDevice[];
  /** The user the new phone signed in as before joining; none joins before signing in. */
  readonly signedInAs?: string;
  /** How it asks the account's devices to look (the join notice); none where it has no session to ask with. */
  readonly ask?: () => Promise<AskAnswer> | undefined;
}

/** The new phone's core, as a screen makes one each time it opens. */
function joiner(parts: JoinerParts): JoinCore {
  const { time, between, store, keys, signedIn, kept, signedInAs, ask } = parts;
  return new JoinCore({
    device: () => AppDevice.pairingJoiner(store, "staging", { now: time.now, crypto, keys }),
    backend: between.joiner,
    label: () => LABEL,
    platform: () => "android",
    keep: async (joining: JoiningDevice) => {
      kept.push(await joining.keep());
    },
    signIn: (session) => signedIn.push(session),
    ...(signedInAs === undefined ? {} : { signedInAs: () => signedInAs }),
    ...(ask === undefined ? {} : { ask }),
    linkHost: () => STAGING_LINK_HOST,
    now: time.now,
    wait: time.wait,
  });
}

/** A phone of the account, a new phone with nothing on it, and the relay between them. */
async function world(
  options: {
    readonly approverChecks?: Parameters<typeof fakeKeys>[0];
    readonly signedInAs?: string;
    readonly ask?: () => Promise<AskAnswer> | undefined;
    /** The records' keeper can't be reached as the approval writes the new device's record (a computer that hosts the Sylo, away). */
    readonly recordsAway?: boolean;
  } = {},
): Promise<World> {
  const time = clock();
  const approverKeys = fakeKeys(options.approverChecks);
  const approverStore = memoryStore();
  const approverDevice = await AppDevice.open(approverStore, "staging", { now: time.now, crypto, keys: approverKeys });
  const checker = await crypto();
  const between = relay(checker, approverDevice.genesis, time.now);
  const joinerStore = recordingStore();
  const joinerKeys = fakeKeys();
  const signedIn: ClaimedSession[] = [];
  const kept: AppDevice[] = [];
  const join = joiner({
    time,
    between,
    store: joinerStore,
    keys: joinerKeys,
    signedIn,
    kept,
    ...(options.signedInAs === undefined ? {} : { signedInAs: options.signedInAs }),
    ...(options.ask === undefined ? {} : { ask: options.ask }),
  });
  const changed = { count: 0, ids: [] as string[] };
  const approve = new ApproveCore({
    device: async () => approverDevice.approver(),
    backend: options.recordsAway === true ? { ...between.approver, changeset: async () => ({ ok: false, code: "network" }) } : between.approver,
    changed: (id) => {
      changed.count += 1;
      changed.ids.push(id);
    },
    now: time.now,
    wait: time.wait,
  });
  return { relay: between, join, approve, approverKeys, approverDevice, joinerStore, joinerKeys, signedIn, kept, time, approverStore, changed };
}

/** Waits until `ready` holds, letting the polls run; fails after `turns` of them. */
async function until(ready: () => boolean, turns = 400): Promise<void> {
  for (let turn = 0; turn < turns; turn += 1) {
    if (ready()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error("never got there");
}

/** The new phone shows its code; the phone signed in types it. */
async function newPhoneShows(w: World): Promise<string> {
  w.join.show();
  await until(() => w.join.getSnapshot().step === "showing");
  const code = w.join.getSnapshot().code ?? "";
  w.approve.type();
  w.approve.setTyped(code);
  w.approve.submit();
  return code;
}

/** The phone signed in shows its code; the new phone types it. */
async function signedInShows(w: World): Promise<string> {
  w.approve.show();
  await until(() => w.approve.getSnapshot().step === "showing");
  const code = w.approve.getSnapshot().code ?? "";
  w.join.type();
  w.join.setTyped(code.toLowerCase());
  w.join.submit();
  return code;
}

async function joined(w: World): Promise<void> {
  await until(() => w.approve.getSnapshot().step === "asking");
  w.approve.approve();
  await until(() => w.join.getSnapshot().step === "joined" && w.approve.getSnapshot().step === "added");
}

/** Another pairing's share or box: what a relay holding a code of its own would put in. */
async function strangerShare(): Promise<Uint8Array> {
  const stranger = await crypto();
  return stranger.createPairing({ kind: "device", me: "joiner", exp: START + 60_000 }).share;
}

function expectNothingJoined(w: World): void {
  expect(w.signedIn).toEqual([]);
  expect(w.kept).toEqual([]);
  expect(w.relay.registered).toEqual([]);
}

describe("a new phone joins through a phone signed in", () => {
  it("showing its code: the phone signed in types it, sees what's asking and where, approves with one Face ID, and the new phone is in", async () => {
    const w = await world();
    const code = await newPhoneShows(w);
    expect(code).toMatch(/^[2-9A-HJKMNP-Z]{5}-[2-9A-HJKMNP-Z]{5}$/);
    expect(w.join.getSnapshot().link).toBe(`https://${STAGING_LINK_HOST}/p#${code.replace("-", "")}`);
    await until(() => w.approve.getSnapshot().step === "asking");
    expect(w.approve.getSnapshot().asking).toEqual({ kind: "device", label: LABEL, place: { country: "MX", region: "Mexico City", city: "Mexico City" } });
    expect(w.join.getSnapshot().step).toBe("waiting");
    expect(w.changed.count).toBe(0);
    await joined(w);
    // the approving phone's device list is told once the new device is on the account, so it shows without a restart
    expect(w.changed.count).toBe(1);
    expect(w.changed.ids).toEqual([encodeBase64url(w.kept[0]?.id ?? new Uint8Array())]);
    // the snapshot names the device the approval added: the joiner's own id, from the statement this phone signed, which the walk waits on
    expect(w.approve.getSnapshot().added).toBe(encodeBase64url(w.kept[0]?.id ?? new Uint8Array()));

    // One check covered the one presence signature, the statement, and ended with it; the approval's proof came from the background key.
    expect(w.approverKeys.prompts).toEqual([PROMPTS.statement]);
    expect(w.approverKeys.holds).toEqual([{ prompt: PROMPTS.statement, signed: 1, ended: true }]);
    expect(w.relay.approvalRoles).toEqual(["background"]);
    expect(w.signedIn).toHaveLength(1);
    const [device] = w.kept;
    expect(device?.account()).toEqual(w.approverDevice.account());
    expect(device?.id).not.toEqual(w.approverDevice.id);
    // The head adding it is the account's newest, stored by the new phone as it claimed (rule 133), and held by both phones; the new phone
    // registered with its own proof.
    expect(w.relay.heads).toHaveLength(2);
    expect(device?.headsAfter(0)).toEqual([w.relay.heads[1]]);
    expect(w.approverDevice.headsAfter(0)).toEqual([w.relay.heads[1]]);
    const claimedAt = w.relay.asked.lastIndexOf("poll_pairing 200");
    expect(w.relay.asked.indexOf("post_bundle_head 200")).toBeGreaterThan(w.relay.asked.indexOf("post_approval 200"));
    expect(w.relay.asked.indexOf("post_bundle_head 200")).toBeLessThan(w.relay.asked.indexOf("put_device 200"));
    expect(claimedAt).toBeGreaterThan(-1);
    // The phone that approved wrote the new device's sealed record, its name and place, which the new phone opens with the account's keys.
    const id = encodeBase64url(device?.id ?? new Uint8Array());
    const sealed = w.relay.records.get(`device/${id}`);
    const seam = device?.devices();
    const opened = sealed === undefined ? undefined : seam?.openRecord("core", { use: "record", scope: "core", kind: "device", id, version: 1 }, sealed);
    const value = opened === undefined ? undefined : seam?.decodeValue(opened, 4096);
    expect(value).toEqual({ label: LABEL, place: { country: "MX", region: "Mexico City", city: "Mexico City" } });
    expect(w.relay.registered).toEqual([encodeBase64url(device?.id ?? new Uint8Array())]);
    expect(JSON.parse((await w.joinerStore.get(DEVICE_KEY)) ?? "{}").heads).toHaveLength(2);
    // The new phone signs as a device the chain lists: a request proof the relay's own check takes was its registration.
    expect(w.relay.asked).toContain("put_device 200");
  });

  it("keeps the new phone's record when it can't be written, and writes it at the approving phone's next look", async () => {
    const w = await world({ recordsAway: true });
    await newPhoneShows(w);
    await joined(w);
    const id = encodeBase64url(w.kept[0]?.id ?? new Uint8Array());
    expect(w.relay.records.has(`device/${id}`)).toBe(false);
    expect(JSON.parse((await w.approverStore.get("sylo.pending-records")) ?? "[]")).toMatchObject([{ kind: "device", id, names: { label: LABEL } }]);
    await resendRecords(w.approverDevice.devices(), w.relay.approver, w.approverStore);
    expect(w.relay.records.has(`device/${id}`)).toBe(true);
    expect(await w.approverStore.get("sylo.pending-records")).toBeUndefined();
  });

  it("typing the code the phone signed in shows, in lower case: the same, the other way round", async () => {
    const w = await world();
    await signedInShows(w);
    await joined(w);
    expect(w.signedIn).toHaveLength(1);
    expect(w.kept[0]?.account()).toEqual(w.approverDevice.account());
    expect(w.relay.heads).toHaveLength(2);
  });

  it("renews a code that stopped working with nobody on it, and the old code finds nothing", async () => {
    const w = await world();
    w.join.show();
    await until(() => w.join.getSnapshot().step === "showing");
    const first = w.join.getSnapshot().code;
    w.time.skip(60_000);
    await until(() => w.join.getSnapshot().code !== first && w.join.getSnapshot().step === "showing");
    expect(w.join.getSnapshot().expires).toBeGreaterThan(START + 60_000);
    w.approve.type();
    w.approve.setTyped(first ?? "");
    w.approve.submit();
    await until(() => w.approve.getSnapshot().step === "ended");
    expect(w.approve.getSnapshot().ended?.code).toBe("not_found");
  });

  it("declines a new phone whose code the extension's host handed over: only a Chrome is approved on that route", async () => {
    const w = await world();
    w.join.show();
    await until(() => w.join.getSnapshot().step === "showing");
    handOffCode(w.join.getSnapshot().code ?? "", { fromExtension: true });
    expect(typeHandedCode(w.approve)).toBe(true);
    await until(() => w.approve.getSnapshot().step === "ended");
    expect(w.approve.getSnapshot().ended?.code).toBe("not_chrome");
    await until(() => w.join.getSnapshot().step === "ended");
    expect(w.join.getSnapshot().ended?.code).toBe("declined");
    expectNothingJoined(w);
    takeHandedCode();
  });

  it("says no: the new phone hears it, and nothing joins", async () => {
    const w = await world();
    await newPhoneShows(w);
    await until(() => w.approve.getSnapshot().step === "asking");
    w.approve.decline();
    await until(() => w.join.getSnapshot().step === "ended");
    expect(w.join.getSnapshot().ended).toEqual({ code: "declined", line: "Your other device said no, so this one wasn't added." });
    await until(() => w.approve.getSnapshot().step === "ended");
    expect(w.approve.getSnapshot().ended?.code).toBe("declined");
    expectNothingJoined(w);
    expect(w.relay.heads).toHaveLength(1);
  });

  it("ends and declines when the backend finds the signed head too old or used, instead of asking for the fingerprint again for a transfer that cannot be sealed twice", async () => {
    for (const code of ["stale_statement", "head_used"]) {
      const w = await world();
      Object.assign(w.relay.approver, { approve: async () => ({ ok: false, code }) });
      await newPhoneShows(w);
      await until(() => w.approve.getSnapshot().step === "asking");
      w.approve.approve();
      await until(() => w.approve.getSnapshot().step === "ended");
      expect(w.approve.getSnapshot().ended?.code).toBe(code);
      expect(w.approverKeys.prompts).toEqual([PROMPTS.statement]);
      await until(() => w.join.getSnapshot().step === "ended");
      expect(w.join.getSnapshot().ended?.code).toBe("declined");
      expectNothingJoined(w);
    }
  });

  it("keeps the sheet up when the check is dismissed, and approves on the next try", async () => {
    const w = await world({ approverChecks: { checks: ["cancelled"] } });
    await newPhoneShows(w);
    await until(() => w.approve.getSnapshot().step === "asking");
    w.approve.approve();
    await until(() => w.approve.getSnapshot().problem !== undefined);
    expect(w.approve.getSnapshot().step).toBe("asking");
    expect(w.relay.heads).toHaveLength(1);
    w.approve.approve();
    await until(() => w.join.getSnapshot().step === "joined");
    expect(w.signedIn).toHaveLength(1);
    // Dismissed, the first check ended its hold; the next try asked once more.
    expect(w.approverKeys.prompts).toEqual([PROMPTS.statement, PROMPTS.statement]);
    expect(w.approverKeys.holds.map((hold) => [hold.signed, hold.ended])).toEqual([
      [1, true],
      [1, true],
    ]);
  });

  it("where each signature asks on its own, as on Android: the presence key is asked for once, and the approval goes by the background key", async () => {
    const w = await world({ approverChecks: { holds: false } });
    await newPhoneShows(w);
    await joined(w);
    expect(w.approverKeys.prompts).toEqual([PROMPTS.statement]);
    expect(w.approverKeys.holds).toEqual([]);
    expect(w.relay.approvalRoles).toEqual(["background"]);
    expect(w.signedIn).toHaveLength(1);
  });

  it("a request left open past its time ends as expired when Approve is tapped: no Face ID is asked, nothing is added, and Scan again starts over", async () => {
    const w = await world();
    await newPhoneShows(w);
    await until(() => w.approve.getSnapshot().step === "asking");
    w.time.skip(PAIRING_APPROVAL_MS + 1000);
    w.approve.approve();
    await until(() => w.approve.getSnapshot().step === "ended");
    expect(w.approve.getSnapshot().ended).toEqual({ code: "expired", line: "This request expired. Scan the code again." });
    expect(w.approverKeys.prompts).toEqual([]);
    expect(w.approverKeys.holds).toEqual([]);
    expectNothingJoined(w);
    w.approve.retry();
    expect(w.approve.getSnapshot()).toMatchObject({ step: "typing", role: "type" });
  });

  it("an approval answered slowly, past two minutes, ends as added: it is never declined and never says nothing was added", async () => {
    const w = await world();
    await newPhoneShows(w);
    await until(() => w.approve.getSnapshot().step === "asking");
    // The check took nearly two minutes, so the approval is sent late; its answer comes back after the two minutes are up, by which time the new
    // phone has claimed it (a pairing is gone 120 s after its approval, rule 128, so an answer this late would be bounded by the 15 s request timeout)
    const real = w.relay.approver.approve.bind(w.relay.approver);
    vi.spyOn(w.relay.approver, "approve").mockImplementation(async (...args) => {
      w.time.skip(APPROVE_STALL_MS - 10_000);
      const answered = await real(...args);
      await until(() => w.relay.asked.includes("post_bundle_head 200"));
      w.time.skip(15_000);
      for (let turn = 0; turn < 3; turn += 1) {
        await w.time.wait(2000);
      }
      return answered;
    });
    const declined = vi.spyOn(w.relay.approver, "decline");
    w.approve.approve();
    await until(() => w.approve.getSnapshot().step === "added" || w.approve.getSnapshot().step === "ended", 2000);
    expect(w.approve.getSnapshot().ended).toBeUndefined();
    expect(w.approve.getSnapshot().step).toBe("added");
    expect(declined).not.toHaveBeenCalled();
    await until(() => w.join.getSnapshot().step === "joined");
    expect(w.signedIn).toHaveLength(1);
  });

  it("a check that never answers still ends after two minutes: declined, nothing added, and the sheet says it didn't finish", async () => {
    const w = await world();
    await newPhoneShows(w);
    await until(() => w.approve.getSnapshot().step === "asking");
    // Before anything is signed: the presence read never answers.
    vi.spyOn(w.relay.approver, "get").mockImplementation(() => new Promise<never>(() => undefined));
    const approved = vi.spyOn(w.relay.approver, "approve");
    w.approve.approve();
    await until(() => w.approve.getSnapshot().step === "approving");
    await w.time.wait(APPROVE_STALL_MS - 10_000);
    expect(w.approve.getSnapshot().step).toBe("approving");
    await w.time.wait(20_000);
    await until(() => w.approve.getSnapshot().step === "ended");
    expect(w.approve.getSnapshot().ended).toEqual({ code: "stalled", line: "That didn't finish, so nothing was added. Scan the code again." });
    expect(approved).not.toHaveBeenCalled();
    expect(w.relay.asked.some((route) => route.startsWith("delete_pairing"))).toBe(true);
    expectNothingJoined(w);
  });

  it("a phone that showed the code is told to try again for a new one, not to scan", async () => {
    const w = await world();
    await signedInShows(w);
    await until(() => w.approve.getSnapshot().step === "asking");
    w.time.skip(PAIRING_APPROVAL_MS + 1000);
    w.approve.approve();
    await until(() => w.approve.getSnapshot().step === "ended");
    expect(w.approve.getSnapshot().ended?.line).toBe("This request expired. Try again for a new code.");
    expect(w.approverKeys.prompts).toEqual([]);
  });

  it("waits out a rate_limited while it waits for the approval, and on its lookup of a typed code, and joins", async () => {
    const w = await world();
    const { find, poll } = w.relay.joiner;
    const refused: string[] = [];
    let polls = 0;
    Object.assign(w.relay.joiner, {
      find: async (lookup: string) => {
        if (!refused.includes("find")) {
          refused.push("find");
          return { ok: false, code: "rate_limited", retryAfter: 4000 };
        }
        return find(lookup);
      },
      poll: async (pairing: Uint8Array, ticket: Uint8Array) => {
        polls += 1;
        if (polls === 2) {
          refused.push("poll");
          return { ok: false, code: "rate_limited" };
        }
        return poll(pairing, ticket);
      },
    });
    await signedInShows(w);
    await until(() => w.approve.getSnapshot().step === "asking");
    await until(() => refused.includes("poll"));
    expect(w.join.getSnapshot().step).toBe("waiting");
    await joined(w);
    expect(refused).toEqual(["find", "poll"]);
    expect(w.signedIn).toHaveLength(1);
  });

  it("refuses a typed code with a typo before anything is asked, and one that was answered already", async () => {
    const w = await world();
    const code = await newPhoneShows(w);
    await until(() => w.approve.getSnapshot().step === "asking");
    // One symbol changed always breaks the check (the pairing code spec, rule 4); two neighbours swapped can be the same code.
    const typo = `${code.slice(0, -1)}${code.endsWith("2") ? "3" : "2"}`;
    const second = new ApproveCore({ device: async () => w.approverDevice.approver(), backend: w.relay.approver, now: w.time.now, wait: w.time.wait });
    second.type();
    second.setTyped(typo);
    expect(second.getSnapshot().typedProblem).toBe("That code has a typo. Check each letter and digit.");
    second.setTyped(code);
    second.submit();
    await until(() => second.getSnapshot().step === "ended");
    expect(second.getSnapshot().ended?.code).toBe("not_found");
  });

  it("a mismatched code, with its check right, ends with nothing added on either phone", async () => {
    const w = await world();
    w.join.show();
    await until(() => w.join.getSnapshot().step === "showing");
    const read = readCode(w.join.getSnapshot().code ?? "");
    if (!read.ok) {
      throw new Error(read.code);
    }
    const other = writeCode(read.lookup, read.secret === "22222" ? "33333" : "22222");
    if (!other.ok) {
      throw new Error(other.code);
    }
    w.approve.type();
    w.approve.setTyped(other.display);
    w.approve.submit();
    await until(() => w.approve.getSnapshot().step === "ended");
    expect(w.approve.getSnapshot().ended?.code).toBe("wrong_code");
    await until(() => w.join.getSnapshot().step === "ended");
    expect(w.join.getSnapshot().ended?.code).toBe("declined");
    expectNothingJoined(w);
  });
});

describe("a relay that swaps what it carries", () => {
  it("swapping the code's share for one of its own: the phone signed in can't open the offer, and declines", async () => {
    const w = await world();
    const swapped = await strangerShare();
    w.relay.tampering.initiatorShare = () => swapped;
    await newPhoneShows(w);
    await until(() => w.approve.getSnapshot().step === "ended");
    expect(w.approve.getSnapshot().ended?.code).toBe("wrong_code");
    await until(() => w.join.getSnapshot().step === "ended");
    expectNothingJoined(w);
  });

  it("swapping the answer's share on its way to the new phone: its offer is sealed to no one the approver is", async () => {
    const w = await world();
    const swapped = await strangerShare();
    w.relay.tampering.responderShare = () => swapped;
    await newPhoneShows(w);
    await until(() => w.approve.getSnapshot().step === "ended");
    expect(w.approve.getSnapshot().ended?.code).toBe("wrong_code");
    expectNothingJoined(w);
  });

  it("swapping the new phone's share when it types: the phone that showed the code refuses the offer", async () => {
    const w = await world();
    const swapped = await strangerShare();
    w.relay.tampering.responderShare = () => swapped;
    await signedInShows(w);
    await until(() => w.approve.getSnapshot().step === "ended");
    expect(w.approve.getSnapshot().ended?.code).toBe("wrong_code");
    await until(() => w.join.getSnapshot().step === "ended");
    expectNothingJoined(w);
  });

  it("swapping the offer for another pairing's: refused, and nothing is approved", async () => {
    const w = await world();
    const stranger = await crypto();
    const made = stranger.createPairing({ kind: "device", me: "joiner", exp: START + 60_000 });
    const other = stranger.joinPairing({ kind: "device", initiator: "joiner", exp: START + 60_000, pairing: made.id, secret: made.secret });
    expect(made.pairing.finish({ peer: other.share, now: START }).ok).toBe(true);
    const box = made.pairing.offerDevDevice({ label: "Not yours" });
    if (!box.ok) {
      throw new Error(box.code);
    }
    w.relay.tampering.offer = () => box.box;
    await newPhoneShows(w);
    await until(() => w.approve.getSnapshot().step === "ended");
    expect(["wrong_pairing", "wrong_code"]).toContain(w.approve.getSnapshot().ended?.code);
    expect(w.approverKeys.prompts).toEqual([]);
    expectNothingJoined(w);
  });

  it("swapping the transfer: the new phone opens nothing, keeps nothing and signs in to nothing", async () => {
    const w = await world();
    w.relay.tampering.transfer = (box) => {
      // A byte in the middle of the box is in its sealed bytes, which no longer open under the pairing's key.
      const changed = box.slice();
      const middle = Math.floor(changed.length / 2);
      changed[middle] = (changed[middle] ?? 0) ^ 1;
      return changed;
    };
    await newPhoneShows(w);
    await until(() => w.approve.getSnapshot().step === "asking");
    w.approve.approve();
    await until(() => w.join.getSnapshot().step === "ended");
    expect(w.join.getSnapshot().ended?.code).toBe("open_failed");
    expectNothingJoined(w);
    expect(await w.joinerStore.get(DEVICE_KEY)).toBeUndefined();
  });

  it("a backend that never stores the head adding the new phone: it opens the transfer but keeps and uses nothing", async () => {
    const w = await world();
    w.relay.storesHeads = false;
    await newPhoneShows(w);
    await until(() => w.approve.getSnapshot().step === "asking");
    w.approve.approve();
    await until(() => w.join.getSnapshot().step === "ended");
    expect(w.join.getSnapshot().ended?.code).toBe("head_missing");
    expectNothingJoined(w);
    expect(await w.joinerStore.get(DEVICE_KEY)).toBeUndefined();
  });
});

describe("a new phone that signed in first", () => {
  it("signed in as the account's user: joins as any new phone does", async () => {
    const w = await world({ signedInAs: USER });
    await newPhoneShows(w);
    await joined(w);
    expect(w.signedIn.map((each) => each.user)).toEqual([USER]);
    expect(w.kept[0]?.account()).toEqual(w.approverDevice.account());
  });

  it("approved from a device on another account: refuses its session, opens and keeps nothing, and the approving phone says it didn't finish", async () => {
    const w = await world({ signedInAs: "user-2" });
    await newPhoneShows(w);
    await until(() => w.approve.getSnapshot().step === "asking");
    w.approve.approve();
    await until(() => w.join.getSnapshot().step === "ended");
    expect(w.join.getSnapshot().ended).toEqual({ code: "wrong_account", line: endLine("wrong_account", "joiner") });
    expect(w.join.getSnapshot().ended?.line).toContain("another account");
    expectNothingJoined(w);
    expect(await w.joinerStore.get(DEVICE_KEY)).toBeUndefined();
    // it stored no head adding it, so the account lists no new device, and the phone that approved stops waiting with "didn't finish"
    expect(w.relay.asked).not.toContain("post_bundle_head 200");
    expect(w.relay.heads).toHaveLength(1);
    await until(() => w.approve.getSnapshot().step === "ended", 2000);
    expect(w.approve.getSnapshot().ended?.code).toBe("claim_lapsed");
    expect(w.approve.getSnapshot().ended?.line).toContain("didn't finish joining");
    expect(w.approverDevice.headsAfter(0)).toEqual([]);
  });

  it("the same way round, typing the code the other account's phone shows: refused alike", async () => {
    const w = await world({ signedInAs: "user-2" });
    await signedInShows(w);
    await until(() => w.approve.getSnapshot().step === "asking");
    w.approve.approve();
    await until(() => w.join.getSnapshot().step === "ended");
    expect(w.join.getSnapshot().ended?.code).toBe("wrong_account");
    expectNothingJoined(w);
  });

  it("the approving phone's own crypto refusal of another account stays the core's sentence there", () => {
    expect(endLine("wrong_account", "approver")).toBe(endLine("wrong_pairing", "approver"));
    expect(endLine("wrong_account", "browser")).toBe(endLine("wrong_pairing", "browser"));
  });

  it("opened again, as after a relaunch: a fresh code, and nothing of the old one was ever written to the device", async () => {
    const w = await world({ signedInAs: USER });
    w.join.show();
    await until(() => w.join.getSnapshot().step === "showing");
    const first = w.join.getSnapshot().code ?? "";
    w.join.dispose();
    const again = joiner({ time: w.time, between: w.relay, store: w.joinerStore, keys: w.joinerKeys, signedIn: w.signedIn, kept: w.kept, signedInAs: USER });
    again.show();
    await until(() => again.getSnapshot().step === "showing");
    const second = again.getSnapshot().code ?? "";
    expect(second).toMatch(/^[2-9A-HJKMNP-Z]{5}-[2-9A-HJKMNP-Z]{5}$/);
    expect(second).not.toBe(first);
    // neither code, nor its secret half, nor its lookup is in anything the device stored
    for (const code of [first, second]) {
      const read = readCode(code);
      if (!read.ok) {
        throw new Error("unreadable code");
      }
      for (const written of w.joinerStore.written) {
        expect(written).not.toContain(code.replace("-", ""));
        expect(written).not.toContain(read.secret);
        expect(written).not.toContain(read.lookup);
      }
    }
    again.dispose();
  });
});

describe("a pairing that lapses", () => {
  it("approved and never claimed: no device is added, and the phone that approved says the new one didn't finish", async () => {
    const w = await world();
    await newPhoneShows(w);
    await until(() => w.approve.getSnapshot().step === "asking");
    // The new phone goes away before it claims what it was given.
    w.join.dispose();
    w.approve.approve();
    await until(() => w.approve.getSnapshot().step === "ended", 2000);
    expect(w.approve.getSnapshot().ended?.code).toBe("claim_lapsed");
    expect(w.relay.heads).toHaveLength(1);
    expect(w.approverDevice.headsAfter(0)).toEqual([]);
    expect(w.relay.asked).not.toContain("post_bundle_head 200");
    expectNothingJoined(w);
  });

  it("a head another device's took the place of: the new phone keeps nothing, and says the account changed", async () => {
    const w = await world();
    await newPhoneShows(w);
    await until(() => w.approve.getSnapshot().step === "asking");
    // Another device adds an epoch between the new phone's read of the chain and its post: its head takes the place the transfer's was signed for.
    const other = w.approverDevice.headAddingEpoch(`routine:${"A".repeat(22)}`);
    if (other === undefined) {
      throw new Error("no head");
    }
    const read = w.relay.joiner.chain;
    let isFirst = true;
    Object.assign(w.relay.joiner, {
      chain: async (backendToken: string) => {
        const heads = await read(backendToken);
        if (isFirst) {
          isFirst = false;
          await w.relay.joiner.postHead(backendToken, other.head);
        }
        return heads;
      },
    });
    w.approve.approve();
    await until(() => w.join.getSnapshot().step === "ended");
    expect(w.join.getSnapshot().ended).toEqual({ code: "head_conflict", line: "Your account changed while this device was joining. Start again." });
    expectNothingJoined(w);
    expect(w.relay.heads).toHaveLength(2);
  });

  it("waiting past the approval's time: the new phone stops, nothing joined", async () => {
    const w = await world();
    await newPhoneShows(w);
    await until(() => w.approve.getSnapshot().step === "asking");
    w.time.skip(300_000);
    await until(() => w.join.getSnapshot().step === "ended");
    expect(w.join.getSnapshot().ended?.code).toBe("expired");
    expectNothingJoined(w);
  });
});

describe("the join notice (backend API spec, rules 154 to 156)", () => {
  /** An ask that counts its calls and answers `answer`. */
  function asking(answer: AskAnswer = { ok: true, tokens: 2, sent: 2 }) {
    const calls = { count: 0 };
    const ask = () => {
      calls.count += 1;
      return Promise.resolve(answer);
    };
    return { calls, ask };
  }

  it("asks the account's devices once, as the first code shows, and not again for a new code or a retry", async () => {
    const { calls, ask } = asking();
    const w = await world({ ask });
    w.join.show();
    await until(() => w.join.getSnapshot().step === "showing");
    expect(calls.count).toBe(1);
    await until(() => w.join.getSnapshot().asked === "sent");
    const first = w.join.getSnapshot().code;
    w.time.skip(60_000);
    await until(() => w.join.getSnapshot().code !== first && w.join.getSnapshot().step === "showing");
    w.join.retry();
    await until(() => w.join.getSnapshot().step === "showing");
    expect(calls.count).toBe(1);
    expect(w.join.getSnapshot().asked).toBe("sent");
  });

  it("says no device was told when none had a push token, the ask was refused, or there was no session to ask with", async () => {
    for (const answer of [
      { ok: true as const, tokens: 0, sent: 0 },
      { ok: true as const, tokens: 1, sent: 0 },
      { ok: false as const, code: "rate_limited" },
      { ok: false as const, code: "network" },
    ]) {
      const w = await world({ ask: asking(answer).ask });
      w.join.show();
      await until(() => w.join.getSnapshot().asked !== undefined);
      expect(w.join.getSnapshot().asked).toBe("none");
      w.join.dispose();
    }
    const none = await world({ ask: () => undefined });
    none.join.show();
    await until(() => none.join.getSnapshot().step === "showing");
    expect(none.join.getSnapshot().asked).toBe("none");
  });

  it("asks no one while typing the other device's code: only the side that shows a code waits for one", async () => {
    const { calls, ask } = asking();
    const w = await world({ ask });
    await signedInShows(w);
    await joined(w);
    expect(calls.count).toBe(0);
  });

  it("approves nothing on the notice alone: the approving side needs the code the new device shows, then the person's presence", async () => {
    const { ask } = asking();
    const w = await world({ ask, approverChecks: { checks: ["cancelled"] } });
    // The notice went out and the approving sheet is up, waiting for a code: nothing reaches the pairing until one is typed.
    w.join.show();
    await until(() => w.join.getSnapshot().asked === "sent");
    w.approve.type();
    for (let turn = 0; turn < 50; turn += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(w.approve.getSnapshot().step).toBe("typing");
    expect(w.relay.asked.filter((line) => /^(post_answer|post_approval)/.test(line))).toEqual([]);
    // A wrong code finds nothing.
    w.approve.setTyped("K7MPQ-9WX4J");
    w.approve.submit();
    await until(() => w.approve.getSnapshot().step === "ended" || w.approve.getSnapshot().typedProblem !== undefined);
    expectNothingJoined(w);
    // The right code brings the sheet's words; a dismissed presence check approves nothing.
    w.approve.type();
    w.approve.setTyped(w.join.getSnapshot().code ?? "");
    w.approve.submit();
    await until(() => w.approve.getSnapshot().step === "asking");
    w.approve.approve();
    await until(() => w.approve.getSnapshot().problem !== undefined);
    expect(w.relay.asked.filter((line) => line.startsWith("post_approval"))).toEqual([]);
    expect(w.relay.heads).toHaveLength(1);
    expectNothingJoined(w);
  });
});
