// The talk keys a lock-out makes with the account's new root key (crypto objects spec, rule 383), on a phone whose crypto core, key store and flow
// are the real ones (core/rotation/lock-out.ts), against a backend that checks with the core (./test-talk.ts). They hold up nothing of the rotation; they
// stay in the phone's kept record until their record and card are stored, each time the same ones; and the kept record is then sealed without them.
import { describe, expect, test } from "vitest";
import { noPhoneCore } from "../device/test-core.ts";
import { type LockedOut, lockOut, resumeLockOut } from "../rotation/lock-out.ts";
import { type LineSource, takeLine } from "./own-line.ts";
import { TALK_BOX, type TalkLook } from "./talk-keys.ts";
import { type Ending, Life, lockOutInput, look, newPhone, opensServed, type Phone, secondPhone, start, talkInput } from "./test-talk.ts";

const ENDINGS: readonly Ending[] = ["before", "after", "torn"];
const NEW_WORDS = { way: "biometric", newWords: true } as const;

/** A phone whose account has its first talk keys. */
async function talking(): Promise<Phone> {
  const phone = await newPhone();
  expect(await look(phone)).toMatchObject({ state: "ready", number: { rotations: 0, n: 1 } });
  return phone;
}

const locked = (phone: Phone): Promise<LockedOut> => lockOut(lockOutInput(phone), NEW_WORDS, "prompt");

/** What waits in the phone's kept record, asked of the app opened again: nothing once both are stored. */
async function waits(phone: Phone): Promise<unknown> {
  const rotated = (await start(phone)).device.talkDevice()?.rotated();
  return rotated?.ok === true ? rotated.made?.id : rotated;
}

describe.skipIf(noPhoneCore)("a lock-out on an account with a talk card", () => {
  test("makes the next record and card with the new root key, and the phone's kept record is sealed again without them", async () => {
    const phone = await talking();
    const [old] = phone.backend.live;
    expect(await locked(phone)).toMatchObject({ ok: true });
    // the card under the old identity went with it, and the keys wait in the phone's own record
    expect(phone.backend.served).toBeUndefined();
    const id = await waits(phone);
    expect(id).toEqual(expect.any(String));
    const looked = await look(phone);
    expect(looked).toMatchObject({ state: "ready", number: { rotations: 1, n: 1 }, record: { id } });
    expect(await waits(phone)).toBeUndefined();
    expectSettled(phone, 1);
    // the old record stays: the chats of its time need it
    expect(phone.backend.live).toContain(old);
    expect(await look(await start(phone))).toEqual(looked);
  });

  test("asks the person for no more than a lock-out does without one", async () => {
    const [phone, plain] = [await talking(), await newPhone()];
    await locked(phone);
    await look(phone);
    await locked(plain);
    expect(phone.keys.prompts).toEqual(plain.keys.prompts);
  });

  test("a stop at any step, however it ends, loses no key and stores one record and one card", async () => {
    const counted = await start(await talking());
    await locked(counted);
    const rotated = counted.life.steps;
    expect(await look(counted)).toMatchObject({ state: "ready" });
    expect(counted.life.steps).toBeGreaterThan(rotated + 4);
    for (const ending of ENDINGS) {
      for (let last = 1; last <= counted.life.steps; last += 1) {
        await stopAt(last, ending);
      }
    }
  }, 240_000);
});

async function stopAt(last: number, ending: Ending): Promise<void> {
  const phone = await talking();
  const stopped = await start(phone, new Life(last, ending));
  await locked(stopped)
    .then(() => look(stopped))
    .catch(() => "ended");
  const where = `${ending} step ${last}`;
  expect(stopped.life.ended, where).toBe(true);
  const again = await start(phone);
  await resumeLockOut(lockOutInput(again));
  let looked: TalkLook = await look(again);
  expect(looked, where).toMatchObject({ state: "ready" });
  if (looked.state === "ready" && looked.number.rotations === 0) {
    // it stopped before the rotation was kept: the person, who saw it not happen, locks out again
    expect(await locked(again), where).toMatchObject({ ok: true });
    looked = await look(again);
  }
  expect(looked, where).toMatchObject({ state: "ready", number: { rotations: 1, n: 1 } });
  expect(await waits(phone), where).toBeUndefined();
  expectSettled(again, 1, where);
}

/** One epoch of the name for each identity it needed, one card under the count of rotations, and one record for each. */
function expectSettled(phone: Phone, rotations: number, where?: string): void {
  expect(
    phone.backend.talk.map((each) => [each.rotations, each.n]),
    where,
  ).toEqual(Array.from({ length: rotations + 1 }, (_, each) => [each, 1]));
  expect(phone.backend.live, where).toHaveLength(rotations + 1);
  expect(phone.backend.epochs(TALK_BOX), where).toBe(rotations + 1);
  expect(opensServed(phone), where).toBe(true);
}

describe.skipIf(noPhoneCore)("a lock-out on a chain that lists no epoch for them, though a card is served", () => {
  /** A phone just after such a lock-out: its next talk keys wait, and there is no epoch to seal their record to. */
  async function unlisted(): Promise<Phone> {
    const phone = await newPhone();
    const line: LineSource = async (isLockOut) => {
      const taken = await takeLine({ device: phone.device, store: phone.store, target: phone.target, here: true, lockOut: isLockOut === true });
      return taken.ok ? { ...taken, talk: new Uint8Array(1) } : taken;
    };
    expect(await lockOut({ ...lockOutInput(phone), line }, NEW_WORDS, "prompt")).toMatchObject({ ok: true });
    expect(await waits(phone)).toEqual({ ok: false, code: "no_current_epoch" });
    return phone;
  }
  /** A look that may only see through the keys the lock-out made. */
  const lookWithThose = (phone: Phone): Promise<TalkLook> =>
    look(phone, { device: { ...talkInput(phone).device, make: () => ({ ok: false, code: "new keys were asked for" }) } });

  async function expectThose(phone: Phone, where?: string): Promise<void> {
    expect(await lookWithThose(phone), where).toMatchObject({ state: "ready", number: { rotations: 1, n: 1 } });
    expect(await waits(phone), where).toBeUndefined();
    expect([phone.backend.epochs(TALK_BOX), phone.backend.live.length, phone.backend.talk.length], where).toEqual([1, 1, 1]);
    expect(opensServed(phone), where).toBe(true);
  }

  test("the first epoch goes in, and the keys it made are stored under it", async () => {
    await expectThose(await unlisted());
  });

  test("a stop at any step after it, however it ends, leaves one epoch, one record and one card, of the same keys", async () => {
    const counted = await start(await unlisted());
    await expectThose(counted);
    expect(counted.life.steps).toBeGreaterThan(4);
    for (const ending of [...ENDINGS, "cut"] as const) {
      for (let last = 1; last <= counted.life.steps; last += 1) {
        const phone = await unlisted();
        const stopped = await start(phone, new Life(last, ending));
        await lookWithThose(stopped).catch(() => "ended");
        const where = `${ending} step ${last}`;
        expect(stopped.life.ended, where).toBe(true);
        await expectThose(await start(phone), where);
      }
    }
  }, 240_000);
});

describe.skipIf(noPhoneCore)("a lock-out that makes none", () => {
  test("an account with no talk card yet: the first keys are made after it, as at any start", async () => {
    const phone = await newPhone();
    expect(await locked(phone)).toMatchObject({ ok: true });
    expect(await waits(phone)).toBeUndefined();
    expect(await look(phone)).toMatchObject({ state: "ready", number: { rotations: 1, n: 1 } });
  });

  test("a build before this one locked out: the next start of this build makes them", async () => {
    const phone = await talking();
    const input = lockOutInput(phone);
    const line: LineSource = (isLockOut) =>
      takeLine({ device: phone.device, store: phone.store, target: phone.target, here: true, lockOut: isLockOut === true });
    expect(await lockOut({ ...input, line }, NEW_WORDS, "prompt")).toMatchObject({ ok: true });
    expect(await waits(phone)).toBeUndefined();
    expect(await look(phone)).toMatchObject({ state: "ready", number: { rotations: 1, n: 1 } });
    expectSettled(phone, 1);
  });
});

describe.skipIf(noPhoneCore)("another device's card under the same number", () => {
  test("is used, this phone's own record goes, and its keys leave the kept record", async () => {
    const phone = await talking();
    await locked(phone);
    // the account's other device since then, as one that joined with the words: its look finds no card and makes the first under the new identity
    const other = await secondPhone(phone);
    const device = talkInput(other).device;
    const joined = { ...device, rotated: () => ({ ok: true as const, made: null }) };
    expect(await look(other, { device: joined })).toMatchObject({ state: "ready", number: { rotations: 1, n: 1 } });
    const theirs = phone.backend.live;
    const looked = await look(phone);
    expect(looked).toMatchObject({ state: "ready", number: { rotations: 1, n: 1 } });
    expect(phone.backend.live).toEqual(theirs);
    expect(await waits(phone)).toBeUndefined();
    expectSettled(phone, 1);
  });

  test("a stop after its own record was deleted sends no card for it, and lets its keys go", async () => {
    const phone = await talking();
    await locked(phone);
    const id = await waits(phone);
    const other = await secondPhone(phone);
    const device = talkInput(other).device;
    await look(other, { device: { ...device, rotated: () => ({ ok: true as const, made: null }) } });
    // stored and deleted before the stop: the backend holds its tombstone
    phone.backend.records.set(String(id), { version: 2, envelope: undefined });
    phone.backend.log.splice(0);
    expect(await look(phone)).toMatchObject({ state: "ready", number: { rotations: 1, n: 1 } });
    expect(phone.backend.log).not.toContain("PUT /v1/people/talk-card");
    expect(await waits(phone)).toBeUndefined();
  });
});
