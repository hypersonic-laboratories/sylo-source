// Where this device's own note of a contact's furthest pin holds, and where it gives way (./furthest-pins.ts), on stand-in pins: ../device/pin-handoff.test.ts
// has the real core refuse what a dishonest backend makes of an older one.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it, vi } from "vitest";
import { type DeviceStore, memoryStore } from "../platform/device-store.ts";
import { FurthestPins } from "./furthest-pins.ts";
import { accountOf, type FakePin, FakePinsDevice, fakePin, readPin } from "./test-contacts.ts";

const SAM = accountOf(1);
const PAT = accountOf(2);
const bytes = (account: string): Uint8Array => decodeBase64url(account) ?? new Uint8Array();
const ME = encodeBase64url(new FakePinsDevice().account());
/** The first id of Sam's line `n`. */
const firstOf = (n: number): Uint8Array => new Uint8Array(32).fill(n);
const lineId = (n: number): string => encodeBase64url(firstOf(n));

/** A pin of Sam's as this phone signs it, but for what `more` says. */
const pin = (more: Partial<FakePin> = {}): Uint8Array => fakePin({ contact: SAM, n: 0, own: 0, by: "phone", ...more });

/** A store whose every name a test sees, and whose reads, writes or both fail while asked to. */
function seen(): DeviceStore & { readonly names: Map<string, string>; fails: "get" | "set" | undefined } {
  const names = new Map<string, string>();
  const store = {
    names,
    fails: undefined as "get" | "set" | undefined,
    get: async (key: string) => {
      if (store.fails === "get") {
        throw new Error("the store is shut");
      }
      return names.get(key);
    },
    set: async (key: string, value: string) => {
      if (store.fails === "set") {
        throw new Error("the store is full");
      }
      names.set(key, value);
    },
    delete: async (key: string) => void names.delete(key),
  };
  return store;
}

/** Sam's note after `met`, in turn, each as the records said it; and what the records' `kept` comes to then. */
async function after(met: readonly Uint8Array[], device = new FakePinsDevice(), store: DeviceStore = memoryStore()) {
  const pins = new FurthestPins(store);
  for (const kept of met) {
    await pins.from(device, bytes(SAM), { kept });
  }
  const from = async (kept: Uint8Array, sylo?: Uint8Array): Promise<FakePin | undefined> => {
    const best = await pins.from(device, bytes(SAM), { kept, sylo });
    return best === undefined ? undefined : readPin(best);
  };
  return { pins, device, from };
}

describe("the pin gone on from", () => {
  it("is the furthest met, whatever older one the records or the Sylo say, and theirs where it is further", async () => {
    const { from } = await after([pin({ n: 2, rotations: 1 })]);
    expect(await from(pin({ n: 1 }), pin({ n: 0 }))).toMatchObject({ n: 2, rotations: 1 });
    expect(await from(pin({ n: 3, rotations: 1, by: "mac" }))).toMatchObject({ n: 3 });
    expect(await from(pin({ n: 2, rotations: 1 }), pin({ n: 4, rotations: 2, by: "mac" }))).toMatchObject({ n: 4 });
    // and that one is noted from then on
    expect(await from(pin({ n: 3, rotations: 1 }))).toMatchObject({ n: 4 });
  });

  it("is never one beside it: another statement at its number, or more statements and fewer lock-outs", async () => {
    const { from } = await after([pin({ n: 2, rotations: 1 })]);
    for (const beside of [pin({ n: 2, rotations: 1, beside: 9, by: "mac" }), pin({ n: 5, rotations: 0, by: "mac" })]) {
      expect(await from(beside)).toMatchObject({ n: 2, rotations: 1, by: "phone" });
      expect(await from(pin(), beside)).toMatchObject({ n: 2, rotations: 1, by: "phone" });
    }
  });

  it("is the one with the newest card met, of two at one statement", async () => {
    const { from } = await after([pin({ n: 2, epoch: 3 })]);
    expect(await from(pin({ n: 2, epoch: 2, by: "mac" }), pin({ n: 2, epoch: 1, by: "mac" }))).toMatchObject({ epoch: 3, by: "phone" });
    expect(await from(pin({ n: 2, epoch: 4, by: "mac" }))).toMatchObject({ epoch: 4, by: "mac" });
  });

  it("stays the one this device signed itself after a lock-out of the account's own, and one signed since is held against it", async () => {
    const { device, from } = await after([pin({ n: 2, rotations: 1 })]);
    device.own = 1;
    expect(await from(pin({ n: 0 }))).toMatchObject({ n: 2, own: 0 });
    expect(await from(pin({ n: 1, own: 1, by: "mac" }))).toMatchObject({ n: 2, own: 0 });
    expect(await from(pin({ n: 2, own: 1, by: "mac", rotations: 1 }))).toMatchObject({ n: 2, own: 1 });
  });

  it("is no longer one that a device since locked out signed: any good one takes its place, and with none there is no start", async () => {
    const { device, from } = await after([pin(), pin({ n: 900, rotations: 40, by: "lost" })]);
    device.own = 1;
    // the older one of this device's own is behind it, and no way round it
    expect(await from(pin())).toMatchObject({ n: 900, by: "lost" });
    expect(await from(pin({ n: 1, own: 1, by: "mac" }))).toMatchObject({ n: 1, by: "mac" });
    expect(await from(pin({ n: 0, own: 1, by: "mac" }))).toMatchObject({ n: 1, by: "mac" });
  });

  it("is the Sylo's good one where neither the records' nor the noted one is a start any more", async () => {
    const { device, from } = await after([pin({ n: 3, by: "mac" })]);
    device.own = 1;
    expect(await from(pin({ n: 3, by: "mac" }), pin({ n: 2, own: 1, by: "mac" }))).toMatchObject({ n: 2, own: 1 });
  });

  it("follows the two to the line they linked again on, and never back to the one that ended", async () => {
    const first = pin({ n: 7, rotations: 3, at: 10 });
    const { from } = await after([first, pin({ first: 1, at: 20 })]);
    expect(await from(first)).toMatchObject({ first: 1, n: 0 });
    // whenever it says it was signed
    expect(await from(pin({ n: 8, rotations: 3, at: 30, by: "mac" }))).toMatchObject({ first: 1, n: 0 });
    // nor to one from before that this device never met, where it no longer counts
    expect(await from(pin({ first: 2, n: 4, at: 50, own: 7, by: "mac" }))).toMatchObject({ first: 1, n: 0 });
  });

  it("is none where the records keep a good one of a line never met, signed earlier: two devices that each know another line write over neither", async () => {
    const { from } = await after([pin({ n: 7, at: 10 }), pin({ first: 1, at: 20 })]);
    const theirs = pin({ first: 2, n: 4, at: 5, by: "mac" });
    expect(await from(theirs)).toBeUndefined();
    // and the note stands as it was, whatever the Sylo holds
    expect(await from(theirs, pin({ first: 2, n: 4, at: 5, by: "mac" }))).toBeUndefined();
    expect(await from(theirs, pin({ first: 1, at: 20 }))).toBeUndefined();
    expect(await from(pin({ first: 1, at: 20 }))).toMatchObject({ first: 1, n: 0 });
    // the other device goes on with its own, which counts here once it signed that later
    expect(await from(pin({ first: 2, n: 5, at: 21, by: "mac" }))).toMatchObject({ first: 2, n: 5 });
  });

  it("is none where the Sylo already holds one of a line begun since", async () => {
    const { from } = await after([pin({ at: 10 })]);
    expect(await from(pin({ at: 10 }), pin({ first: 1, at: 20, by: "mac" }))).toBeUndefined();
    // what it still holds of the line before says nothing
    const again = await after([pin({ at: 10 }), pin({ first: 1, at: 20 })]);
    expect(await again.from(pin({ first: 1, at: 20 }), pin({ at: 30, by: "mac" }))).toMatchObject({ first: 1 });
    expect(await again.from(pin({ first: 1, at: 20 }), pin({ first: 2, at: 5, by: "mac" }))).toMatchObject({ first: 1 });
  });

  it("is none for a pin of another contact, or bytes that are none, and the Sylo's of that kind say nothing", async () => {
    const { from } = await after([]);
    expect(await from(pin({ contact: PAT }))).toBeUndefined();
    expect(await from(new Uint8Array(3))).toBeUndefined();
    const noted = await after([pin({ n: 1 })]);
    expect(await noted.from(pin({ contact: PAT, n: 5 }), pin({ contact: PAT, n: 6 }))).toMatchObject({ contact: SAM, n: 1 });
  });
});

describe("a pin just signed", () => {
  it("is noted where the furthest leads to it, and goes nowhere where that moved on meanwhile", async () => {
    const { pins, device, from } = await after([pin({ n: 1 })]);
    expect(await pins.signed(device, bytes(SAM), pin({ n: 3, rotations: 1 }))).toBe(true);
    expect(await pins.signed(device, bytes(SAM), pin({ n: 2 }))).toBe(false);
    expect(await pins.signed(device, bytes(SAM), pin({ n: 3, rotations: 1, beside: 9 }))).toBe(false);
    expect(await pins.signed(device, bytes(SAM), pin({ contact: PAT }))).toBe(false);
    // only a link begins another line
    expect(await pins.signed(device, bytes(SAM), pin({ first: 1 }))).toBe(false);
    expect(await from(pin())).toMatchObject({ n: 3 });
    expect(await pins.signed(device, bytes(SAM), pin({ first: 1 }), [lineId(0)])).toBe(true);
    expect(await from(pin())).toMatchObject({ first: 1 });
  });

  it("stays behind the further of two that are held against the note at once", async () => {
    const { pins, device, from } = await after([pin()]);
    await Promise.all([pins.signed(device, bytes(SAM), pin({ n: 3 })), pins.signed(device, bytes(SAM), pin({ n: 2 }))]);
    expect(await from(pin())).toMatchObject({ n: 3 });
  });

  it("isn't held back by one that no longer counts", async () => {
    const { pins, device } = await after([pin({ n: 900, by: "lost" })]);
    device.own = 1;
    expect(await pins.signed(device, bytes(SAM), pin({ n: 1, own: 1 }), [])).toBe(true);
  });
});

describe("a link", () => {
  const link = { firstId: firstOf(0), asked: 5, kept: undefined, sylo: undefined };
  const another = { ...link, firstId: firstOf(1) };
  const refused = { ok: false, code: "old_link" };

  it("begins at its first id with a contact not met before, and with one whose line began again since", async () => {
    const { pins, device } = await after([]);
    expect(await pins.toLink(device, bytes(SAM), link)).toEqual({ ok: true, from: undefined, ended: [] });
    const met = await after([pin({ n: 4 })]);
    for (const given of [{}, { kept: pin({ n: 4 }) }, { sylo: pin({ n: 3 }) }]) {
      expect(await met.pins.toLink(device, bytes(SAM), { ...another, ...given })).toMatchObject({ ok: true, from: undefined });
    }
    expect(await met.pins.toLink(device, bytes(SAM), another)).toEqual({ ok: true, from: undefined, ended: [lineId(0)] });
  });

  it("is walked from the furthest pin of its line: the one noted here, the one the records keep or the one the Sylo holds", async () => {
    const { pins, device } = await after([pin({ n: 4 })]);
    const [five, six] = [pin({ n: 5, by: "mac" }), pin({ n: 6, by: "mac" })];
    const from = async (given: object) => {
      const start = await pins.toLink(device, bytes(SAM), { ...link, ...given });
      return start.ok ? start.from : start.code;
    };
    expect(await from({})).toEqual(pin({ n: 4 }));
    expect(await from({ kept: pin({ n: 3 }), sylo: pin({ n: 2 }) })).toEqual(pin({ n: 4 }));
    expect(await from({ kept: six, sylo: five })).toEqual(six);
    expect(await from({ kept: five, sylo: six })).toEqual(six);
    const none = await after([]);
    for (const given of [{ kept: six }, { sylo: six }, { kept: five, sylo: six }]) {
      expect(await none.pins.toLink(device, bytes(SAM), { ...link, ...given })).toEqual({ ok: true, from: six, ended: [] });
    }
  });

  it("isn't taken to another line than a pin's where it was asked for before that was signed, whichever of the three says it", async () => {
    const [device, five] = [new FakePinsDevice(), pin({ n: 4, at: 5, by: "mac" })];
    const noted = await after([five]);
    const none = await after([]);
    for (const [pins, given] of [
      [noted.pins, {}],
      [none.pins, { kept: five }],
      [none.pins, { sylo: five }],
    ] as const) {
      expect(await pins.toLink(device, bytes(SAM), { ...another, ...given })).toEqual(refused);
      expect(await pins.toLink(device, bytes(SAM), { ...another, ...given, asked: 6 })).toEqual({ ok: true, from: undefined, ended: [lineId(0)] });
    }
  });

  it("isn't refused over a clock that ran ahead: a pin met here before the link was asked for was signed before that too", async () => {
    const pins = new FurthestPins(memoryStore(), () => 100);
    const device = new FakePinsDevice();
    const ahead = pin({ n: 4, at: 90_000 });
    await pins.from(device, bytes(SAM), { kept: ahead });
    for (const given of [{}, { kept: ahead }, { sylo: ahead }, { kept: ahead, sylo: ahead }]) {
      expect(await pins.toLink(device, bytes(SAM), { ...another, ...given, asked: 101 })).toMatchObject({ ok: true, from: undefined });
      expect(await pins.toLink(device, bytes(SAM), { ...another, ...given, asked: 100 })).toEqual(refused);
    }
  });

  it("isn't refused over a pin of a line that ended before, whatever time its signer wrote in it", async () => {
    const { pins, device } = await after([pin({ n: 4 }), pin({ first: 1, at: 3, by: "mac" })]);
    const ended = pin({ n: 5, at: 500, by: "mac" });
    for (const given of [{ kept: ended }, { sylo: ended }]) {
      expect(await pins.toLink(device, bytes(SAM), { ...link, firstId: firstOf(2), asked: 4, ...given })).toMatchObject({ ok: true, from: undefined });
    }
  });

  it("is refused on a line that ended, whether this device met the next one or only the records or the Sylo say it", async () => {
    const next = pin({ first: 1, at: 9, by: "mac" });
    for (const given of [{ kept: next }, { sylo: next }]) {
      const { pins, device } = await after([pin({ n: 4 })]);
      expect(await pins.toLink(device, bytes(SAM), { ...link, ...given })).toEqual(refused);
    }
    const { pins, device } = await after([pin({ n: 4 }), next]);
    expect(await pins.toLink(device, bytes(SAM), { ...link, asked: 50 })).toEqual(refused);
  });

  it("ends every other line met, so that none of them is gone on from again", async () => {
    const { pins, device, from } = await after([pin({ n: 4, at: 1 })]);
    const given = { kept: pin({ first: 1, at: 2, by: "mac" }), sylo: pin({ first: 2, at: 3, by: "mac" }) };
    const start = await pins.toLink(device, bytes(SAM), { ...link, firstId: firstOf(3), ...given });
    const ended = start.ok ? start.ended : [];
    expect([...ended].sort()).toEqual([lineId(0), lineId(1), lineId(2)].sort());
    expect(await pins.signed(device, bytes(SAM), pin({ first: 3, at: 6 }), ended)).toBe(true);
    for (const first of [0, 1, 2]) {
      expect(await from(pin({ first, n: 9, at: 50, by: "mac" }))).toMatchObject({ first: 3 });
      expect(await pins.toLink(device, bytes(SAM), { ...link, firstId: firstOf(first), asked: 60 })).toEqual(refused);
    }
  });

  it("starts over from a pin that no longer counts only where the person asked for it since that one was met", async () => {
    const [device, store] = [new FakePinsDevice(), memoryStore()];
    const pins = new FurthestPins(store, () => 100);
    await pins.from(device, bytes(SAM), { kept: pin({ n: 900, by: "lost" }) });
    device.own = 1;
    for (const kept of [undefined, pin({ n: 900, by: "lost" })]) {
      expect(await pins.toLink(device, bytes(SAM), { ...link, asked: 100, kept })).toEqual(refused);
      expect(await pins.toLink(device, bytes(SAM), { ...link, asked: 101, kept })).toEqual({ ok: true, from: undefined, ended: [] });
    }
    // a good one of that line at the Sylo is a start, and then nothing is started over
    const good = pin({ n: 2, own: 1, by: "mac" });
    expect(await pins.toLink(device, bytes(SAM), { ...link, asked: 100, sylo: good })).toEqual({ ok: true, from: good, ended: [] });
    // with nothing noted, the records' stale one is no reason to refuse the person's link
    const none = new FurthestPins(memoryStore());
    const stale = pin({ n: 900, by: "lost" });
    expect(await none.toLink(device, bytes(SAM), { ...link, kept: stale })).toEqual({ ok: true, from: undefined, ended: [] });
  });
});

describe("the note", () => {
  it("is there after the app started again, for each contact its own", async () => {
    const [device, store] = [new FakePinsDevice(), seen()];
    const pins = new FurthestPins(store);
    await pins.from(device, bytes(SAM), { kept: pin({ n: 2 }) });
    await pins.from(device, bytes(SAM), { kept: pin({ first: 1, n: 1, at: 1 }) });
    await pins.from(device, bytes(PAT), { kept: pin({ contact: PAT }) });
    const next = new FurthestPins(store);
    expect(await next.from(device, bytes(SAM), { kept: pin({ n: 2 }) })).toEqual(pin({ first: 1, n: 1, at: 1 }));
    expect(await next.from(device, bytes(PAT), { kept: pin({ contact: PAT, n: 1 }) })).toEqual(pin({ contact: PAT, n: 1 }));
  });

  it("is written only when it moved", async () => {
    const [device, store] = [new FakePinsDevice(), seen()];
    const pins = new FurthestPins(store);
    const set = vi.spyOn(store, "set");
    for (let i = 0; i < 3; i += 1) {
      await pins.from(device, bytes(SAM), { kept: pin({ n: 2 }), sylo: pin({ n: 1 }) });
    }
    expect(set.mock.calls.map(([name]) => name)).toEqual([`sylo.people.furthest.${ME}`, `sylo.people.furthest.${ME}.${SAM}`]);
  });

  it("that can't be read stops what asks, and is asked for again the next time", async () => {
    const [device, store] = [new FakePinsDevice(), seen()];
    await new FurthestPins(store).from(device, bytes(SAM), { kept: pin({ n: 2 }) });
    const pins = new FurthestPins(store);
    store.fails = "get";
    await expect(pins.from(device, bytes(SAM), { kept: pin() })).rejects.toThrow();
    await expect(pins.signed(device, bytes(SAM), pin({ n: 5 }))).rejects.toThrow();
    store.fails = undefined;
    expect(await pins.from(device, bytes(SAM), { kept: pin() })).toEqual(pin({ n: 2 }));
  });

  it("that can't be written counts all the same while the app runs, and stops nothing", async () => {
    const [device, store] = [new FakePinsDevice(), seen()];
    const pins = new FurthestPins(store);
    store.fails = "set";
    expect(await pins.signed(device, bytes(SAM), pin({ n: 2 }))).toBe(true);
    expect(await pins.from(device, bytes(SAM), { kept: pin() })).toEqual(pin({ n: 2 }));
    store.fails = undefined;
    // written the next time the contact is gone on from, with nothing new met
    await pins.from(device, bytes(SAM), { kept: pin() });
    expect(await new FurthestPins(store).from(device, bytes(SAM), { kept: pin() })).toEqual(pin({ n: 2 }));
  });

  it("that doesn't read as one is none", async () => {
    const [device, store] = [new FakePinsDevice(), seen()];
    for (const text of ["", "not json", "[]", '{"pin":7}', "null"]) {
      store.names.set(`sylo.people.furthest.${ME}.${SAM}`, text);
      expect(await new FurthestPins(store).from(device, bytes(SAM), { kept: pin({ n: 1 }) })).toEqual(pin({ n: 1 }));
    }
  });

  it("goes with the account, all of it, after a stop at any step too, and another account's stays", async () => {
    const [device, store] = [new FakePinsDevice(), seen()];
    const other = Object.assign(new FakePinsDevice(), { account: () => new Uint8Array(32).fill(98) });
    const pins = new FurthestPins(store);
    await Promise.all([SAM, PAT].map((contact) => pins.from(device, bytes(contact), { kept: pin({ contact, n: 2 }) })));
    await pins.from(other, bytes(SAM), { kept: pin({ n: 2 }) });
    const theirs = [...store.names.keys()].filter((name) => !name.includes(ME));
    expect(theirs).toHaveLength(2);
    expect(store.names.size).toBe(5);
    const remove = vi.spyOn(store, "delete");
    remove.mockImplementationOnce(async (key) => void store.names.delete(key));
    remove.mockRejectedValueOnce(new Error("the app ended here"));
    await expect(pins.forget(ME)).rejects.toThrow();
    expect(store.names.size).toBe(4);
    await new FurthestPins(store).forget(ME);
    expect([...store.names.keys()]).toEqual(theirs);
    // nor does this run go by what it held
    expect(await pins.from(device, bytes(SAM), { kept: pin() })).toEqual(pin());
  });
});
