// Linking two people, end to end against a backend that answers as backend API 1.76's routes do, with the real crypto core's invite keys,
// join proof and safety code (the people spec, rules 16 to 19, 22 to 24, 28, 29, 31 to 33 and 50 to 60; design §1.2 A to E). Card seals,
// line checks and pins are stand-ins (./test-links.ts): the card operations are a phone's native core's alone.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { readInviteLink } from "@sylo/protocol/invite-link";
import { afterEach, describe, expect, it, vi } from "vitest";
import { publishCard, saveMyCard, syncCards } from "./cards.ts";
import { completeLinks } from "./complete.ts";
import { readContacts, setLabel } from "./contact-store.ts";
import type { ContactNotes } from "./contact-talk.ts";
import { cancelInvite, makeInvite, openInvites } from "./invites.ts";
import { isStopping } from "./link-context.ts";
import { CONTACT_KIND, type ContactBody, INVITE_KIND, type InviteBody } from "./link-records.ts";
import { Outbox } from "./outbox.ts";
import { checkRedemptions, join, type LinkLook, openLink } from "./redeem.ts";
import { blockContact, endingsOf, notThem, removeContact, rowsGone } from "./removal.ts";
import { contactSafetyCode, ownSafetyCode } from "./safety.ts";
import { stopAllSharing } from "./stop-sharing.ts";
import { flush } from "./test-contacts.ts";
import { DAY_MS, FakeRecords, firstIdOf, LINK_HOST, LinkWorld, type Side, sideOf } from "./test-links.ts";

const cachedModule = await loadModule();
const crypto = await SyloCrypto.instantiate(cachedModule, { environment: "staging" });

let world: LinkWorld;

function people(): { sam: Side; hamed: Side; kim: Side } {
  world = new LinkWorld();
  return { sam: sideOf(world, crypto, 1), hamed: sideOf(world, crypto, 2), kim: sideOf(world, crypto, 3) };
}

async function withCard(side: Side, name: string, creature = "fox"): Promise<void> {
  const saved = await saveMyCard(side.ctx, { name, creature });
  expect(saved.ok).toBe(true);
}

async function contacts(side: Side): Promise<readonly { id: string; version: number; body: ContactBody }[]> {
  const read = await readContacts(side.device, side.ctx);
  if (!read.ok) {
    throw new Error(read.code);
  }
  return read.value;
}

function ready(look: LinkLook): Extract<LinkLook, { state: "ready" }> {
  if (look.state !== "ready") {
    throw new Error(`not ready: ${look.state}`);
  }
  return look;
}

/** Sam invites, Hamed looks and joins: design §1.2 A and B. */
async function invitedAndJoined(sam: Side, hamed: Side): Promise<{ url: string; id: string }> {
  const made = await makeInvite(sam.ctx);
  if (!made.ok) {
    throw new Error(made.code);
  }
  const look = ready(await openLink(hamed.ctx, made.url));
  const joined = await join(hamed.ctx, look.look);
  expect(joined.state).toBe("joined");
  return { url: made.url, id: made.id };
}

/** The link's fragment parts: the form, the invite id, the secret, the inviter and the first id. */
function partsOf(url: string): string[] {
  return (url.split("#")[1] ?? "").split(".");
}

/** The link with its part `index` replaced. */
function withPart(url: string, index: number, value: string): string {
  const parts = partsOf(url);
  parts[index] = value;
  return `${url.split("#")[0]}#${parts.join(".")}`;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("A: making an invite", () => {
  it("asks for the person's card first, then posts the invite with its card and keeps the secret in an `invite` record", async () => {
    const { sam } = people();
    expect(await makeInvite(sam.ctx)).toEqual({ ok: false, code: "no_card" });
    await withCard(sam, "Sam");
    const made = await makeInvite(sam.ctx);
    if (!made.ok) {
      throw new Error(made.code);
    }
    const link = readInviteLink(made.url, LINK_HOST);
    expect(link.ok).toBe(true);
    if (!link.ok) {
      return;
    }
    // link form 2: the inviter and the inviter's own first id, from the fragment no server receives
    expect(made.url.startsWith(`https://${LINK_HOST}/i#2.`)).toBe(true);
    expect(link.first).toEqual(firstIdOf(sam.device.me));
    expect(world.invites.get(made.id)?.card.length).toBeGreaterThan(0);
    const kept = sam.records.bodies(INVITE_KIND) as InviteBody[];
    expect(kept).toHaveLength(1);
    expect(kept[0]?.secret).toBe(partsOf(made.url)[2]);
    // the backend holds no secret: only the lookup, and a box
    expect(JSON.stringify([...world.invites.values()])).not.toContain(kept[0]?.secret ?? "?");
    expect((await openInvites(sam.ctx)).ok).toBe(true);
  });

  it("makes no invite without the account's line, nor off a phone", async () => {
    const world2 = new LinkWorld();
    const noLine = sideOf(world2, crypto, 1, { firstId: undefined });
    await withCard(noLine, "Sam");
    expect(await makeInvite(noLine.ctx)).toEqual({ ok: false, code: "line_required" });
    const desktop = sideOf(world2, crypto, 4, { place: "desktop" });
    expect(await makeInvite(desktop.ctx)).toEqual({ ok: false, code: "use_phone" });
  });

  it("takes back an invite the backend refused, and keeps no record of it", async () => {
    const { sam } = people();
    await withCard(sam, "Sam");
    world.failing.set("post_invite", 1);
    expect(await makeInvite(sam.ctx)).toEqual({ ok: false, code: "network" });
    expect(sam.records.bodies(INVITE_KIND)).toEqual([]);
  });

  it("cancels an open invite, and the next completion pass drops its record", async () => {
    const { sam } = people();
    await withCard(sam, "Sam");
    const made = await makeInvite(sam.ctx);
    if (!made.ok) {
      throw new Error(made.code);
    }
    expect(await cancelInvite(sam.ctx, made.id)).toEqual({ ok: true });
    expect(world.invites.get(made.id)?.cancelled).toBe(world.now);
    await completeLinks(sam.ctx);
    expect(sam.records.bodies(INVITE_KIND)).toEqual([]);
  });
});

describe("B and C: looking, joining and completing", () => {
  it("links both sides: pins checked against first ids no server chose, records kept, pins handed to each Sylo, cards both ways", async () => {
    const { sam, hamed } = people();
    await withCard(sam, "Sam", "owl");
    await withCard(hamed, "Hamed", "bear");
    const made = await makeInvite(sam.ctx);
    if (!made.ok) {
      throw new Error(made.code);
    }
    const look = ready(await openLink(hamed.ctx, made.url));
    expect(look).toMatchObject({ name: "Sam", creature: "owl", already: false });
    // a look changes nothing
    expect(world.rows.size).toBe(0);
    expect(world.invites.get(made.id)?.used).toBeUndefined();

    const joined = await join(hamed.ctx, look.look);
    expect(joined).toMatchObject({ state: "joined", contact: { name: "Sam", label: "friends", creature: "owl" } });
    expect(hamed.device.signs.at(-1)?.firstId).toEqual(firstIdOf(sam.device.me));
    const hamedsSam = (await contacts(hamed))[0];
    expect(hamedsSam?.body).toMatchObject({
      account: sam.account,
      side: "redeemer",
      label: "friends",
      rev: 0,
      asked: { accepted: false, family: false, page: false },
    });
    // the record's id is random, never the account id (rule 59)
    expect(hamedsSam?.id).not.toBe(sam.account);
    expect(hamed.records.of("contact-pin").has(sam.account)).toBe(true);
    await flush();
    expect(hamed.sylo.adds()).toEqual([sam.account]);

    // Sam's side, at the next app start
    const done = await completeLinks(sam.ctx);
    expect(done).toEqual({ linked: 1, notices: [], asleep: false });
    expect(sam.device.signs.at(-1)?.firstId).toEqual(firstIdOf(hamed.device.me));
    const samsHamed = (await contacts(sam))[0];
    expect(samsHamed?.body).toMatchObject({ account: hamed.account, side: "inviter", card: { name: "Hamed", creature: "bear" }, rev: 1, shown: 1 });
    await flush();
    expect(sam.sylo.adds()).toEqual([hamed.account]);
    expect((sam.records.bodies(INVITE_KIND) as InviteBody[])[0]).toMatchObject({ done: "linked" });
    expect((sam.records.bodies(INVITE_KIND) as InviteBody[])[0]?.secret).toBeUndefined();
    // a second pass leaves it alone
    expect(await completeLinks(sam.ctx)).toEqual({ linked: 0, notices: [], asleep: false });

    // Hamed reads Sam's card at rev 1, newer than the invite card's 0
    await withCard(sam, "Samantha", "owl");
    await syncCards(hamed.ctx);
    expect((await contacts(hamed))[0]?.body).toMatchObject({ card: { name: "Samantha" }, rev: 2 });
  });

  it("shows no name when the backend serves another line than the link's first id, and keeps nothing", async () => {
    const { sam, hamed } = people();
    await withCard(sam, "Sam");
    await withCard(hamed, "Hamed");
    const made = await makeInvite(sam.ctx);
    if (!made.ok) {
      throw new Error(made.code);
    }
    world.peekLines.set(sam.account, [new Uint8Array(32).fill(7), Uint8Array.of(9)]);
    expect(await openLink(hamed.ctx, made.url)).toEqual({ state: "unchecked" });
    // a link whose first id was edited fails the same way
    world.peekLines.clear();
    const first = partsOf(made.url)[4] ?? "";
    expect(await openLink(hamed.ctx, withPart(made.url, 4, `${first.startsWith("A") ? "B" : "A"}${first.slice(1)}`))).toEqual({ state: "unchecked" });
    expect(world.rows.size).toBe(0);
    expect(await contacts(hamed)).toEqual([]);
  });

  it("finds no invite for a link whose inviter was edited, and says only that it is no longer valid", async () => {
    const { sam, hamed, kim } = people();
    await withCard(sam, "Sam");
    const made = await makeInvite(sam.ctx);
    if (!made.ok) {
      throw new Error(made.code);
    }
    expect(await openLink(hamed.ctx, withPart(made.url, 3, kim.account))).toEqual({ state: "no_longer_valid" });
  });

  it("reads every link error, its own invite, and refusals of the person's own state", async () => {
    const { sam, hamed } = people();
    await withCard(sam, "Sam");
    const made = await makeInvite(sam.ctx);
    if (!made.ok) {
      throw new Error(made.code);
    }
    expect(await openLink(hamed.ctx, `https://${LINK_HOST}/g#x`)).toEqual({ state: "groups_not_yet" });
    expect(await openLink(hamed.ctx, "https://example.com/i#2.a")).toEqual({ state: "not_an_invite_link" });
    expect(await openLink(hamed.ctx, `https://${LINK_HOST}/i#1.a.b.c`)).toEqual({ state: "invite_too_old" });
    expect(await openLink(hamed.ctx, `https://${LINK_HOST}/i#3.a`)).toEqual({ state: "unknown_invite_version" });
    expect(await openLink(sam.ctx, made.url)).toEqual({ state: "own_invite" });
    world.failing.set("post_invite_peek", 1);
    expect(await openLink(hamed.ctx, made.url)).toEqual({ state: "offline" });
  });

  it("asks for the redeemer's card before joining, and links nobody the person blocked", async () => {
    const { sam, hamed } = people();
    await withCard(sam, "Sam");
    const made = await makeInvite(sam.ctx);
    if (!made.ok) {
      throw new Error(made.code);
    }
    const look = ready(await openLink(hamed.ctx, made.url));
    expect(await join(hamed.ctx, look.look)).toEqual({ state: "no_card" });
    await withCard(hamed, "Hamed");
    world.blocks.add(`${hamed.account}>${sam.account}`);
    expect(await join(hamed.ctx, look.look)).toEqual({ state: "no_longer_valid" });
    expect(world.invites.get(made.id)?.used).toBeUndefined();
  });

  it("reads the inviter's record again for a look more than 10 minutes old", async () => {
    const { sam, hamed } = people();
    await withCard(sam, "Sam");
    await withCard(hamed, "Hamed");
    const made = await makeInvite(sam.ctx);
    if (!made.ok) {
      throw new Error(made.code);
    }
    const look = ready(await openLink(hamed.ctx, made.url));
    world.now += 11 * 60_000;
    // the line changed meanwhile: the redemption landed, but nothing is pinned, and this side's row goes
    world.lines.set(sam.account, [new Uint8Array(32).fill(8)]);
    expect(await join(hamed.ctx, look.look)).toEqual({ state: "unchecked" });
    expect(await contacts(hamed)).toEqual([]);
    expect(world.rows.has(`${hamed.account}>${sam.account}`)).toBe(false);
  });

  it("leaves the row of someone the person has already, by their records or by their Sylo alone, where such a link fails", async () => {
    for (const lost of ["sylo", "records"]) {
      const { sam, hamed } = people();
      await withCard(sam, "Sam");
      await withCard(hamed, "Hamed");
      await invitedAndJoined(sam, hamed);
      await flush();
      const made = await makeInvite(sam.ctx);
      if (!made.ok) {
        throw new Error(made.code);
      }
      const look = ready(await openLink(hamed.ctx, made.url));
      if (lost === "sylo") {
        hamed.sylo.contacts.delete(sam.account);
      } else {
        hamed.records.of("contact").clear();
      }
      world.now += 11 * 60_000;
      world.lines.set(sam.account, [new Uint8Array(32).fill(8)]);
      expect(await join(hamed.ctx, look.look)).toEqual({ state: "unchecked" });
      expect(world.rows.has(`${hamed.account}>${sam.account}`), lost).toBe(true);
    }
  });
});

describe("the inviter's checks (rule 51.2)", () => {
  it("answers Not them itself when the join proof fails, with no name, and the redeemer learns the invite is no longer valid", async () => {
    const { sam, hamed, kim } = people();
    await withCard(sam, "Sam");
    await withCard(hamed, "Hamed");
    const { id } = await invitedAndJoined(sam, hamed);
    // a backend that names another first id than the redemption carried
    world.servedFirst.set(id, kim.account);
    const done = await completeLinks(sam.ctx);
    expect(done.linked).toBe(0);
    expect(done.notices).toEqual([{ kind: "unchecked", at: world.now }]);
    expect(world.invites.get(id)?.undone).toBe(world.now);
    expect(world.rows.size).toBe(0);
    expect(await contacts(sam)).toEqual([]);
    expect(sam.device.signs).toHaveLength(0);
    // Hamed's phone, at its next start
    const notices = await checkRedemptions(hamed.ctx);
    expect(notices).toEqual([{ kind: "no_longer_valid", name: "Sam", at: world.now }]);
    expect(await contacts(hamed)).toEqual([]);
    await flush();
    expect(hamed.sylo.sets.some((each) => each.op === "remove" && each.account === sam.account)).toBe(true);
  });

  it("answers Not them when the join proof itself doesn't check, whatever the line says", async () => {
    const { sam, hamed } = people();
    await withCard(sam, "Sam");
    await withCard(hamed, "Hamed");
    const { id } = await invitedAndJoined(sam, hamed);
    world.servedProof.set(id, "A".repeat(43));
    const done = await completeLinks(sam.ctx);
    expect(done.notices.map((each) => each.kind)).toEqual(["unchecked"]);
    expect(world.invites.get(id)?.undone).toBeDefined();
    expect(sam.device.signs).toHaveLength(0);
  });

  it("answers Not them when the redeemer's served line isn't the proof's first id", async () => {
    const { sam, hamed } = people();
    await withCard(sam, "Sam");
    await withCard(hamed, "Hamed");
    const { id } = await invitedAndJoined(sam, hamed);
    world.lines.set(hamed.account, [new Uint8Array(32).fill(7)]);
    const done = await completeLinks(sam.ctx);
    expect(done.notices.map((each) => each.kind)).toEqual(["unchecked"]);
    expect(world.invites.get(id)?.undone).toBeDefined();
  });

  it("answers Not them when a card that is there doesn't open, and waits for one that isn't there yet", async () => {
    const { sam, hamed } = people();
    await withCard(sam, "Sam");
    await withCard(hamed, "Hamed");
    const { id } = await invitedAndJoined(sam, hamed);
    const box = world.cards.get(`${hamed.account}>${sam.account}`);
    world.cards.delete(`${hamed.account}>${sam.account}`);
    // no card yet: linked all the same, shown as "Someone" until one comes
    expect((await completeLinks(sam.ctx)).linked).toBe(1);
    expect((await contacts(sam))[0]?.body.card).toBeUndefined();
    if (box !== undefined) {
      world.cards.set(`${hamed.account}>${sam.account}`, { ...box, seq: 99 });
    }
    await syncCards(sam.ctx);
    expect((await contacts(sam))[0]?.body.card?.name).toBe("Hamed");

    // a box that doesn't open, at another link
    const second = people();
    await withCard(second.sam, "Sam");
    await withCard(second.hamed, "Hamed");
    const again = await invitedAndJoined(second.sam, second.hamed);
    const kept = world.cards.get(`${second.hamed.account}>${second.sam.account}`);
    if (kept !== undefined) {
      world.cards.set(`${second.hamed.account}>${second.sam.account}`, { ...kept, card: new TextEncoder().encode("{}") });
    }
    expect((await completeLinks(second.sam.ctx)).notices.map((each) => each.kind)).toEqual(["unchecked"]);
    expect(world.invites.get(again.id)?.undone).toBeDefined();
    expect(id).not.toBe(again.id);
  });

  it("past Not them's 30 days, removes a failing redeemer silently instead of undoing", async () => {
    const { sam, hamed, kim } = people();
    await withCard(sam, "Sam");
    await withCard(hamed, "Hamed");
    const { id } = await invitedAndJoined(sam, hamed);
    world.servedFirst.set(id, kim.account);
    world.now += 31 * DAY_MS;
    const done = await completeLinks(sam.ctx);
    expect(done.notices.map((each) => each.kind)).toEqual(["unchecked"]);
    expect(world.invites.get(id)?.undone).toBeUndefined();
    expect(world.rows.has(`${sam.account}>${hamed.account}`)).toBe(false);
    // the other side's row stays: nothing tells it
    expect(world.rows.has(`${hamed.account}>${sam.account}`)).toBe(true);
  });

  it("waits for an invite record that hasn't reached this device, and past 30 days removes the redeemer silently", async () => {
    const { sam, hamed } = people();
    await withCard(sam, "Sam");
    await withCard(hamed, "Hamed");
    const { id } = await invitedAndJoined(sam, hamed);
    const record = sam.records.of(INVITE_KIND).get(id);
    sam.records.of(INVITE_KIND).delete(id);
    expect(await completeLinks(sam.ctx)).toEqual({ linked: 0, notices: [], asleep: false });
    expect(world.rows.size).toBe(2);
    if (record !== undefined) {
      sam.records.of(INVITE_KIND).set(id, record);
    }
    expect((await completeLinks(sam.ctx)).linked).toBe(1);

    const second = people();
    await withCard(second.sam, "Sam");
    await withCard(second.hamed, "Hamed");
    const other = await invitedAndJoined(second.sam, second.hamed);
    second.sam.records.of(INVITE_KIND).delete(other.id);
    world.now += 31 * DAY_MS;
    expect(await completeLinks(second.sam.ctx)).toEqual({ linked: 0, notices: [], asleep: false });
    expect(world.rows.has(`${second.sam.account}>${second.hamed.account}`)).toBe(false);
    expect(world.invites.get(other.id)?.undone).toBeUndefined();
  });

  it("removes a redeemer the inviter blocked silently, never undoes, never pins", async () => {
    const { sam, hamed } = people();
    await withCard(sam, "Sam");
    await withCard(hamed, "Hamed");
    const { id } = await invitedAndJoined(sam, hamed);
    // a block that raced the redemption on another of Sam's devices
    world.blocks.add(`${sam.account}>${hamed.account}`);
    expect(await completeLinks(sam.ctx)).toEqual({ linked: 0, notices: [], asleep: false });
    expect(world.invites.get(id)?.undone).toBeUndefined();
    expect(sam.device.signs).toHaveLength(0);
    expect(await contacts(sam)).toEqual([]);
  });
});

describe("D and E: Not them, single use, a forwarded link, linking again", () => {
  it("Not them on the inviter's side removes the redeemer, who is told the invite is no longer valid", async () => {
    const { sam, hamed } = people();
    await withCard(sam, "Sam");
    await withCard(hamed, "Hamed");
    await invitedAndJoined(sam, hamed);
    await completeLinks(sam.ctx);
    const id = (await contacts(sam))[0]?.id ?? "";
    expect(await notThem(sam.ctx, id)).toEqual({ ok: true });
    expect(await contacts(sam)).toEqual([]);
    expect(sam.records.of("contact-pin").size).toBe(0);
    await flush();
    expect(sam.sylo.sets.filter((each) => each.op === "remove").map((each) => each.account)).toEqual([hamed.account]);
    expect(world.rows.size).toBe(0);
    expect(await checkRedemptions(hamed.ctx)).toEqual([{ kind: "no_longer_valid", name: "Sam", at: world.now }]);
    // once an hour at most
    expect(await checkRedemptions(hamed.ctx)).toEqual([]);
  });

  it("refuses Not them past 30 days, to the redeemer, and off a phone", async () => {
    const { sam, hamed } = people();
    await withCard(sam, "Sam");
    await withCard(hamed, "Hamed");
    await invitedAndJoined(sam, hamed);
    await completeLinks(sam.ctx);
    const samsId = (await contacts(sam))[0]?.id ?? "";
    const hamedsId = (await contacts(hamed))[0]?.id ?? "";
    expect(await notThem(hamed.ctx, hamedsId)).toEqual({ ok: false, code: "too_late" });
    const desktop = { ...sam.ctx, place: "desktop" as const };
    expect(await notThem(desktop, samsId)).toEqual({ ok: false, code: "use_phone" });
    world.now += 30 * DAY_MS + 1;
    expect(await notThem(sam.ctx, samsId)).toEqual({ ok: false, code: "too_late" });
  });

  it("is used once: a forwarded link links whoever used it first, shown by their own name with Not them; the one meant is told no longer valid", async () => {
    const { sam, hamed, kim } = people();
    await withCard(sam, "Sam");
    await withCard(hamed, "Hamed");
    await withCard(kim, "Kim", "penguin");
    const made = await makeInvite(sam.ctx);
    if (!made.ok) {
      throw new Error(made.code);
    }
    const kimsLook = ready(await openLink(kim.ctx, made.url));
    expect((await join(kim.ctx, kimsLook.look)).state).toBe("joined");
    expect(await openLink(hamed.ctx, made.url)).toEqual({ state: "no_longer_valid" });
    await completeLinks(sam.ctx);
    const [only] = await contacts(sam);
    expect(only?.body.card?.name).toBe("Kim");
    expect(only?.body.side).toBe("inviter");
    // Kim's own retry is answered as the first time
    expect(ready(await openLink(kim.ctx, made.url)).used).toBe(world.now);
  });

  it("links again through a new invite: a new pin and key, the label and page kept, cards read under the new key", async () => {
    const { sam, hamed } = people();
    await withCard(sam, "Sam");
    await withCard(hamed, "Hamed");
    await invitedAndJoined(sam, hamed);
    await completeLinks(sam.ctx);
    const before = (await contacts(hamed))[0];
    await setLabel(hamed.ctx, before?.id ?? "", "family");
    // Hamed's card moves on to rev 2 at Sam's before they link again
    await withCard(hamed, "Hamed B");
    await syncCards(sam.ctx);
    const samsBefore = (await contacts(sam))[0];
    expect(samsBefore?.body).toMatchObject({ card: { name: "Hamed B" }, rev: 2 });
    const made = await makeInvite(sam.ctx);
    if (!made.ok) {
      throw new Error(made.code);
    }
    const look = ready(await openLink(hamed.ctx, made.url));
    expect(look.already).toBe(true);
    expect((await join(hamed.ctx, look.look)).state).toBe("joined");
    const after = await contacts(hamed);
    expect(after).toHaveLength(1);
    expect(after[0]?.id).toBe(before?.id);
    expect(after[0]?.body).toMatchObject({ label: "family", invite: made.id, rev: 0 });
    expect(after[0]?.body.key).not.toBe(before?.body.key);
    expect((await completeLinks(sam.ctx)).linked).toBe(1);
    expect(await contacts(sam)).toHaveLength(1);
    // Sam opened Hamed's rev-1 box under the new key, never judged by the old key's rev 2
    const samsAfter = (await contacts(sam))[0];
    expect(samsAfter?.body).toMatchObject({ card: { name: "Hamed B" }, rev: 1, invite: made.id, key: after[0]?.body.key });
    await syncCards(hamed.ctx);
    expect((await contacts(hamed))[0]?.body.rev).toBe(1);
  });

  for (const order of ["in the order made", "newest first"] as const) {
    it(`keeps the same link on both sides when one person redeems two invites ${order}`, async () => {
      const { sam, hamed } = people();
      await withCard(sam, "Sam");
      await withCard(hamed, "Hamed");
      const first = await makeInvite(sam.ctx);
      const second = await makeInvite(sam.ctx);
      if (!first.ok || !second.ok) {
        throw new Error("no invite");
      }
      const urls = order === "in the order made" ? [first.url, second.url] : [second.url, first.url];
      for (const url of urls) {
        world.now += 60_000;
        expect((await join(hamed.ctx, ready(await openLink(hamed.ctx, url)).look)).state).toBe("joined");
      }
      expect((await completeLinks(sam.ctx)).linked).toBe(1);
      const [samsHamed] = await contacts(sam);
      const [hamedsSam] = await contacts(hamed);
      expect(samsHamed?.body.key).toBe(hamedsSam?.body.key);
      expect(samsHamed?.body.invite).toBe(hamedsSam?.body.invite);
      expect(samsHamed?.body.card?.name).toBe("Hamed");
      // both invites are handled, and neither keeps its secret
      expect((sam.records.bodies(INVITE_KIND) as InviteBody[]).map((each) => [each.done, each.secret])).toEqual([
        ["linked", undefined],
        ["linked", undefined],
      ]);
      expect(await completeLinks(sam.ctx)).toEqual({ linked: 0, notices: [], asleep: false });
    });
  }
});

describe("what waits and what fails (security review)", () => {
  it("walks a contact from the pin kept when the backend serves their invite as still to be completed, and changes nothing where that fails", async () => {
    const { sam, hamed } = people();
    await withCard(sam, "Sam");
    await withCard(hamed, "Hamed");
    const invite = await makeInvite(sam.ctx);
    const { id, url } = invite.ok ? invite : { id: "", url: "" };
    const made = world.now;
    world.now += 60_000;
    expect((await join(hamed.ctx, ready(await openLink(hamed.ctx, url)).look)).state).toBe("joined");
    const invites = new Map(sam.records.of(INVITE_KIND));
    const toLink = vi.spyOn(sam.ctx.furthest, "toLink");
    world.now += 60_000;
    expect((await completeLinks(sam.ctx)).linked).toBe(1);
    expect(sam.device.signs.at(-1)?.from).toBeUndefined();
    // the person asked for this link as they made the invite, whenever the backend says it was used
    expect(toLink.mock.lastCall?.[2]).toMatchObject({ asked: made, firstId: firstIdOf(hamed.device.me) });
    const pin = sam.records.of("contact-pin").get(hamed.account)?.envelope;
    const rolledBack = () => {
      for (const [name, record] of invites) {
        sam.records.of(INVITE_KIND).set(name, { ...record });
      }
      world.now += DAY_MS;
    };
    rolledBack();
    sam.device.pinRefusals.set(hamed.account, "unknown_key");
    world.calls.splice(0);
    expect(await completeLinks(sam.ctx)).toEqual({ linked: 0, notices: [], asleep: false });
    expect(sam.records.of("contact-pin").get(hamed.account)?.envelope).toEqual(pin);
    expect(await contacts(sam)).toHaveLength(1);
    expect(world.calls.some((call) => call.startsWith("undo"))).toBe(false);
    sam.device.pinRefusals.clear();
    rolledBack();
    expect((await completeLinks(sam.ctx)).linked).toBe(1);
    expect(sam.device.signs.at(-1)?.from).toEqual(pin);
    expect((await contacts(sam))[0]?.body.invite).toBe(id);
    // on the other side the link is asked for as it is opened
    const asked = vi.spyOn(hamed.ctx.furthest, "toLink");
    const again = await makeInvite(sam.ctx);
    const look = ready(await openLink(hamed.ctx, again.ok ? again.url : ""));
    world.now += 1000;
    expect((await join(hamed.ctx, look.look)).state).toBe("joined");
    expect(asked.mock.lastCall?.[2]).toMatchObject({ asked: world.now - 1000 });
    expect(hamed.device.signs.at(-1)?.from).toBeDefined();
  });

  it("keeps no link whose pin doesn't go on from the furthest one, and says which only where that is known", async () => {
    const { sam, hamed } = people();
    await withCard(sam, "Sam");
    await withCard(hamed, "Hamed");
    const made = await makeInvite(sam.ctx);
    const { look } = ready(await openLink(hamed.ctx, made.ok ? made.url : ""));
    const toLink = vi.spyOn(hamed.ctx.furthest, "toLink");
    // the note couldn't be read
    toLink.mockResolvedValueOnce({ ok: true, from: undefined, ended: [] }).mockRejectedValueOnce(new Error("the store is shut"));
    expect(await join(hamed.ctx, look)).toEqual({ state: "try_later" });
    // another pass went further meanwhile
    vi.spyOn(hamed.ctx.furthest, "signed").mockResolvedValueOnce(false);
    expect(await join(hamed.ctx, look)).toEqual({ state: "try_later" });
    expect(await contacts(hamed)).toEqual([]);
    hamed.device.pinRefusals.set(sam.account, "contact_mismatch");
    expect(await join(hamed.ctx, look)).toEqual({ state: "unchecked" });
    expect([await contacts(hamed), hamed.records.of("contact-pin").size]).toEqual([[], 0]);
  });

  it("keeps no link while what this phone noted of the contact can't be read, and does the next time", async () => {
    const { sam, hamed } = people();
    await withCard(sam, "Sam");
    await withCard(hamed, "Hamed");
    await invitedAndJoined(sam, hamed);
    vi.spyOn(sam.ctx.furthest, "toLink").mockRejectedValueOnce(new Error("the store is shut"));
    expect(await completeLinks(sam.ctx)).toEqual({ linked: 0, notices: [], asleep: false });
    expect([sam.device.signs, await contacts(sam)]).toEqual([[], []]);
    world.now += DAY_MS;
    expect((await completeLinks(sam.ctx)).linked).toBe(1);
  });

  it("links a contact who once locked a device out: a moved or card-less check waits, never answers Not them", async () => {
    const { sam, hamed } = people();
    await withCard(sam, "Sam");
    await withCard(hamed, "Hamed");
    const { id } = await invitedAndJoined(sam, hamed);
    for (const code of ["moved", "old_identity", "rotated_epoch", "stale_card", "no_card"]) {
      sam.device.personRefusals.set(hamed.account, code);
      world.now += 16 * 60_000;
      expect(await completeLinks(sam.ctx)).toEqual({ linked: 0, notices: [], asleep: false });
      expect(world.invites.get(id)?.undone).toBeUndefined();
    }
    // reads of a waiting redeemer's record are bounded: none again within 15 minutes
    sam.device.personRefusals.delete(hamed.account);
    const reads = world.calls.filter((each) => each === `get_person ${sam.account}`).length;
    for (const minutes of [5, 5]) {
      world.now += minutes * 60_000;
      expect(await completeLinks(sam.ctx)).toEqual({ linked: 0, notices: [], asleep: false });
    }
    expect(world.calls.filter((each) => each === `get_person ${sam.account}`).length).toBe(reads);
    // passes that didn't read never push the next read further off
    world.now += 6 * 60_000;
    expect((await completeLinks(sam.ctx)).linked).toBe(1);
    expect(world.rows.size).toBe(2);
  });

  it("drops the secret of a redemption abandoned past 30 days, and of one undone from another device", async () => {
    const { sam, hamed, kim } = people();
    await withCard(sam, "Sam");
    await withCard(hamed, "Hamed");
    await withCard(kim, "Kim");
    await invitedAndJoined(sam, hamed);
    const second = await invitedAndJoined(sam, kim);
    sam.device.personRefusals.set(hamed.account, "moved");
    await sam.ctx.routes.undo(second.id);
    world.now += 31 * 86_400_000;
    expect(await completeLinks(sam.ctx)).toEqual({ linked: 0, notices: [], asleep: false });
    expect((sam.records.bodies(INVITE_KIND) as InviteBody[]).map((each) => [each.done, each.secret])).toEqual([
      ["removed", undefined],
      ["removed", undefined],
    ]);
    expect(world.rows.has(`${sam.account}>${hamed.account}`)).toBe(false);
  });

  it("keeps nothing and leaves the row when joining fails for now, and finishes when the link is opened again", async () => {
    const { sam, hamed } = people();
    await withCard(sam, "Sam");
    await withCard(hamed, "Hamed");
    const made = await makeInvite(sam.ctx);
    if (!made.ok) {
      throw new Error(made.code);
    }
    hamed.device.pinRefusals.set(sam.account, "no_card");
    expect(await join(hamed.ctx, ready(await openLink(hamed.ctx, made.url)).look)).toEqual({ state: "try_later" });
    expect(await contacts(hamed)).toEqual([]);
    expect(world.rows.has(`${hamed.account}>${sam.account}`)).toBe(true);
    hamed.device.pinRefusals.delete(sam.account);
    const again = ready(await openLink(hamed.ctx, made.url));
    expect(again.used).toBeDefined();
    expect((await join(hamed.ctx, again.look)).state).toBe("joined");
    expect(await contacts(hamed)).toHaveLength(1);
  });

  it("takes this side's row away only when a check says the inviter isn't who the link names", async () => {
    const { sam, hamed } = people();
    await withCard(sam, "Sam");
    await withCard(hamed, "Hamed");
    const made = await makeInvite(sam.ctx);
    if (!made.ok) {
      throw new Error(made.code);
    }
    const look = ready(await openLink(hamed.ctx, made.url));
    hamed.device.pinRefusals.set(sam.account, "contact_mismatch");
    expect(await join(hamed.ctx, look.look)).toEqual({ state: "unchecked" });
    expect(world.rows.has(`${hamed.account}>${sam.account}`)).toBe(false);
  });

  it("makes no invite before the backend holds the person's card, and shows no name for an inviter whose card isn't served", async () => {
    const { sam, hamed } = people();
    await withCard(sam, "Sam");
    world.noCard.add(sam.account);
    expect(await makeInvite(sam.ctx)).toEqual({ ok: false, code: "card_required" });
    world.noCard.delete(sam.account);
    const made = await makeInvite(sam.ctx);
    if (!made.ok) {
      throw new Error(made.code);
    }
    world.noCard.add(sam.account);
    expect(await openLink(hamed.ctx, made.url)).toEqual({ state: "try_later" });
  });

  it("lets a queued removal go when the contact was linked again meanwhile on another device", async () => {
    const records = new FakeRecords();
    world = new LinkWorld();
    const sam = sideOf(world, crypto, 1);
    const desktop = sideOf(world, crypto, 2, { records, place: "desktop" });
    const phone = sideOf(world, crypto, 2, { records });
    await withCard(sam, "Sam");
    await withCard(phone, "Hamed");
    await invitedAndJoined(sam, phone);
    // the desktop removes Hamed's Sam while the records don't answer: its part for the records waits
    const kept = await contacts(desktop);
    records.asleep = true;
    expect(await desktop.ctx.outbox.send(endingsOf(kept))).toBeGreaterThan(0);
    records.asleep = false;
    // the phone links with Sam again meanwhile
    await invitedAndJoined(sam, phone);
    expect(await desktop.ctx.outbox.flush()).toBe(0);
    expect(await contacts(phone)).toHaveLength(1);
    expect(records.of("contact-pin").has(sam.account)).toBe(true);
  });

  it("still removes a contact whose record only changed (a label) meanwhile, and keeps what a version conflict held back", async () => {
    const records = new FakeRecords();
    world = new LinkWorld();
    const sam = sideOf(world, crypto, 1);
    const desktop = sideOf(world, crypto, 2, { records, place: "desktop" });
    const phone = sideOf(world, crypto, 2, { records });
    await withCard(sam, "Sam");
    await withCard(phone, "Hamed");
    await invitedAndJoined(sam, phone);
    const kept = await contacts(desktop);
    records.asleep = true;
    await desktop.ctx.outbox.send(endingsOf(kept));
    records.asleep = false;
    // the phone changes the label meanwhile: the same link, a newer version
    expect(await setLabel(phone.ctx, kept[0]?.id ?? "", "family")).toEqual({ ok: true });
    // another device moves a record first once: nothing is let go, and the next pass goes through
    const changeset = records.changeset;
    let conflicts = 1;
    records.changeset = async (changes) => {
      if (conflicts > 0) {
        conflicts -= 1;
        return { ok: false, code: "version_conflict", conflicts: [{ index: 0, version: 1 }] };
      }
      return changeset(changes);
    };
    expect(await desktop.ctx.outbox.flush()).toBeGreaterThan(0);
    expect(await desktop.ctx.outbox.flush()).toBe(0);
    expect(records.of(CONTACT_KIND).size).toBe(0);
    expect(records.of("contact-pin").size).toBe(0);
  });

  it("reads one record for an account two phones kept at once, and removes every one of them", async () => {
    const { sam, hamed } = people();
    await withCard(sam, "Sam");
    await withCard(hamed, "Hamed");
    await invitedAndJoined(sam, hamed);
    const [only] = await contacts(hamed);
    if (only === undefined) {
      throw new Error("none");
    }
    hamed.records.of(CONTACT_KIND).set("Z".repeat(22), { version: 1, envelope: new TextEncoder().encode(JSON.stringify(only.body)) });
    const shown = await contacts(hamed);
    expect(shown).toHaveLength(1);
    expect(await removeContact(hamed.ctx, shown[0]?.id ?? "")).toEqual({ ok: true });
    expect(hamed.records.of(CONTACT_KIND).size).toBe(0);
  });
});

describe("removal, blocking and rows that went away (rules 58 and 60)", () => {
  async function linked(): Promise<{ sam: Side; hamed: Side }> {
    const { sam, hamed } = people();
    await withCard(sam, "Sam");
    await withCard(hamed, "Hamed");
    await invitedAndJoined(sam, hamed);
    await completeLinks(sam.ctx);
    return { sam, hamed };
  }

  it("what the two's chats go by is noted as the link is kept, and the card held of a contact goes as they are removed", async () => {
    const { sam, hamed } = people();
    await withCard(sam, "Sam");
    await withCard(hamed, "Hamed");
    const told: unknown[][] = [];
    const notes: ContactNotes = {
      pinned: async (_device, contact, pin, walk) => void told.push(["pinned", contact, pin.ok, walk?.from]),
      served: async (_device, read) => void told.push(["served", read.contact, read.link]),
      removed: async (me, contact) => void told.push(["removed", me, contact]),
    };
    Object.assign(hamed.ctx, { notes });
    await invitedAndJoined(sam, hamed);
    const [kept] = await contacts(hamed);
    expect(told).toEqual([
      ["pinned", sam.account, true, 0],
      ["served", sam.account, kept?.body.invite],
    ]);
    expect(await removeContact(hamed.ctx, kept?.id ?? "")).toEqual({ ok: true });
    expect(told.at(-1)).toEqual(["removed", hamed.account, sam.account]);
  });

  it("removes silently: the other side's row, its reads of the record and the remover's last card are as they were", async () => {
    const { sam, hamed } = await linked();
    const before = { rows: [...world.rows], cards: [...world.cards.keys()], person: world.person(sam.account, hamed.account) };
    const id = (await contacts(hamed))[0]?.id ?? "";
    expect(await removeContact(hamed.ctx, id)).toEqual({ ok: true });
    expect(world.rows.has(`${hamed.account}>${sam.account}`)).toBe(false);
    expect(world.rows.has(`${sam.account}>${hamed.account}`)).toBe(true);
    expect([...world.cards.keys()]).toEqual(before.cards);
    expect(world.person(sam.account, hamed.account)).toEqual(before.person);
    expect(await contacts(hamed)).toEqual([]);
    expect(hamed.records.of("contact-pin").size).toBe(0);
    // Sam's side: nothing to tell
    expect(await rowsGone(sam.ctx)).toEqual([]);
    expect(await contacts(sam)).toHaveLength(1);
    await syncCards(sam.ctx);
    expect((await contacts(sam))[0]?.body.card?.name).toBe("Hamed");
    expect(before.rows).toHaveLength(2);
  });

  it("blocks a contact: the block, the Sylo told blocked and remove, the records gone, the name kept for the blocked list", async () => {
    const { sam, hamed } = await linked();
    const id = (await contacts(hamed))[0]?.id ?? "";
    expect(await blockContact(hamed.ctx, id)).toEqual({ ok: true });
    expect(world.blocks.has(`${hamed.account}>${sam.account}`)).toBe(true);
    expect(world.rows.has(`${sam.account}>${hamed.account}`)).toBe(true);
    await flush();
    const told = hamed.sylo.sets.map((each) => `${each.list} ${each.op}`);
    expect(told).toEqual(expect.arrayContaining(["contacts remove", "blocked add"]));
    expect(hamed.records.bodies("blocked-name")).toEqual([{ account: sam.account, name: "Sam", creature: "fox" }]);
    expect(await contacts(hamed)).toEqual([]);
    expect(await rowsGone(sam.ctx)).toEqual([]);
  });

  it("refuses every change on a web device; the desktop app removes", async () => {
    const { sam, hamed } = await linked();
    const id = (await contacts(hamed))[0]?.id ?? "";
    const web = { ...hamed.ctx, place: "web" as const };
    expect(await removeContact(web, id)).toEqual({ ok: false, code: "read_only" });
    expect(await blockContact(web, id)).toEqual({ ok: false, code: "read_only" });
    expect(await setLabel(web, id, "family")).toEqual({ ok: false, code: "read_only" });
    expect(await stopAllSharing(web)).toMatchObject({ ok: false, code: "read_only" });
    expect(await openLink(web, "https://link.staging.sylo.im/i#2.a.b.c.d")).toMatchObject({ state: "malformed_invite" });
    const desktop = { ...hamed.ctx, place: "desktop" as const };
    expect(await join(desktop, {} as never)).toEqual({ state: "use_phone" });
    expect(await completeLinks({ ...sam.ctx, place: "desktop" })).toEqual({ linked: 0, notices: [], asleep: false });
    expect(await removeContact(desktop, id)).toEqual({ ok: true });
  });

  it("nudges the account's own object once the backend took a removal, a block, Not them or a stop of all sharing, and never else (chats spec, rule 25)", async () => {
    const nudged = async (act: (ctx: Side["ctx"], id: string) => Promise<{ readonly ok: boolean }>, side: "sam" | "hamed" = "hamed"): Promise<number> => {
      const pair = await linked();
      const nudge = vi.fn();
      const ctx = { ...pair[side].ctx, fresh: nudge };
      expect((await act(ctx, (await contacts(pair[side]))[0]?.id ?? "")).ok).toBe(true);
      return nudge.mock.calls.length;
    };
    expect(await nudged(removeContact)).toBe(1);
    expect(await nudged(blockContact)).toBe(1);
    expect(await nudged(notThem, "sam")).toBe(1);
    expect(await nudged((given) => stopAllSharing(given))).toBe(1);
    // refused at the backend, and on a web device, which changes nothing: none
    const { hamed } = await linked();
    const fresh = vi.fn();
    const id = (await contacts(hamed))[0]?.id ?? "";
    const refused = async () => ({ ok: false as const, reason: "network" as const });
    const ctx = { ...hamed.ctx, fresh, routes: { ...hamed.ctx.routes, deleteContact: refused }, blocks: { ...hamed.ctx.blocks, block: refused } };
    expect([(await removeContact(ctx, id)).ok, (await blockContact(ctx, id)).ok, (await stopAllSharing(ctx)).ok]).toEqual([false, false, false]);
    const web = { ...hamed.ctx, fresh, place: "web" as const };
    expect([(await removeContact(web, id)).ok, (await blockContact(web, id)).ok, (await stopAllSharing(web)).ok]).toEqual([false, false, false]);
    expect(fresh).not.toHaveBeenCalled();
  });

  it("says a contact isn't connected any more only after reading its own records, redemptions and invites", async () => {
    const { sam, hamed } = await linked();
    // a purge took the other account's rows both ways
    world.rows.clear();
    expect(await rowsGone(hamed.ctx)).toEqual([{ kind: "not_connected", name: "Sam", at: world.now }]);
    expect(await contacts(hamed)).toEqual([]);
    // Sam's other device answered Not them: Sam's own records go, quietly
    const again = await linked();
    const invite = [...world.invites.values()].find((each) => each.inviter === again.sam.account);
    if (invite !== undefined) {
      await again.sam.ctx.routes.undo(invite.id);
    }
    expect(await rowsGone(again.sam.ctx)).toEqual([]);
    expect(await contacts(again.sam)).toEqual([]);
    expect(await rowsGone(again.hamed.ctx)).toEqual([{ kind: "no_longer_valid", name: "Sam", at: world.now }]);
    expect(sam.account).not.toBe("");
  });
});

describe("whose words go with the contact (rules 60 and 73)", () => {
  /** What the Sylo was told of the contacts list's removals: whether each takes the records too. */
  const removals = (side: Side): (true | undefined)[] =>
    side.sylo.sets.filter((each) => each.list === "contacts" && each.op === "remove").map((each) => each.forget);

  async function linked(): Promise<{ sam: Side; hamed: Side }> {
    const { sam, hamed } = people();
    await withCard(sam, "Sam");
    await withCard(hamed, "Hamed");
    await invitedAndJoined(sam, hamed);
    await completeLinks(sam.ctx);
    return { sam, hamed };
  }

  it("a row that went away with nothing to say why takes every record of the two with it", async () => {
    const { hamed } = await linked();
    world.rows.clear();
    expect(await rowsGone(hamed.ctx)).toMatchObject([{ kind: "not_connected" }]);
    expect(removals(hamed)).toEqual([true]);
  });

  it("the chat with them stays in the person's list first, then the Sylo hears of it, and their records go last", async () => {
    const { hamed } = await linked();
    const told: string[] = [];
    let isListed = false;
    const outbox = new Outbox({
      store: hamed.store,
      key: async () => "sylo.people.outbox.chats",
      client: () => hamed.client,
      device: async () => hamed.device,
      records: hamed.records,
      keepListed: async (account) => {
        told.push(account);
        return isListed;
      },
    });
    world.rows.clear();
    await rowsGone({ ...hamed.ctx, outbox });
    // nobody answered: nothing of it is done, so another device finds it whole
    expect([told, removals(hamed), hamed.records.of("contact").size, hamed.records.of("contact-pin").size]).toEqual([[...told], [], 1, 1]);
    expect(told.length).toBeGreaterThan(0);
    isListed = true;
    hamed.sylo.silent = true;
    const flushed = outbox.flush();
    await flush();
    hamed.sylo.disconnect();
    expect(await flushed).toBe(3);
    // the Sylo didn't hear it, so the records stay too
    expect(hamed.records.of("contact").size).toBe(1);
    hamed.sylo.silent = false;
    hamed.sylo.connect();
    expect(await outbox.flush()).toBe(0);
    expect([removals(hamed).at(-1), hamed.records.of("contact").size, hamed.records.of("contact-pin").size]).toEqual([true, 0, 0]);
    expect(new Set(told)).toEqual(new Set(hamed.sylo.sets.filter(({ op }) => op === "remove").map(({ account }) => account)));
  });

  it("any other end of a contact says nothing of the chat, and waits for nobody but the Sylo", async () => {
    const { hamed } = await linked();
    const keepListed = vi.fn(async () => false);
    const input = { store: hamed.store, key: async () => "sylo.people.outbox.chats", client: () => hamed.client };
    const outbox = new Outbox({ ...input, device: async () => hamed.device, records: hamed.records, keepListed });
    expect(await removeContact({ ...hamed.ctx, outbox }, (await contacts(hamed))[0]?.id ?? "")).toEqual({ ok: true });
    expect([keepListed.mock.calls, removals(hamed), hamed.records.of("contact").size]).toEqual([[], [undefined], 0]);
  });

  it("a removal, a block, a stop of all sharing and Not them on either side keep the records for a report", async () => {
    for (const end of [removeContact, blockContact]) {
      const { hamed } = await linked();
      expect(await end(hamed.ctx, (await contacts(hamed))[0]?.id ?? "")).toEqual({ ok: true });
      expect(removals(hamed)).toEqual([undefined]);
    }
    const stopped = await linked();
    await stopAllSharing(stopped.hamed.ctx);
    expect(removals(stopped.hamed)).toEqual([undefined]);
    const { sam, hamed } = await linked();
    expect(await notThem(sam.ctx, (await contacts(sam))[0]?.id ?? "")).toEqual({ ok: true });
    expect(removals(sam)).toEqual([undefined]);
    expect(await rowsGone(hamed.ctx)).toMatchObject([{ kind: "no_longer_valid" }]);
    expect(removals(hamed)).toEqual([undefined]);
  });

  it("a removal or a block made on another device forgets nothing here", async () => {
    const removed = await linked();
    const row = `${removed.hamed.account}>${removed.sam.account}`;
    // the other device's removal: the row, and the person's own records
    world.rows.delete(row);
    removed.hamed.records.of(CONTACT_KIND).clear();
    expect(await rowsGone(removed.hamed.ctx)).toEqual([]);
    expect(removals(removed.hamed)).toEqual([]);
    // the other device's block, whose records haven't gone yet: the person's own blocked list says why
    const blocked = await linked();
    await blocked.hamed.ctx.blocks.block(blocked.sam.account);
    world.rows.delete(`${blocked.hamed.account}>${blocked.sam.account}`);
    await rowsGone(blocked.hamed.ctx);
    expect(await contacts(blocked.hamed)).toEqual([]);
    expect(removals(blocked.hamed)).toEqual([undefined]);
  });

  it("forgets once the Sylo can be told, however long it was away", async () => {
    const { sam, hamed } = await linked();
    world.rows.clear();
    hamed.sylo.disconnect();
    await rowsGone(hamed.ctx);
    expect(removals(hamed)).toEqual([]);
    expect(await contacts(hamed)).toEqual([]);
    // a plain removal of the same account queued after it doesn't take the forgetting back
    await hamed.ctx.outbox.send([{ to: "sylo", list: "contacts", op: "remove", account: sam.account }]);
    hamed.sylo.connect();
    expect(await hamed.ctx.outbox.flush()).toBe(0);
    expect(removals(hamed)).toEqual([true]);
    expect(await hamed.ctx.outbox.flush()).toBe(0);
    expect(removals(hamed)).toEqual([true]);
  });

  it("a forget that waited is let go when the two linked again meanwhile, here or on another device", async () => {
    const { sam, hamed } = await linked();
    world.rows.clear();
    hamed.sylo.disconnect();
    await rowsGone(hamed.ctx);
    const waited = await hamed.ctx.outbox.pending();
    expect(waited).toHaveLength(1);
    await invitedAndJoined(sam, hamed);
    expect(await hamed.ctx.outbox.pending()).toEqual([]);
    // the same as another device's queue holds it, which never heard of the new link
    await hamed.ctx.outbox.send(waited);
    hamed.sylo.connect();
    expect(await hamed.ctx.outbox.flush()).toBe(0);
    expect(removals(hamed)).toEqual([]);
    expect(await contacts(hamed)).toHaveLength(1);
  });

  it("a forget waits while the records can't say whether the two linked again", async () => {
    const { hamed } = await linked();
    world.rows.clear();
    hamed.sylo.disconnect();
    await rowsGone(hamed.ctx);
    hamed.sylo.connect();
    hamed.records.asleep = true;
    expect(await hamed.ctx.outbox.flush()).toBe(1);
    expect(removals(hamed)).toEqual([]);
    hamed.records.asleep = false;
    expect(await hamed.ctx.outbox.flush()).toBe(0);
    expect(removals(hamed)).toEqual([true]);
  });
});

describe("Stop all sharing and a computer asleep", () => {
  it("cancels every open invite, removes every contact, tells nobody, and goes on after a failure", async () => {
    const { sam, hamed, kim } = people();
    await withCard(sam, "Sam");
    await withCard(hamed, "Hamed");
    await withCard(kim, "Kim");
    await invitedAndJoined(sam, hamed);
    await invitedAndJoined(sam, kim);
    await completeLinks(sam.ctx);
    const open = await makeInvite(sam.ctx);
    expect(open.ok).toBe(true);
    world.failing.set("delete_contact", 1);
    const first = await stopAllSharing(sam.ctx);
    expect(first).toMatchObject({ ok: false, code: "network", cancelled: 1, removed: 0 });
    expect(await isStopping(sam.ctx, sam.device.me)).toBe(true);
    // completion waits while a stop is under way
    expect(await completeLinks(sam.ctx)).toEqual({ linked: 0, notices: [], asleep: false });
    const second = await stopAllSharing(sam.ctx);
    expect(second).toMatchObject({ ok: true, removed: 2 });
    expect(await isStopping(sam.ctx, sam.device.me)).toBe(false);
    expect(await contacts(sam)).toEqual([]);
    expect(sam.records.of("contact-pin").size).toBe(0);
    expect([...world.rows].filter((each) => each.startsWith(sam.account))).toEqual([]);
    // the others' rows are theirs: nobody is told
    expect(world.rows.has(`${hamed.account}>${sam.account}`)).toBe(true);
    expect(world.rows.has(`${kim.account}>${sam.account}`)).toBe(true);
    // the person's own card stays
    expect(sam.records.bodies("my-card")).toHaveLength(1);
  });

  it("does the backend's part at once and keeps the Sylo's and the records' for a computer that wakes", async () => {
    const records = new FakeRecords();
    world = new LinkWorld();
    const sam = sideOf(world, crypto, 1);
    const hamed = sideOf(world, crypto, 2, { records });
    await withCard(sam, "Sam");
    await withCard(hamed, "Hamed");
    await invitedAndJoined(sam, hamed);
    const id = (await contacts(hamed))[0]?.id ?? "";
    records.asleep = true;
    hamed.sylo.disconnect();
    // with the records asleep the contact can't even be found here: the desktop's removal is asked again later
    expect(await removeContact(hamed.ctx, id)).toEqual({ ok: false, code: "offline" });
    records.asleep = false;
    const stopped = await (async () => {
      const read = await contacts(hamed);
      records.asleep = true;
      const done = await stopAllSharing(hamed.ctx);
      return { done, read };
    })();
    // the records couldn't even be listed: the stop stays under way, and nothing is linked here, until all of it is sent
    expect(stopped.done).toMatchObject({ ok: false, code: "waiting", removed: 1 });
    expect(await isStopping(hamed.ctx, hamed.device.me)).toBe(true);
    const made = await makeInvite(hamed.ctx);
    expect(made).toEqual({ ok: false, code: "stopping" });
    expect(world.rows.has(`${hamed.account}>${sam.account}`)).toBe(false);
    const waiting = await hamed.ctx.outbox.pending();
    expect(waiting.map((each) => (each.to === "sylo" ? `sylo ${each.op}` : `records ${each.op} ${each.kind}`))).toEqual([
      "sylo remove",
      `records clear ${CONTACT_KIND}`,
      "records clear contact-pin",
    ]);
    expect(await hamed.ctx.outbox.going(CONTACT_KIND)).toBe("all");
    // the computer wakes and the Sylo connects
    records.asleep = false;
    hamed.sylo.connect();
    const flushing = hamed.ctx.outbox.flush();
    await flush();
    expect(await flushing).toBe(0);
    expect(records.of(CONTACT_KIND).size).toBe(0);
    expect(hamed.sylo.sets.some((each) => each.op === "remove" && each.account === sam.account)).toBe(true);
    expect(stopped.read).toHaveLength(1);
    // the next start finishes it, and only then may a link be made, which nothing queued before takes away
    expect(await stopAllSharing(hamed.ctx, { resume: true })).toMatchObject({ ok: true });
    expect(await isStopping(hamed.ctx, hamed.device.me)).toBe(false);
    await invitedAndJoined(sam, hamed);
    expect(await hamed.ctx.outbox.flush()).toBe(0);
    expect(await contacts(hamed)).toHaveLength(1);
    expect(records.of("contact-pin").size).toBe(1);
  });
});

describe("Stop all sharing: what ends it, and what a tap runs again", () => {
  it("lets go of record changes the store refuses for good, so the stop finishes and linking isn't held up forever", async () => {
    const records = new FakeRecords();
    world = new LinkWorld();
    const sam = sideOf(world, crypto, 1);
    const hamed = sideOf(world, crypto, 2, { records });
    await withCard(sam, "Sam");
    await withCard(hamed, "Hamed");
    await invitedAndJoined(sam, hamed);
    const changeset = records.changeset;
    records.changeset = async () => ({ ok: false, code: "quota_exceeded" });
    expect(await stopAllSharing(hamed.ctx)).toMatchObject({ ok: true });
    expect(await isStopping(hamed.ctx, hamed.device.me)).toBe(false);
    expect(await hamed.ctx.outbox.pending()).toEqual([]);
    // an answer that didn't come is kept, as before
    records.changeset = async () => ({ ok: false, code: "network" });
    await hamed.ctx.outbox.send([{ to: "records", op: "delete", kind: CONTACT_KIND, id: (await contacts(hamed))[0]?.id ?? "", version: 1 }]);
    expect(await hamed.ctx.outbox.pending()).toHaveLength(1);
    records.changeset = changeset;
  });

  it("runs the backend's part again on a fresh tap during the records' part, and only skips it when resuming by itself", async () => {
    const records = new FakeRecords();
    world = new LinkWorld();
    const sam = sideOf(world, crypto, 1);
    const kim = sideOf(world, crypto, 3);
    const hamed = sideOf(world, crypto, 2, { records });
    await withCard(sam, "Sam");
    await withCard(hamed, "Hamed");
    await invitedAndJoined(sam, hamed);
    records.asleep = true;
    expect(await stopAllSharing(hamed.ctx)).toMatchObject({ ok: false, code: "waiting" });
    // linked with Kim on another phone meanwhile
    world.rows.add(`${hamed.account}>${kim.account}`);
    const lists = (): number => world.calls.filter((each) => each === `list_contacts ${hamed.account}`).length;
    const before = lists();
    expect(await stopAllSharing(hamed.ctx, { resume: true })).toMatchObject({ ok: false, code: "waiting" });
    expect(lists()).toBe(before);
    expect(world.rows.has(`${hamed.account}>${kim.account}`)).toBe(true);
    // the person taps Stop all sharing again: everyone goes, Kim too
    expect(await stopAllSharing(hamed.ctx)).toMatchObject({ ok: false, code: "waiting", removed: 1 });
    expect(lists()).toBe(before + 1);
    expect(world.rows.has(`${hamed.account}>${kim.account}`)).toBe(false);
    records.asleep = false;
    expect(await stopAllSharing(hamed.ctx, { resume: true })).toMatchObject({ ok: true });
    expect(await isStopping(hamed.ctx, hamed.device.me)).toBe(false);
  });
});

describe("cards and the safety code", () => {
  it("puts a changed card to every contact at a higher rev, at most 100 a request, and skips one whose row is gone", async () => {
    const { sam, hamed, kim } = people();
    await withCard(sam, "Sam");
    await withCard(hamed, "Hamed");
    await withCard(kim, "Kim");
    await invitedAndJoined(sam, hamed);
    await invitedAndJoined(sam, kim);
    await completeLinks(sam.ctx);
    world.rows.delete(`${sam.account}>${kim.account}`);
    const saved = await saveMyCard(sam.ctx, { name: "Sam B", creature: "fox", birthday: "02-29" });
    expect(saved).toMatchObject({ ok: true, rev: 2, left: 1 });
    expect(world.cards.get(`${sam.account}>${hamed.account}`)?.rev).toBe(2);
    await syncCards(hamed.ctx);
    expect((await contacts(hamed))[0]?.body.card).toEqual({ name: "Sam B", creature: "fox", birthday: "02-29" });
    // a put that doesn't land is put again
    world.rows.add(`${sam.account}>${kim.account}`);
    expect(await publishCard(sam.ctx)).toEqual({ ok: true, left: 0 });
    expect(await saveMyCard(sam.ctx, { name: " Sam", creature: "fox" })).toEqual({ ok: false, code: "invalid_card" });
    expect(await saveMyCard(sam.ctx, { name: "Sam", creature: "fox", birthday: "02-30" })).toEqual({ ok: false, code: "invalid_card" });
  });

  it("reads new cards from more than a hundred contacts at once", async () => {
    const { sam, hamed } = people();
    await withCard(sam, "Sam");
    await withCard(hamed, "Hamed");
    await invitedAndJoined(sam, hamed);
    await completeLinks(sam.ctx);
    await syncCards(hamed.ctx);
    const [mine] = await contacts(hamed);
    const box = world.cards.get(`${sam.account}>${hamed.account}`);
    if (mine === undefined || box === undefined) {
      throw new Error("no contact");
    }
    const others = Array.from({ length: 120 }, (_none, n) => encodeBase64url(new Uint8Array(32).fill(100 + n)));
    for (const [n, other] of others.entries()) {
      world.rows.add(`${hamed.account}>${other}`);
      const { card: _card, ...body } = { ...mine.body, account: other, rev: 0 };
      hamed.records.of("contact").set(`extra-${n}`, { version: 1, envelope: new TextEncoder().encode(JSON.stringify(body)) });
      const card = new TextEncoder().encode(new TextDecoder().decode(box.card).replace(sam.account, other));
      world.cards.set(`${other}>${hamed.account}`, { ...box, card, seq: 1000 + n });
    }
    // the second request isn't answered: what the first wrote stays, and the rest is read again
    const { changeset } = hamed.records;
    const sent: number[] = [];
    hamed.records.changeset = (changes) => {
      sent.push(changes.length);
      return sent.length === 2 ? Promise.resolve({ ok: false, code: "offline" }) : changeset(changes);
    };
    expect(await syncCards(hamed.ctx)).toEqual({ ok: false, code: "offline" });
    expect(await syncCards(hamed.ctx)).toEqual({ ok: true, changed: 20 });
    expect(sent).toEqual([100, 20, 20]);
    expect((await contacts(hamed)).every((each) => each.body.card?.name === "Sam")).toBe(true);
  });

  it("gives the person's own safety code and a contact's from the pin this device keeps", async () => {
    const { sam, hamed } = people();
    await withCard(sam, "Sam");
    await withCard(hamed, "Hamed");
    await invitedAndJoined(sam, hamed);
    const own = await ownSafetyCode(sam.ctx);
    const id = (await contacts(hamed))[0]?.id ?? "";
    const theirs = await contactSafetyCode(hamed.ctx, id);
    expect(own.ok && theirs.ok && own.text === theirs.text).toBe(true);
    expect(own.ok ? own.text : "").toMatch(/^\d{5}( \d{5}){5}$/);
    expect(await contactSafetyCode({ ...hamed.ctx, place: "web" }, id)).toEqual({ ok: false, code: "use_phone" });
  });
});
