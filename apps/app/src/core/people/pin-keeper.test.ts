// The pin keeper (the people spec, rules 35 and 45; client protocol, rules 1112 and 1113): every pin this device keeps reaches the person's
// Sylo after a move home and a move back (each a fresh, empty list), once and no more; a rotation of the account's own makes every pin
// stale and each is signed again from the contact's record before it goes; a Sylo that walked `ahead` of a pin gets one signed there; no
// more than 10 adds go in any second, and a pass cut off by a lost connection is finished by the next one; a web device or a companion,
// and a build with the switch off, send nothing.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ContactsClient } from "./contacts-client.ts";
import type { PinWalk } from "./pin-history.ts";
import { ADDS_PER_SECOND, PERSON_READS_PER_PASS, type PinChecked, PinKeeper, type PinsDevice, startPinKeeper } from "./pin-keeper.ts";
import { PERSON_EVERY_MS } from "./pin-looks.ts";
import { accountOf, FakePinSource, FakePinsDevice, FakeSylo, fakePin, flush, readPin } from "./test-contacts.ts";

interface Rig {
  readonly sylo: FakeSylo;
  readonly device: FakePinsDevice;
  readonly source: FakePinSource;
  readonly client: ContactsClient;
  readonly keeper: PinKeeper;
}

const live: { dispose(): void }[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(Date.UTC(2026, 11, 16, 12, 0, 0));
});

afterEach(() => {
  for (const each of live.splice(0)) {
    each.dispose();
  }
  vi.useRealTimers();
});

/** A phone keeping `count` pins, each at statement 0 of its contact's line, and the Sylo it connects to, which holds none yet. */
function rig(count: number, options: { readonly connected?: boolean } = {}): Rig {
  const sylo = new FakeSylo();
  sylo.takesContacts = options.connected ?? true;
  const device = new FakePinsDevice();
  const source = new FakePinSource(device);
  for (let i = 1; i <= count; i += 1) {
    source.keep({ contact: accountOf(i), n: 0, own: 0, by: "phone" });
  }
  const client = new ContactsClient(sylo);
  const keeper = new PinKeeper({ chat: sylo, client, source });
  live.push(keeper, client);
  return { sylo, device, source, client, keeper };
}

/** Lets the keeper run its passes to the end, time going by as its pace asks. */
async function settle(keeper: PinKeeper): Promise<void> {
  // passes start at least PASS_GAP_MS apart
  for (let i = 0; i < 300; i += 1) {
    await flush();
    await vi.advanceTimersByTimeAsync(100);
  }
  await keeper.settled();
}

describe("a pin the Sylo lacks", () => {
  it("is handed over on the first connection, checked first, and only once however often the Sylo speaks", async () => {
    const { sylo, keeper, source } = rig(3);
    await settle(keeper);
    expect(sylo.adds().sort()).toEqual([accountOf(1), accountOf(2), accountOf(3)].sort());
    for (const account of [accountOf(1), accountOf(2), accountOf(3)]) {
      expect(readPin(sylo.contacts.get(account) ?? "")).toEqual(source.pinOf(account));
    }
    // the Sylo tells its list again and again: it holds every pin, so nothing more goes
    sylo.tell();
    sylo.connect();
    await settle(keeper);
    expect(sylo.adds()).toHaveLength(3);
  });

  it("after a move home and a move back, each a fresh list, every pin goes again", async () => {
    const { sylo, keeper } = rig(4);
    await settle(keeper);
    expect(sylo.adds()).toHaveLength(4);
    // the Sylo moves to the person's computer: a new object with no lists (people spec, rule 45: no package carries them)
    sylo.disconnect();
    sylo.contacts.clear();
    sylo.connect();
    await settle(keeper);
    expect(sylo.adds()).toHaveLength(8);
    expect(sylo.contacts.size).toBe(4);
    // and back to the cloud, again with nothing
    sylo.disconnect();
    sylo.contacts.clear();
    sylo.connect();
    await settle(keeper);
    expect(sylo.adds()).toHaveLength(12);
    expect(sylo.contacts.size).toBe(4);
  });

  it("one the Sylo holds behind this device's is replaced; one it holds at or past it is left", async () => {
    const { sylo, keeper, source } = rig(0, { connected: false });
    source.keep({ contact: accountOf(1), n: 3, own: 0, by: "phone" });
    source.keep({ contact: accountOf(2), n: 3, own: 0, by: "phone" });
    sylo.contacts.set(accountOf(1), encodeBase64url(new TextEncoder().encode(JSON.stringify({ contact: accountOf(1), n: 1, own: 0, by: "mac" }))));
    sylo.contacts.set(accountOf(2), encodeBase64url(new TextEncoder().encode(JSON.stringify({ contact: accountOf(2), n: 5, own: 0, by: "mac" }))));
    sylo.connect();
    await settle(keeper);
    expect(sylo.adds()).toEqual([accountOf(1)]);
    expect(readPin(sylo.contacts.get(accountOf(1)) ?? "").n).toBe(3);
    expect(readPin(sylo.contacts.get(accountOf(2)) ?? "").n).toBe(5);
  });

  it("one the Sylo holds at the same place, which another of the person's devices signed, is left, or the two would replace it by turns", async () => {
    const { sylo, keeper } = rig(1, { connected: false });
    sylo.contacts.set(accountOf(1), encodeBase64url(fakePin({ contact: accountOf(1), n: 0, own: 0, by: "mac" })));
    sylo.connect();
    await settle(keeper);
    expect(sylo.adds()).toEqual([]);
  });

  it("a pin the Sylo refuses isn't sent again on that connection, and is on the next", async () => {
    const { sylo, keeper } = rig(1, { connected: false });
    sylo.refuse = () => "bad_signature";
    sylo.connect();
    await settle(keeper);
    sylo.tell();
    await settle(keeper);
    expect(sylo.adds()).toHaveLength(1);
    sylo.refuse = undefined;
    sylo.disconnect();
    sylo.connect();
    await settle(keeper);
    expect(sylo.adds()).toHaveLength(2);
    expect(sylo.contacts.size).toBe(1);
  });

  it("a pin no device of the account's now signed (not stale, just refused) is no starting point and isn't sent", async () => {
    const { sylo, keeper, source, device } = rig(0);
    source.records.set(accountOf(1), { version: 1, envelope: new TextEncoder().encode("not a pin") });
    sylo.connect();
    await settle(keeper);
    expect(sylo.adds()).toEqual([]);
    expect(device.signs).toEqual([]);
  });
});

describe("a rotation of the account's own", () => {
  it("makes every pin stale: each contact is read again, signed anew, kept, and then handed over", async () => {
    const { sylo, keeper, source, device } = rig(3);
    await settle(keeper);
    // the rotation: the Sylo empties its list (rule 45), and every pin kept is from before it
    device.own = 1;
    sylo.contacts.clear();
    sylo.tell();
    await settle(keeper);
    expect(source.people.sort()).toEqual([accountOf(1), accountOf(2), accountOf(3)].sort());
    for (const account of [accountOf(1), accountOf(2), accountOf(3)]) {
      expect(source.pinOf(account)).toMatchObject({ own: 1 });
      expect(source.records.get(account)?.version).toBe(2);
      expect(readPin(sylo.contacts.get(account) ?? "")).toMatchObject({ own: 1 });
    }
    // each walk started from the pin this device kept
    expect(device.signs.map((sign) => readPin(sign.from ?? new Uint8Array()).own)).toEqual([0, 0, 0]);
    expect(sylo.adds()).toHaveLength(6);
    // nothing is signed twice
    sylo.tell();
    await settle(keeper);
    expect(device.signs).toHaveLength(3);
  });

  it("a pin whose record another device moved meanwhile is left for the next pass", async () => {
    const { sylo, keeper, source, device } = rig(1, { connected: false });
    device.own = 1;
    const routes = source.routes;
    const changeset = routes.changeset;
    let once = true;
    routes.changeset = async (changes) => {
      if (once) {
        once = false;
        // the Mac signed it first, and kept it
        source.keep({ contact: accountOf(1), n: 0, own: 1, by: "mac" });
      }
      return changeset(changes);
    };
    sylo.connect();
    await settle(keeper);
    expect(readPin(sylo.contacts.get(accountOf(1)) ?? "")).toMatchObject({ own: 1, by: "mac" });
    expect(device.signs).toHaveLength(1);
  });
});

describe("a contact the Sylo walked ahead of", () => {
  it("is walked to that statement and signed there, and the pin kept and handed over", async () => {
    const { sylo, keeper, source, device } = rig(2);
    await settle(keeper);
    source.lines.set(accountOf(2), 6);
    sylo.waiting = [{ account: accountOf(2), state: "ahead", n: 4, line: encodeBase64url(new Uint8Array(32).fill(4)) }];
    sylo.states.set(accountOf(2), "ahead");
    sylo.tell();
    await settle(keeper);
    expect(device.signs).toHaveLength(1);
    expect(device.signs[0]?.at?.n).toBe(4);
    expect(device.signs[0]?.at?.line).toEqual(new Uint8Array(32).fill(4));
    expect(readPin(device.signs[0]?.from ?? new Uint8Array()).n).toBe(0);
    expect(source.pinOf(accountOf(2))?.n).toBe(4);
    expect(readPin(sylo.contacts.get(accountOf(2)) ?? "").n).toBe(4);
    expect(sylo.adds().filter((account) => account === accountOf(2))).toHaveLength(2);
  });

  it("where each pin stands is noted before it moves, and the walk that moved it after", async () => {
    const { sylo, keeper, source } = rig(1, { connected: false });
    const noted: { readonly account: string; readonly n: number | undefined; readonly walk: PinWalk | undefined }[] = [];
    Object.assign(source, {
      notes: {
        pinned: async (_device: PinsDevice, account: string, pin: PinChecked, walk?: PinWalk) => {
          noted.push({ account, n: pin.ok ? pin.n : undefined, walk });
        },
      },
    });
    source.lines.set(accountOf(1), 6);
    sylo.waiting = [{ account: accountOf(1), state: "ahead", n: 4, line: encodeBase64url(new Uint8Array(32).fill(4)) }];
    sylo.takesContacts = true;
    sylo.connect();
    await settle(keeper);
    expect(noted[0]).toEqual({ account: accountOf(1), n: 0, walk: undefined });
    expect(noted[1]).toMatchObject({ account: accountOf(1), n: 4, walk: { from: 0 } });
    expect(noted[1]?.walk?.line).toHaveLength(6);
  });

  it("a line not served that far yet signs nothing, and is asked again at the next frame", async () => {
    const { sylo, keeper, source, device } = rig(1);
    await settle(keeper);
    source.lines.set(accountOf(1), 3);
    sylo.waiting = [{ account: accountOf(1), state: "ahead", n: 4, line: encodeBase64url(new Uint8Array(32).fill(4)) }];
    sylo.tell();
    await settle(keeper);
    expect(device.signs).toHaveLength(1);
    expect(sylo.adds()).toHaveLength(1);
    // asked again within ten minutes: the contact's record isn't read again yet
    source.lines.set(accountOf(1), 5);
    sylo.waiting = [
      { account: accountOf(1), state: "ahead", n: 4, line: encodeBase64url(new Uint8Array(32).fill(4)) },
      { account: accountOf(8), state: "moved" },
    ];
    sylo.tell();
    await settle(keeper);
    expect(source.people).toEqual([accountOf(1)]);
    await vi.advanceTimersByTimeAsync(PERSON_EVERY_MS);
    sylo.waiting = [
      { account: accountOf(1), state: "ahead", n: 4, line: encodeBase64url(new Uint8Array(32).fill(4)) },
      { account: accountOf(9), state: "moved" },
    ];
    sylo.tell();
    await settle(keeper);
    expect(device.signs).toHaveLength(2);
    expect(readPin(sylo.contacts.get(accountOf(1)) ?? "").n).toBe(4);
  });
});

describe("the pace", () => {
  it(`no more than ${ADDS_PER_SECOND} adds go in any second`, async () => {
    const { sylo, keeper } = rig(25);
    await settle(keeper);
    expect(new Set(sylo.adds()).size).toBe(25);
    const times = sylo.sets.map((each) => each.at);
    for (const at of times) {
      expect(times.filter((other) => other >= at && other < at + 1000).length).toBeLessThanOrEqual(ADDS_PER_SECOND);
    }
    expect((times.at(-1) ?? 0) - (times[0] ?? 0)).toBeGreaterThanOrEqual(2000);
  });

  it("a pass a lost connection cut off is finished by the next one, with nothing sent twice", async () => {
    const { sylo, keeper } = rig(25);
    for (let i = 0; i < 20 && sylo.contacts.size < 12; i += 1) {
      await flush();
      await vi.advanceTimersByTimeAsync(100);
    }
    sylo.disconnect();
    await settle(keeper);
    const before = sylo.contacts.size;
    expect(before).toBeGreaterThanOrEqual(10);
    expect(before).toBeLessThan(25);
    sylo.connect();
    await settle(keeper);
    expect(sylo.contacts.size).toBe(25);
    // each add the Sylo answered went once
    const answered = new Set<string>();
    const twice = sylo.adds().filter((account) => {
      const seen = answered.has(account);
      answered.add(account);
      return seen;
    });
    expect(twice.length).toBeLessThanOrEqual(1);
  });

  it("a Sylo that never answers ends the pass when the wait runs out, and the next connection takes it up", async () => {
    const { sylo, keeper } = rig(3, { connected: false });
    sylo.silent = true;
    sylo.connect();
    await flush();
    // the sync's frame came while the first read waited: one more pass, which waits as long
    await vi.advanceTimersByTimeAsync(40_000);
    await keeper.settled();
    expect(sylo.gets).toHaveLength(2);
    expect(sylo.adds()).toEqual([]);
    sylo.silent = false;
    sylo.disconnect();
    sylo.connect();
    await settle(keeper);
    expect(sylo.contacts.size).toBe(3);
  });
});

describe("bounds a Sylo can't push past", () => {
  it("a record write that always fails ends the pass: nothing is signed again and again", async () => {
    const { sylo, keeper, source, device } = rig(2, { connected: false });
    device.own = 1;
    source.routes.changeset = async () => ({ ok: false as const, code: "network" });
    sylo.connect();
    await settle(keeper);
    expect(device.signs).toHaveLength(2);
    expect(sylo.adds()).toEqual([]);
  });

  it("a record another device keeps moving is tried again a few passes at most", async () => {
    const { sylo, keeper, source, device } = rig(1, { connected: false });
    device.own = 1;
    const writes = vi.fn(async () => ({ ok: false as const, code: "version_conflict" as const, conflicts: [{ index: 0, version: 1 }] }));
    source.routes.changeset = writes;
    sylo.connect();
    await settle(keeper);
    expect(writes.mock.calls.length).toBeLessThanOrEqual(4);
    expect(writes.mock.calls.length).toBeGreaterThan(1);
    // the pin signed in the first is the one each writes again
    expect(device.signs).toHaveLength(1);
  });

  it("a Sylo that speaks without end gets passes no closer than five seconds apart", async () => {
    const { sylo, keeper, source } = rig(1);
    await settle(keeper);
    const listed = sylo.gets.length;
    for (let i = 0; i < 40; i += 1) {
      sylo.waiting = [{ account: accountOf(50 + i), state: "moved" }];
      sylo.tell();
      await flush();
      await vi.advanceTimersByTimeAsync(100);
    }
    await settle(keeper);
    // 4 s of frames, then the settling: a handful of passes, never one a frame
    expect(sylo.gets.length - listed).toBeLessThanOrEqual(3);
    expect(source.people).toEqual([]);
  });

  it(`at most ${PERSON_READS_PER_PASS} contacts' records are read in a pass; the rest in the next`, async () => {
    const { sylo, keeper, source, device } = rig(PERSON_READS_PER_PASS + 5, { connected: false });
    device.own = 1;
    sylo.connect();
    await flush();
    await vi.advanceTimersByTimeAsync(3000);
    expect(source.people.length).toBe(PERSON_READS_PER_PASS);
    await settle(keeper);
    expect(source.people.length).toBe(PERSON_READS_PER_PASS + 5);
    expect(sylo.contacts.size).toBe(PERSON_READS_PER_PASS + 5);
  });
});

describe("what is read again before an add", () => {
  it("a pin whose record another device removed meanwhile isn't handed over", async () => {
    const { sylo, keeper, source } = rig(2, { connected: false });
    const record = source.record.bind(source);
    source.record = async (account) => {
      if (account === accountOf(1)) {
        source.records.delete(account);
      }
      return record(account);
    };
    sylo.connect();
    await settle(keeper);
    expect(sylo.adds()).toEqual([accountOf(2)]);
  });

  it("an account the person blocked gets no pin, and nothing goes while the blocks can't be read", async () => {
    const { sylo, keeper, source } = rig(2, { connected: false });
    source.blocksFail = true;
    sylo.connect();
    await settle(keeper);
    expect(sylo.sets).toEqual([]);
    source.blocksFail = false;
    source.blocks.add(accountOf(1));
    sylo.disconnect();
    sylo.connect();
    await settle(keeper);
    expect(sylo.adds()).toEqual([accountOf(2)]);
  });

  it("a Sylo's pin for another account under this one's id isn't taken as holding it", async () => {
    const { sylo, keeper } = rig(1, { connected: false });
    sylo.contacts.set(accountOf(1), encodeBase64url(new TextEncoder().encode(JSON.stringify({ contact: accountOf(2), n: 9, own: 0, by: "mac" }))));
    sylo.connect();
    await settle(keeper);
    expect(readPin(sylo.contacts.get(accountOf(1)) ?? "").contact).toBe(accountOf(1));
  });
});

describe("where nothing is handed over", () => {
  it("a web device or a companion: the source gives no device, so nothing is listed, signed or sent", async () => {
    const sylo = new FakeSylo();
    const source = new FakePinSource(undefined);
    source.keep({ contact: accountOf(1), n: 0, own: 0, by: "phone" });
    const client = new ContactsClient(sylo);
    const keeper = new PinKeeper({ chat: sylo, client, source });
    live.push(keeper, client);
    sylo.connect();
    await settle(keeper);
    expect(sylo.gets).toEqual([]);
    expect(sylo.sets).toEqual([]);
  });

  it("a connection that doesn't speak contacts is sent nothing", async () => {
    const { sylo, keeper } = rig(2, { connected: false });
    sylo.tell();
    await settle(keeper);
    expect(sylo.gets).toEqual([]);
    expect(sylo.sets).toEqual([]);
  });

  it("with no pins kept, the Sylo's list isn't even read", async () => {
    const { sylo, keeper } = rig(0, { connected: false });
    sylo.connect();
    await settle(keeper);
    expect(sylo.gets).toEqual([]);
  });

  it("the switch off, or no chat, client or source: nothing starts", async () => {
    const sylo = new FakeSylo();
    const source = new FakePinSource(new FakePinsDevice());
    source.keep({ contact: accountOf(1), n: 0, own: 0, by: "phone" });
    const client = new ContactsClient(sylo);
    live.push(client);
    expect(startPinKeeper({ keeps: false, chat: sylo, client, source })).toBeUndefined();
    expect(startPinKeeper({ keeps: true, chat: undefined, client, source })).toBeUndefined();
    expect(startPinKeeper({ keeps: true, chat: sylo, client: undefined, source })).toBeUndefined();
    expect(startPinKeeper({ keeps: true, chat: sylo, client, source: undefined })).toBeUndefined();
    sylo.connect();
    await flush();
    await vi.advanceTimersByTimeAsync(5000);
    expect(sylo.gets).toEqual([]);
    expect(sylo.sets).toEqual([]);
    const stop = startPinKeeper({ keeps: true, chat: sylo, client, source });
    expect(stop).toBeTypeOf("function");
    for (let i = 0; i < 20; i += 1) {
      await flush();
      await vi.advanceTimersByTimeAsync(100);
    }
    stop?.();
    expect(sylo.adds()).toEqual([accountOf(1)]);
  });
});
