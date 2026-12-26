// What a phone holds of a contact for their chats (./contact-talk.ts, ./pin-history.ts; crypto objects spec, rule 376; the chats spec, rule 21), with
// two phones on two accounts and the real crypto core on both: the contact's line, pins, lock-outs and talk cards are the ones their phone made.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, test } from "vitest";
import { noPhoneCore, phoneCore } from "../device/test-core.ts";
import { lockOut } from "../rotation/lock-out.ts";
import { type ContactRead, contactNotes, forgetContactCard, heldTalk, takeContactCard } from "./contact-talk.ts";
import { pinnedLines } from "./pin-history.ts";
import type { PinsDevice } from "./pin-keeper.ts";
import { lockOutInput, look, newPhone, type Phone } from "./test-talk.ts";

const LINK = "invite-1";

interface Two {
  readonly ana: Phone;
  readonly ben: Phone;
  readonly device: PinsDevice;
  readonly me: string;
  readonly contact: string;
}

/** Ana's phone, and Ben's, whose account has its first talk card. */
async function two(): Promise<Two> {
  const [ana, ben] = [await newPhone(), await newPhone()];
  expect(await look(ben)).toMatchObject({ state: "ready" });
  const device = ana.device.pinsDevice();
  if (device === undefined) {
    throw new Error("Ana's phone keeps no pins");
  }
  return { ana, ben, device, me: encodeBase64url(ana.device.account()), contact: encodeBase64url(ben.device.account()) };
}

/** Ana's pin for Ben as linking signs it: at the end of his line, from the first id the link gave. */
async function linked({ ben, device }: Two): Promise<Uint8Array> {
  const { line, card } = ben.backend;
  const first = (await phoneCore()).decodeObject("peer-line", line[0] ?? new Uint8Array());
  const signed = device.signContactPin({ contact: ben.device.account(), line, card, from: undefined, ...(first.ok ? { firstId: first.id } : {}) });
  if (!signed.ok) {
    throw new Error(signed.code);
  }
  return signed.pin;
}

function read(between: Two, pin: Uint8Array | undefined, more: Partial<ContactRead> = {}): ContactRead {
  const { ben, contact } = between;
  return { contact, link: LINK, pin, served: { line: ben.backend.line, talk: ben.backend.served?.card }, ...more };
}

async function lockedOut(phone: Phone): Promise<void> {
  expect(await lockOut(lockOutInput(phone), { way: "biometric", newWords: true }, "prompt")).toMatchObject({ ok: true });
}

/** Ben's next card under the same count of rotations, made since his record is gone. */
async function nextCard({ ben }: Two): Promise<void> {
  ben.backend.records.clear();
  expect(await look(ben)).toMatchObject({ state: "ready" });
}

describe.skipIf(noPhoneCore)("a contact's talk card", () => {
  test("is kept as the exact bytes that passed, in this device's own store, under the contact's account id", async () => {
    const between = await two();
    const { ana, ben, device, me, contact } = between;
    const taken = await takeContactCard(ana.store, device, read(between, await linked(between)));
    expect(taken).toEqual({ held: { card: ben.backend.served?.card, rotations: 0, n: 1 }, conflict: false });
    expect(await heldTalk(ana.store, me, contact, LINK)).toEqual(taken);
    expect(await ana.store.get(`sylo.people.talk.${me}.${contact}`)).toContain(encodeBase64url(ben.backend.served?.card ?? new Uint8Array()));
    // nothing of it went to a server
    expect(ana.backend.log).toEqual([]);
  });

  test("with no pin, another contact's pin or no card served, nothing is taken", async () => {
    const between = await two();
    const other = await two();
    const { ana, device } = between;
    expect(await takeContactCard(ana.store, device, read(between, undefined))).toEqual({ conflict: false, refused: "no_pin" });
    const theirs = await linked({ ...other, device });
    expect(await takeContactCard(ana.store, device, read(between, theirs))).toEqual({ conflict: false, refused: "no_pin" });
    const none = read(between, await linked(between), { served: { line: between.ben.backend.line } });
    expect(await takeContactCard(ana.store, device, none)).toEqual({ conflict: false, refused: "none_served" });
  });

  test("a newer one takes its place, and the older one served again never does", async () => {
    const between = await two();
    const { ana, ben, device } = between;
    const pin = await linked(between);
    const old = read(between, pin);
    await takeContactCard(ana.store, device, old);
    await nextCard(between);
    const newer = await takeContactCard(ana.store, device, read(between, pin));
    expect(newer).toEqual({ held: { card: ben.backend.served?.card, rotations: 0, n: 2 }, conflict: false });
    expect(await takeContactCard(ana.store, device, old)).toEqual({ ...newer, refused: "stale_card" });
  });

  test("after the contact's lock-out the new card waits until the pin stands at its count", async () => {
    const between = await two();
    const { ana, ben, device } = between;
    const pin = await linked(between);
    const before = await takeContactCard(ana.store, device, read(between, pin));
    await lockedOut(ben);
    await look(ben);
    expect(await takeContactCard(ana.store, device, read(between, pin))).toEqual({ ...before, refused: "pin_behind" });
    // the person checked and the pin moved
    const after = await takeContactCard(ana.store, device, read(between, await linked(between)));
    expect(after).toEqual({ held: { card: ben.backend.served?.card, rotations: 1, n: 1 }, conflict: false });
  });

  test("two cards under one number: nothing is sealed to them until a newer one passes", async () => {
    const between = await two();
    const { ana, ben, device, me, contact } = between;
    const pin = await linked(between);
    const first = await takeContactCard(ana.store, device, read(between, pin));
    const made = ben.device.talkDevice()?.make(1);
    const twin = made?.ok === true ? made.card : undefined;
    const conflict = await takeContactCard(ana.store, device, read(between, pin, { served: { line: ben.backend.line, talk: twin } }));
    expect(conflict).toEqual({ ...first, conflict: true, refused: "card_conflict" });
    // kept over a restart, and not ended by the card already held
    expect(await heldTalk(ana.store, me, contact, LINK)).toEqual({ ...first, conflict: true });
    expect(await takeContactCard(ana.store, device, read(between, pin))).toEqual({ ...first, conflict: true });
    await nextCard(between);
    expect(await takeContactCard(ana.store, device, read(between, pin))).toMatchObject({ held: { n: 2 }, conflict: false });
  });

  test("removing the contact deletes it, and one kept for a link that ended counts for nothing on the person's other device", async () => {
    const between = await two();
    const { ana, device, me, contact } = between;
    const pin = await linked(between);
    await takeContactCard(ana.store, device, read(between, pin));
    // another device of the person's removed the contact and linked again
    expect(await heldTalk(ana.store, me, contact, "invite-2")).toEqual({ conflict: false });
    await forgetContactCard(ana.store, me, contact);
    expect(await ana.store.get(`sylo.people.talk.${me}.${contact}`)).toBeUndefined();
  });
});

describe.skipIf(noPhoneCore)("a held card that has gone bad", () => {
  async function broken(text: (kept: string) => string): Promise<{ readonly between: Two; readonly pin: Uint8Array }> {
    const between = await two();
    const { ana, device, me, contact } = between;
    const pin = await linked(between);
    await takeContactCard(ana.store, device, read(between, pin));
    const key = `sylo.people.talk.${me}.${contact}`;
    await ana.store.set(key, text((await ana.store.get(key)) ?? ""));
    return { between, pin };
  }
  const cut = (kept: string): string => kept.replace(/"card":"[^"]{40}/, '"card":"');

  test("is let go once, and the card just served is taken in its place from the same answer", async () => {
    for (const damage of [cut, () => "{", (kept: string) => kept.replace(/"card":"[^"]*"/, '"card":7')]) {
      const { between, pin } = await broken(damage);
      const { ana, ben, device } = between;
      const calls: (Uint8Array | undefined)[] = [];
      const counted: PinsDevice = {
        ...device,
        checkTalkCard: (input) => {
          calls.push(input.held);
          return device.checkTalkCard?.(input) ?? { ok: false, code: "none" };
        },
      };
      const taken = await takeContactCard(ana.store, counted, read(between, pin));
      expect(taken).toEqual({ held: { card: ben.backend.served?.card, rotations: 0, n: 1 }, conflict: false });
      expect(calls).toHaveLength(2);
      expect(calls[1]).toBeUndefined();
    }
  });

  test("the newest of theirs in the chat's log takes its place, so an older card served then is refused", async () => {
    const { between, pin } = await broken(cut);
    const { ana, ben, device } = between;
    const old = read(between, pin);
    await nextCard(between);
    const inLog = { card: ben.backend.served?.card ?? new Uint8Array(), rotations: 0, n: 2 };
    expect(await takeContactCard(ana.store, device, { ...old, inLog })).toEqual({ held: inLog, conflict: false, refused: "stale_card" });
  });

  test("a served line or card that doesn't pass leaves even a damaged one as it is", async () => {
    const { between, pin } = await broken(cut);
    const { ana, device, me, contact } = between;
    const key = `sylo.people.talk.${me}.${contact}`;
    const kept = await ana.store.get(key);
    const stranger = await two();
    const taken = await takeContactCard(
      ana.store,
      device,
      read(between, pin, { served: { line: between.ben.backend.line, talk: stranger.ben.backend.served?.card } }),
    );
    expect(taken.refused).toBe("wrong_account");
    expect(await ana.store.get(key)).toBe(kept);
  });
});

describe.skipIf(noPhoneCore)("where the pins for a contact stood", () => {
  test("each line's newest place, with the statements walked when the pin moved, as the core's check of a chat's log takes them", async () => {
    const between = await two();
    const { ana, ben, device, me, contact } = between;
    const notes = contactNotes(ana.store);
    const pin = await linked(between);
    await notes.pinned(device, contact, device.checkContactPin(pin), { from: 0, line: ben.backend.line });
    const [before] = await pinnedLines(ana.store, me, contact);
    // with the count of lock-outs the pin states, so a chat needs no read of the line for it
    expect(before).toMatchObject({ account: ben.device.account(), statement: { n: 0 }, rotations: 0 });
    expect(before).not.toHaveProperty("line");
    await lockedOut(ben);
    const moved = device.checkContactPin(await linked(between));
    await notes.pinned(device, contact, moved, { from: 0, line: ben.backend.line });
    const after = await pinnedLines(ana.store, me, contact);
    expect(after).toEqual([
      { account: ben.device.account(), id: before?.id, statement: { n: 1, id: moved.ok ? moved.line : undefined }, line: [ben.backend.line[1]], rotations: 1 },
    ]);
    // an older pin met again, as another device's record may hold, moves nothing back
    await contactNotes(ana.store).pinned(device, contact, device.checkContactPin(pin));
    expect(await pinnedLines(ana.store, me, contact)).toEqual(after);
  });

  test("a pin that doesn't pass, or is another contact's, is never noted", async () => {
    const between = await two();
    const { ana, device, me, contact } = between;
    const notes = contactNotes(ana.store);
    const theirs = await linked({ ...(await two()), device });
    await notes.pinned(device, contact, device.checkContactPin(theirs));
    await notes.pinned(device, contact, device.checkContactPin(new Uint8Array(40)));
    expect(await pinnedLines(ana.store, me, contact)).toEqual([]);
  });
});
