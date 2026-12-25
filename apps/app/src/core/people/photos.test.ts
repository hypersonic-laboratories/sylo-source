// Photos between two linked people (the people spec, rules 61 to 63): who is owed one and when, what a reader takes and shows, and what goes
// with a link. The crypto core's own photo operations are tested in crypto/core; here they are stand-ins that bind the same things.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { describe, expect, it } from "vitest";
import { saveMyCard } from "./cards.ts";
import { completeLinks } from "./complete.ts";
import { markAsked, readContacts, updateContact } from "./contact-store.ts";
import { finishJoins } from "./finish-join.ts";
import { makeInvite } from "./invites.ts";
import { type ContactBody, type Kept, MY_PHOTO_KIND, parseMyPhoto, readKind } from "./link-records.ts";
import { forgetPhoto, setPhotoHidden, syncPhotos } from "./photo-boxes.ts";
import { PHOTO_BYTES, PhotoViews, publishPhoto, type ShownPhoto, saidYes, saveMyPhoto } from "./photos.ts";
import { join, openLink } from "./redeem.ts";
import { blockContact, removeContact } from "./removal.ts";
import { stopAllSharing } from "./stop-sharing.ts";
import { flush } from "./test-contacts.ts";
import { DAY_MS, FakeRecords, LinkWorld, type Side, sideOf } from "./test-links.ts";

const crypto = await SyloCrypto.instantiate(await loadModule(), { environment: "staging" });

const picture = (n: number, size = 12): Uint8Array => new Uint8Array(size).fill(n);
const giving = (n: number) => async (): Promise<Uint8Array> => picture(n);
const addressOf = (n: number): string => `data:image/jpeg;base64,${btoa(String.fromCharCode(...picture(n)))}`;

/** Saves a photo and sends it, as a tap does with the step after it. */
async function photo(side: Side, encode: Parameters<typeof saveMyPhoto>[1]): Promise<void> {
  expect(await saveMyPhoto(side.ctx, encode)).toEqual({ ok: true });
  while (await publishPhoto(side.ctx)) {
    // a long list goes on in further steps
  }
}

/** Reads until there is nothing more to read. */
async function readAll(side: Side): Promise<number> {
  let steps = 1;
  while ((await syncPhotos(side.ctx)).more) {
    steps += 1;
  }
  return steps;
}

async function link(inviter: Side, redeemer: Side): Promise<void> {
  const made = await makeInvite(inviter.ctx);
  if (!made.ok) {
    throw new Error(made.code);
  }
  const look = await openLink(redeemer.ctx, made.url);
  if (look.state !== "ready") {
    throw new Error(look.state);
  }
  expect((await join(redeemer.ctx, look.look)).state).toBe("joined");
  await completeLinks(inviter.ctx);
}

/** Sam invited Hamed, who joined; both have a card. */
async function linked(): Promise<{ world: LinkWorld; sam: Side; hamed: Side }> {
  const world = new LinkWorld();
  const [sam, hamed] = [sideOf(world, crypto, 1), sideOf(world, crypto, 2)];
  await saveMyCard(sam.ctx, { name: "Sam", creature: "owl" });
  await saveMyCard(hamed.ctx, { name: "Hamed", creature: "bear" });
  await link(sam, hamed);
  return { world, sam, hamed };
}

async function contactsOf(side: Side): Promise<readonly Kept<ContactBody>[]> {
  const read = await readContacts(side.device, side.ctx);
  if (!read.ok) {
    throw new Error(read.code);
  }
  return read.value;
}

async function only(side: Side): Promise<Kept<ContactBody>> {
  const [first] = await contactsOf(side);
  if (first === undefined) {
    throw new Error("no contact");
  }
  return first;
}

/** What `side` draws of its one contact, by views made anew: nothing carried over in memory. */
async function drawn(side: Side): Promise<ShownPhoto | undefined> {
  const contact = await only(side);
  return (await new PhotoViews().read(side.ctx, [contact])).get(contact.id);
}

async function accept(side: Side): Promise<void> {
  expect((await markAsked(side.ctx, (await only(side)).id, "accepted")).ok).toBe(true);
}

const puts = (world: LinkWorld, side: Side): number => world.calls.filter((each) => each === `put_contact_photos ${side.account}`).length;

describe("the person's own photo", () => {
  it("is kept with its rev, put to a contact, shown there, changed and taken away", async () => {
    const { sam, hamed } = await linked();
    await accept(sam);
    await photo(hamed, giving(1));
    expect((await only(hamed)).body.photoPut).toBe(1);
    await syncPhotos(sam.ctx);
    expect(await drawn(sam)).toEqual({ photo: addressOf(1), hidden: false });
    expect((await only(sam)).body.photoRev).toBe(1);

    await photo(hamed, giving(2));
    await syncPhotos(sam.ctx);
    expect(await drawn(sam)).toEqual({ photo: addressOf(2), hidden: false });

    await photo(hamed, undefined);
    const mine = await readKind(hamed.device, hamed.ctx.records, MY_PHOTO_KIND, parseMyPhoto);
    expect(mine.ok && mine.value.map((each) => [each.body.rev, each.body.jpeg])).toEqual([[3, undefined]]);
    await syncPhotos(sam.ctx);
    expect(await drawn(sam)).toBeUndefined();
    expect((await only(sam)).body.photoRev).toBe(3);
  });

  it("puts nothing for a person who never added one, and nothing twice", async () => {
    const { world, hamed } = await linked();
    await publishPhoto(hamed.ctx);
    await photo(hamed, undefined);
    expect(puts(world, hamed)).toBe(0);
    await photo(hamed, giving(1));
    await publishPhoto(hamed.ctx);
    expect(puts(world, hamed)).toBe(1);
  });

  it("asks for a lower quality until the clean picture fits, and refuses one that never does or can't be read", async () => {
    const { hamed } = await linked();
    const asked: number[] = [];
    const saved = await saveMyPhoto(hamed.ctx, async (quality) => {
      asked.push(quality);
      return picture(1, asked.length < 3 ? PHOTO_BYTES + 1 : PHOTO_BYTES);
    });
    expect(saved).toEqual({ ok: true });
    expect(asked).toEqual([0.85, 0.7, 0.55]);
    await publishPhoto(hamed.ctx);
    // the largest photo's record reads back
    expect((await readKind(hamed.device, hamed.ctx.records, MY_PHOTO_KIND, parseMyPhoto)).ok).toBe(true);
    expect((await only(hamed)).body.photoPut).toBe(1);
    const refused = { ok: false, code: "unreadable_photo" };
    expect(await saveMyPhoto(hamed.ctx, async () => picture(1, PHOTO_BYTES + 1))).toEqual(refused);
    expect(await saveMyPhoto(hamed.ctx, async () => new Uint8Array())).toEqual(refused);
    expect(await saveMyPhoto(hamed.ctx, async () => Promise.reject(new Error("gone")))).toEqual(refused);
  });

  it("goes on top of a change another device made meanwhile", async () => {
    const { world, sam, hamed } = await linked();
    const other = sideOf(world, crypto, 2, { records: hamed.records });
    const both = await Promise.all([saveMyPhoto(hamed.ctx, giving(1)), saveMyPhoto(other.ctx, giving(2))]);
    expect(both).toEqual([{ ok: true }, { ok: true }]);
    await publishPhoto(hamed.ctx);
    const mine = await readKind(hamed.device, hamed.ctx.records, MY_PHOTO_KIND, parseMyPhoto);
    expect(mine.ok && mine.value.map((each) => each.body.rev)).toEqual([2]);
    expect(world.photos.get(`${hamed.account}>${sam.account}`)?.rev).toBe(2);
  });

  it("neither sends nor reads on a phone whose core knows no photos, nor off a phone", async () => {
    const { world, sam, hamed } = await linked();
    hamed.device.photosKnown = false;
    expect(await saveMyPhoto(hamed.ctx, giving(1))).toEqual({ ok: false, code: "old_app" });
    await syncPhotos(hamed.ctx);
    const desktop = sideOf(world, crypto, 1, { place: "desktop", records: sam.records });
    expect((await saveMyPhoto(desktop.ctx, giving(1))).ok).toBe(false);
    await syncPhotos(desktop.ctx);
    expect(world.calls.filter((each) => each.includes("contact_photos"))).toEqual([]);
  });

  it("owes the put again after a lost answer, and waits for the next day after the day's limit", async () => {
    const { world, sam, hamed } = await linked();
    world.failing.set("put_contact_photos", 1);
    await photo(hamed, giving(1));
    expect((await only(hamed)).body.photoPut ?? 0).toBe(0);
    world.refusing.set("put_contact_photos", { code: "rate_limited", times: 1 });
    await publishPhoto(hamed.ctx);
    await publishPhoto(hamed.ctx);
    expect(puts(world, hamed)).toBe(2);
    world.now += DAY_MS;
    await publishPhoto(hamed.ctx);
    expect((await only(hamed)).body.photoPut).toBe(1);
    expect(world.photos.has(`${hamed.account}>${sam.account}`)).toBe(true);
  });

  it("isn't put again to a contact the backend has no row for until it lists one", async () => {
    const { world, sam, hamed } = await linked();
    world.rows.delete(`${hamed.account}>${sam.account}`);
    await photo(hamed, giving(1));
    await publishPhoto(hamed.ctx);
    expect(puts(world, hamed)).toBe(1);
    world.rows.add(`${hamed.account}>${sam.account}`);
    await publishPhoto(hamed.ctx);
    expect(puts(world, hamed)).toBe(2);
    expect((await only(hamed)).body.photoPut).toBe(1);
  });

  it("isn't sent while a stop of all sharing isn't finished", async () => {
    const { world, hamed } = await linked();
    expect(await saveMyPhoto(hamed.ctx, giving(1))).toEqual({ ok: true });
    world.failing.set("delete_contact", 9);
    await stopAllSharing(hamed.ctx).catch(() => undefined);
    await publishPhoto(hamed.ctx);
    expect(puts(world, hamed)).toBe(0);
  });

  it("goes under the new key while a link made again waits for its pin, never under the one given up, and isn't put again once it has it", async () => {
    const { world, sam, hamed } = await linked();
    await flush();
    const given = (await only(hamed)).body.key;
    world.now += 60_000;
    hamed.sylo.disconnect();
    await link(sam, hamed);
    expect((await only(hamed)).body.key).not.toBe(given);
    await photo(hamed, giving(1));
    expect([puts(world, hamed), (await only(hamed)).body.photoPut]).toEqual([1, 1]);
    hamed.sylo.connect();
    expect(await finishJoins(hamed.ctx)).toEqual({ notices: [] });
    expect(await publishPhoto(hamed.ctx)).toBe(false);
    expect([puts(world, hamed), (await only(hamed)).body.photoPut]).toEqual([1, 1]);
  });

  it("isn't held back for long by a clock that was wrong", async () => {
    const { world, hamed } = await linked();
    const now = world.now;
    world.now += 365 * DAY_MS;
    world.refusing.set("put_contact_photos", { code: "rate_limited", times: 1 });
    await photo(hamed, giving(1));
    world.now = now;
    await publishPhoto(hamed.ctx);
    expect((await only(hamed)).body.photoPut).toBe(1);
  });

  it("puts to more contacts than one request takes", async () => {
    const { world, hamed } = await linked();
    const first = await only(hamed);
    for (let n = 10; n < 140; n += 1) {
      const other = sideOf(world, crypto, n);
      world.rows.add(`${hamed.account}>${other.account}`);
      const body = new TextEncoder().encode(JSON.stringify({ ...first.body, account: other.account }));
      hamed.records.of("contact").set(`extra-${n}`, { version: 1, envelope: body });
    }
    await photo(hamed, giving(1));
    expect(puts(world, hamed)).toBe(6);
    expect((await contactsOf(hamed)).every((each) => each.body.photoPut === 1)).toBe(true);
  });
});

describe("the inviter's yes", () => {
  it("holds both photos back until it is given", async () => {
    const { world, sam, hamed } = await linked();
    await photo(sam, giving(1));
    await photo(hamed, giving(2));
    await syncPhotos(sam.ctx);
    expect(puts(world, sam)).toBe(0);
    expect(await drawn(sam)).toBeUndefined();
    await accept(sam);
    await publishPhoto(sam.ctx);
    expect(await drawn(sam)).toEqual({ photo: addressOf(2), hidden: false });
    await syncPhotos(hamed.ctx);
    expect(await drawn(hamed)).toEqual({ photo: addressOf(1), hidden: false });
  });

  it("comes by itself once Not them's 30 days are over", async () => {
    const { sam } = await linked();
    const { body } = await only(sam);
    expect(saidYes(body, body.made + 30 * DAY_MS)).toBe(false);
    expect(saidYes(body, body.made + 30 * DAY_MS + 1)).toBe(true);
  });
});

describe("a contact's photo", () => {
  it("is read though a card read later was numbered above it", async () => {
    const { sam, hamed } = await linked();
    await accept(sam);
    await photo(hamed, giving(1));
    await saveMyCard(hamed.ctx, { name: "Hamed B", creature: "bear" });
    await completeLinks(sam.ctx);
    await syncPhotos(sam.ctx);
    expect((await drawn(sam))?.photo).toBe(addressOf(1));
  });

  it("is kept until its link completes here, then shown", async () => {
    const world = new LinkWorld();
    const [sam, hamed] = [sideOf(world, crypto, 1), sideOf(world, crypto, 2)];
    await saveMyCard(sam.ctx, { name: "Sam", creature: "owl" });
    await saveMyCard(hamed.ctx, { name: "Hamed", creature: "bear" });
    const made = await makeInvite(sam.ctx);
    const look = await openLink(hamed.ctx, made.ok ? made.url : "");
    if (look.state !== "ready") {
      throw new Error(look.state);
    }
    await join(hamed.ctx, look.look);
    await photo(hamed, giving(1));
    // Sam's phone reads the box before it completed the link
    await syncPhotos(sam.ctx);
    expect(sam.place.shelf.get(hamed.account)?.waiting?.rev).toBe(1);
    await completeLinks(sam.ctx);
    await accept(sam);
    await syncPhotos(sam.ctx);
    expect(sam.place.shelf.get(hamed.account)?.waiting).toBeUndefined();
    expect((await drawn(sam))?.photo).toBe(addressOf(1));
  });

  it("isn't replaced by an older one the backend serves again, nor by one that doesn't open", async () => {
    const { world, sam, hamed } = await linked();
    await accept(sam);
    await photo(hamed, giving(1));
    const pair = `${hamed.account}>${sam.account}`;
    const old = world.photos.get(pair);
    await photo(hamed, giving(2));
    await syncPhotos(sam.ctx);
    if (old === undefined) {
      throw new Error("no box");
    }
    world.photos.set(pair, { ...old, seq: 90 });
    await syncPhotos(sam.ctx);
    expect((await drawn(sam))?.photo).toBe(addressOf(2));
    // the old box under a higher number: the number is bound, so it doesn't open
    world.photos.set(pair, { ...old, rev: 9, seq: 91 });
    await syncPhotos(sam.ctx);
    expect((await drawn(sam))?.photo).toBe(addressOf(2));
    expect((await only(sam)).body.photoRev).toBe(2);
  });

  it("starts again under the key of a link made again", async () => {
    const { world, sam, hamed } = await linked();
    await accept(sam);
    await photo(hamed, giving(1));
    await photo(hamed, giving(2));
    await syncPhotos(sam.ctx);
    world.now += 1000;
    expect(await removeContact(sam.ctx, (await only(sam)).id)).toEqual({ ok: true });
    expect(sam.place.shelf.get(hamed.account)).toBeUndefined();
    await link(sam, hamed);
    expect(world.photos.size).toBe(0);
    await accept(sam);
    expect((await only(hamed)).body.photoPut ?? 0).toBe(0);
    await publishPhoto(hamed.ctx);
    await syncPhotos(sam.ctx);
    expect((await drawn(sam))?.photo).toBe(addressOf(2));
  });

  it("is read again after the cache was cleared, and after one box alone was lost, once a day", async () => {
    const { world, sam, hamed } = await linked();
    await accept(sam);
    await photo(hamed, giving(1));
    await syncPhotos(sam.ctx);
    sam.place.wipe();
    // the first read after it is offline: the next one still finds it
    world.failing.set("list_contact_photos", 1);
    await readAll(sam);
    expect(await drawn(sam)).toBeUndefined();
    await readAll(sam);
    expect((await drawn(sam))?.photo).toBe(addressOf(1));
    sam.place.shelf.drop(hamed.account);
    world.failing.set("list_contact_photos", 0);
    await syncPhotos(sam.ctx);
    world.failing.set("list_contact_photos", 1);
    await syncPhotos(sam.ctx);
    // begun again, and not ended by the answer that didn't come
    await readAll(sam);
    expect((await drawn(sam))?.photo).toBe(addressOf(1));
    sam.place.shelf.drop(hamed.account);
    await readAll(sam);
    expect(await drawn(sam)).toBeUndefined();
    world.now += DAY_MS;
    await readAll(sam);
    expect((await drawn(sam))?.photo).toBe(addressOf(1));
  });

  it("is read again where the phone couldn't keep it, and an older one isn't drawn meanwhile", async () => {
    const { world, sam, hamed } = await linked();
    await accept(sam);
    await photo(hamed, giving(1));
    await syncPhotos(sam.ctx);
    await photo(hamed, undefined);
    sam.place.full = true;
    await syncPhotos(sam.ctx);
    // known to be replaced, though nothing could be written
    expect((await only(sam)).body.photoRev).toBe(2);
    expect(await drawn(sam)).toBeUndefined();
    const lists = world.calls.length;
    sam.place.full = false;
    await syncPhotos(sam.ctx);
    // left alone for a while
    expect(world.calls.length).toBe(lists);
    world.now += 600_000;
    await photo(hamed, giving(3));
    await readAll(sam);
    sam.place.restart();
    expect((await drawn(sam))?.photo).toBe(addressOf(3));
  });

  it("isn't drawn once another of the person's phones saw it replaced", async () => {
    const { world, sam, hamed } = await linked();
    await accept(sam);
    await photo(hamed, giving(1));
    await syncPhotos(sam.ctx);
    await photo(hamed, undefined);
    await syncPhotos(sideOf(world, crypto, 1, { records: sam.records }).ctx);
    expect(await drawn(sam)).toBeUndefined();
  });

  it("is found again where only what is held of it was lost", async () => {
    const { sam, hamed } = await linked();
    await accept(sam);
    await photo(hamed, giving(1));
    await syncPhotos(sam.ctx);
    sam.place.shelf.setState({ after: 0, held: {} });
    await syncPhotos(sam.ctx);
    expect((await drawn(sam))?.photo).toBe(addressOf(1));
  });

  it("is drawn where the box was kept and the app stopped before it noted so", async () => {
    const { world, sam, hamed } = await linked();
    await accept(sam);
    await photo(hamed, giving(1));
    await syncPhotos(sam.ctx);
    const before = sam.place.shelf.state();
    await photo(hamed, giving(2));
    await syncPhotos(sam.ctx);
    // the note goes back to what it was, as if it was never written; another phone has the newer photo in the record
    sam.place.shelf.setState(before);
    sam.place.restart();
    expect(world.photos.size).toBe(1);
    expect(await drawn(sam)).toBeUndefined();
    await readAll(sam);
    expect((await drawn(sam))?.photo).toBe(addressOf(2));
  });

  it("is drawn where a box that waited was opened and the app stopped before it noted so", async () => {
    const { sam, hamed } = await linked();
    await accept(sam);
    await photo(hamed, giving(1));
    await syncPhotos(sam.ctx);
    const { after } = sam.place.shelf.state();
    // the note still says that it waits, as before its link was complete
    sam.place.shelf.setState({ after, held: { [hamed.account]: { waiting: { at: sam.ctx.now() } } } });
    sam.place.restart();
    await syncPhotos(sam.ctx);
    expect((await drawn(sam))?.photo).toBe(addressOf(1));
  });

  it("is read no further from a backend that names a next page and gives nothing new", async () => {
    const { sam } = await linked();
    const { listPhotos } = sam.ctx.routes;
    sam.ctx.routes.listPhotos = async (after) => {
      const read = await listPhotos(after);
      return read.ok ? { ok: true, value: { photos: [{ from: sam.account, rev: 1, photo: new Uint8Array(3), seq: 0 }], next: 0 } } : read;
    };
    expect((await syncPhotos(sam.ctx)).more).toBe(false);
  });

  it("of more than a hundred contacts at once is read and noted, in steps", async () => {
    const { world, sam, hamed } = await linked();
    const [mine] = await contactsOf(sam);
    await photo(hamed, giving(1));
    const box = world.photos.get(`${hamed.account}>${sam.account}`);
    if (mine === undefined || box === undefined) {
      throw new Error("no contact");
    }
    for (let n = 10; n < 130; n += 1) {
      const other = sideOf(world, crypto, n);
      world.rows.add(`${sam.account}>${other.account}`);
      const body = { ...mine.body, account: other.account, asked: { ...mine.body.asked, accepted: true } };
      sam.records.of("contact").set(`extra-${n}`, { version: 1, envelope: new TextEncoder().encode(JSON.stringify(body)) });
      const text = new TextDecoder().decode(box.photo).replace(hamed.account, other.account);
      world.photos.set(`${other.account}>${sam.account}`, { rev: 1, photo: new TextEncoder().encode(text), seq: 100 + n });
    }
    const changes: number[] = [];
    const { changeset } = sam.records;
    sam.records.changeset = (sent) => {
      changes.push(sent.length);
      return changeset(sent);
    };
    expect(await readAll(sam)).toBe(2);
    expect((await contactsOf(sam)).every((each) => each.body.photoRev === 1)).toBe(true);
    expect(Math.max(...changes)).toBeLessThanOrEqual(100);
  });

  it("asks nothing of the shelf or the store when nothing is new, a box that never opens included", async () => {
    const { world, sam, hamed } = await linked();
    await accept(sam);
    world.photos.set(`${hamed.account}>${sam.account}`, { rev: 1, photo: new TextEncoder().encode('{"rev":1}'), seq: 50 });
    await syncPhotos(sam.ctx);
    const before = sam.place.shelf.get(hamed.account);
    sam.place.shelf.get = () => {
      throw new Error("opened");
    };
    sam.store.set = () => Promise.reject(new Error("written"));
    expect(await syncPhotos(sam.ctx)).toEqual({ more: false, changed: false });
    expect(before?.waiting?.rev).toBe(1);
  });

  it("never fails the removal of its contact", async () => {
    const { sam, hamed } = await linked();
    await setPhotoHidden(sam.ctx, (await only(sam)).id, true);
    sam.store.set = () => Promise.reject(new Error("keychain"));
    await expect(forgetPhoto(sam.ctx, hamed.account)).resolves.toBeUndefined();
  });

  it("isn't read while the device's cache is closed, so nothing is passed over", async () => {
    const { sam, hamed } = await linked();
    await accept(sam);
    await photo(hamed, giving(1));
    sam.place.isOpen = false;
    await syncPhotos(sam.ctx);
    sam.place.isOpen = true;
    await syncPhotos(sam.ctx);
    expect((await drawn(sam))?.photo).toBe(addressOf(1));
  });

  it("is read by each of the person's phones for itself", async () => {
    const { world, sam, hamed } = await linked();
    await accept(sam);
    await photo(hamed, giving(1));
    await syncPhotos(sam.ctx);
    const second = sideOf(world, crypto, 1, { records: sam.records });
    await syncPhotos(second.ctx);
    expect((await drawn(second))?.photo).toBe(addressOf(1));
  });

  it("can be hidden and shown again, and stays hidden where an older app wrote the record without the choice", async () => {
    const { sam, hamed } = await linked();
    await accept(sam);
    await photo(hamed, giving(1));
    await syncPhotos(sam.ctx);
    const { id } = await only(sam);
    expect(await setPhotoHidden(sam.ctx, id, true)).toEqual({ ok: true });
    expect(await drawn(sam)).toEqual({ hidden: true });
    await updateContact(sam.ctx, id, ({ hidePhoto: _dropped, ...body }) => body);
    expect(await drawn(sam)).toEqual({ hidden: true });
    await syncPhotos(sam.ctx);
    expect((await only(sam)).body.hidePhoto).toBe(true);
    await setPhotoHidden(sam.ctx, id, false);
    expect(await drawn(sam)).toEqual({ photo: addressOf(1), hidden: false });
  });

  it("follows the other phone's choice to show it again, whatever an older app then leaves out", async () => {
    const { world, sam } = await linked();
    const second = sideOf(world, crypto, 1, { records: sam.records });
    const { id } = await only(sam);
    await setPhotoHidden(sam.ctx, id, true);
    await setPhotoHidden(second.ctx, id, false);
    await syncPhotos(sam.ctx);
    await updateContact(sam.ctx, id, ({ hidePhoto: _dropped, ...body }) => body);
    await syncPhotos(sam.ctx);
    expect((await only(sam)).body.hidePhoto).toBeUndefined();
  });

  it("goes from this device when the contact is blocked", async () => {
    const { sam, hamed } = await linked();
    await accept(sam);
    await photo(hamed, giving(1));
    await syncPhotos(sam.ctx);
    expect((await blockContact(sam.ctx, (await only(sam)).id)).ok).toBe(true);
    expect(sam.place.shelf.has(hamed.account)).toBe(false);
  });

  it("goes from the person's other phone once the contact's record is gone", async () => {
    const records = new FakeRecords();
    const world = new LinkWorld();
    const [sam, hamed] = [sideOf(world, crypto, 1, { records }), sideOf(world, crypto, 2)];
    await saveMyCard(sam.ctx, { name: "Sam", creature: "owl" });
    await saveMyCard(hamed.ctx, { name: "Hamed", creature: "bear" });
    await link(sam, hamed);
    await accept(sam);
    await photo(hamed, giving(1));
    const second = sideOf(world, crypto, 1, { records });
    await syncPhotos(second.ctx);
    expect(second.place.shelf.has(hamed.account)).toBe(true);
    await removeContact(sam.ctx, (await only(sam)).id);
    await syncPhotos(second.ctx);
    expect(second.place.shelf.has(hamed.account)).toBe(false);
  });
});
