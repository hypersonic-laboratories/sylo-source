// A contact who locked a device out, against the real crypto core on both sides (people spec, rule 35.4; crypto objects spec, rules 349 and 350): a full
// device walks their line from the pin it holds and pins the new identity at once when each handoff on the way is signed by a signer it already trusts,
// and pins nothing of any other. ./pin-device.test.ts holds the rest of a pin's rules, with the core's check stood in for.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RecordChange } from "../devices/backend.ts";
import { ContactsClient } from "../people/contacts-client.ts";
import { finishJoins } from "../people/finish-join.ts";
import { FurthestPins } from "../people/furthest-pins.ts";
import { keepLink, type LinkToKeep } from "../people/keep-link.ts";
import { openPin, PASS_GAP_MS, PinKeeper, type PinSigned, type PinSource, type PinsDevice, writePin } from "../people/pin-keeper.ts";
import { FakeSylo } from "../people/test-contacts.ts";
import { ContactLine } from "../people/test-line.ts";
import { LinkWorld, sideOf } from "../people/test-links.ts";
import { memoryStore } from "../platform/device-store.ts";
import { AppDevice } from "./app-device.ts";
import { noPhoneCore, phoneCore } from "./test-core.ts";
import { fakeKeys } from "./test-keys.ts";
import { rotateOwn } from "./test-rotated.ts";

const NOW = Date.UTC(2026, 11, 24, 12, 0, 0);
const releaseModule = await loadModule();

afterEach(() => {
  vi.restoreAllMocks();
});

async function phone(): Promise<AppDevice> {
  const instance = SyloCrypto.instantiate(releaseModule, { environment: "staging" });
  return AppDevice.open(memoryStore(), "staging", { now: () => NOW, crypto: async () => instance, keys: fakeKeys() });
}

/** The pin `device` signs of `sam` as served now, from `from`, or as they link: from the first id of the line. */
function pinOf(device: AppDevice, sam: ContactLine, from?: Uint8Array): Uint8Array {
  const start = from === undefined ? { from, firstId: sam.id(0) } : { from };
  const signed = device.signContactPin({ contact: sam.account, line: sam.statements, card: sam.card(), ...start });
  if (!signed.ok) {
    throw new Error(signed.code);
  }
  return signed.pin;
}

/** What signing from `held` with `sam`'s record as served now comes to: a pin the account's own check takes over `held`, or the code. */
function walked(device: AppDevice, sam: ContactLine, held: Uint8Array, card: Uint8Array | undefined = sam.card()) {
  const signed = device.signContactPin({ contact: sam.account, line: sam.statements, card, from: held });
  return signed.ok ? device.checkContactPin(signed.pin, held) : signed;
}

/**
 * What `device`'s keeper works with, for real but for the Sylo: the records as the backend keeps them and as it says them (`serve`, an older version or
 * none of a dishonest one), and `sam`'s record as it serves that; begun with the pin of a link just made. `signs` is what signing came to each time.
 */
async function backendOf(device: AppDevice, sam: ContactLine) {
  const id = encodeBase64url(sam.account);
  const pins = device.pinsDevice();
  if (pins === undefined) {
    throw new Error("no full device");
  }
  let record: { version: number; envelope: Uint8Array } | undefined;
  let served: { readonly is: typeof record } | undefined;
  const signs: PinSigned[] = [];
  const listed = () => [served === undefined ? record : served.is].flatMap((each) => (each === undefined ? [] : [{ id, ...each }]));
  const routes: PinSource["routes"] = {
    records: async () => ({ ok: true, value: listed() }),
    changeset: async (changes: readonly RecordChange[]) => {
      for (const change of changes) {
        if (change.op === "put") {
          record = { version: change.version, envelope: change.envelope };
        }
      }
      return { ok: true, value: { state: "applied" } as never };
    },
  };
  const watched: PinsDevice = {
    ...pins,
    signContactPin: (input) => {
      const signed = pins.signContactPin(input);
      signs.push(signed);
      return signed;
    },
  };
  const person: { line: readonly Uint8Array[] | undefined; card: Uint8Array | undefined } = { line: undefined, card: undefined };
  const source: PinSource = {
    furthest: new FurthestPins(memoryStore()),
    device: async () => watched,
    person: async () => ({ ok: true, line: person.line ?? sam.statements, card: person.card ?? sam.card() }),
    record: async () => ({ ok: true, value: listed()[0] }),
    blocked: async () => ({ ok: true, value: new Set() }),
    routes,
  };
  const sylo = new FakeSylo();
  sylo.rotationsOf = (pin) => {
    const checked = device.checkContactPin(decodeBase64url(pin) ?? new Uint8Array());
    return checked.ok ? (checked.rotations ?? 0) : -1;
  };
  expect(await writePin(pins, routes, id, 0, pinOf(device, sam))).toEqual({ ok: true, version: 1 });
  return {
    device,
    id,
    source,
    sylo,
    signs,
    /** The pin the records really keep. */
    kept: () => (record === undefined ? undefined : openPin(pins, { id, ...record })) ?? new Uint8Array(),
    version: () => record?.version,
    /** The records as they stand now are what this backend says from here on, whatever is written; the contact's record is another's. */
    freeze: () => {
      const now = record;
      return (line: Pick<ContactLine, "statements" | "card">) => {
        served = { is: now };
        person.line = line.statements;
        person.card = line.card();
      };
    },
    /** It says that the records keep no pin at all. */
    hide: () => {
      served = { is: undefined };
    },
    /** It says what is, again. */
    thaw: () => {
      served = undefined;
      Object.assign(person, { line: undefined, card: undefined });
    },
    /** A keeper runs, on what the phone noted before, for as long as `until` takes. */
    keeping: async (until: (keeper: PinKeeper) => Promise<unknown>) => {
      const client = new ContactsClient(sylo);
      // the gap between two passes is no part of what is told apart here
      const later = (ms: number, run: () => void) => {
        const timer = setTimeout(run, ms <= PASS_GAP_MS ? 0 : ms);
        return () => clearTimeout(timer);
      };
      const keeper = new PinKeeper({ chat: sylo, client, source, later });
      await until(keeper).finally(() => {
        keeper.dispose();
        client.dispose();
      });
    },
  };
}

describe.skipIf(noPhoneCore)("a contact who locked a device out", () => {
  it("is pinned at their new identity at once, from the pin held, and the Sylo's check takes the new pin over the old one", async () => {
    const [device, sam] = [await phone(), await ContactLine.make(NOW)];
    sam.set();
    const held = pinOf(device, sam);
    const before = sam.identity;
    sam.lockOut(4);
    expect(sam.identity).not.toEqual(before);
    expect(walked(device, sam, held)).toMatchObject({ ok: true, contact: sam.account, n: 2, line: sam.id(2), identity: sam.identity, epoch: 4, rotations: 1 });
  });

  it("twice in a row is followed through both, and so is one that comes after the first was pinned", async () => {
    const [device, sam] = [await phone(), await ContactLine.make(NOW)];
    const held = pinOf(device, sam);
    sam.lockOut();
    const first = pinOf(device, sam, held);
    sam.set();
    sam.lockOut();
    expect(walked(device, sam, held)).toMatchObject({ ok: true, n: 3, identity: sam.identity, rotations: 2 });
    expect(walked(device, sam, first)).toMatchObject({ ok: true, n: 3, identity: sam.identity, rotations: 2 });
    // a pin of the identity in between is behind the new one, whoever still holds it
    expect(device.checkContactPin(first, pinOf(device, sam, held))).toEqual({ ok: false, code: "stale_pin" });
  });

  it("more than 256 statements later is walked in pages, a handoff on an earlier page included", async () => {
    const [device, sam] = [await phone(), await ContactLine.make(NOW)];
    const signed = device.signContactPin({ contact: sam.account, line: sam.statements, card: sam.card(9), from: undefined, firstId: sam.id(0) });
    sam.lockOut(2);
    sam.set(260);
    // the epoch of the pin held is of the identity held, and says nothing of the one that comes after, on whichever page that is
    const held = signed.ok ? signed.pin : new Uint8Array();
    expect(walked(device, sam, held)).toMatchObject({ ok: true, n: 261, line: sam.id(261), identity: sam.identity, epoch: 2, rotations: 1 });
    // as they link, too
    expect(device.checkContactPin(pinOf(device, sam))).toMatchObject({ ok: true, n: 261, identity: sam.identity });
    expect(device.linksDevice()?.checkPerson({ contact: sam.account, line: sam.statements, card: sam.card(), firstId: sam.id(0) })).toEqual({
      ok: true,
      identity: sam.identity,
    });
  });

  it.each([
    ["stranger", "unknown_key"],
    ["wrong", "bad_signature"],
    ["broken", "line_broken"],
  ] as const)("a handoff that fails its check (%s) pins nothing: %s", async (how, code) => {
    const [device, sam] = [await phone(), await ContactLine.make(NOW)];
    const held = pinOf(device, sam);
    sam.set(3);
    sam.lockOut(2, how);
    expect(walked(device, sam, held)).toEqual({ ok: false, code });
    // nor behind 256 good statements, nor with good ones after it
    sam.startOver();
    const again = pinOf(device, sam);
    sam.set(256);
    sam.lockOut(2, how);
    sam.set(2);
    expect(walked(device, sam, again)).toEqual({ ok: false, code });
  });

  it("at the very edge of a page is followed: the statement a page ends at is where the next one begins", async () => {
    const [device, sam] = [await phone(), await ContactLine.make(NOW)];
    const held = pinOf(device, sam);
    sam.set(254);
    for (const [index, n] of [255, 256, 257].entries()) {
      sam.lockOut(index + 2);
      expect(walked(device, sam, held)).toMatchObject({ ok: true, n, identity: sam.identity, epoch: index + 2, rotations: index + 1 });
    }
  });

  it("whose line started over, or who is served with another's first statement, doesn't match, whatever it says of a lock-out", async () => {
    const [device, sam] = [await phone(), await ContactLine.make(NOW)];
    const held = pinOf(device, sam);
    sam.startOver();
    expect(walked(device, sam, held)).toEqual({ ok: false, code: "contact_mismatch" });
    sam.lockOut();
    expect(walked(device, sam, held)).toEqual({ ok: false, code: "contact_mismatch" });
  });

  it("whose handoff the backend hides stays as they were: the new card alone is refused, and the old one gives a pin of the old identity", async () => {
    const [device, sam] = [await phone(), await ContactLine.make(NOW)];
    sam.set();
    const held = pinOf(device, sam);
    const [line, before, card] = [[...sam.statements], sam.identity, sam.card()];
    sam.lockOut(1);
    const signed = device.signContactPin({ contact: sam.account, line, card: sam.card(), from: held });
    expect(signed).toEqual({ ok: false, code: "bad_signature" });
    const old = device.signContactPin({ contact: sam.account, line, card, from: held });
    expect(old.ok ? device.checkContactPin(old.pin, held) : old).toMatchObject({ ok: true, n: 1, identity: before, rotations: 0 });
  });

  it("has no pin of the new identity before a card of it is served: the epoch of the one before says nothing of it", async () => {
    const [device, sam] = [await phone(), await ContactLine.make(NOW)];
    const held = pinOf(device, sam);
    const old = sam.card();
    sam.lockOut();
    expect(device.signContactPin({ contact: sam.account, line: sam.statements, card: undefined, from: held })).toEqual({ ok: false, code: "no_card" });
    expect(walked(device, sam, held, old)).toEqual({ ok: false, code: "old_identity" });
    // without a lock-out a pin goes on with the epoch it held
    const pat = await ContactLine.make(NOW);
    const kept = pinOf(device, pat);
    pat.set();
    const signed = device.signContactPin({ contact: pat.account, line: pat.statements, card: undefined, from: kept });
    expect(signed.ok ? device.checkContactPin(signed.pin, kept) : signed).toMatchObject({ ok: true, n: 1, epoch: 1 });
  });

  it("while this account locked a device out itself is followed from the pin this device signed before that, and from no other", async () => {
    const [device, other, sam] = [await phone(), await phone(), await ContactLine.make(NOW)];
    const [held, theirs] = [pinOf(device, sam), pinOf(other, sam)];
    sam.set();
    sam.lockOut();
    await rotateOwn(device);
    expect(device.checkContactPin(held)).toEqual({ ok: false, code: "stale_pin" });
    const verify = vi.spyOn(SyloCrypto.prototype, "verifyPerson");
    const signed = device.signContactPin({ contact: sam.account, line: sam.statements, card: sam.card(), from: held });
    expect(signed.ok).toBe(true);
    expect(verify.mock.results.at(-1)?.value).toMatchObject({ ok: true, moved: false, n: 2, identity: sam.identity, rotations: 1 });
    expect(device.signContactPin({ contact: sam.account, line: sam.statements, card: sam.card(), from: theirs })).toEqual({ ok: false, code: "no_start" });
  });

  it("is followed from a pin alone: at first sight on the backend's word nothing is", async () => {
    const [device, sam] = [await phone(), await ContactLine.make(NOW)];
    sam.lockOut();
    expect(device.signContactPin({ contact: sam.account, line: sam.statements, card: sam.card(), from: undefined })).toEqual({ ok: false, code: "moved" });
  });

  it("has the pin in the records and at the Sylo followed by the keeper, each sealed, opened and checked for real", async () => {
    const sam = await ContactLine.make(NOW);
    const all = await backendOf(await phone(), sam);
    const { device, sylo, id } = all;
    const first = all.kept();
    sylo.contacts.set(id, encodeBase64url(first));
    sam.lockOut(3);
    sam.set(2);
    sylo.move(id);
    await all.keeping(() => vi.waitFor(() => expect(sylo.states.has(id)).toBe(false)));
    const now = all.kept();
    expect(all.version()).toBe(2);
    expect(sylo.contacts.get(id)).toBe(encodeBase64url(now));
    expect(device.checkContactPin(now, first)).toMatchObject({ ok: true, contact: sam.account, n: 3, identity: sam.identity, rotations: 1 });
  });

  it("is never followed on a web device, which signs no pin", async () => {
    const [device, sam] = [await phone(), await ContactLine.make(NOW)];
    const held = pinOf(device, sam);
    sam.lockOut();
    const real = SyloCrypto.prototype.decodeObject;
    vi.spyOn(SyloCrypto.prototype, "decodeObject").mockImplementation(function (this: SyloCrypto, ...given) {
      const decoded = real.apply(this, given);
      const { devices } = decoded.ok ? decoded.object : {};
      return decoded.ok && Array.isArray(devices)
        ? { ...decoded, object: { ...decoded.object, devices: devices.map((entry) => Object.assign({}, entry, { web: true, until: NOW + 1 })) } }
        : decoded;
    });
    expect(walked(device, sam, held)).toEqual({ ok: false, code: "full_device_required" });
    expect(device.pinsDevice()).toBeUndefined();
  });
});

describe.skipIf(noPhoneCore)("a backend that serves the pin from before the lock-out, and a line the phone they locked out goes on with", () => {
  /** Sam locked a phone out, this device pinned that, and the backend then says the records and the line it will; `sylo` holds the true pin. */
  async function rolledBack() {
    const sam = await ContactLine.make(NOW);
    const all = await backendOf(await phone(), sam);
    const older = all.kept();
    const rollBack = all.freeze();
    all.sylo.contacts.set(all.id, encodeBase64url(all.kept()));
    sam.lockOut();
    all.sylo.move(all.id);
    await all.keeping(() => vi.waitFor(() => expect(all.sylo.states.has(all.id)).toBe(false)));
    const pinned = encodeBase64url(all.kept());
    expect(all.sylo.contacts.get(all.id)).toBe(pinned);
    const sibling = sam.sibling(1);
    rollBack(sibling);
    all.signs.splice(0);
    all.sylo.sets.splice(0);
    return { ...all, sam, sibling, pinned, older, rollBack };
  }

  it("is a line that passes from the older pin, and gives one the Sylo's own check takes over the true one", async () => {
    const [device, sam] = [await phone(), await ContactLine.make(NOW)];
    const held = pinOf(device, sam);
    sam.lockOut();
    const pinned = pinOf(device, sam, held);
    const sibling = sam.sibling(1);
    const signed = device.signContactPin({ contact: sam.account, line: sibling.statements, card: sibling.card(), from: held });
    expect(signed.ok ? device.checkContactPin(signed.pin, pinned) : signed).toMatchObject({ ok: true, n: 2, identity: sibling.identity });
    // and from the true one it doesn't
    expect(walked(device, sam, pinned)).toMatchObject({ ok: true, n: 1, identity: sam.identity });
    expect(device.signContactPin({ contact: sam.account, line: sibling.statements, card: sibling.card(), from: pinned }).ok).toBe(false);
  });

  it("gets nothing signed and nothing handed over where the Sylo holds the true pin, though this phone noted none", async () => {
    const { sylo, id, source, signs, keeping, pinned } = await rolledBack();
    Object.assign(source, { furthest: new FurthestPins(memoryStore()) });
    sylo.move(id);
    await keeping(async (keeper) => {
      await vi.waitFor(() => expect(signs.length).toBeGreaterThan(0));
      await keeper.settled();
    });
    expect(signs.filter((signed) => signed.ok)).toEqual([]);
    expect(sylo.sets).toEqual([]);
    expect(sylo.contacts.get(id)).toBe(pinned);
  });

  it.each(["noted", "nothing noted"] as const)("gets nothing signed for a chat that asks, whatever this phone can go by (%s)", async (note) => {
    const { sylo, id, source, signs, kept, keeping, hide, rollBack, sibling, pinned } = await rolledBack();
    if (note === "nothing noted") {
      Object.assign(source, { furthest: new FurthestPins(memoryStore()) });
    }
    const [person, blocked] = [vi.spyOn(source, "person"), vi.spyOn(source, "blocked")];
    const asks = async (until: (says: () => void) => void) => {
      const says = vi.fn();
      await keeping(async (keeper) => {
        keeper.follow(id, { rotations: 1, n: 2 }, says);
        await vi.waitFor(() => until(says));
        await keeper.settled();
      });
      expect(says).not.toHaveBeenCalledWith("kept");
      expect(signs.filter((signed) => signed.ok)).toEqual([]);
      expect([sylo.contacts.get(id), sylo.sets]).toEqual([pinned, []]);
    };
    // the Sylo's true pin is what the walk starts from, and the served line doesn't lead on from there
    await asks(() => expect(signs.length).toBeGreaterThan(0));
    // with no record of a pin served there is nothing to walk from, and with no Sylo to say what it holds the served line isn't even read
    signs.splice(0);
    person.mockClear();
    hide();
    await asks((says) => expect(says).toHaveBeenCalledWith("unpinned"));
    rollBack(sibling);
    blocked.mockClear();
    sylo.disconnect();
    await asks(() => expect(blocked).toHaveBeenCalled());
    expect([signs, person.mock.calls]).toEqual([[], []]);
    expect(encodeBase64url(kept())).toBe(pinned);
  });

  it("gets nothing signed for a list the person's own lock-out emptied, and the true line does", async () => {
    const { device, sam, sylo, id, signs, kept, keeping, thaw } = await rolledBack();
    await rotateOwn(device);
    sylo.contacts.clear();
    await keeping(async (keeper) => {
      await vi.waitFor(() => expect(signs.length).toBeGreaterThan(0));
      await keeper.settled();
    });
    expect(signs.filter((signed) => signed.ok)).toEqual([]);
    expect(sylo.sets).toEqual([]);
    thaw();
    await keeping(() => vi.waitFor(() => expect(sylo.contacts.has(id)).toBe(true)));
    expect(device.pinsDevice()?.pinPlace(sam.account, kept())).toMatchObject({ n: 1, line: sam.id(1), rotations: 1 });
  });

  /** What a link with Sam takes on a phone of its own backend, whose Sylo holds `pinned`. */
  async function linkingOf({ device, sam, id, pinned }: Awaited<ReturnType<typeof rolledBack>>) {
    const side = sideOf(new LinkWorld(), await phoneCore(), 1);
    const links = device.linksDevice();
    if (links === undefined) {
      throw new Error("no full device");
    }
    side.sylo.contacts.set(id, pinned);
    const link = (line: Pick<ContactLine, "statements" | "card">): LinkToKeep => ({
      account: id,
      invite: new Uint8Array(16),
      key: new Uint8Array(32),
      made: NOW,
      asked: NOW - 1000,
      side: "inviter",
      shown: 0,
      person: { line: line.statements, card: line.card() },
      firstId: sam.id(0),
    });
    /** The link kept as the app does it: with the Sylo's list as it reads it. */
    const keep = async (line: Pick<ContactLine, "statements" | "card">, furthest = new FurthestPins(memoryStore())) => {
      const held = await side.ctx.heldPins();
      return held === undefined ? undefined : keepLink({ ...side.ctx, furthest }, links, link(line), held);
    };
    const serve = (pin: Uint8Array): void => {
      const envelope = links.sealRecord("core", { use: "record", scope: "core", kind: "contact-pin", id, version: 1 }, pin);
      side.records.of("contact-pin").set(id, { version: 1, envelope: envelope ?? new Uint8Array() });
    };
    return { side, links, keep, serve };
  }

  it("gets nothing signed through a link it says is still to be completed, whichever one of the three pins says better", async () => {
    const all = await rolledBack();
    const { sam, sibling, kept, id, older } = all;
    const { side, links, keep, serve } = await linkingOf(all);
    const refused = async (furthest?: FurthestPins) => {
      const done = await keep(sibling, furthest);
      expect(done?.ok).toBe(false);
      expect([...side.records.of("contact").values()]).toEqual([]);
      expect(side.sylo.sets).toEqual([]);
    };
    // the Sylo's alone, on a phone that noted nothing: with no record of a pin served, and with the older one
    await refused();
    serve(older);
    await refused();
    // the note alone
    side.sylo.contacts.clear();
    side.records.of("contact-pin").clear();
    const noted = new FurthestPins(memoryStore());
    await noted.signed(links, sam.account, kept());
    await refused(noted);
    // the record alone
    serve(kept());
    await refused();
    // the honest line is kept, from whichever there is
    side.sylo.contacts.set(id, encodeBase64url(kept()));
    side.records.of("contact-pin").clear();
    expect(await keep(sam)).toMatchObject({ ok: true, kept: true });
    const pin = side.records.of("contact-pin").get(id);
    const read = links.openRecord(
      "core",
      { use: "record", scope: "core", kind: "contact-pin", id, version: pin?.version ?? 0 },
      pin?.envelope ?? new Uint8Array(),
    );
    expect(links.pinPlace(sam.account, read ?? new Uint8Array())).toMatchObject({ n: 1, line: sam.id(1), rotations: 1 });
  });

  it("gets nothing signed by any link while the Sylo's list can't be read, which is how such a line would pass", async () => {
    const all = await rolledBack();
    const { side, links, keep } = await linkingOf(all);
    side.sylo.disconnect();
    expect(await keep(all.sibling)).toBeUndefined();
    // what it would have come to
    const passed = await keepLink(
      { ...side.ctx, furthest: new FurthestPins(memoryStore()) },
      links,
      {
        account: all.id,
        invite: new Uint8Array(16),
        key: new Uint8Array(32),
        made: NOW,
        asked: NOW - 1000,
        side: "inviter",
        shown: 0,
        person: { line: all.sibling.statements, card: all.sibling.card() },
        firstId: all.sam.id(0),
      },
      new Map(),
    );
    expect(passed.ok).toBe(true);
  });
});

describe.skipIf(noPhoneCore)("a link that the person's records say waits, written by a phone they locked out since", () => {
  it("gets nothing signed and nothing handed over by the phone they kept; only a link that phone joined itself is finished", async () => {
    const [device, sam] = [await phone(), await ContactLine.make(NOW)];
    const links = device.linksDevice();
    if (links === undefined) {
      throw new Error("no full device");
    }
    const side = sideOf(new LinkWorld(), await phoneCore(), 1);
    const [account, me] = [encodeBase64url(sam.account), encodeBase64url(links.account())];
    const sign = vi.spyOn(links, "signContactPin");
    const ctx = {
      ...side.ctx,
      device: async () => links,
      reader: async () => links,
      person: async () => ({ ok: true as const, line: sam.statements, card: sam.card() }),
      furthest: new FurthestPins(memoryStore()),
    };
    const link = {
      account,
      invite: encodeBase64url(new Uint8Array(16).fill(3)),
      key: encodeBase64url(new Uint8Array(32).fill(4)),
      first: encodeBase64url(sam.id(0)),
      made: NOW,
      asked: NOW - 1000,
      shown: 0,
      card: { name: "Not Sam", creature: "owl" },
    };
    // before the lock-out, the phone writes a contact of its choosing with all that finishing a link would take, sealed as any record of the person's is
    const body = {
      ...link,
      side: "redeemer",
      label: "friends",
      asked: { accepted: false, family: false, page: false },
      rev: 0,
      card: link.card,
      joining: link,
    };
    const envelope = links.sealRecord(
      "core",
      { use: "record", scope: "core", kind: "contact", id: "planted", version: 1 },
      new TextEncoder().encode(JSON.stringify(body)),
    );
    side.records.of("contact").set("planted", { version: 1, envelope: envelope ?? new Uint8Array() });
    await rotateOwn(device);
    // the phone kept reads the list, and the account is neither blocked nor pinned
    expect(await ctx.heldPins()).toEqual(new Map());
    expect(await finishJoins(ctx)).toEqual({ notices: [] });
    expect(sign).not.toHaveBeenCalled();
    expect([side.sylo.sets, side.records.of("contact-pin").size]).toEqual([[], 0]);
    // what it would have come to, had this phone joined that link itself
    await side.ctx.joined.keep(me, link);
    expect(await finishJoins(ctx)).toEqual({ notices: [] });
    await vi.waitFor(() => expect(side.sylo.contacts.has(account)).toBe(true));
    expect(sign).toHaveBeenCalledTimes(1);
  });
});
