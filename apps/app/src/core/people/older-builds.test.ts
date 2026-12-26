// A phone whose crypto core is from before chats (version 4, before change `talk`) on an account where a phone of this build keeps the talk keys up (crypto
// objects spec, rules 64, 371, 374 and 383; the chats spec, rules 18 and 20), against a backend that checks with the core (./test-talk.ts). Such a phone
// takes no part in the talk keys and seals nothing of them. The heads it signs keep the epoch of `talk-box`, and its lock-out keeps every old epoch readable
// through the links: the next phone of this build to start makes the next card, and still opens the record of the card before. The core here is this
// build's, reporting version 4, so what the app does below version 5 is what is shown; that a core of version 4 itself carries the name through a rotation
// is crypto/core/src/rotate_tests.rs's `a_rotation_by_a_build_that_does_not_know_a_scope_keeps_its_old_epoch_readable`, which passes on cores 3 and 4 too.
import { SyloCrypto } from "@sylo/crypto";
import { afterEach, describe, expect, test, vi } from "vitest";
import { noPhoneCore, phoneCore } from "../device/test-core.ts";
import { memoryStore } from "../platform/device-store.ts";
import { lockOut } from "../rotation/lock-out.ts";
import { takeLine } from "./own-line.ts";
import { TALK_BOX, type TalkPublic } from "./talk-keys.ts";
import { talkRoutes } from "./talk-routes.ts";
import { Life, lockOutInput, look, newPhone, type Phone, secondPhone, start } from "./test-talk.ts";

const NEW_WORDS = { way: "biometric", newWords: true } as const;
/** The last version of the core before change `talk`, as a phone built before it reports. */
const OLDER = 4;
/** The six scopes a web device may hold, which a head dropping one turns (rules 253 and 257). */
const WEB_SCOPES = ["connectors", "conversation", "core", "files", "profile", "vault"];
const DAY_MS = 86_400_000;

/** The instances of the core that stand for an older build's. */
const olderCores = new WeakSet<SyloCrypto>();
const reported = Object.getOwnPropertyDescriptor(SyloCrypto.prototype, "coreVersion")?.get;

/** The core as a phone built before chats has it: the same operations it had, reporting the version it had. Every other instance reports its own. */
async function olderCore(): Promise<SyloCrypto> {
  const core = await phoneCore();
  olderCores.add(core);
  vi.spyOn(SyloCrypto.prototype, "coreVersion", "get").mockImplementation(function (this: SyloCrypto) {
    return olderCores.has(this) ? OLDER : reported?.call(this);
  });
  return core;
}

afterEach(() => {
  vi.restoreAllMocks();
});

/** A phone of this build whose account has its first talk keys. */
async function talking(): Promise<Phone> {
  const phone = await newPhone();
  expect(await look(phone)).toMatchObject({ state: "ready", number: { rotations: 0, n: 1 } });
  return phone;
}

/** Another phone of the account, of the older build, holding what `phone` holds now. */
async function olderBeside(phone: Phone): Promise<Phone> {
  const store = memoryStore();
  await store.set("sylo.device", (await phone.store.get("sylo.device")) ?? "");
  return start({ backend: phone.backend, store, keys: phone.keys, clock: { skew: 0 } }, new Life(), await olderCore());
}

/** The public keys the record `id` holds, as a phone of this build opens it. */
function opened(phone: Phone, id: string): TalkPublic | undefined {
  const record = phone.backend.records.get(id);
  const answer = record?.envelope === undefined ? undefined : phone.device.talkDevice()?.open({ id, version: record.version, envelope: record.envelope });
  return answer?.ok === true ? answer.keys : undefined;
}

/** Requests that write talk keys: a card, or a vault record. */
const talkWrites = (phone: Phone): readonly string[] =>
  phone.backend.log.filter((what) => !what.startsWith("GET ") && (what.includes("talk-card") || what.includes("/v1/records")));

describe.skipIf(noPhoneCore)("a phone whose core is from before chats", () => {
  test("has no part in the talk keys beside a phone that keeps them up, and the heads it signs keep the epoch of talk-box", async () => {
    const phone = await talking();
    const [record] = phone.backend.live;
    const card = phone.backend.served?.card;
    const older = await olderBeside(phone);
    expect([older.device.coreVersion, older.device.talkDevice(), older.device.phoneChats()]).toEqual([OLDER, undefined, undefined]);
    phone.backend.log.splice(0);

    // It signs a head of its own, as it adds a scope's first epoch: the epoch of the name it doesn't know is carried as it was.
    const head = older.device.headAddingEpochs(["logins"]);
    expect(head).toBeDefined();
    expect(await talkRoutes(older.target, older.device, "ios").postHead(head?.head ?? new Uint8Array())).toBe("stored");
    await head?.keep();
    expect(phone.backend.epochs(TALK_BOX)).toBe(1);
    expect(talkWrites(phone)).toEqual([]);

    // The phone of this build looks again on the newer chain: the same card and the same record, nothing made and nothing let go.
    expect(await look(await start(phone))).toMatchObject({ state: "ready", number: { rotations: 0, n: 1 }, record: { id: record } });
    expect([phone.backend.talk.length, phone.backend.live, phone.backend.served?.card]).toEqual([1, [record], card]);
    expect(talkWrites(phone)).toEqual([]);
  });

  test("locks a device out with the old epochs readable: the card goes, and a phone of this build that joins again makes the next and opens the one before", async () => {
    const phone = await talking();
    const [old = ""] = phone.backend.live;
    const keys = opened(phone, old);
    expect(keys).toMatchObject({ rotations: 0, n: 1 });
    const older = await olderBeside(phone);
    const core = await olderCore();
    phone.backend.log.splice(0);
    const input = {
      ...lockOutInput(older),
      // its build reads the line and makes the handoff, and knows nothing of talk keys
      line: (isLockOut?: boolean) => takeLine({ device: older.device, store: older.store, target: older.target, here: true, lockOut: isLockOut === true }),
      reopen: async () => {
        older.device = (await start(older, older.life, core)).device;
        return older.device.devices();
      },
    };
    expect(await lockOut(input, NEW_WORDS, "prompt")).toMatchObject({ ok: true });
    expect(older.device.talkDevice()).toBeUndefined();
    // No card under the new identity, and the old one served to nobody (backend API spec, rule 237): the chats wait (the chats spec, rule 16).
    expect(phone.backend.served).toBeUndefined();
    expect([phone.backend.talk.length, phone.backend.live]).toEqual([1, [old]]);
    // The rotation gave the name a new epoch and kept the old one, linked (rules 64 and 340).
    expect(phone.backend.epochs(TALK_BOX)).toBe(2);
    expect(talkWrites(phone)).toEqual([]);
    // A phone of this build joins the account again, and its start makes the first card of the new identity.
    const joined = await secondPhone(older);
    const made = await look(joined);
    expect(made).toMatchObject({ state: "ready", number: { rotations: 1, n: 1 } });
    expect(phone.backend.talk.map((each) => [each.rotations, each.n])).toEqual([
      [0, 1],
      [1, 1],
    ]);
    expect(phone.backend.live).toHaveLength(2);
    expect(phone.backend.epochs(TALK_BOX)).toBe(2);
    // The record of the card before still opens with the new root key, through the link: what the person's older chats were sealed to.
    expect(opened(joined, old)).toEqual(keys);
    expect(await look(await start(joined))).toEqual(made);
  });

  test("signs a head turning the six scopes a browser may hold (no browser is removed here): talk-box stays as it was, and the card and record stand", async () => {
    const phone = await talking();
    const [record = ""] = phone.backend.live;
    const keys = opened(phone, record);
    const older = await olderBeside(phone);
    phone.backend.log.splice(0);
    // A day on, so each new epoch starts after the one before. No browser holds talk keys yet (the chats spec, rule 20), so none turn.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + DAY_MS });
    try {
      const head = older.device.headAddingEpochs(WEB_SCOPES);
      expect(await talkRoutes(older.target, older.device, "ios").postHead(head?.head ?? new Uint8Array())).toBe("stored");
      await head?.keep();
      expect(phone.backend.epochs("vault")).toBe(2);
      expect(phone.backend.epochs(TALK_BOX)).toBe(1);
      expect(await look(await start(phone))).toMatchObject({ state: "ready", number: { rotations: 0, n: 1 }, record: { id: record } });
      expect(opened(phone, record)).toEqual(keys);
      expect([phone.backend.talk.length, talkWrites(phone)]).toEqual([1, []]);
    } finally {
      vi.useRealTimers();
    }
  });
});
