// The People pages' stores over the real People object (core/people/people.ts) and its stand-in world (core/people/test-links.ts): what each
// page does when the person acts, and that nothing changes after a page closed.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { describe, expect, it } from "vitest";
import { saveMyCard } from "@/core/people/cards";
import { makeInvite } from "@/core/people/invites";
import { createPeople, type People, type PeopleInput } from "@/core/people/people";
import { join, openLink } from "@/core/people/redeem";
import { flush } from "@/core/people/test-contacts";
import { FakeRecords, LinkWorld, type Side, sideOf } from "@/core/people/test-links";
import { createCardPage, createContactPage, createPeoplePage, shownBirthday } from "./people-stores";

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
    store: side.store,
    linkHost: side.ctx.linkHost,
    client: () => side.client,
    chat: side.sylo,
    now: side.ctx.now,
    ...more,
  });
  if (people === undefined) {
    throw new Error("off");
  }
  return people;
}

/** Sam invites Hamed and Hamed joins: each side has the other as a contact once Sam's side completes the link. */
async function linked(options: { readonly records?: FakeRecords } = {}) {
  const world = new LinkWorld();
  const sam = sideOf(world, crypto, 1);
  const hamed = sideOf(world, crypto, 2, options);
  await saveMyCard(sam.ctx, { name: "Sam", creature: "owl" });
  await saveMyCard(hamed.ctx, { name: "Hamed", creature: "bear" });
  const made = await makeInvite(sam.ctx);
  if (!made.ok) throw new Error(made.code);
  const look = await openLink(hamed.ctx, made.url);
  if (look.state !== "ready") throw new Error(look.state);
  expect((await join(hamed.ctx, look.look)).state).toBe("joined");
  return { world, sam, hamed };
}

async function contactId(people: People): Promise<string> {
  const view = await people.load();
  return view.state === "ready" ? (view.contacts[0]?.id ?? "") : "";
}

describe("the People page", () => {
  it("shows the notices once and lets them go as the page closes", async () => {
    const { sam, hamed } = await linked();
    const samsPeople = peopleOf(sam);
    samsPeople.start();
    await flush(400);
    expect(await samsPeople.notThem(await contactId(samsPeople))).toEqual({ ok: true });
    const people = peopleOf(hamed);
    people.start();
    await flush(400);
    const page = createPeoplePage(people, { share: async () => undefined });
    const stop = page.getState().start();
    await flush(200);
    const view = page.getState().view;
    expect(view?.state === "ready" ? view.notices.map((each) => [each.kind, each.name]) : []).toEqual([["no_longer_valid", "Sam"]]);
    stop();
    await flush(200);
    const after = await people.load();
    expect(after.state === "ready" && after.notices).toEqual([]);
  });

  it("asks for the card first, then makes an invite and hands its link with a short line to the share sheet alone", async () => {
    const world = new LinkWorld();
    const sam = sideOf(world, crypto, 1);
    const people = peopleOf(sam);
    const shared: string[][] = [];
    const page = createPeoplePage(people, { share: async (url, line) => void shared.push([line, url]) });
    const stop = page.getState().start();
    await flush(200);
    await page.getState().invite();
    // no card: the sheet that leads to My card, and nothing made
    expect(shared).toEqual([]);
    expect(page.getState().acts).toMatchObject({ inviteStep: "card", inviteError: undefined });
    expect(world.calls.filter((each) => each.startsWith("post_invite "))).toEqual([]);
    page.getState().closeStep();
    expect(page.getState().acts.inviteStep).toBeUndefined();
    // the card saved through My card: the page hears it
    await people.saveMyCard({ name: "Sam", creature: "owl" });
    await flush(200);
    await page.getState().invite();
    expect(shared).toHaveLength(1);
    expect(shared[0]?.[0]).toBe("Join me on Sylo");
    expect(shared[0]?.[1]).toMatch(/^https:\/\//);
    expect(page.getState().acts).toMatchObject({ inviting: false, inviteError: undefined, inviteStep: undefined });
    stop();
  });

  it("opens the Terms sheet for an invite refused terms_required, and makes it once they're agreed", async () => {
    const world = new LinkWorld();
    const sam = sideOf(world, crypto, 1);
    await saveMyCard(sam.ctx, { name: "Sam", creature: "owl" });
    const people = peopleOf(sam);
    const shared: string[] = [];
    let agreed = 0;
    const page = createPeoplePage(people, {
      share: async (url) => void shared.push(url),
      acceptTerms: async () => {
        agreed += 1;
        return true;
      },
    });
    const stop = page.getState().start();
    await flush(200);
    world.refusing.set("post_invite", { code: "terms_required", times: 1 });
    await page.getState().invite();
    expect(page.getState().acts).toMatchObject({ inviteStep: "terms", inviteError: undefined });
    expect(shared).toEqual([]);
    await page.getState().termsContinue();
    expect(agreed).toBe(1);
    expect(shared).toHaveLength(1);
    expect(page.getState().acts.inviteStep).toBeUndefined();
    stop();
  });

  it("says why an invite wasn't made, in words", async () => {
    const world = new LinkWorld();
    const sam = sideOf(world, crypto, 1);
    await saveMyCard(sam.ctx, { name: "Sam", creature: "owl" });
    const said: string[] = [];
    const page = createPeoplePage(peopleOf(sam), { share: async () => undefined, say: (text) => void said.push(text) });
    const stop = page.getState().start();
    await flush(200);
    world.refusing.set("post_invite", { code: "rate_limited", times: 1 });
    await page.getState().invite();
    expect(page.getState().acts.inviteError).toBe("You’ve made a lot of invites today. Try again tomorrow.");
    expect(said).toEqual([page.getState().acts.inviteError]);
    stop();
  });

  it("changes nothing after the page closed: a read or an answer that comes later is dropped", async () => {
    const { hamed } = await linked();
    const people = peopleOf(hamed);
    const page = createPeoplePage(people, { share: async () => undefined });
    const stop = page.getState().start();
    stop();
    await flush(400);
    expect(page.getState().view).toBeUndefined();
    // and nothing told later reaches it
    await people.setLabel(await contactId(people), "family");
    await flush(200);
    expect(page.getState().view).toBeUndefined();
  });
});

describe("a contact's page", () => {
  it("shows a new label at once, and puts it back with the reason when the change fails", async () => {
    const records = new FakeRecords();
    const { hamed } = await linked({ records });
    const people = peopleOf(hamed);
    const id = await contactId(people);
    const page = createContactPage(people, id);
    const stop = page.getState().start();
    await flush(200);
    records.asleep = true;
    const changing = page.getState().setLabel("family");
    expect(page.getState()).toMatchObject({ label: "family", busy: "label" });
    await changing;
    expect(page.getState()).toMatchObject({ label: undefined, busy: undefined, error: "That didn’t go through. Try again in a moment." });
    records.asleep = false;
    await page.getState().setLabel("trusted");
    await flush(200);
    const view = page.getState().view;
    expect(page.getState().error).toBeUndefined();
    expect(view?.state === "ready" ? view.contacts.find((each) => each.id === id)?.label : undefined).toBe("trusted");
    stop();
  });

  it("clears busy and says why when a change throws", async () => {
    const { hamed } = await linked();
    const people = peopleOf(hamed);
    const id = await contactId(people);
    const throwing: People = {
      ...people,
      subscribe: people.subscribe.bind(people),
      load: people.load.bind(people),
      safetyCode: people.safetyCode.bind(people),
      block: () => Promise.reject(new Error("boom")),
    };
    const page = createContactPage(throwing, id);
    const stop = page.getState().start();
    await page.getState().confirm("block", "Sam");
    expect(page.getState()).toMatchObject({ busy: undefined, left: false, error: "That didn’t go through. Try again in a moment." });
    stop();
  });

  it("blocks after the yes and leaves; the contact is gone from the list", async () => {
    const { hamed } = await linked();
    const people = peopleOf(hamed);
    const id = await contactId(people);
    const page = createContactPage(people, id);
    const stop = page.getState().start();
    page.getState().ask("block");
    await page.getState().confirm("block", "Sam");
    expect(page.getState()).toMatchObject({ left: true, confirming: undefined });
    expect(await contactId(people)).toBe("");
    expect([...(await people.blockedNames()).values()].map((each) => each.name)).toEqual(["Sam"]);
    stop();
  });

  it("reads the safety code once the contact is there, and nothing after the page closed", async () => {
    const { hamed } = await linked();
    const people = peopleOf(hamed);
    const id = await contactId(people);
    const page = createContactPage(people, id);
    const stop = page.getState().start();
    await flush(400);
    expect(page.getState().code).toBeDefined();
    const closed = createContactPage(people, id);
    closed.getState().start()();
    await flush(400);
    expect(closed.getState()).toMatchObject({ view: undefined, code: undefined });
    stop();
  });
});

describe("My card", () => {
  it("fills the name from the profile until the person types, keeps their typing when the card read ends, and saves with the birthday", async () => {
    const world = new LinkWorld();
    const hamed = sideOf(world, crypto, 2);
    const people = peopleOf(hamed);
    const page = createCardPage(people);
    const stop = page.getState().start();
    page.getState().profile(undefined, "fox");
    // the profile's name comes later
    page.getState().profile("Hamed", "fox");
    expect(page.getState().form).toMatchObject({ name: "Hamed", creature: "fox" });
    page.getState().change({ ...page.getState().form, name: "Hami" });
    page.getState().profile("Hamed K", "fox");
    expect(page.getState().form.name).toBe("Hami");
    await flush(200);
    page.getState().heard({ ready: true, value: "--09-21" });
    page.getState().change({ ...page.getState().form, shareBirthday: true });
    await page.getState().save();
    expect(page.getState()).toMatchObject({ saved: true, saving: false, error: undefined });
    expect(await people.myCard()).toMatchObject({ name: "Hami", creature: "fox", birthday: "09-21" });
    stop();
  });

  it("keeps what the person typed when the card read finishes after", async () => {
    const world = new LinkWorld();
    const hamed = sideOf(world, crypto, 2);
    await saveMyCard(hamed.ctx, { name: "Hamed", creature: "bear" });
    const page = createCardPage(peopleOf(hamed));
    const stop = page.getState().start();
    page.getState().change({ ...page.getState().form, name: "H" });
    await flush(200);
    expect(page.getState().form).toMatchObject({ name: "H", creature: "bear" });
    stop();
  });

  it("asks for a name before saving", async () => {
    const world = new LinkWorld();
    const page = createCardPage(peopleOf(sideOf(world, crypto, 2)));
    const stop = page.getState().start();
    await flush(200);
    await page.getState().save();
    expect(page.getState()).toMatchObject({ saved: false, nameError: "Add your name." });
    stop();
  });

  it("shares Personal info's birthday once it's read: none there means none sent, never the card's old one", async () => {
    const world = new LinkWorld();
    const hamed = sideOf(world, crypto, 2);
    await saveMyCard(hamed.ctx, { name: "Hamed", creature: "bear", birthday: "03-14" });
    const people = peopleOf(hamed);
    const page = createCardPage(people);
    const stop = page.getState().start();
    await flush(200);
    // before Personal info is read, the card's own
    expect(shownBirthday(page.getState())).toBe("03-14");
    expect(page.getState().form.shareBirthday).toBe(true);
    page.getState().heard({ ready: true, value: undefined });
    expect(shownBirthday(page.getState())).toBeUndefined();
    await page.getState().save();
    expect((await people.myCard())?.birthday).toBeUndefined();
    stop();
  });
});
