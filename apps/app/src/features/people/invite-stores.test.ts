// An invite opened, over the real People object (core/people/people.ts) and its stand-in world (core/people/test-links.ts): a look, Join,
// a join that may pass later and its Try again, the Terms first and Join again, and the one-time "How do you know Sam?".
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { describe, expect, it } from "vitest";
import { saveMyCard } from "@/core/people/cards";
import { makeInvite } from "@/core/people/invites";
import { createPeople, type People, type PeopleInput } from "@/core/people/people";
import { flush } from "@/core/people/test-contacts";
import { FakeRecords, LinkWorld, type Side, sideOf } from "@/core/people/test-links";
import { createInviteOpen, createNoPeopleOpen } from "./invite-stores";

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

/** Sam made an invite; Hamed has a card, and opens Sam's link. */
async function invited(options: { readonly records?: FakeRecords } = {}) {
  const world = new LinkWorld();
  const sam = sideOf(world, crypto, 1);
  const hamed = sideOf(world, crypto, 2, options);
  await saveMyCard(sam.ctx, { name: "Sam", creature: "owl" });
  await saveMyCard(hamed.ctx, { name: "Hamed", creature: "bear" });
  const made = await makeInvite(sam.ctx);
  if (!made.ok) throw new Error(made.code);
  return { world, sam, hamed, link: made.url };
}

function flowOf(people: People, acceptTerms: () => Promise<boolean> = async () => true) {
  const said: string[] = [];
  const flow = createInviteOpen(people, { acceptTerms, say: (text) => void said.push(text) });
  const stop = flow.getState().start();
  return { flow, stop, said };
}

describe("an invite opened", () => {
  it("shows who it's from once every check passed, joins on the person's tap, and asks the family question once", async () => {
    const { hamed, link } = await invited();
    const people = peopleOf(hamed);
    const { flow, stop, said } = flowOf(people);
    const opening = flow.getState().open(link);
    expect(flow.getState().phase.kind).toBe("reading");
    await opening;
    const ready = flow.getState().phase;
    expect(ready.kind === "ready" ? [ready.inviter.name, ready.inviter.creature, ready.inviter.already] : []).toEqual(["Sam", "owl", false]);
    expect(said).toEqual(["Sam invited you"]);
    await flow.getState().join();
    const joined = flow.getState().phase;
    expect(joined.kind === "joined" ? [joined.inviter.name, joined.asking] : []).toEqual(["Sam", true]);
    await flow.getState().answerFamily("family");
    const answered = flow.getState().phase;
    expect(answered.kind === "joined" ? [answered.asking, answered.contact.label] : []).toEqual([false, "family"]);
    // asked once, on every device: the contact says so, and a second answer changes nothing
    await flow.getState().answerFamily("trusted");
    const view = await people.load();
    expect(view.state === "ready" ? view.contacts.map((each) => [each.name, each.label, each.asked.family]) : []).toEqual([["Sam", "family", true]]);
    stop();
  });

  it("Skip asks never again and keeps the label as it was", async () => {
    const { hamed, link } = await invited();
    const people = peopleOf(hamed);
    const { flow, stop } = flowOf(people);
    await flow.getState().open(link);
    await flow.getState().join();
    await flow.getState().answerFamily(undefined);
    const view = await people.load();
    expect(view.state === "ready" ? view.contacts.map((each) => [each.label, each.asked.family]) : []).toEqual([["friends", true]]);
    stop();
  });

  it("keeps the look when Join may pass later, and Try again joins", async () => {
    const records = new FakeRecords();
    const { hamed, link } = await invited({ records });
    const people = peopleOf(hamed);
    const { flow, stop } = flowOf(people);
    await flow.getState().open(link);
    // the records sleep as the link is kept: the backend has the redemption, this side keeps nothing yet
    const join = flow.getState().join();
    await flush(5);
    records.asleep = true;
    await join;
    records.asleep = false;
    const waiting = flow.getState().phase;
    if (waiting.kind === "not_joined") {
      expect(["try_later", "offline"]).toContain(waiting.state);
      await flow.getState().join();
    }
    expect(flow.getState().phase.kind).toBe("joined");
    stop();
  });

  it("says try later when the inviter's record can't be read again for an old look, and joins on Try again", async () => {
    const { world, hamed, link } = await invited();
    const people = peopleOf(hamed);
    const { flow, stop } = flowOf(people);
    await flow.getState().open(link);
    // more than 10 minutes on the screen: the inviter's record is read again before the link is kept, and that read fails once
    world.now += 11 * 60_000;
    world.failing.set("get_person", 1);
    await flow.getState().join();
    const phase = flow.getState().phase;
    expect(phase.kind === "not_joined" ? phase.state : phase.kind).toBe("try_later");
    await flow.getState().join();
    expect(flow.getState().phase.kind).toBe("joined");
    stop();
  });

  it("opens the Terms first for a join refused terms_required, then joins again", async () => {
    const { world, hamed, link } = await invited();
    const people = peopleOf(hamed);
    let agreed = 0;
    const { flow, stop } = flowOf(people, async () => {
      agreed += 1;
      return true;
    });
    await flow.getState().open(link);
    world.refusing.set("post_redemption", { code: "terms_required", times: 1 });
    await flow.getState().join();
    expect(flow.getState().phase.kind).toBe("terms");
    await flow.getState().termsContinue();
    expect(agreed).toBe(1);
    expect(flow.getState().phase.kind).toBe("joined");
    stop();
  });

  it("goes back to the invite when the Terms are put away, and says the agreement couldn’t be saved when it couldn’t be recorded", async () => {
    const { world, hamed, link } = await invited();
    const { flow, stop } = flowOf(peopleOf(hamed), async () => false);
    await flow.getState().open(link);
    world.refusing.set("post_redemption", { code: "terms_required", times: 2 });
    await flow.getState().join();
    flow.getState().termsLater();
    expect(flow.getState().phase.kind).toBe("ready");
    await flow.getState().join();
    await flow.getState().termsContinue();
    const phase = flow.getState().phase;
    expect(phase.kind === "not_joined" ? phase.state : phase.kind).toBe("terms_failed");
    stop();
  });

  it("says it's the person's own invite, names no one for a link that isn't valid, and says already connected with their page", async () => {
    const { world, sam, hamed, link } = await invited();
    const own = flowOf(peopleOf(sam));
    await own.flow.getState().open(link);
    expect(own.flow.getState().phase).toEqual({ kind: "refused", state: "own_invite" });
    const people = peopleOf(hamed);
    const first = flowOf(people);
    await first.flow.getState().open(link);
    await first.flow.getState().join();
    // the same link again: already linked, their page offered
    const again = flowOf(people);
    await again.flow.getState().open(link);
    const phase = again.flow.getState().phase;
    const view = await people.load();
    const id = view.state === "ready" ? view.contacts[0]?.id : undefined;
    expect(phase.kind === "ready" ? [phase.inviter.already, phase.inviter.contactId] : []).toEqual([true, id]);
    // someone else's link that was cancelled: no longer valid, and no name
    const other = sideOf(world, crypto, 3);
    await saveMyCard(other.ctx, { name: "Kim", creature: "fox" });
    const made = await makeInvite(other.ctx);
    if (!made.ok) throw new Error(made.code);
    await other.ctx.routes.cancelInvite(made.id);
    const gone = flowOf(people);
    await gone.flow.getState().open(made.url);
    expect(gone.flow.getState().phase).toEqual({ kind: "refused", state: "no_longer_valid" });
    expect(gone.said).toEqual([]);
    for (const each of [own, first, again, gone]) each.stop();
  });

  it("opens the Terms for a look refused terms_required, and looks again from the same link once they're agreed", async () => {
    const { world, hamed, link } = await invited();
    let agreed = 0;
    const { flow, stop, said } = flowOf(peopleOf(hamed), async () => {
      agreed += 1;
      return true;
    });
    world.refusing.set("post_invite_peek", { code: "terms_required", times: 1 });
    await flow.getState().open(link);
    // no name yet: the look was refused before anyone could be shown
    expect(flow.getState().phase).toEqual({ kind: "terms" });
    expect(said).toEqual([]);
    await flow.getState().termsContinue();
    expect(agreed).toBe(1);
    const phase = flow.getState().phase;
    expect(phase.kind === "ready" ? phase.inviter.name : phase.kind).toBe("Sam");
    stop();
  });

  it("says the agreement couldn't be saved in its own words, and takes one Continue at a time", async () => {
    const { world, hamed, link } = await invited();
    let calls = 0;
    let finish: (ok: boolean) => void = () => undefined;
    const { flow, stop } = flowOf(peopleOf(hamed), () => {
      calls += 1;
      return new Promise<boolean>((resolve) => {
        finish = resolve;
      });
    });
    world.refusing.set("post_invite_peek", { code: "terms_required", times: 1 });
    await flow.getState().open(link);
    const first = flow.getState().termsContinue();
    const second = flow.getState().termsContinue();
    finish(false);
    await Promise.all([first, second]);
    expect(calls).toBe(1);
    expect(flow.getState().phase).toEqual({ kind: "refused", state: "terms_failed" });
    stop();
  });

  it("turns the button back to Join once My card saved a card after Join asked for one", async () => {
    const world = new LinkWorld();
    const sam = sideOf(world, crypto, 1);
    const hamed = sideOf(world, crypto, 2);
    await saveMyCard(sam.ctx, { name: "Sam", creature: "owl" });
    const made = await makeInvite(sam.ctx);
    if (!made.ok) throw new Error(made.code);
    const people = peopleOf(hamed);
    const { flow, stop } = flowOf(people);
    await flow.getState().open(made.url);
    await flow.getState().join();
    const waiting = flow.getState().phase;
    expect(waiting.kind === "not_joined" ? waiting.state : waiting.kind).toBe("no_card");
    await people.saveMyCard({ name: "Hamed", creature: "bear" });
    await flush(200);
    expect(flow.getState().phase.kind).toBe("ready");
    await flow.getState().join();
    expect(flow.getState().phase.kind).toBe("joined");
    stop();
  });

  it("doesn't let a new link replace a join under way, or a join whose family question waits", async () => {
    const { hamed, link } = await invited();
    const people = peopleOf(hamed);
    const { flow, stop } = flowOf(people);
    await flow.getState().open(link);
    const joining = flow.getState().join();
    await flow.getState().open("https://elsewhere.example/i#x");
    await joining;
    expect(flow.getState().phase).toMatchObject({ kind: "joined", asking: true });
    await flow.getState().open(link);
    expect(flow.getState().phase).toMatchObject({ kind: "joined", asking: true });
    stop();
  });

  it("says to open the link on a phone on a web device", async () => {
    const { hamed, link } = await invited();
    const { flow, stop } = flowOf(peopleOf(hamed, { place: "web", device: async () => undefined }));
    await flow.getState().open(link);
    expect(flow.getState().phase).toEqual({ kind: "refused", state: "use_phone" });
    stop();
  });

  it("changes nothing after the screen closed", async () => {
    const { hamed, link } = await invited();
    const { flow, stop } = flowOf(peopleOf(hamed));
    const opening = flow.getState().open(link);
    stop();
    await opening;
    expect(flow.getState().phase.kind).not.toBe("ready");
  });
});

describe("a link opened on a device with no People", () => {
  it("starts and reads the link as signed out, where the phone isn't signed in yet", async () => {
    const flow = createNoPeopleOpen("signed_out");
    const stop = flow.getState().start();
    await flow.getState().open("https://link.staging.sylo.im/i#secret");
    expect(flow.getState().phase).toEqual({ kind: "refused", state: "signed_out" });
    stop();
  });

  it("starts, and stays refused through every button, as the screen drives it with no People", async () => {
    const flow = createNoPeopleOpen("signed_out");
    const stop = flow.getState().start();
    flow.getState().refuse("signed_out");
    await flow.getState().join();
    await flow.getState().termsContinue();
    flow.getState().termsLater();
    await flow.getState().answerFamily("family");
    expect(flow.getState().phase).toEqual({ kind: "refused", state: "signed_out" });
    stop();
  });

  it("reads it as use your phone, in a browser", async () => {
    const flow = createNoPeopleOpen("use_phone");
    const stop = flow.getState().start();
    await flow.getState().open("https://link.staging.sylo.im/i#secret");
    expect(flow.getState().phase).toEqual({ kind: "refused", state: "use_phone" });
    stop();
  });
});
