// The People object the screens build on: off, nothing is made and no route is called; on, it completes links at start and every 30 s
// while the list is on screen, finishes a stop of all sharing that didn't, keeps what to tell the person until the page dismisses it, and
// shows a web device the contacts with nothing to change.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { describe, expect, it, vi } from "vitest";
import { saveMyCard } from "./cards.ts";
import { COMPLETE_EVERY_MS } from "./complete.ts";
import { makeInvite } from "./invites.ts";
import { Mismatched } from "./mismatched.ts";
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
    furthest: side.ctx.furthest,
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
      furthest: sam.ctx.furthest,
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

  it("finishes what waited for the Sylo's list as the connection opens, with nothing asked of either side, and looks no more after that", async () => {
    const world = new LinkWorld();
    const [sam, hamed] = [sideOf(world, crypto, 1), sideOf(world, crypto, 2)];
    sam.sylo.disconnect();
    hamed.sylo.disconnect();
    await saveMyCard(sam.ctx, { name: "Sam", creature: "owl" });
    await saveMyCard(hamed.ctx, { name: "Hamed", creature: "bear" });
    const [forSam, forHamed] = [new Timers(), new Timers()];
    const [sams, hameds] = [peopleOf(sam, { later: forSam.later }), peopleOf(hamed, { later: forHamed.later })];
    const made = await makeInvite(sam.ctx);
    const seen = await hameds.openLink(made.ok ? made.url : "");
    const stops = [hameds.start()];
    await flush(200);
    expect(seen.state === "ready" ? await hameds.join(seen.look) : seen).toMatchObject({ state: "joined", contact: { name: "Sam" } });
    stops.push(sams.start());
    await flush(200);
    const names = async (people: People) => {
      const view = await people.load();
      return view.state === "ready" ? view.contacts.map((each) => each.name) : view.state;
    };
    expect([await names(sams), await names(hameds)]).toEqual([[], ["Sam"]]);
    expect([sam.device.signs, hamed.device.signs]).toEqual([[], []]);
    // no list, no look: it waits for the connection, not for a timer
    expect([forSam.waiting, forHamed.waiting]).toEqual([[], []]);
    sam.sylo.connect();
    hamed.sylo.connect();
    await flush(400);
    expect(await names(sams)).toEqual(["Hamed"]);
    expect([sam.sylo.contacts.has(hamed.account), hamed.sylo.contacts.has(sam.account)]).toEqual([true, true]);
    const before = world.calls.length;
    for (const side of [sam, hamed]) {
      side.sylo.disconnect();
      side.sylo.connect();
    }
    await forSam.pass(3_600_000);
    await forHamed.pass(3_600_000);
    expect(world.calls.slice(before).filter((call) => /list_invites|get_person/.test(call))).toEqual([]);
    for (const stop of stops) {
      stop();
    }
  });

  it("looks again in a while where the list wasn't answered on an open connection, and stops with the app", async () => {
    const world = new LinkWorld();
    const [sam, hamed] = [sideOf(world, crypto, 1), sideOf(world, crypto, 2)];
    await joinedBy(world, sam, hamed);
    const held = vi.spyOn(sam.client, "list").mockResolvedValue({ ok: false, code: "no_answer" });
    const timers = new Timers();
    const people = peopleOf(sam, { later: timers.later });
    const stop = people.start();
    await flush(300);
    await timers.pass(60_000);
    expect(sam.device.signs).toEqual([]);
    expect(timers.waiting).toHaveLength(1);
    held.mockRestore();
    await timers.pass(60_000);
    expect(sam.device.signs).toHaveLength(1);
    expect(timers.waiting).toEqual([]);
    stop();

    const next = new LinkWorld();
    const [pat, kim] = [sideOf(next, crypto, 3), sideOf(next, crypto, 4)];
    await joinedBy(next, pat, kim);
    vi.spyOn(pat.client, "list").mockResolvedValue({ ok: false, code: "no_answer" });
    const ending = peopleOf(pat, { later: timers.later }).start();
    await flush(300);
    expect(timers.waiting).toHaveLength(1);
    ending();
    expect(timers.waiting).toEqual([]);
  });

  it("keeps looking for a link that waits through a pass that couldn't read the invites", async () => {
    const world = new LinkWorld();
    const [sam, hamed] = [sideOf(world, crypto, 1), sideOf(world, crypto, 2)];
    await joinedBy(world, sam, hamed);
    const held = vi.spyOn(sam.client, "list").mockResolvedValue({ ok: false, code: "no_answer" });
    const timers = new Timers();
    const stop = peopleOf(sam, { later: timers.later }).start();
    await flush(300);
    expect(timers.waiting).toHaveLength(1);
    // the next look finds the invites unreadable: nobody knows then whether a link waits, so it is looked for again
    world.failing.set("list_invites", 1);
    await timers.pass(60_000);
    expect([sam.device.signs, timers.waiting.length]).toEqual([[], 1]);
    held.mockRestore();
    await timers.pass(60_000);
    expect([sam.device.signs.length, timers.waiting.length]).toEqual([1, 0]);
    stop();
  });

  it("says to update the Sylo while a link waits on a connection too old to give its list, and stops saying so once it can", async () => {
    const world = new LinkWorld();
    const [sam, hamed] = [sideOf(world, crypto, 1), sideOf(world, crypto, 2)];
    hamed.sylo.disconnect();
    await joinedBy(world, sam, hamed);
    const people = peopleOf(hamed, { later: new Timers().later });
    let told = 0;
    people.subscribe(() => {
      told += 1;
    });
    const stop = people.start();
    await flush(300);
    const tooOld = async () => {
      const view = await people.load();
      return view.state === "ready" && view.syloTooOld === true;
    };
    // closed: it waits for the connection, which says nothing yet
    expect(await tooOld()).toBe(false);
    const before = told;
    hamed.sylo.connectOld();
    await flush(100);
    expect([await tooOld(), told > before]).toEqual([true, true]);
    hamed.sylo.connect();
    await flush(400);
    expect([await tooOld(), hamed.sylo.contacts.has(sam.account)]).toEqual([false, true]);
    // and an old Sylo with nothing waiting is no matter for the page
    hamed.sylo.connectOld();
    await flush(100);
    expect(await tooOld()).toBe(false);
    stop();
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

  it("tells the page by itself when a contact's keys change at the Sylo, and says they don't match where this device found so", async () => {
    const world = new LinkWorld();
    const sam = sideOf(world, crypto, 1);
    const hamed = sideOf(world, crypto, 2);
    await joinedBy(world, sam, hamed);
    const mismatched = new Mismatched();
    const people = peopleOf(hamed, { mismatched });
    const stop = people.start();
    await flush(200);
    const keys = async () => {
      const view = await people.load();
      await flush(200);
      return view.state === "ready" ? view.contacts.map((each) => each.keys) : [];
    };
    const gets = hamed.sylo.gets.length;
    // nobody looks: nothing is read
    hamed.sylo.move(sam.account);
    await flush(200);
    expect(hamed.sylo.gets).toHaveLength(gets);
    let told = 0;
    const leave = people.subscribe(() => {
      told += 1;
    });
    await keys();
    expect(await keys()).toEqual(["moved"]);
    told = 0;
    hamed.sylo.states.delete(sam.account);
    hamed.sylo.waiting = [];
    hamed.sylo.tell();
    await flush(200);
    expect(told).toBe(1);
    expect(await keys()).toEqual(["ok"]);
    // the same frame again, its counts apart, reads nothing
    const read = hamed.sylo.gets.length;
    hamed.sylo.tell();
    await flush(200);
    expect(hamed.sylo.gets).toHaveLength(read);
    // the Sylo still waits for their new keys; this device walked the line, and it isn't theirs as it knew it
    hamed.sylo.move(sam.account);
    await flush(200);
    told = 0;
    mismatched.set(new Set([sam.account]));
    expect(told).toBe(1);
    expect(await keys()).toEqual(["changed"]);
    mismatched.set(new Set());
    expect(await keys()).toEqual(["moved"]);
    stop();
    told = 0;
    mismatched.set(new Set([sam.account]));
    expect(told).toBe(0);
    leave();
    hamed.sylo.states.clear();
    hamed.sylo.waiting = [];
    hamed.sylo.tell();
    await flush(200);
    expect(told).toBe(0);
  });

  it("reads the keys once more when they change while a read of them is out", async () => {
    const world = new LinkWorld();
    const sam = sideOf(world, crypto, 1);
    const hamed = sideOf(world, crypto, 2);
    await joinedBy(world, sam, hamed);
    let answer: (() => void) | undefined;
    const client = {
      set: hamed.client.set.bind(hamed.client),
      list: async (list: "contacts" | "blocked" | "muted") => {
        const read = await hamed.client.list(list);
        await new Promise<void>((resolve) => {
          answer = resolve;
        });
        return read;
      },
    };
    const people = peopleOf(hamed, { client: () => client });
    const stop = people.start();
    people.subscribe(() => undefined);
    hamed.sylo.move(sam.account);
    await flush(200);
    // the read out says "moved", and the pin that ends it is taken meanwhile
    hamed.sylo.states.clear();
    hamed.sylo.waiting = [];
    hamed.sylo.tell();
    answer?.();
    await flush(200);
    answer?.();
    await flush(200);
    const view = await people.load();
    expect(view.state === "ready" ? view.contacts.map((each) => each.keys) : []).toEqual(["ok"]);
    stop();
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

  it("tells what notes a contact's chats go by of a removal, where the build keeps such notes", async () => {
    const world = new LinkWorld();
    const sam = sideOf(world, crypto, 1);
    const hamed = sideOf(world, crypto, 2);
    await joinedBy(world, sam, hamed);
    const removed: string[][] = [];
    const nothing = async (): Promise<void> => undefined;
    const people = peopleOf(hamed, { notes: { pinned: nothing, served: nothing, removed: async (...of) => void removed.push(of) } });
    const view = await people.load();
    expect(await people.remove(view.state === "ready" ? (view.contacts[0]?.id ?? "") : "")).toEqual({ ok: true });
    expect(removed).toEqual([[hamed.account, sam.account]]);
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
