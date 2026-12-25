// Settings › Privacy › Sharing's store over the real People object (core/people/people.ts) and its stand-in world (core/people/test-links.ts):
// Stop all sharing asked once, then done, waiting on a computer asleep, or a part that didn't finish with Try again; Cancel on an invite; and
// nothing changed after the page closed. Nobody else is told: the other side's rows are as they were.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { describe, expect, it } from "vitest";
import { saveMyCard } from "@/core/people/cards";
import { makeInvite } from "@/core/people/invites";
import { createPeople, type People, type PeopleInput } from "@/core/people/people";
import { join, openLink } from "@/core/people/redeem";
import { flush } from "@/core/people/test-contacts";
import { FakeRecords, LinkWorld, type Side, sideOf } from "@/core/people/test-links";
import { createSharingPage, stopPhaseOf } from "./sharing-stores";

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
    furthest: side.ctx.furthest,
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

const ready = (people: People) =>
  people.load().then((view) => (view.state === "ready" ? view : { contacts: [], invites: [], stopping: false, myCard: undefined }));

describe("Stop all sharing, from the Sharing page", () => {
  it("asks once, then removes every contact and cancels every invite, keeps the card, tells nobody, and says it's done", async () => {
    const { world, sam, hamed } = await linked();
    // an open invite of Hamed's own, besides Sam
    const open = await makeInvite(hamed.ctx);
    expect(open.ok).toBe(true);
    const people = peopleOf(hamed);
    const said: string[] = [];
    const page = createSharingPage(people, { say: (text) => void said.push(text) });
    const stop = page.getState().start();
    await flush(200);
    const view = page.getState().view;
    expect(view?.state === "ready" ? [view.contacts.length, view.invites.length] : []).toEqual([1, 1]);
    page.getState().ask(true);
    expect(page.getState().stop).toEqual({ phase: "asking" });
    // put away: nothing happens
    page.getState().ask(false);
    expect(page.getState().stop).toEqual({ phase: "idle" });
    expect(world.calls.filter((each) => each.startsWith("delete_contact"))).toEqual([]);
    page.getState().ask(true);
    const running = page.getState().confirm();
    expect(page.getState().stop).toEqual({ phase: "running" });
    // the sheet can't be put away while the stop runs, and a second yes does nothing
    page.getState().ask(false);
    expect(page.getState().stop).toEqual({ phase: "running" });
    await page.getState().confirm();
    await running;
    expect(page.getState().stop).toEqual({ phase: "done", cancelled: 1, removed: 1 });
    expect(said).toEqual(["Stopping all sharing", "Sharing stopped. Nobody was told."]);
    await flush(200);
    const after = page.getState().view;
    expect(after?.state === "ready" ? [after.contacts.length, after.invites.length, after.stopping] : []).toEqual([0, 0, false]);
    expect(after?.state === "ready" ? after.myCard?.name : undefined).toBe("Hamed");
    // Sam's side is untouched: nobody is told
    expect(world.rows.has(`${sam.account}>${hamed.account}`)).toBe(true);
    expect(world.rows.has(`${hamed.account}>${sam.account}`)).toBe(false);
    stop();
  });

  it("does the backend's part at once and says the rest finishes when the person's Sylo is back", async () => {
    const records = new FakeRecords();
    const { world, sam, hamed } = await linked({ records });
    const people = peopleOf(hamed);
    const page = createSharingPage(people);
    const stop = page.getState().start();
    await flush(200);
    records.asleep = true;
    page.getState().ask(true);
    await page.getState().confirm();
    expect(page.getState().stop).toEqual({ phase: "waiting" });
    expect(world.rows.has(`${hamed.account}>${sam.account}`)).toBe(false);
    stop();
    // the computer wakes; a later visit reads the stop as still under way, with Try again
    records.asleep = false;
    const later = createSharingPage(people);
    const again = later.getState().start();
    await flush(200);
    const view = later.getState().view;
    expect(view?.state === "ready" && view.stopping).toBe(true);
    await later.getState().confirm();
    expect(later.getState().stop.phase).toBe("done");
    expect((await ready(people)).stopping).toBe(false);
    again();
  });

  it("says a part didn't finish, and Try again runs it again with no second ask", async () => {
    const { world, hamed } = await linked();
    const people = peopleOf(hamed);
    const said: { text: string; assertive: boolean }[] = [];
    const page = createSharingPage(people, { say: (text, options) => void said.push({ text, assertive: options?.assertive === true }) });
    const stop = page.getState().start();
    await flush(200);
    world.failing.set("delete_contact", 1);
    page.getState().ask(true);
    await page.getState().confirm();
    expect(page.getState().stop).toEqual({ phase: "unfinished", text: "Some of it didn’t finish. Can’t reach Sylo. Check your connection and try again." });
    expect(said.at(-1)).toEqual({ text: "Some of it didn’t finish. Can’t reach Sylo. Check your connection and try again.", assertive: true });
    await flush(200);
    const view = page.getState().view;
    expect(view?.state === "ready" && view.stopping).toBe(true);
    // Try again: straight to the stop
    await page.getState().confirm();
    expect(page.getState().stop).toEqual({ phase: "done", cancelled: 0, removed: 1 });
    expect((await ready(people)).contacts).toEqual([]);
    stop();
  });

  it("reads a thrown stop as one that didn't finish", async () => {
    const { hamed } = await linked();
    const people = peopleOf(hamed);
    const throwing: People = {
      ...people,
      subscribe: people.subscribe.bind(people),
      load: people.load.bind(people),
      stopAllSharing: () => Promise.reject(new Error("boom")),
    };
    const page = createSharingPage(throwing);
    const stop = page.getState().start();
    page.getState().ask(true);
    await page.getState().confirm();
    expect(page.getState().stop).toEqual({ phase: "unfinished", text: "Some of it didn’t finish." });
    stop();
  });

  it("changes nothing on a web device", async () => {
    const { hamed } = await linked();
    expect(stopPhaseOf({ ok: false, code: "read_only", cancelled: 0, removed: 0 })).toEqual({
      phase: "unfinished",
      text: "Change this on your phone or computer.",
    });
    const web = sideOf(new LinkWorld(), crypto, 2, { place: "web", records: hamed.records });
    const page = createSharingPage(peopleOf(web));
    const stop = page.getState().start();
    await page.getState().confirm();
    expect(page.getState().stop).toEqual({ phase: "unfinished", text: "Change this on your phone or computer." });
    stop();
  });
});

describe("the Sharing page's lists", () => {
  it("cancels an open invite, and says why one didn't go", async () => {
    const world = new LinkWorld();
    const sam = sideOf(world, crypto, 1);
    await saveMyCard(sam.ctx, { name: "Sam", creature: "owl" });
    const made = await makeInvite(sam.ctx);
    expect(made.ok).toBe(true);
    const page = createSharingPage(peopleOf(sam));
    const stop = page.getState().start();
    await flush(200);
    const view = page.getState().view;
    const id = view?.state === "ready" ? (view.invites[0]?.id ?? "") : "";
    world.failing.set("delete_invite", 1);
    await page.getState().cancelInvite(id);
    expect(page.getState()).toMatchObject({ busy: undefined, failed: { id, text: "Can’t reach Sylo. Check your connection and try again." } });
    await page.getState().cancelInvite(id);
    await flush(200);
    const after = page.getState().view;
    expect(page.getState().failed).toBeUndefined();
    expect(after?.state === "ready" ? after.invites : undefined).toEqual([]);
    stop();
  });

  it("changes nothing after the page closed", async () => {
    const { hamed } = await linked();
    const people = peopleOf(hamed);
    const page = createSharingPage(people);
    page.getState().start()();
    await flush(400);
    expect(page.getState().view).toBeUndefined();
    page.getState().ask(true);
    expect(page.getState().stop).toEqual({ phase: "idle" });
  });
});
