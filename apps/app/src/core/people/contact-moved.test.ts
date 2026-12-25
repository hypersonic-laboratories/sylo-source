// A contact who locked a device out (the people spec, rule 35.4), as the pin keeper ends their wait: the Sylo says they moved, and by itself, with nothing
// asked of anyone, this device walks their line, keeps a pin of their new identity and hands it over; at growing gaps while no such line is served; from
// wherever a stop left it; and beside another device of the same person's doing the same. What a walk itself takes and refuses is held against the real
// crypto core in ../device/pin-handoff.test.ts, and what a Sylo does with the new pin in the edge's own tests (two-people.test.ts).
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeviceStore } from "../platform/device-store.ts";
import { ContactsClient } from "./contacts-client.ts";
import { Mismatched } from "./mismatched.ts";
import { PinKeeper } from "./pin-keeper.ts";
import { PERSON_EVERY_MS } from "./pin-looks.ts";
import { accountOf, FakePinSource, FakePinsDevice, FakeSylo, fakePin, flush, readPin } from "./test-contacts.ts";

const SAM = accountOf(1);
const PAT = accountOf(2);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const live: { dispose(): void }[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(Date.UTC(2026, 11, 24, 12, 0, 0));
});

afterEach(() => {
  for (const each of live.splice(0)) {
    each.dispose();
  }
  vi.useRealTimers();
});

interface Side {
  readonly device: FakePinsDevice;
  readonly source: FakePinSource;
  readonly keeper: PinKeeper;
  readonly mismatched: Mismatched;
}

/** One device of the person's at `sylo`, with records of its own or those of `other`; with that one's `store`, it is `other` started again. */
function side(sylo: FakeSylo, name = "phone", other?: FakePinSource, store?: DeviceStore): Side {
  const device = new FakePinsDevice(name);
  const source = new FakePinSource(device, other, store);
  const client = new ContactsClient(sylo);
  const mismatched = new Mismatched();
  const keeper = new PinKeeper({ chat: sylo, client, source, mismatched });
  live.push(keeper, client);
  return { device, source, keeper, mismatched };
}

/** Lets time go by, with every answer the stand-ins give in it. */
async function pass(ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= 1000) {
    await flush();
    await vi.advanceTimersByTimeAsync(Math.min(1000, left));
  }
  await flush();
}

/** A phone that keeps a pin of Sam's and of Pat's, at a Sylo that holds both. */
async function linked(): Promise<Side & { readonly sylo: FakeSylo }> {
  const sylo = new FakeSylo();
  sylo.takesContacts = false;
  const made = side(sylo);
  for (const contact of [SAM, PAT]) {
    made.source.keep({ contact, n: 0, own: 0, by: "phone" });
  }
  sylo.connect();
  await pass(10_000);
  expect(sylo.contacts.size).toBe(2);
  sylo.sets.splice(0);
  return { ...made, sylo };
}

const heldPin = (sylo: FakeSylo, account = SAM) => readPin(sylo.contacts.get(account) ?? "");

describe("a contact the Sylo says moved", () => {
  it("is walked to their new identity at once, the pin kept and handed over, and their wait ends", async () => {
    const { sylo, source, device } = await linked();
    source.lockOut(SAM);
    sylo.move(SAM);
    await pass(10_000);
    expect(source.people).toEqual([SAM]);
    expect(readPin(device.signs[0]?.from ?? "")).toMatchObject({ contact: SAM, n: 0 });
    expect(source.pinOf(SAM)).toMatchObject({ n: 1, rotations: 1 });
    expect(source.records.get(SAM)?.version).toBe(2);
    expect(sylo.adds()).toEqual([SAM]);
    expect(heldPin(sylo)).toMatchObject({ n: 1, rotations: 1 });
    expect(sylo.states.has(SAM)).toBe(false);
    // it is over: hours later nothing more was read, signed or sent, and nobody else was looked at
    await pass(3 * HOUR);
    expect([source.people.length, device.signs.length, sylo.sets.length]).toEqual([1, 1, 1]);
    expect(source.records.get(PAT)?.version).toBe(1);
  });

  it("is looked for again by itself, at growing gaps of up to an hour, while no line with the handoff is served", async () => {
    const { sylo, source, device } = await linked();
    const start = Date.now();
    sylo.move(SAM);
    await pass(5 * HOUR);
    const gaps = source.readAt.map((at, index) => at - (source.readAt[index - 1] ?? start));
    expect(gaps[0]).toBeLessThanOrEqual(5000);
    expect(gaps[1]).toBeGreaterThanOrEqual(30_000);
    expect(gaps[1]).toBeLessThanOrEqual(35_000);
    for (const [index, gap] of gaps.entries()) {
      if (index > 1) {
        expect(gap).toBeGreaterThanOrEqual(Math.min(HOUR, (gaps[index - 1] ?? 0) - 5000));
        expect(gap).toBeLessThanOrEqual(HOUR + 5000);
      }
    }
    expect(gaps.at(-1)).toBeGreaterThanOrEqual(HOUR);
    expect(gaps.length).toBeGreaterThanOrEqual(10);
    // nothing of what was served in between was kept or sent: a pin of the same identity ends no move
    expect(source.records.get(SAM)?.version).toBe(1);
    expect([device.signs.length, sylo.sets.length]).toEqual([gaps.length, 0]);
    expect(sylo.states.get(SAM)).toBe("moved");
    // then it is served, and no frame and no connection says so
    source.lockOut(SAM);
    await pass(HOUR + 10_000);
    expect(heldPin(sylo)).toMatchObject({ rotations: 1 });
    expect(sylo.states.has(SAM)).toBe(false);
  });

  it("waits the same way for a card of the new identity, and while the backend can't be reached", async () => {
    const { sylo, source } = await linked();
    source.lockOut(SAM);
    source.cards.set(SAM, undefined);
    sylo.move(SAM);
    await pass(20_000);
    expect(source.records.get(SAM)?.version).toBe(1);
    source.cards.delete(SAM);
    source.down = true;
    await pass(40_000);
    expect(source.people).toHaveLength(2);
    source.down = false;
    await pass(2 * MINUTE);
    expect(heldPin(sylo)).toMatchObject({ rotations: 1 });
  });

  it("whose handoff the backend hides stays as they were, whatever card it serves with that", async () => {
    const { sylo, source } = await linked();
    source.cards.set(SAM, 1);
    sylo.move(SAM);
    await pass(HOUR);
    source.cards.set(SAM, 0);
    await pass(HOUR);
    expect(source.records.get(SAM)?.version).toBe(1);
    expect(sylo.sets).toEqual([]);
    expect(sylo.states.get(SAM)).toBe("moved");
  });

  it("twice in a row is followed twice, the second time at once", async () => {
    const { sylo, source } = await linked();
    source.lockOut(SAM);
    sylo.move(SAM);
    await pass(10_000);
    expect(heldPin(sylo)).toMatchObject({ rotations: 1 });
    source.lockOut(SAM);
    sylo.move(SAM);
    await pass(10_000);
    expect(heldPin(sylo)).toMatchObject({ n: 2, rotations: 2 });
    expect(source.records.get(SAM)?.version).toBe(3);
  });

  it("whose new pin another device of the person's keeps already is handed that one, with nothing read or signed", async () => {
    const { sylo, source, device } = await linked();
    source.lockOut(SAM);
    source.keep({ contact: SAM, n: 1, own: 0, by: "mac", rotations: 1 });
    sylo.move(SAM);
    await pass(10_000);
    expect(heldPin(sylo)).toMatchObject({ by: "mac", rotations: 1 });
    expect([source.people.length, device.signs.length]).toEqual([0, 0]);
  });

  it("is no way to make this device read without end: a Sylo that says it again and again gets the same gaps", async () => {
    const { sylo, source } = await linked();
    for (let i = 0; i < 360; i += 1) {
      sylo.move(i % 2 === 0 ? SAM : PAT);
      await pass(5000);
      sylo.states.clear();
      sylo.waiting = [];
      sylo.tell();
      await pass(5000);
    }
    // an hour of it
    for (const account of [SAM, PAT]) {
      expect(source.people.filter((each) => each === account).length).toBeLessThanOrEqual(8);
    }
  });

  it("isn't looked at while they are blocked", async () => {
    const { sylo, source } = await linked();
    source.blocks.add(SAM);
    source.lockOut(SAM);
    sylo.move(SAM);
    await pass(2 * MINUTE);
    expect(source.people).toEqual([]);
    expect(source.records.get(SAM)?.version).toBe(1);
  });

  it("is come back to by itself when the records or the list couldn't be read", async () => {
    const { sylo, source } = await linked();
    const { records } = source.routes;
    let failures = 2;
    source.routes.records = async (kind) => {
      failures -= 1;
      return failures >= 0 ? { ok: false, code: "network" } : records(kind);
    };
    source.lockOut(SAM);
    sylo.move(SAM);
    await pass(3 * MINUTE);
    expect(heldPin(sylo)).toMatchObject({ rotations: 1 });
  });

  it("is looked for in time all the same once the phone's clock is set back a day", async () => {
    const { sylo, source } = await linked();
    sylo.move(SAM);
    await pass(10_000);
    source.lockOut(SAM);
    vi.setSystemTime(Date.now() - 24 * HOUR);
    await pass(MINUTE);
    expect(heldPin(sylo)).toMatchObject({ rotations: 1 });
  });

  it("leaves no timer behind when the keeper ends", async () => {
    const { sylo, keeper } = await linked();
    const before = vi.getTimerCount();
    sylo.move(SAM);
    await pass(10_000);
    expect(vi.getTimerCount()).toBe(before + 1);
    keeper.dispose();
    expect(vi.getTimerCount()).toBe(before);
  });
});

describe("a pass that fails while nobody waits", () => {
  it("is left for the next connection or frame", async () => {
    const { sylo, source } = await linked();
    let reads = 0;
    source.routes.records = async () => {
      reads += 1;
      return { ok: false, code: "network" };
    };
    sylo.disconnect();
    sylo.connect();
    await pass(10_000);
    const taken = reads;
    expect(taken).toBeGreaterThan(0);
    await pass(3 * HOUR);
    expect(reads).toBe(taken);
  });
});

describe("a contact whose line started over", () => {
  it("doesn't match: nothing is signed, it isn't looked at again, and the device says so until they are linked again", async () => {
    const { sylo, source, mismatched } = await linked();
    let told = 0;
    mismatched.subscribe(() => {
      told += 1;
    });
    source.startedOver.add(SAM);
    sylo.move(SAM);
    await pass(3 * HOUR);
    expect(source.people).toEqual([SAM]);
    expect(source.records.get(SAM)?.version).toBe(1);
    expect(sylo.sets).toEqual([]);
    expect([mismatched.has(SAM), mismatched.has(PAT), told]).toEqual([true, false, 1]);
    // the person removed them and linked again: a new pin, which the Sylo takes
    source.startedOver.delete(SAM);
    source.keep({ contact: SAM, n: 0, own: 0, by: "phone" });
    sylo.states.clear();
    sylo.waiting = [];
    sylo.tell();
    await pass(10_000);
    expect([mismatched.has(SAM), told]).toEqual([false, 2]);
    // and a lock-out of theirs after that is followed from it
    source.lockOut(SAM);
    sylo.move(SAM);
    await pass(10_000);
    expect(heldPin(sylo)).toMatchObject({ rotations: 1 });
  });
});

describe("a lock-out of the person's own in between", () => {
  it("leaves the pin this device signed before it to walk from, the contact's handoff included", async () => {
    const { sylo, source, device } = await linked();
    source.lockOut(SAM);
    device.own = 1;
    // the Sylo's list is empty after it (rule 45), so nothing says of anybody that they moved
    sylo.contacts.clear();
    sylo.tell();
    await pass(20_000);
    expect(source.pinOf(SAM)).toMatchObject({ own: 1, n: 1, rotations: 1 });
    expect(heldPin(sylo)).toMatchObject({ own: 1, rotations: 1 });
    expect(heldPin(sylo, PAT)).toMatchObject({ own: 1, rotations: 0 });
  });

  it("is come back to by itself when the contact's new line wasn't served yet", async () => {
    const { sylo, source, device } = await linked();
    source.cards.set(SAM, 1);
    device.own = 1;
    sylo.contacts.clear();
    sylo.tell();
    await pass(20_000);
    expect(sylo.contacts.has(SAM)).toBe(false);
    source.lockOut(SAM);
    await pass(PERSON_EVERY_MS);
    expect(heldPin(sylo)).toMatchObject({ own: 1, rotations: 1 });
  });

  it("leaves no way on from a pin another device signed before it: that contact is left for the person to link again, and read once", async () => {
    const { sylo, source, device } = await linked();
    source.lockOut(SAM);
    source.keep({ contact: SAM, n: 1, own: 0, by: "mac", rotations: 1 });
    device.own = 1;
    sylo.contacts.clear();
    sylo.tell();
    await pass(3 * HOUR);
    // the pin this device signed before that one is no way round it
    expect(sylo.contacts.has(SAM)).toBe(false);
    expect(source.people.filter((each) => each === SAM)).toHaveLength(1);
  });

  it("goes on from the pin this device signed itself where another device's stands no further", async () => {
    const { sylo, source, device } = await linked();
    source.keep({ contact: SAM, n: 0, own: 0, by: "mac" });
    source.lockOut(SAM);
    device.own = 1;
    sylo.contacts.clear();
    sylo.tell();
    await pass(10_000);
    expect(heldPin(sylo)).toMatchObject({ n: 1, own: 1, rotations: 1 });
  });
});

describe("two of the person's devices at once", () => {
  it("both walk, one pin is kept, and the Sylo ends with it", async () => {
    const { sylo, source } = await linked();
    const mac = side(sylo, "mac", source);
    await pass(10_000);
    source.lockOut(SAM);
    sylo.move(SAM);
    await pass(MINUTE);
    expect(source.records.get(SAM)?.version).toBe(2);
    expect(heldPin(sylo)).toEqual(source.pinOf(SAM));
    expect(heldPin(sylo)).toMatchObject({ rotations: 1 });
    expect(mac.device.signs.length).toBeLessThanOrEqual(1);
    await pass(2 * HOUR);
    expect(source.records.get(SAM)?.version).toBe(2);
    expect(sylo.states.has(SAM)).toBe(false);
  });
});

describe("a pin of the records that is behind one this device knows", () => {
  it("costs one more pass at most where another device just wrote the further one, and nothing is read, signed or sent for it", async () => {
    const { sylo, source, device } = await linked();
    source.lockOut(SAM);
    // the mac writes its pin and hands it over between this pass's read of the records and its read of the Sylo's list
    const { blocked } = source;
    vi.spyOn(source, "blocked").mockImplementationOnce(async () => {
      const theirs = { contact: SAM, n: 1, own: 0, by: "mac", rotations: 1 };
      source.keep(theirs);
      sylo.contacts.set(SAM, encodeBase64url(fakePin(theirs)));
      sylo.states.delete(SAM);
      sylo.waiting = [];
      return blocked.call(source);
    });
    const records = vi.spyOn(source.routes, "records");
    sylo.move(SAM);
    await pass(HOUR);
    expect(records).toHaveBeenCalledTimes(2);
    expect([device.signs.length, source.people.length, sylo.sets.length]).toEqual([0, 0, 0]);
    expect(source.records.get(SAM)?.version).toBe(2);
    expect(source.pinOf(SAM)).toMatchObject({ by: "mac" });
  });

  it("is mended from the note and from the Sylo's, before anything is walked, and handed over where the Sylo lacks it", async () => {
    const { sylo, source, device } = await linked();
    source.lockOut(SAM);
    sylo.move(SAM);
    await pass(10_000);
    device.signs.splice(0);
    sylo.sets.splice(0);
    // the records are set back, and the Sylo's list is a fresh one
    source.keep({ contact: SAM, n: 0, own: 0, by: "phone" });
    source.keep({ contact: PAT, n: 0, own: 0, by: "phone" });
    sylo.contacts.clear();
    sylo.contacts.set(PAT, encodeBase64url(fakePin({ contact: PAT, n: 3, own: 0, by: "mac" })));
    sylo.tell();
    await pass(10_000);
    expect(source.pinOf(SAM)).toMatchObject({ n: 1, rotations: 1 });
    expect(source.pinOf(PAT)).toMatchObject({ n: 3, by: "mac" });
    expect(sylo.adds()).toEqual([SAM]);
    expect(heldPin(sylo)).toMatchObject({ n: 1, rotations: 1 });
    expect(device.signs).toEqual([]);
  });

  it("is walked from no further than that one, though its record is written again and again and never shown", async () => {
    const { sylo, source, device } = await linked();
    const old = [...source.records];
    source.lockOut(SAM);
    sylo.move(SAM);
    await pass(10_000);
    const { records } = source.routes;
    source.routes.records = async (kind) => {
      const read = await records(kind);
      return read.ok ? { ok: true, value: read.value.map((each) => ({ ...each, ...old.find(([id]) => id === each.id)?.[1] })) } : read;
    };
    source.lockOut(SAM);
    sylo.move(SAM);
    await pass(HOUR);
    for (const signed of device.signs.slice(1)) {
      expect(readPin(signed.from ?? "")).toMatchObject({ rotations: 1 });
    }
    expect(device.signs.length).toBeLessThanOrEqual(10);
  });

  it("is told of as one whose keys don't match in the very pass that mended it and found so", async () => {
    const { sylo, source, keeper, mismatched } = await linked();
    source.lockOut(SAM);
    sylo.move(SAM);
    await pass(10_000);
    source.keep({ contact: SAM, n: 0, own: 0, by: "phone" });
    source.startedOver.add(SAM);
    const seen: boolean[] = [];
    mismatched.subscribe(() => seen.push(mismatched.has(SAM)));
    const says = vi.fn();
    const { records } = source.routes;
    const read = vi.fn(records);
    source.routes.records = read;
    keeper.follow(SAM, { rotations: 2, n: 2 }, says);
    await pass(3000);
    expect([says.mock.calls, seen, read.mock.calls.length]).toEqual([[["mismatch"]], [true], 1]);
    expect(source.pinOf(SAM)).toMatchObject({ rotations: 1 });
  });

  it("isn't handed over where the further one was signed and couldn't be written, and that one is once it can be", async () => {
    const { sylo, source, keeper } = await linked();
    const { changeset } = source.routes;
    source.lockOut(SAM);
    source.routes.changeset = async () => ({ ok: false as const, code: "network" });
    sylo.contacts.clear();
    const says = vi.fn();
    keeper.follow(SAM, { rotations: 1, n: 1 }, says);
    await pass(20_000);
    expect(sylo.adds()).toEqual([PAT]);
    source.routes.changeset = changeset;
    await pass(PERSON_EVERY_MS + 10_000);
    expect(sylo.adds()).toEqual([PAT, SAM]);
    expect(heldPin(sylo)).toMatchObject({ rotations: 1 });
    expect(says.mock.calls).toEqual([["kept"]]);
  });

  it("isn't gone by at all while the note of it can't be read, and is once it can", async () => {
    const sylo = new FakeSylo();
    sylo.takesContacts = false;
    const { source, device } = side(sylo);
    source.keep({ contact: SAM, n: 0, own: 0, by: "phone" });
    sylo.contacts.set(SAM, encodeBase64url(source.records.get(SAM)?.envelope ?? new Uint8Array()));
    source.lockOut(SAM);
    const { get } = source.store;
    source.store.get = async () => {
      throw new Error("the store is shut");
    };
    sylo.move(SAM);
    sylo.connect();
    await pass(20_000);
    expect([device.signs.length, sylo.sets.length, source.records.get(SAM)?.version]).toEqual([0, 0, 1]);
    source.store.get = get;
    await pass(2 * MINUTE);
    expect(heldPin(sylo)).toMatchObject({ rotations: 1 });
  });
});

describe("a pass that leaves something undone while nobody waits", () => {
  /** A phone whose records were set back to an older pin of Sam's than the one it noted. */
  async function setBack() {
    const all = await linked();
    all.source.lockOut(SAM);
    all.sylo.move(SAM);
    await pass(10_000);
    expect(all.sylo.waiting).toEqual([]);
    all.source.keep({ contact: SAM, n: 0, own: 0, by: "phone" });
    all.sylo.sets.splice(0);
    return all;
  }

  it("tries to mend the records again by itself, at growing gaps, whatever kept it from writing them", async () => {
    const { sylo, source, device } = await setBack();
    const signed = device.signs.length;
    const { changeset } = source.routes;
    const tries: number[] = [];
    source.routes.changeset = async () => {
      tries.push(Date.now());
      return { ok: false as const, code: "network" };
    };
    sylo.disconnect();
    sylo.connect();
    await pass(4 * HOUR);
    const gaps = tries.slice(1).map((at, index) => at - (tries[index] ?? 0));
    expect(gaps.length).toBeGreaterThan(5);
    expect(gaps.length).toBeLessThan(15);
    expect(gaps.at(-1)).toBeGreaterThanOrEqual(HOUR);
    source.routes.changeset = changeset;
    await pass(HOUR + 10_000);
    expect(source.pinOf(SAM)).toMatchObject({ n: 1, rotations: 1 });
    expect(device.signs).toHaveLength(signed);
    // and then it is over
    const { records } = source.routes;
    const reads = vi.fn(records);
    source.routes.records = reads;
    await pass(3 * HOUR);
    expect(reads).not.toHaveBeenCalled();
  });

  it("goes on trying where a pass in between couldn't read the Sylo's list", async () => {
    const { sylo, source } = await setBack();
    const { changeset } = source.routes;
    source.routes.changeset = async () => ({ ok: false as const, code: "network" });
    sylo.disconnect();
    sylo.connect();
    await pass(10_000);
    source.routes.changeset = changeset;
    sylo.silent = true;
    await pass(5 * MINUTE);
    expect(source.pinOf(SAM)).toMatchObject({ n: 0 });
    sylo.silent = false;
    await pass(HOUR);
    expect(source.pinOf(SAM)).toMatchObject({ n: 1, rotations: 1 });
  });

  it("does what it can for the others while the note of one can't be read, and comes back for that one by itself", async () => {
    const sylo = new FakeSylo();
    sylo.takesContacts = false;
    const { source } = side(sylo);
    for (const contact of [SAM, PAT]) {
      source.keep({ contact, n: 0, own: 0, by: "phone" });
    }
    const get = source.store.get.bind(source.store);
    source.store.get = async (key) => {
      if (key.endsWith(SAM)) {
        throw new Error("this one is shut");
      }
      return get(key);
    };
    sylo.connect();
    await pass(2 * MINUTE);
    // Pat's record comes after Sam's
    expect(sylo.adds()).toEqual([PAT]);
    source.store.get = get;
    await pass(HOUR);
    expect(sylo.adds()).toEqual([PAT, SAM]);
  });

  it("reads a record again by itself where it couldn't right before its pin was to be handed over", async () => {
    const sylo = new FakeSylo();
    sylo.takesContacts = false;
    const { source } = side(sylo);
    source.keep({ contact: SAM, n: 0, own: 0, by: "phone" });
    const record = vi.spyOn(source, "record").mockResolvedValue({ ok: false, code: "network" });
    sylo.connect();
    await pass(20_000);
    expect(sylo.adds()).toEqual([]);
    record.mockRestore();
    await pass(2 * MINUTE);
    expect(sylo.adds()).toEqual([SAM]);
  });
});

describe("two devices that each know another line of a contact's", () => {
  it("write over neither pin, pass after pass, and end on the one signed next", async () => {
    const { sylo, source, device } = await linked();
    const changeset = vi.fn(source.routes.changeset);
    source.routes.changeset = changeset;
    // this phone met a line signed later, by its clock, than the one the mac just made as the two linked again
    const [ours, theirs] = [
      { contact: SAM, n: 0, own: 0, by: "phone", first: 1, at: 500 },
      { contact: SAM, n: 0, own: 0, by: "mac", first: 2, at: 400 },
    ];
    source.keep(ours);
    sylo.tell();
    sylo.disconnect();
    sylo.connect();
    await pass(10_000);
    source.keep(theirs);
    sylo.contacts.set(SAM, encodeBase64url(fakePin(theirs)));
    sylo.sets.splice(0);
    for (let i = 0; i < 5; i += 1) {
      sylo.disconnect();
      sylo.connect();
      await pass(MINUTE);
    }
    expect([changeset.mock.calls, sylo.sets, device.signs]).toEqual([[], [], []]);
    expect(source.pinOf(SAM)).toEqual(theirs);
    source.keep({ ...theirs, n: 1, at: 600 });
    sylo.disconnect();
    sylo.connect();
    await pass(MINUTE);
    expect(sylo.adds()).toEqual([SAM]);
    expect(heldPin(sylo)).toMatchObject({ first: 2, n: 1 });
  });
});

describe("a pass that stops", () => {
  /** Runs one pass whose `last` step from outside is its last: the app is gone after it, before the answer (`after`) or before the step. */
  async function stopped(last: number, ending: "before" | "after"): Promise<{ readonly steps: number }> {
    const sylo = new FakeSylo();
    sylo.takesContacts = false;
    const { source, keeper } = side(sylo);
    source.keep({ contact: SAM, n: 0, own: 0, by: "phone" });
    sylo.connect();
    await pass(10_000);
    source.lockOut(SAM);

    let steps = 0;
    const does = async <T>(effect: () => Promise<T>): Promise<T> => {
      steps += 1;
      if (steps < last) {
        return effect();
      }
      if (steps === last && ending === "after") {
        await effect();
      }
      keeper.dispose();
      return new Promise<T>(() => undefined);
    };
    const { records, changeset } = source.routes;
    const [person, record, blocked] = [source.person.bind(source), source.record.bind(source), source.blocked.bind(source)];
    source.routes.records = (kind) => does(() => records(kind));
    source.routes.changeset = (changes) => does(() => changeset(changes));
    source.person = (account) => does(() => person(account));
    source.record = (account) => does(() => record(account));
    source.blocked = () => does(() => blocked());
    const set = source.store.set.bind(source.store);
    source.store.set = (key, value) => does(() => set(key, value));
    const { contactsSet } = sylo;
    sylo.contactsSet = (change) => {
      steps += 1;
      const isSent = steps < last || (steps === last && ending === "after");
      if (steps >= last) {
        keeper.dispose();
      }
      return isSent ? contactsSet.call(sylo, change) : true;
    };
    sylo.move(SAM);
    await pass(10_000);
    // what a stop can never leave: a pin the Sylo holds and the records don't
    expect(sylo.contacts.get(SAM) === undefined ? undefined : source.pinOf(SAM)?.n).toBeGreaterThanOrEqual(heldPin(sylo).n);

    // the app starts again
    const taken = steps;
    keeper.dispose();
    sylo.disconnect();
    sylo.contactsSet = contactsSet;
    source.store.set = set;
    const next = side(sylo, "phone", source, source.store);
    sylo.connect();
    await pass(MINUTE);
    expect(heldPin(sylo)).toMatchObject({ n: 1, rotations: 1 });
    expect(source.records.get(SAM)?.version).toBe(2);
    expect(sylo.states.has(SAM)).toBe(false);
    expect(next.device.signs.length).toBeLessThanOrEqual(1);
    return { steps: taken };
  }

  it.each(["before", "after"] as const)("%s any of its steps is finished by the next start, with one pin kept and no more", async (ending) => {
    let last = 1;
    for (;;) {
      const { steps } = await stopped(last, ending);
      if (steps < last) {
        break;
      }
      last += 1;
    }
    // the records, the blocks, the contact's record, the note, the write, the read before the add and the add; then the records and the blocks once more
    expect(last - 1).toBe(9);
  });
});

describe("a chat whose log is past the pin", () => {
  it("has its person looked at without a word from the Sylo, and hears once the pin is there", async () => {
    const { sylo, source, keeper } = await linked();
    source.lockOut(SAM);
    const kept = vi.fn();
    const records = vi.spyOn(source.routes, "records");
    keeper.follow(SAM, { rotations: 1, n: 1 }, kept);
    await pass(10_000);
    expect(source.pinOf(SAM)).toMatchObject({ rotations: 1 });
    expect(kept).toHaveBeenCalledOnce();
    // by the pass that kept it, not by one more
    expect(records).toHaveBeenCalledOnce();
    expect(heldPin(sylo)).toMatchObject({ rotations: 1 });
    // one that is there already is told of at once, and nothing is read for it
    const again = vi.fn();
    keeper.follow(SAM, { rotations: 1, n: 1 }, again);
    await pass(10_000);
    expect(again).toHaveBeenCalledOnce();
    expect(source.people).toEqual([SAM]);
  });

  it("has them walked to a statement they made since without a lock-out, as another device added leaves one", async () => {
    const { sylo, source, keeper } = await linked();
    const kept = vi.fn();
    keeper.follow(SAM, { rotations: 0, n: 2 }, kept);
    await pass(10_000);
    expect(source.records.get(SAM)?.version).toBe(1);
    source.lines.set(SAM, 2);
    await pass(MINUTE);
    expect(source.pinOf(SAM)).toMatchObject({ n: 1 });
    expect(kept).not.toHaveBeenCalled();
    source.lines.set(SAM, 4);
    await pass(2 * MINUTE);
    expect(source.pinOf(SAM)).toMatchObject({ n: 3, rotations: 0 });
    expect(kept).toHaveBeenCalledOnce();
    expect(heldPin(sylo)).toMatchObject({ n: 3 });
    const reads = source.people.length;
    await pass(3 * HOUR);
    expect(source.people).toHaveLength(reads);
  });

  it("goes on at growing gaps until the pin is as far as the log, each lock-out on the way kept", async () => {
    const { source, keeper } = await linked();
    const kept = vi.fn();
    keeper.follow(SAM, { rotations: 2, n: 2 }, kept);
    await pass(20_000);
    source.lockOut(SAM);
    await pass(MINUTE);
    expect(source.pinOf(SAM)).toMatchObject({ rotations: 1 });
    expect(kept).not.toHaveBeenCalled();
    source.lockOut(SAM);
    await pass(2 * MINUTE);
    expect(source.pinOf(SAM)).toMatchObject({ rotations: 2 });
    expect(kept).toHaveBeenCalledOnce();
    const reads = source.people.length;
    await pass(3 * HOUR);
    expect(source.people).toHaveLength(reads);
  });

  it("has nothing signed while the Sylo's list can't be read, and has it by itself on the next connection", async () => {
    const { sylo, source, device, keeper } = await linked();
    sylo.disconnect();
    source.lockOut(SAM);
    source.lockOut(PAT);
    device.own = 1;
    const kept = vi.fn();
    // Pat's record comes after Sam's
    keeper.follow(PAT, { rotations: 1, n: 1 }, kept);
    await pass(HOUR);
    expect([source.people, device.signs, sylo.sets, kept.mock.calls]).toEqual([[], [], [], []]);
    sylo.connect();
    await pass(10_000);
    expect(kept.mock.calls).toEqual([["kept"]]);
    expect(source.pinOf(PAT)).toMatchObject({ rotations: 1, own: 1 });
    expect(heldPin(sylo, PAT)).toMatchObject({ rotations: 1, own: 1 });
  });

  it("has nothing signed on a connection whose list isn't answered either, and is come back to by itself once it is", async () => {
    const { sylo, source, device, keeper } = await linked();
    source.lockOut(SAM);
    sylo.silent = true;
    const kept = vi.fn();
    keeper.follow(SAM, { rotations: 1, n: 1 }, kept);
    await pass(5 * MINUTE);
    expect([source.people, device.signs, kept.mock.calls]).toEqual([[], [], []]);
    sylo.silent = false;
    await pass(HOUR);
    expect(kept.mock.calls).toEqual([["kept"]]);
    expect(heldPin(sylo)).toMatchObject({ rotations: 1 });
  });

  it("hears of a pin that another device keeps though the Sylo's list can't be read", async () => {
    const { sylo, source, device, keeper } = await linked();
    sylo.disconnect();
    const kept = vi.fn();
    keeper.follow(SAM, { rotations: 1, n: 1 }, kept);
    await pass(10_000);
    source.keep({ contact: SAM, n: 1, own: 0, by: "mac", rotations: 1 });
    await pass(PERSON_EVERY_MS + 10_000);
    expect(kept.mock.calls).toEqual([["kept"]]);
    expect(device.signs).toEqual([]);
  });

  it("hears that the records keep no pin of them, with others there or none at all, and that they do once another device writes one", async () => {
    const { source, keeper, sylo } = await linked();
    source.records.delete(SAM);
    const says = vi.fn();
    keeper.follow(SAM, { rotations: 0, n: 0 }, says);
    await pass(HOUR);
    expect(says.mock.calls).toEqual([["unpinned"]]);
    source.records.clear();
    const alone = vi.fn();
    keeper.follow(PAT, { rotations: 0, n: 0 }, alone);
    await pass(10_000);
    expect(alone.mock.calls).toEqual([["unpinned"]]);
    // with no word from the Sylo, nor a connection to it
    sylo.disconnect();
    source.keep({ contact: SAM, n: 0, own: 0, by: "mac" });
    await pass(PERSON_EVERY_MS + 10_000);
    expect(says.mock.calls).toEqual([["unpinned"], ["kept"]]);
  });

  it("hears that the person blocked them, and no longer once they don't", async () => {
    const { source, keeper } = await linked();
    source.blocks.add(SAM);
    const says = vi.fn();
    keeper.follow(SAM, { rotations: 1, n: 1 }, says);
    await pass(HOUR);
    expect(says.mock.calls).toEqual([["blocked"]]);
    expect(source.people).toEqual([]);
    source.blocks.clear();
    await pass(PERSON_EVERY_MS + 10_000);
    expect(says.mock.calls).toEqual([["blocked"], ["waiting"]]);
    source.lockOut(SAM);
    await pass(PERSON_EVERY_MS);
    expect(says.mock.calls).toEqual([["blocked"], ["waiting"], ["kept"]]);
  });

  it("hears that their keys don't match, and that they do once another device of the person's linked them again", async () => {
    const { source, keeper, mismatched } = await linked();
    source.startedOver.add(SAM);
    const says = vi.fn();
    keeper.follow(SAM, { rotations: 1, n: 1 }, says);
    await pass(3 * HOUR);
    expect(says.mock.calls).toEqual([["mismatch"]]);
    expect(source.people).toEqual([SAM]);
    source.keep({ contact: SAM, n: 1, own: 0, by: "mac", rotations: 1, first: 1, at: 1 });
    await pass(PERSON_EVERY_MS + 10_000);
    expect(says.mock.calls).toEqual([["mismatch"], ["kept"]]);
    expect(mismatched.has(SAM)).toBe(false);
  });

  it("hears that there is no pin this device may walk from, and gets the one another device signs then", async () => {
    const { source, keeper, device } = await linked();
    source.keep({ contact: SAM, n: 1, own: 0, by: "mac", rotations: 1 });
    device.own = 1;
    const says = vi.fn();
    keeper.follow(SAM, { rotations: 1, n: 1 }, says);
    await pass(HOUR);
    expect(says.mock.calls).toEqual([["no_start"]]);
    source.keep({ contact: SAM, n: 1, own: 1, by: "mac", rotations: 1 });
    await pass(PERSON_EVERY_MS + 10_000);
    expect(says.mock.calls).toEqual([["no_start"], ["kept"]]);
  });

  it("asks no more once it is taken back, or the keeper is gone", async () => {
    const { source, keeper } = await linked();
    const kept = vi.fn();
    const stop = keeper.follow(SAM, { rotations: 1, n: 1 }, kept);
    await pass(20_000);
    expect(source.people).toHaveLength(1);
    stop();
    source.lockOut(SAM);
    await pass(HOUR);
    expect(source.people).toHaveLength(1);
    keeper.follow(SAM, { rotations: 1, n: 1 }, kept);
    keeper.dispose();
    await pass(HOUR);
    expect(source.people).toHaveLength(1);
    expect(kept).not.toHaveBeenCalled();
  });

  it("hears nothing of a pin that was found after the keeper ended", async () => {
    const { source, keeper } = await linked();
    source.lockOut(SAM);
    const person = source.person.bind(source);
    source.person = (account) => {
      keeper.dispose();
      return person(account);
    };
    const kept = vi.fn();
    keeper.follow(SAM, { rotations: 1, n: 1 }, kept);
    await pass(10_000);
    expect(kept).not.toHaveBeenCalled();
  });
});
