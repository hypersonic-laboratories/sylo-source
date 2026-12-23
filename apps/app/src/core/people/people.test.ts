// The People object the screens build on: off, nothing is made and no route is called; on, it completes links at start and every 30 s
// while the list is on screen, finishes a stop of all sharing that didn't, keeps what to tell the person until the page dismisses it, and
// shows a web device the contacts with nothing to change.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { describe, expect, it } from "vitest";
import { saveMyCard } from "./cards.ts";
import { COMPLETE_EVERY_MS } from "./complete.ts";
import { makeInvite } from "./invites.ts";
import { createPeople, type People, type PeopleInput } from "./people.ts";
import { join, openLink } from "./redeem.ts";
import { flush } from "./test-contacts.ts";
import { FakeRecords, LinkWorld, type Side, sideOf } from "./test-links.ts";

const crypto = await SyloCrypto.instantiate(await loadModule(), { environment: "staging" });

/** A clock whose timers run when the test says. */
class Timers {
  readonly waiting: { at: number; run: () => void }[] = [];
  now = 0;
  later = (ms: number, run: () => void): (() => void) => {
    const timer = { at: this.now + ms, run };
    this.waiting.push(timer);
    return () => {
      const index = this.waiting.indexOf(timer);
      if (index >= 0) {
        this.waiting.splice(index, 1);
      }
    };
  };
  async pass(ms: number): Promise<void> {
    this.now += ms;
    for (const timer of this.waiting.filter((each) => each.at <= this.now)) {
      this.waiting.splice(this.waiting.indexOf(timer), 1);
      timer.run();
    }
    await flush(200);
  }
}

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
    photos: side.place,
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

async function joinedBy(world: LinkWorld, sam: Side, hamed: Side): Promise<void> {
  await saveMyCard(sam.ctx, { name: "Sam", creature: "owl" });
  await saveMyCard(hamed.ctx, { name: "Hamed", creature: "bear" });
  const made = await makeInvite(sam.ctx);
  if (!made.ok) {
    throw new Error(made.code);
  }
  const look = await openLink(hamed.ctx, made.url);
  if (look.state !== "ready") {
    throw new Error(look.state);
  }
  expect((await join(hamed.ctx, look.look)).state).toBe("joined");
  expect(world.rows.size).toBe(2);
}

describe("People", () => {
  it("is nothing with the switch off, and calls no route", () => {
    const world = new LinkWorld();
    const sam = sideOf(world, crypto, 1);
    const made = createPeople({
      enabled: false,
      place: "phone",
      device: sam.ctx.device,
      reader: sam.ctx.reader,
      routes: sam.ctx.routes,
      blocks: sam.ctx.blocks,
      records: sam.ctx.records,
      person: sam.ctx.person,
      firstId: sam.ctx.firstId,
      store: sam.store,
      linkHost: undefined,
      client: () => undefined,
    });
    expect(made).toBeUndefined();
    expect(world.calls).toEqual([]);
  });

  it("completes links when it starts and every 30 s while the list is on screen, and stops when the list goes", async () => {
    const world = new LinkWorld();
    const sam = sideOf(world, crypto, 1);
    const hamed = sideOf(world, crypto, 2);
    const timers = new Timers();
    const people = peopleOf(sam, { later: timers.later });
    let told = 0;
    people.subscribe(() => {
      told += 1;
    });
    const stopStart = people.start();
    await flush(200);
    const startCalls = world.calls.filter((each) => each === `list_invites ${sam.account}`).length;
    expect(startCalls).toBeGreaterThan(0);

    const stopWatch = people.watch();
    await flush(200);
    await joinedBy(world, sam, hamed);
    let view = await people.load();
    expect(view.state === "ready" && view.contacts.length).toBe(0);
    await timers.pass(COMPLETE_EVERY_MS);
    view = await people.load();
    expect(view.state === "ready" ? view.contacts.map((each) => [each.name, each.label, each.creature]) : []).toEqual([["Hamed", "friends", "bear"]]);
    expect(view.state === "ready" && view.contacts[0]?.notThemUntil).toBe(world.now + 30 * 86_400_000);
    expect(told).toBeGreaterThan(0);
    stopWatch();
    const before = world.calls.length;
    await timers.pass(COMPLETE_EVERY_MS * 3);
    expect(world.calls.length).toBe(before);
    stopStart();
  });

  it("lets go of a stop once the records are done, while the Sylo's removals wait for a computer asleep, and keeps a later link", async () => {
    const world = new LinkWorld();
    const records = new FakeRecords();
    const sam = sideOf(world, crypto, 1);
    const kim = sideOf(world, crypto, 3);
    const hamed = sideOf(world, crypto, 2, { records });
    await joinedBy(world, sam, hamed);
    const people = peopleOf(hamed);
    // the computer that hosts Hamed's Sylo and records sleeps through the stop
    records.asleep = true;
    hamed.sylo.disconnect();
    expect(await people.stopAllSharing()).toMatchObject({ ok: false, code: "waiting" });
    expect(await makeInvite(hamed.ctx)).toEqual({ ok: false, code: "stopping" });
    // the records wake, the Sylo doesn't: the next start finishes the records' part without running the backend's again
    records.asleep = false;
    const calls = world.calls.filter((each) => each === `list_contacts ${hamed.account}`).length;
    people.start();
    await flush(400);
    expect(world.calls.filter((each) => each === `list_contacts ${hamed.account}`).length).toBe(calls);
    const view = await people.load();
    expect(view.state === "ready" ? [view.stopping, view.contacts.length] : []).toEqual([false, 0]);
    expect((await hamed.ctx.outbox.pending()).map((each) => (each.to === "sylo" ? `${each.op} ${each.account}` : each.op))).toEqual([`remove ${sam.account}`]);
    // invites and links are allowed again, and one made now is never taken by the stop
    expect((await makeInvite(hamed.ctx)).ok).toBe(true);
    await saveMyCard(kim.ctx, { name: "Kim", creature: "fox" });
    const made = await makeInvite(kim.ctx);
    if (!made.ok) {
      throw new Error(made.code);
    }
    const look = await openLink(hamed.ctx, made.url);
    expect(look.state === "ready" && (await join(hamed.ctx, look.look)).state).toBe("joined");
    // the Sylo wakes: it gets Sam's removal, and Kim stays linked through every reconnect
    for (let again = 0; again < 2; again += 1) {
      hamed.sylo.connect();
      await flush(400);
      hamed.sylo.disconnect();
    }
    expect(hamed.sylo.sets.filter((each) => each.op === "remove").map((each) => each.account)).toEqual([sam.account]);
    const after = await people.load();
    expect(after.state === "ready" ? after.contacts.map((each) => each.name) : []).toEqual(["Kim"]);
    expect(world.rows.has(`${hamed.account}>${kim.account}`)).toBe(true);
  });

  it("finishes a stop of all sharing that didn't, at the next start", async () => {
    const world = new LinkWorld();
    const sam = sideOf(world, crypto, 1);
    const hamed = sideOf(world, crypto, 2);
    await joinedBy(world, sam, hamed);
    const people = peopleOf(hamed);
    world.failing.set("delete_contact", 1);
    expect(await people.stopAllSharing()).toMatchObject({ ok: false });
    const partial = await people.load();
    expect(partial.state === "ready" && partial.stopping).toBe(true);
    people.start();
    await flush(400);
    const view = await people.load();
    expect(view.state === "ready" ? [view.stopping, view.contacts.length] : []).toEqual([false, 0]);
    expect(world.rows.has(`${hamed.account}>${sam.account}`)).toBe(false);
  });

  it("keeps what to tell the person until the page dismisses it", async () => {
    const world = new LinkWorld();
    const sam = sideOf(world, crypto, 1);
    const hamed = sideOf(world, crypto, 2);
    await joinedBy(world, sam, hamed);
    const samsPeople = peopleOf(sam);
    samsPeople.start();
    await flush(400);
    const linked = await samsPeople.load();
    const id = linked.state === "ready" ? (linked.contacts[0]?.id ?? "") : "";
    expect(await samsPeople.notThem(id)).toEqual({ ok: true });

    const people = peopleOf(hamed);
    people.start();
    await flush(400);
    const view = await people.load();
    const notices = view.state === "ready" ? view.notices : [];
    expect(notices).toEqual([{ kind: "no_longer_valid", name: "Sam", at: world.now }]);
    const [notice] = notices;
    if (notice !== undefined) {
      await people.dismiss(notice);
    }
    const after = await people.load();
    expect(after.state === "ready" && after.notices).toEqual([]);
  });

  it("gives each contact its keys as the Sylo's contacts list says them, without holding up the read, and tells the page when they change", async () => {
    const world = new LinkWorld();
    const sam = sideOf(world, crypto, 1);
    const hamed = sideOf(world, crypto, 2);
    await joinedBy(world, sam, hamed);
    const people = peopleOf(hamed);
    let told = 0;
    people.subscribe(() => {
      told += 1;
    });
    await flush(200);
    hamed.sylo.states.set(sam.account, "changed");
    const first = await people.load();
    // the first read gives what was known; the list's read follows
    expect(first.state === "ready" ? first.contacts.map((each) => each.keys) : []).toEqual([undefined]);
    await flush(200);
    expect(told).toBeGreaterThan(0);
    const after = await people.load();
    expect(after.state === "ready" ? after.contacts.map((each) => [each.name, each.keys]) : []).toEqual([["Sam", "changed"]]);
    hamed.sylo.states.set(sam.account, "moved");
    await people.load();
    await flush(200);
    const moved = await people.load();
    expect(moved.state === "ready" ? moved.contacts.map((each) => each.keys) : []).toEqual(["moved"]);
  });

  it("keeps a blocked person's name for the blocked list, and forgets it once they are unblocked", async () => {
    const world = new LinkWorld();
    const sam = sideOf(world, crypto, 1);
    const hamed = sideOf(world, crypto, 2);
    await joinedBy(world, sam, hamed);
    const people = peopleOf(hamed);
    const view = await people.load();
    const id = view.state === "ready" ? (view.contacts[0]?.id ?? "") : "";
    expect(await people.block(id)).toEqual({ ok: true });
    await flush(200);
    expect([...(await people.blockedNames()).entries()]).toEqual([[sam.account, { name: "Sam", creature: "owl" }]]);
    const web = peopleOf(hamed, { place: "web", device: async () => undefined });
    expect(await web.forgetBlockedName(sam.account)).toEqual({ ok: false, code: "read_only" });
    expect(await people.forgetBlockedName(sam.account)).toEqual({ ok: true });
    expect((await people.blockedNames()).size).toBe(0);
    // forgetting again, or an account never blocked, changes nothing
    expect(await people.forgetBlockedName(sam.account)).toEqual({ ok: true });
  });

  it("shows a web device the contacts the phone kept, with nothing to change and no invites", async () => {
    const world = new LinkWorld();
    const sam = sideOf(world, crypto, 1);
    const hamed = sideOf(world, crypto, 2);
    await joinedBy(world, sam, hamed);
    // the browser reads the same records; it holds no `peers` key, so its device is the records' reader alone
    const people = peopleOf(hamed, { place: "web", device: async () => undefined });
    const view = await people.load();
    expect(view.state === "ready" ? [view.canLink, view.canChange, view.invites.length, view.contacts.map((each) => each.name)] : []).toEqual([
      false,
      false,
      0,
      ["Sam"],
    ]);
    const id = view.state === "ready" ? (view.contacts[0]?.id ?? "") : "";
    expect(await people.remove(id)).toEqual({ ok: false, code: "read_only" });
    expect(await people.makeInvite()).toEqual({ ok: false, code: "use_phone" });
    expect(await people.saveMyCard({ name: "H", creature: "fox" })).toEqual({ ok: false, code: "use_phone" });
  });
});
