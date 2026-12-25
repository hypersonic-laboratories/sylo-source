// Links made while the person's Sylo can't be asked what pins it holds (the people spec, rules 51.1 and 51.2), and links refused because a pin of a later
// line of the contact's was signed since the person asked for them (rule 51.3): nothing is signed before the list is read, everything honest completes by
// itself after that, and one that is refused ends alone. What a dishonest backend makes of a list nobody read is in ../device/pin-handoff.test.ts.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { publishCard, saveMyCard, syncCards } from "./cards.ts";
import { completeLinks } from "./complete.ts";
import { readContacts, setLabel } from "./contact-store.ts";
import { finishJoins } from "./finish-join.ts";
import { makeInvite } from "./invites.ts";
import { CONTACT_KIND, type ContactBody, INVITE_KIND, type InviteBody, type Kept } from "./link-records.ts";
import { PERSON_READ_EVERY_MS } from "./person-reads.ts";
import { join, type Look, openLink } from "./redeem.ts";
import { blockContact, endingsOf, removeContact } from "./removal.ts";
import { flush } from "./test-contacts.ts";
import { DAY_MS, firstIdOf, LinkWorld, type Side, sideOf } from "./test-links.ts";

const crypto = await SyloCrypto.instantiate(await loadModule(), { environment: "staging" });
const MINUTE = 60_000;

/** Sam and Hamed, each with a card and a phone of their own. */
async function people(): Promise<{ world: LinkWorld; sam: Side; hamed: Side }> {
  const world = new LinkWorld();
  const [sam, hamed] = [sideOf(world, crypto, 1), sideOf(world, crypto, 2)];
  await saveMyCard(sam.ctx, { name: "Sam", creature: "owl" });
  await saveMyCard(hamed.ctx, { name: "Hamed", creature: "bear" });
  return { world, sam, hamed };
}

async function bodies(side: Side): Promise<readonly ContactBody[]> {
  const read = await readContacts(side.device, side.ctx);
  if (!read.ok) {
    throw new Error(read.code);
  }
  return read.value.map(({ body }) => body);
}

async function contactsOf(side: Side): Promise<readonly Kept<ContactBody>[]> {
  const read = await readContacts(side.device, side.ctx);
  if (!read.ok) {
    throw new Error(read.code);
  }
  return read.value;
}

async function look(side: Side, url: string): Promise<Look> {
  const seen = await openLink(side.ctx, url);
  if (seen.state !== "ready") {
    throw new Error(seen.state);
  }
  return seen.look;
}

async function invite(side: Side): Promise<{ readonly id: string; readonly url: string }> {
  const made = await makeInvite(side.ctx);
  if (!made.ok) {
    throw new Error(made.code);
  }
  return made;
}

/** `from` invites, `to` joins a minute later. */
async function joined(world: LinkWorld, from: Side, to: Side) {
  const made = await invite(from);
  world.now += MINUTE;
  const state = await join(to.ctx, await look(to, made.url));
  expect(state.state).toBe("joined");
  return { ...made, joined: state };
}

/** The two are linked, both sides' pins handed to their Sylos. */
async function linked() {
  const all = await people();
  await joined(all.world, all.sam, all.hamed);
  expect(await completeLinks(all.sam.ctx)).toMatchObject({ linked: 1, asleep: false });
  await flush();
  expect([all.sam.sylo.contacts.has(all.hamed.account), all.hamed.sylo.contacts.has(all.sam.account)]).toEqual([true, true]);
  all.world.now += MINUTE;
  return all;
}

const pinOf = (side: Side, contact: Side) => side.records.of("contact-pin").get(contact.account);
const isOf = (envelope: Uint8Array | undefined, first: Uint8Array): boolean =>
  new TextDecoder().decode(envelope).includes(
    `"first":"${btoa(String.fromCharCode(...first))
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replaceAll("=", "")}"`,
  );

describe("an invite redeemed while the inviter's Sylo can't be asked", () => {
  it("waits, for weeks if it must, with nothing signed, read or undone, and is completed as soon as it can be", async () => {
    const { world, sam, hamed } = await people();
    const made = await joined(world, sam, hamed);
    sam.sylo.disconnect();
    for (const days of [0, 1, 40]) {
      world.now += days * DAY_MS;
      world.calls.splice(0);
      expect(await completeLinks(sam.ctx)).toEqual({ linked: 0, notices: [], asleep: true });
      expect(world.calls.filter((call) => /person|undo|delete/.test(call))).toEqual([]);
    }
    expect([sam.device.signs, await bodies(sam)]).toEqual([[], []]);
    expect((sam.records.bodies(INVITE_KIND) as InviteBody[])[0]?.secret).toBeDefined();
    sam.sylo.connect();
    // no gap of its own holds it back
    expect(await completeLinks(sam.ctx)).toEqual({ linked: 1, notices: [], asleep: false });
    await flush();
    expect((await bodies(sam))[0]).toMatchObject({ account: hamed.account, invite: made.id });
    expect(sam.sylo.contacts.has(hamed.account)).toBe(true);
  });

  it("whose proof fails is refused at once: that takes no list", async () => {
    const { world, sam, hamed } = await people();
    const made = await joined(world, sam, hamed);
    world.servedProof.set(made.id, "A".repeat(43));
    sam.sylo.disconnect();
    expect(await completeLinks(sam.ctx)).toMatchObject({ notices: [{ kind: "unchecked" }], asleep: false });
    expect(world.invites.get(made.id)?.undone).toBeDefined();
  });
});

/** What this phone keeps of the links it joined that wait (./joined-links.ts). */
const waiting = (side: Side) => side.ctx.joined.of(side.account);

/** A `contact` record a device of the person's wrote with a `joining` in it, as an earlier build did, or one they locked out since would to plant it. */
function plant(side: Side, id: string, body: object): void {
  const envelope = side.device.sealRecord(
    "core",
    { use: "record", scope: "core", kind: "contact", id, version: 1 },
    new TextEncoder().encode(JSON.stringify(body)),
  );
  side.records.of("contact").set(id, { version: 1, envelope: envelope ?? new Uint8Array() });
}

describe("a link joined while the person's Sylo can't be asked", () => {
  it("is kept with no pin, and gets one by itself on the phone that joined it once that reads the list; no other phone finishes it", async () => {
    const { world, sam, hamed } = await people();
    hamed.sylo.disconnect();
    const made = await joined(world, sam, hamed);
    expect(made.joined).toMatchObject({ state: "joined", waits: true, contact: { name: "Sam" } });
    expect([hamed.device.signs, hamed.records.of("contact-pin").size]).toEqual([[], 0]);
    // the record names the link from now on, and holds nothing that signing takes
    expect(await bodies(hamed)).toEqual([
      expect.objectContaining({ account: sam.account, invite: made.id, side: "redeemer", card: { name: "Sam", creature: "owl" } }),
    ]);
    expect(JSON.stringify(await bodies(hamed))).not.toContain(encodeBase64url(firstIdOf(sam.device.me)));
    expect(await waiting(hamed)).toMatchObject([{ account: sam.account, invite: made.id }]);
    expect(await finishJoins(hamed.ctx)).toEqual({ notices: [], waits: "sylo" });
    expect(hamed.device.signs).toEqual([]);
    // another phone of the person's, which reads the list, leaves it be
    const other = sideOf(world, crypto, 2, { records: hamed.records });
    expect(await finishJoins(other.ctx)).toEqual({ notices: [] });
    expect([other.device.signs, other.sylo.sets, hamed.records.of("contact-pin").size]).toEqual([[], [], 0]);
    hamed.sylo.connect();
    expect(await finishJoins(hamed.ctx)).toEqual({ notices: [] });
    await flush();
    const [contact, ...more] = await bodies(hamed);
    expect(more).toEqual([]);
    expect(contact).toMatchObject({ account: sam.account, invite: made.id, side: "redeemer", card: { name: "Sam" } });
    expect(pinOf(hamed, sam)).toBeDefined();
    expect(hamed.sylo.contacts.has(sam.account)).toBe(true);
    // and nothing is left to do
    expect(await waiting(hamed)).toEqual([]);
    expect(await finishJoins(hamed.ctx)).toEqual({ notices: [] });
    expect(hamed.device.signs).toHaveLength(1);
  });

  it("with someone the person has already names the new link at once, keeps the pin they had until then, and puts nothing under the key given up", async () => {
    const { world, sam, hamed } = await linked();
    const [before] = await bodies(hamed);
    const pin = pinOf(hamed, sam);
    hamed.sylo.disconnect();
    const made = await joined(world, sam, hamed);
    const [now] = await bodies(hamed);
    expect(now).toMatchObject({ invite: made.id, label: before?.label, asked: before?.asked });
    expect(now?.key).not.toBe(before?.key);
    expect(pinOf(hamed, sam)).toEqual(pin);
    // a new card of the person's is sealed under the new key, the only one the other side still reads
    await saveMyCard(hamed.ctx, { name: "Hamed B", creature: "bear" });
    await publishCard(hamed.ctx);
    hamed.sylo.connect();
    expect(await finishJoins(hamed.ctx)).toEqual({ notices: [] });
    expect((await bodies(hamed))[0]).toMatchObject({ invite: made.id, key: now?.key });
    expect(pinOf(hamed, sam)).not.toEqual(pin);
    expect(await publishCard(hamed.ctx)).toMatchObject({ ok: true, left: 0 });
    await completeLinks(sam.ctx);
    await syncCards(sam.ctx);
    expect((await bodies(sam))[0]?.card?.name).toBe("Hamed B");
  });

  it("stands beside a link made before it that completes meanwhile, and the last one joined counts", async () => {
    const { world, sam, hamed } = await linked();
    // Hamed's own invite, which Sam redeems first; Hamed's phone hears of it only later
    await joined(world, hamed, sam);
    world.now += MINUTE;
    hamed.sylo.disconnect();
    const [first, second] = [await invite(sam), await invite(sam)];
    const [one, two] = [await look(hamed, first.url), await look(hamed, second.url)];
    expect((await join(hamed.ctx, one)).state).toBe("joined");
    world.now += MINUTE;
    expect((await join(hamed.ctx, two)).state).toBe("joined");
    // the first one opened once more changes nothing
    expect((await join(hamed.ctx, one)).state).toBe("joined");
    expect((await bodies(hamed))[0]?.invite).toBe(second.id);
    expect(await waiting(hamed)).toMatchObject([{ invite: second.id }]);
    hamed.sylo.connect();
    await completeLinks(hamed.ctx);
    expect((await bodies(hamed))[0]?.invite).toBe(second.id);
    expect(await finishJoins(hamed.ctx)).toEqual({ notices: [] });
    expect((await bodies(hamed))[0]).toMatchObject({ invite: second.id });
    expect(await waiting(hamed)).toEqual([]);
  });

  it("waits its turn while the inviter's record can't be had or isn't there yet", async () => {
    const { world, sam, hamed } = await people();
    hamed.sylo.disconnect();
    await joined(world, sam, hamed);
    hamed.sylo.connect();
    world.failing.set("get_person", 1);
    expect(await finishJoins(hamed.ctx)).toEqual({ notices: [], waits: "person" });
    world.calls.splice(0);
    expect(await finishJoins(hamed.ctx)).toEqual({ notices: [], waits: "person" });
    expect(world.calls.filter((call) => call.startsWith("get_person"))).toEqual([]);
    world.now += PERSON_READ_EVERY_MS;
    hamed.device.personRefusals.set(sam.account, "no_card");
    expect(await finishJoins(hamed.ctx)).toEqual({ notices: [], waits: "person" });
    expect(await waiting(hamed)).toHaveLength(1);
    world.now += PERSON_READ_EVERY_MS;
    hamed.device.personRefusals.clear();
    expect(await finishJoins(hamed.ctx)).toEqual({ notices: [] });
    expect(await waiting(hamed)).toEqual([]);
  });

  it("waits while this phone's own storage can't be read, and signs nothing on a guess about it", async () => {
    const { world, sam, hamed } = await people();
    hamed.sylo.disconnect();
    await joined(world, sam, hamed);
    hamed.sylo.connect();
    const get = hamed.store.get.bind(hamed.store);
    hamed.store.get = async () => {
      throw new Error("locked");
    };
    expect(await finishJoins(hamed.ctx)).toEqual({ notices: [], waits: "person" });
    expect(hamed.device.signs).toEqual([]);
    hamed.store.get = get;
    expect(await finishJoins(hamed.ctx)).toEqual({ notices: [] });
    expect(pinOf(hamed, sam)).toBeDefined();
  });

  it("that is refused then goes, with a word to the person; a contact they had comes back as it was, and one they hadn't goes too", async () => {
    const { world, sam, hamed } = await people();
    hamed.sylo.disconnect();
    await joined(world, sam, hamed);
    world.startOver(sam);
    hamed.sylo.connect();
    expect(await finishJoins(hamed.ctx)).toEqual({ notices: [{ kind: "no_longer_valid", name: "Sam", at: world.now }] });
    expect([await bodies(hamed), hamed.records.of("contact-pin").size, await waiting(hamed)]).toEqual([[], 0, []]);
    expect(world.rows.has(`${hamed.account}>${sam.account}`)).toBe(false);

    const again = await linked();
    const [before] = await bodies(again.hamed);
    const pin = pinOf(again.hamed, again.sam);
    again.hamed.sylo.disconnect();
    await joined(again.world, again.sam, again.hamed);
    // what the person changed of them meanwhile stays
    expect(await setLabel(again.hamed.ctx, (await contactsOf(again.hamed))[0]?.id ?? "", "family")).toEqual({ ok: true });
    again.world.startOver(again.sam);
    again.hamed.sylo.connect();
    expect((await finishJoins(again.hamed.ctx)).notices).toHaveLength(1);
    expect([await bodies(again.hamed), pinOf(again.hamed, again.sam)]).toEqual([[{ ...before, label: "family" }], pin]);
    expect(again.world.rows.has(`${again.hamed.account}>${again.sam.account}`)).toBe(true);
  });

  it("joined twice while it waits brings back what the person had before the first, where the last is refused", async () => {
    const { world, sam, hamed } = await linked();
    const [before] = await bodies(hamed);
    hamed.sylo.disconnect();
    await joined(world, sam, hamed);
    world.now += MINUTE;
    const last = await joined(world, sam, hamed);
    expect(await waiting(hamed)).toMatchObject([{ invite: last.id }]);
    world.startOver(sam);
    hamed.sylo.connect();
    expect((await finishJoins(hamed.ctx)).notices).toHaveLength(1);
    expect(await bodies(hamed)).toEqual([before]);
  });

  it("that the Sylo's list then shows to be of a line that ended goes the same way", async () => {
    const { world, sam, hamed } = await linked();
    const old = await look(hamed, (await invite(sam)).url);
    const ended = world.lines.get(sam.account) ?? [];
    world.now += MINUTE;
    world.startOver(sam);
    await joined(world, sam, hamed);
    // a phone that has met nothing of Sam's, and gets none of the person's records
    const fresh = sideOf(world, crypto, 2);
    await saveMyCard(fresh.ctx, { name: "Hamed", creature: "bear" });
    fresh.sylo.contacts.set(sam.account, hamed.sylo.contacts.get(sam.account) ?? "");
    fresh.sylo.disconnect();
    world.now += MINUTE;
    expect(await join(fresh.ctx, old)).toMatchObject({ state: "joined", waits: true });
    // and is served the line that ended, which passes every check of the link's
    world.lines.set(sam.account, ended);
    fresh.sylo.connect();
    expect(await finishJoins(fresh.ctx)).toEqual({ notices: [{ kind: "no_longer_valid", name: "Sam", at: world.now }] });
    expect([await bodies(fresh), fresh.device.signs]).toEqual([[], []]);
    expect(world.rows.has(`${hamed.account}>${sam.account}`)).toBe(true);
  });

  it("whose place a link made later on another phone took is let go of, and takes nothing of that one with it", async () => {
    const { world, sam, hamed } = await people();
    hamed.sylo.disconnect();
    await joined(world, sam, hamed);
    // Sam starts over, and the two link again from another phone of Hamed's, which reads the list
    world.now += MINUTE;
    world.startOver(sam);
    const other = sideOf(world, crypto, 2, { records: hamed.records });
    const later = await joined(world, sam, other);
    expect(later.joined).not.toHaveProperty("waits");
    const after = await bodies(hamed);
    hamed.sylo.connect();
    expect(await finishJoins(hamed.ctx)).toEqual({ notices: [] });
    expect([await bodies(hamed), hamed.device.signs, await waiting(hamed)]).toEqual([after, [], []]);
    expect(after).toMatchObject([{ invite: later.id }]);
  });

  it("is finished by a phone alone", async () => {
    const { world, sam, hamed } = await people();
    hamed.sylo.disconnect();
    await joined(world, sam, hamed);
    const mac = sideOf(world, crypto, 2, { place: "desktop", records: hamed.records });
    expect(await finishJoins(mac.ctx)).toEqual({ notices: [] });
    expect([mac.device.signs, await waiting(hamed)]).toEqual([[], [expect.objectContaining({ account: sam.account })]]);
  });

  it("with someone blocked since links nobody, and says nothing", async () => {
    const { world, sam, hamed } = await people();
    hamed.sylo.disconnect();
    await joined(world, sam, hamed);
    world.blocks.add(`${hamed.account}>${sam.account}`);
    hamed.sylo.connect();
    expect(await finishJoins(hamed.ctx)).toEqual({ notices: [] });
    expect([hamed.device.signs, await bodies(hamed), await waiting(hamed)]).toEqual([[], [], []]);
    expect(world.calls.some((call) => call.startsWith("post_invite_undo"))).toBe(false);
  });

  it("is read back from this phone's storage only whole, and only for the account that joined it", async () => {
    const { world, sam, hamed } = await people();
    hamed.sylo.disconnect();
    await joined(world, sam, hamed);
    const [link] = await waiting(hamed);
    const kept = (await hamed.store.get("sylo.people.joining")) ?? "";
    for (const name of ["account", "invite", "key", "first", "made", "asked", "shown", "card"] as const) {
      await hamed.store.set("sylo.people.joining", JSON.stringify({ [hamed.account]: [{ ...link, [name]: undefined }] }));
      expect(await waiting(hamed), name).toEqual([]);
    }
    await hamed.store.set("sylo.people.joining", kept);
    expect(await hamed.ctx.joined.of(sam.account)).toEqual([]);
    expect(await waiting(hamed)).toEqual([link]);
  });
});

describe("a joining that a contact record holds", () => {
  it("is never read: no phone signs from it or hands a pin over, the one it names included", async () => {
    const { world, sam, hamed } = await people();
    const made = await invite(sam);
    const id = "planted";
    plant(hamed, id, {
      account: sam.account,
      invite: made.id,
      key: encodeBase64url(new Uint8Array(32).fill(7)),
      made: world.now,
      side: "redeemer",
      label: "friends",
      asked: { accepted: false, family: false, page: false },
      rev: 0,
      shown: 0,
      joining: {
        invite: made.id,
        key: encodeBase64url(new Uint8Array(32).fill(7)),
        first: encodeBase64url(firstIdOf(sam.device.me)),
        made: world.now,
        asked: world.now,
        shown: 0,
        card: { name: "Sam", creature: "owl" },
      },
    });
    expect(await bodies(hamed)).toEqual([expect.objectContaining({ account: sam.account, invite: made.id })]);
    expect((await bodies(hamed))[0]).not.toHaveProperty("joining");
    for (const phone of [hamed, sideOf(world, crypto, 2, { records: hamed.records })]) {
      expect(await finishJoins(phone.ctx)).toEqual({ notices: [] });
      expect([phone.device.signs, phone.sylo.sets]).toEqual([[], []]);
    }
    expect(hamed.records.of("contact-pin").size).toBe(0);
  });
});

describe("a removal and a link that waits", () => {
  it("queued on another device for the link before leaves the record that names the one that waits, which is finished", async () => {
    const { world, sam, hamed } = await linked();
    const desktop = sideOf(world, crypto, 2, { place: "desktop", records: hamed.records });
    const old = await contactsOf(desktop);
    hamed.records.asleep = true;
    expect(await desktop.ctx.outbox.send(endingsOf(old))).toBeGreaterThan(0);
    hamed.records.asleep = false;
    hamed.sylo.disconnect();
    const made = await joined(world, sam, hamed);
    expect(await desktop.ctx.outbox.flush()).toBe(0);
    expect(await bodies(hamed)).toMatchObject([{ invite: made.id }]);
    hamed.sylo.connect();
    expect(await finishJoins(hamed.ctx)).toEqual({ notices: [] });
    expect([(await bodies(hamed))[0]?.invite, pinOf(hamed, sam) === undefined]).toEqual([made.id, false]);
  });

  it("made while it waits is of that link, here or on another device: it is let go of with nothing signed", async () => {
    for (const where of ["here", "desktop"] as const) {
      const { world, sam, hamed } = await linked();
      hamed.sylo.disconnect();
      const made = await joined(world, sam, hamed);
      const remover = where === "here" ? hamed : sideOf(world, crypto, 2, { place: "desktop", records: hamed.records });
      const queued = endingsOf(await contactsOf(remover));
      expect(
        queued.flatMap((entry) => (entry.to === "records" && entry.op === "delete" && entry.kind === CONTACT_KIND ? [entry.link] : [])),
        where,
      ).toEqual([made.id]);
      // its part for the records waits: the phone that joined finds the record still there, and a removal under way
      hamed.records.asleep = true;
      await remover.ctx.outbox.send(queued);
      hamed.records.asleep = false;
      const signs = hamed.device.signs.length;
      hamed.sylo.connect();
      if (where === "here") {
        expect(await finishJoins(hamed.ctx), where).toEqual({ notices: [] });
        expect(await waiting(hamed), where).toEqual([]);
      }
      expect(await remover.ctx.outbox.flush(), where).toBe(0);
      expect(await finishJoins(hamed.ctx), where).toEqual({ notices: [] });
      expect([hamed.device.signs.length - signs, await bodies(hamed), await waiting(hamed)], where).toEqual([0, [], []]);
    }
  });

  it("made on another device while this phone finishes it wins: nothing is written back, signed into the records or handed over", async () => {
    const { world, sam, hamed } = await linked();
    hamed.sylo.disconnect();
    await joined(world, sam, hamed);
    hamed.sylo.connect();
    const desktop = sideOf(world, crypto, 2, { place: "desktop", records: hamed.records });
    const sets = hamed.sylo.sets.length;
    // the desktop removes Sam after this pass read the record, while it reads Sam's own
    const removing = {
      ...hamed.ctx,
      person: async (account: Uint8Array) => {
        const [record] = await contactsOf(desktop);
        expect(await removeContact(desktop.ctx, record?.id ?? "")).toEqual({ ok: true });
        return hamed.ctx.person(account);
      },
    };
    expect(await finishJoins(removing)).toEqual({ notices: [] });
    await flush();
    expect([await bodies(hamed), pinOf(hamed, sam), await waiting(hamed)]).toEqual([[], undefined, []]);
    expect(hamed.sylo.sets.slice(sets).filter((each) => each.op === "add")).toEqual([]);
    // the desktop's forget then goes as it should: the two aren't linked again
    expect(await desktop.ctx.outbox.flush()).toBe(0);
    expect(desktop.sylo.sets.filter((each) => each.list === "contacts" && each.op === "remove")).toHaveLength(1);
  });

  it("is written only over the record as the pass read it: one changed meanwhile waits for the next pass, which keeps the change", async () => {
    const { world, sam, hamed } = await linked();
    hamed.sylo.disconnect();
    await joined(world, sam, hamed);
    hamed.sylo.connect();
    const desktop = sideOf(world, crypto, 2, { place: "desktop", records: hamed.records });
    const sets = hamed.sylo.sets.length;
    const labelling = {
      ...hamed.ctx,
      person: async (account: Uint8Array) => {
        const [record] = await contactsOf(desktop);
        expect(await setLabel(desktop.ctx, record?.id ?? "", "family")).toEqual({ ok: true });
        return hamed.ctx.person(account);
      },
    };
    expect((await finishJoins(labelling)).waits).toBe("person");
    await flush();
    expect(hamed.sylo.sets.slice(sets).filter((each) => each.op === "add")).toEqual([]);
    world.now += PERSON_READ_EVERY_MS;
    expect(await finishJoins(hamed.ctx)).toEqual({ notices: [] });
    expect([(await bodies(hamed))[0]?.label, await waiting(hamed)]).toEqual(["family", []]);
  });

  it("made or blocked on the phone that joined it lets go of it there at once", async () => {
    for (const how of ["remove", "block"] as const) {
      const { world, sam, hamed } = await linked();
      hamed.sylo.disconnect();
      await joined(world, sam, hamed);
      expect(await waiting(hamed), how).toHaveLength(1);
      const [record] = await contactsOf(hamed);
      const ended = how === "remove" ? await removeContact(hamed.ctx, record?.id ?? "") : await blockContact(hamed.ctx, record?.id ?? "");
      expect([ended, await waiting(hamed)], how).toEqual([{ ok: true }, []]);
    }
  });

  it("whose forget waited for the link before keeps the two people's words once they joined again, though the new link waits", async () => {
    const { world, sam, hamed } = await linked();
    const old = await contactsOf(hamed);
    hamed.sylo.disconnect();
    const made = await joined(world, sam, hamed);
    // the same as another device's queue holds it, which never heard of the new link
    hamed.records.asleep = true;
    await hamed.ctx.outbox.send(endingsOf(old, true));
    hamed.records.asleep = false;
    hamed.sylo.connect();
    expect(await hamed.ctx.outbox.flush()).toBe(0);
    expect(hamed.sylo.sets.filter((each) => each.list === "contacts" && each.op === "remove")).toEqual([]);
    expect(await bodies(hamed)).toMatchObject([{ invite: made.id }]);
  });
});

describe("a link asked for before the contact's line started over", () => {
  it("ends at once on the inviter's side, with a word to the person, and takes nothing of the contact they have", async () => {
    const { world, sam, hamed } = await linked();
    // an invite of before, still open; the two link again on Hamed's new line, by a later one
    const old = await invite(sam);
    const look1 = await look(hamed, old.url);
    world.now += MINUTE;
    const first = world.startOver(hamed);
    await joined(world, sam, hamed);
    expect((await completeLinks(sam.ctx)).linked).toBe(1);
    await flush();
    const [before, pin, held] = [await bodies(sam), pinOf(sam, hamed), sam.sylo.contacts.get(hamed.account)];
    expect(isOf(pin?.envelope, first)).toBe(true);
    // the older one is redeemed after all, by whoever holds the old line's keys
    world.now += MINUTE;
    const redeemer = sideOf(world, crypto, 2);
    await saveMyCard(redeemer.ctx, { name: "Not Hamed", creature: "bear" });
    world.lines.set(hamed.account, [firstIdOf(redeemer.device.me), Uint8Array.of(9)]);
    expect((await join(redeemer.ctx, look1)).state).toBe("joined");
    const rows = [...world.rows];
    world.calls.splice(0);
    expect(await completeLinks(sam.ctx)).toEqual({ linked: 0, notices: [{ kind: "unchecked", at: world.now }], asleep: false });
    expect([await bodies(sam), pinOf(sam, hamed), sam.sylo.contacts.get(hamed.account)]).toEqual([before, pin, held]);
    expect([...world.rows]).toEqual(rows);
    expect(world.calls.filter((call) => /undo|delete/.test(call))).toEqual([]);
    const handled = (sam.records.bodies(INVITE_KIND) as InviteBody[]).map((each) => [each.done, each.secret]);
    expect(handled).toContainEqual(["removed", undefined]);
    expect(handled.every(([done, secret]) => done !== undefined && secret === undefined)).toBe(true);
    // and that is the end of it
    world.now += 40 * DAY_MS;
    expect(await completeLinks(sam.ctx)).toEqual({ linked: 0, notices: [], asleep: false });
    expect(await bodies(sam)).toEqual(before);
  });

  it("isn't sent at all by the person who opens it, who hears that it is no longer valid", async () => {
    const { world, sam, hamed } = await linked();
    const old = await look(hamed, (await invite(sam)).url);
    world.now += MINUTE;
    world.startOver(sam);
    await joined(world, sam, hamed);
    const before = await bodies(hamed);
    world.now += MINUTE;
    world.calls.splice(0);
    expect(await join(hamed.ctx, old)).toEqual({ state: "no_longer_valid" });
    expect(world.calls.filter((call) => call.startsWith("post_redemption"))).toEqual([]);
    expect(await bodies(hamed)).toEqual(before);
    // nor where only the Sylo knows of the new line
    const fresh = sideOf(world, crypto, 2);
    await saveMyCard(fresh.ctx, { name: "Hamed", creature: "bear" });
    fresh.sylo.contacts.set(sam.account, hamed.sylo.contacts.get(sam.account) ?? "");
    expect(await join(fresh.ctx, old)).toEqual({ state: "no_longer_valid" });
    expect(world.calls.filter((call) => call.startsWith("post_redemption"))).toEqual([]);
  });

  it("is given up on after 30 days with nothing of a contact the person has otherwise", async () => {
    const { world, sam, hamed } = await linked();
    await joined(world, sam, hamed);
    sam.device.personRefusals.set(hamed.account, "moved");
    const before = await bodies(sam);
    // the Sylo lost its pin of them: the record alone says so then
    sam.sylo.contacts.delete(hamed.account);
    world.now += 31 * DAY_MS;
    expect(await completeLinks(sam.ctx)).toEqual({ linked: 0, notices: [], asleep: false });
    expect(await bodies(sam)).toEqual(before);
    expect(world.rows.has(`${sam.account}>${hamed.account}`)).toBe(true);
    // the same where only the Sylo holds a pin of theirs, and not before that can be read
    const bare = await people();
    await joined(bare.world, bare.sam, bare.hamed);
    bare.sam.device.personRefusals.set(bare.hamed.account, "moved");
    bare.sam.sylo.contacts.set(bare.hamed.account, "");
    bare.world.now += 31 * DAY_MS;
    // no record of the invite here: what it links with isn't known, and whether the Sylo knows them isn't either
    const kept = new Map(bare.sam.records.of(INVITE_KIND));
    bare.sam.records.of(INVITE_KIND).clear();
    bare.sam.sylo.disconnect();
    expect(await completeLinks(bare.sam.ctx)).toEqual({ linked: 0, notices: [], asleep: true });
    expect(bare.world.rows.has(`${bare.sam.account}>${bare.hamed.account}`)).toBe(true);
    for (const [id, record] of kept) {
      bare.sam.records.of(INVITE_KIND).set(id, record);
    }
    bare.sam.sylo.connect();
    expect(await completeLinks(bare.sam.ctx)).toMatchObject({ linked: 0, asleep: false });
    expect(bare.world.rows.has(`${bare.sam.account}>${bare.hamed.account}`)).toBe(true);
  });
});
