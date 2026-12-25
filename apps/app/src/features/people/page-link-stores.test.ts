// The Mepedia links over the real People object (core/people/people.ts) and its stand-in world (core/people/test-links.ts): the one-time
// offer asked once (Yes links, Not this one moves on, Skip and the last Not this one mark it asked), the picker's link from a contact's page,
// Unlink from either side (the contact's page and the chip on the person page), and removing the contact, which leaves the page as it was.
// The other side is never told: nothing of a link reaches the backend or the other person.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { describe, expect, it } from "vitest";
import { saveMyCard } from "@/core/people/cards";
import { makeInvite } from "@/core/people/invites";
import { createPeople, type People, type PeopleContact, type PeopleInput } from "@/core/people/people";
import { join, openLink } from "@/core/people/redeem";
import { flush } from "@/core/people/test-contacts";
import { LinkWorld, type Side, sideOf } from "@/core/people/test-links";
import { contactOfPage, joinOffer, nextOffer, type PageLike, personPages } from "./page-link";
import { createPageChip, createPageOffer } from "./page-link-stores";
import { createContactPage } from "./people-stores";

const crypto = await SyloCrypto.instantiate(await loadModule(), { environment: "staging" });

function peopleOf(side: Side, more: Partial<PeopleInput> = {}): People {
  const people = createPeople({
    enabled: true,
    place: side.ctx.place,
    device: side.ctx.device,
    reader: side.ctx.reader,
    routes: side.ctx.routes,
    blocks: side.ctx.blocks,
    records: side.ctx.records,
    person: side.ctx.person,
    firstId: side.ctx.firstId,
    furthest: side.ctx.furthest,
    store: side.store,
    linkHost: side.ctx.linkHost,
    client: () => side.client,
    chat: side.sylo,
    now: side.ctx.now,
    ...more,
  });
  if (people === undefined) throw new Error("off");
  return people;
}

/** Sam invites Hamed and Hamed joins: Hamed has Sam as a contact. */
async function linked() {
  const world = new LinkWorld();
  const sam = sideOf(world, crypto, 1);
  const hamed = sideOf(world, crypto, 2);
  await saveMyCard(sam.ctx, { name: "Sam Lee", creature: "owl" });
  await saveMyCard(hamed.ctx, { name: "Hamed", creature: "bear" });
  const made = await makeInvite(sam.ctx);
  if (!made.ok) throw new Error(made.code);
  const look = await openLink(hamed.ctx, made.url);
  if (look.state !== "ready") throw new Error(look.state);
  expect((await join(hamed.ctx, look.look)).state).toBe("joined");
  return { world, sam, hamed, people: peopleOf(hamed) };
}

/** Hamed's Mepedia: three Sam pages, a page that isn't a person, and his own. Frozen: nothing here may change it. */
const MEPEDIA: readonly PageLike[] = Object.freeze([
  { id: "you", kind: "person", name: "Hamed", at: 1 },
  { id: "s-1", kind: "person", name: "Sam Lee", at: 30 },
  { id: "s-2", kind: "person", name: "Sam Park", at: 20 },
  { id: "s-3", kind: "person", name: "sám", at: 10 },
  { id: "s-4", kind: "org", name: "Sam's Diner", at: 40 },
]);
const PAGES = personPages(MEPEDIA, "you");
const SNAPSHOT = JSON.stringify(MEPEDIA);

async function onlyContact(people: People): Promise<PeopleContact> {
  const view = await people.load();
  const found = view.state === "ready" ? view.contacts[0] : undefined;
  if (found === undefined) throw new Error("no contact");
  return found;
}

describe("the one-time offer", () => {
  it("links the page on Yes and is never made again", async () => {
    const { world, people } = await linked();
    const sam = await onlyContact(people);
    const offer = nextOffer([sam], PAGES);
    expect(offer?.candidates.map((each) => each.name)).toEqual(["Sam Lee", "Sam Park", "sám"]);
    const said: string[] = [];
    const store = createPageOffer(people, sam.id, offer?.candidates ?? [], { say: (text) => void said.push(text) });
    await store.getState().yes();
    expect(store.getState()).toMatchObject({ done: true, busy: false, error: undefined });
    const after = await onlyContact(people);
    expect(after.page).toBe(PAGES.find((each) => each.name === "Sam Lee")?.ref);
    expect(after.asked.page).toBe(true);
    expect(nextOffer([after], PAGES)).toBeUndefined();
    expect(said).toEqual(["Linked to your Sam Lee page"]);
    // nothing of it reached the backend: the link is the person's own record
    expect(world.calls.some((each) => /page/i.test(each))).toBe(false);
  });

  it("moves to the next page on Not this one, and after the last marks it asked with nothing linked", async () => {
    const { people } = await linked();
    const sam = await onlyContact(people);
    const candidates = nextOffer([sam], PAGES)?.candidates ?? [];
    const store = createPageOffer(people, sam.id, candidates);
    await store.getState().notThis();
    expect(store.getState()).toMatchObject({ at: 1, done: false });
    await store.getState().notThis();
    expect(store.getState().at).toBe(2);
    await store.getState().notThis();
    expect(store.getState().done).toBe(true);
    const after = await onlyContact(people);
    expect(after.page).toBeUndefined();
    expect(after.asked.page).toBe(true);
    expect(nextOffer([after], PAGES)).toBeUndefined();
  });

  it("marks it asked on Skip, and Yes on a later page links that one", async () => {
    const { people } = await linked();
    const sam = await onlyContact(people);
    const skip = createPageOffer(people, sam.id, PAGES.slice(0, 2));
    await skip.getState().skip();
    expect((await onlyContact(people)).asked.page).toBe(true);
    expect((await onlyContact(people)).page).toBeUndefined();

    const again = await linked();
    const other = await onlyContact(again.people);
    const candidates = nextOffer([other], PAGES)?.candidates ?? [];
    const store = createPageOffer(again.people, other.id, candidates);
    await store.getState().notThis();
    await store.getState().yes();
    expect((await onlyContact(again.people)).page).toBe(candidates[1]?.ref);
  });

  it("says why a link didn't go through, and keeps the question", async () => {
    const { people } = await linked();
    const sam = await onlyContact(people);
    const failing: People = { ...people, linkPage: async () => ({ ok: false, code: "network" }), markAsked: people.markAsked.bind(people) };
    const store = createPageOffer(failing, sam.id, PAGES.slice(0, 1));
    await store.getState().yes();
    expect(store.getState()).toMatchObject({ done: false, busy: false, error: "Can’t reach Sylo. Check your connection and try again." });
    expect((await onlyContact(people)).asked.page).toBe(false);
  });
});

describe("the offer after joining", () => {
  it("never offers a page another contact already has, read from every contact once the join is done", async () => {
    const { world, hamed, people } = await linked();
    const lee = await onlyContact(people);
    // Sam Lee is linked to the Sam Lee page; then Hamed joins Sam Park, whose name matches it too
    expect((await people.linkPage(lee.id, PAGES.find((each) => each.name === "Sam Lee")?.ref)).ok).toBe(true);
    const park = sideOf(world, crypto, 3);
    await saveMyCard(park.ctx, { name: "Sam Park", creature: "fox" });
    const made = await makeInvite(park.ctx);
    if (!made.ok) throw new Error(made.code);
    const look = await openLink(hamed.ctx, made.url);
    if (look.state !== "ready") throw new Error(look.state);
    const joined = await people.join(look.look);
    if (joined.state !== "joined") throw new Error(joined.state);
    // before the read: nothing
    expect(joinOffer(joined.contact, PAGES, undefined)).toEqual([]);
    const offered = joinOffer(joined.contact, PAGES, await people.contacts()).map((each) => each.name);
    expect(offered).toEqual(["Sam Park", "sám"]);
    expect(offered).toHaveLength(2);
    expect(offered).not.toContain("Sam Lee");
  });
});

describe("the chip's read", () => {
  it("reads the contacts alone, and again only when a step that may change them ran", async () => {
    const { people } = await linked();
    let loads = 0;
    let reads = 0;
    const load = people.load.bind(people);
    const contacts = people.contacts.bind(people);
    const watched: People = new Proxy(people, {
      get(target, key) {
        if (key === "load") return () => ((loads += 1), load());
        if (key === "contacts") return () => ((reads += 1), contacts());
        const value = Reflect.get(target, key, target) as unknown;
        return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
      },
    });
    const chip = createPageChip(watched);
    const stop = chip.getState().start();
    await flush(200);
    expect(reads).toBe(1);
    // the person's own card changed: no contact did, so nothing is read again
    await people.saveMyCard({ name: "Hamed H", creature: "bear" });
    await flush(200);
    expect(reads).toBe(1);
    // a page linked: read again
    const sam = await onlyContact(people);
    await people.linkPage(sam.id, PAGES[0]?.ref);
    await flush(200);
    expect(reads).toBe(2);
    expect(loads).toBe(0);
    stop();
  });
});

describe("a contact's page and the person page", () => {
  it("links a page from the picker, unlinks it from the chip, links again and unlinks from the contact's page", async () => {
    const { people } = await linked();
    const sam = await onlyContact(people);
    const page = createContactPage(people, sam.id);
    const stop = page.getState().start();
    await flush(200);
    page.getState().pick(true);
    expect(page.getState().picking).toBe(true);
    const park = PAGES.find((each) => each.name === "Sam Park");
    await page.getState().linkPage(park?.ref, park?.name);
    expect(page.getState()).toMatchObject({ picking: false, busy: undefined, error: undefined });
    let read = await onlyContact(people);
    expect(read.page).toBe(park?.ref);
    // linked by hand: the offer isn't made for them afterwards, even once unlinked
    expect(read.asked.page).toBe(true);

    // the chip on the Sam Park page names Sam, and its Unlink takes the link away
    const chip = createPageChip(people);
    const stopChip = chip.getState().start();
    await flush(200);
    const view = chip.getState().read;
    expect(contactOfPage(view?.state === "ready" ? view.contacts : [], park?.ref)?.name).toBe("Sam Lee");
    await chip.getState().unlink(sam.id);
    await flush(200);
    const after = chip.getState().read;
    expect(contactOfPage(after?.state === "ready" ? after.contacts : [], park?.ref)).toBeUndefined();
    read = await onlyContact(people);
    expect(read.page).toBeUndefined();
    expect(nextOffer([read], PAGES)).toBeUndefined();

    await page.getState().linkPage(park?.ref, park?.name);
    await page.getState().linkPage(undefined);
    expect((await onlyContact(people)).page).toBeUndefined();
    stopChip();
    stop();
    expect(JSON.stringify(MEPEDIA)).toBe(SNAPSHOT);
  });

  it("removing the contact leaves the page: only the link goes", async () => {
    const { people } = await linked();
    const sam = await onlyContact(people);
    const lee = PAGES[0];
    expect((await people.linkPage(sam.id, lee?.ref)).ok).toBe(true);
    const page = createContactPage(people, sam.id);
    const stop = page.getState().start();
    await flush(200);
    await page.getState().confirm("remove", "Sam Lee");
    expect(page.getState().left).toBe(true);
    const view = await people.load();
    expect(view.state === "ready" ? view.contacts : undefined).toEqual([]);
    expect(contactOfPage(view.state === "ready" ? view.contacts : [], lee?.ref)).toBeUndefined();
    // Mepedia's pages are as they were, Sam Lee's among them
    expect(JSON.stringify(MEPEDIA)).toBe(SNAPSHOT);
    expect(personPages(MEPEDIA, "you").map((each) => each.ref)).toEqual(PAGES.map((each) => each.ref));
    stop();
  });

  it("changes nothing on a web device: Unlink is refused, and said", async () => {
    const { hamed, people } = await linked();
    const sam = await onlyContact(people);
    expect((await people.linkPage(sam.id, PAGES[0]?.ref)).ok).toBe(true);
    const web = sideOf(new LinkWorld(), crypto, 2, { place: "web", records: hamed.records });
    const webPeople = peopleOf(web);
    const said: string[] = [];
    const chip = createPageChip(webPeople, { say: (text) => void said.push(text) });
    const stop = chip.getState().start();
    await chip.getState().unlink(sam.id);
    expect(chip.getState().error).toBe("Change this on your phone or computer.");
    expect(said).toEqual(["Change this on your phone or computer."]);
    expect((await onlyContact(people)).page).toBe(PAGES[0]?.ref);
    stop();
  });
});
