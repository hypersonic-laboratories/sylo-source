// A group's key sets held to its log (the chats spec, rules 44 to 46): whom a set must name, when the next one is due, and what the next one this device makes
// holds. The sets here are what the core gives back of one; who is in comes from the log as the core gives it.
import type { ChatGroup, ChatKeySet } from "@sylo/crypto";
import { describe, expect, test } from "vitest";
import type { GroupCard } from "./group-log.ts";
import { type CheckedNote, isSetDue, type KnownEpoch, nextSet, setStand } from "./group-sets.ts";

const account = (byte: number): Uint8Array => new Uint8Array(32).fill(byte);
const [ana, ben, cy] = [account(1), account(2), account(3)];
const b64 = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
const hash = { n: 2, hash: new Uint8Array(32) };
const member = (of: Uint8Array, since: number, invite?: number) => ({
  account: of,
  admin: since === 2,
  since,
  first: of,
  name: hash,
  ...(invite === undefined ? {} : { invite }),
});
/** Ana made it; Ben was invited at entry 4 and joined at 6; Cy invited at 8 and joined at 10. */
const group: ChatGroup = { maker: ana, members: [member(ana, 2), member(ben, 6, 4), member(cy, 10, 8)], invited: [], named: hash };
const card = (of: Uint8Array, rotations = 0, n = 1): GroupCard => ({
  ...{ account: of, rotations, n, card: of, cut: { seq: 0, run: new Uint8Array(32) }, statement: { n: 0, id: of } },
  ...{ line: of, held: 0, current: true },
});
const cards = [card(ana), card(ben), card(cy)];
const to = (...people: Uint8Array[]) => people.map((of) => ({ account: of, rotations: 0, n: 1, box: new Uint8Array(1) }));
const set = (of: number, log: number, people: ChatKeySet["to"], more: Partial<ChatKeySet> = {}): ChatKeySet => ({
  ...{
    chat: "g.x",
    epoch: of,
    by: { account: ana, rotations: 0, n: 1 },
    check: new Uint8Array(32),
    to: people,
    log: { n: log, id: new Uint8Array(32) },
    at: 0,
  },
  ...more,
});
const epoch = (of: number, log: number, people: readonly Uint8Array[]): KnownEpoch => ({
  epoch: of,
  log,
  to: people.map(b64),
  check: new Uint8Array(32),
  opens: true,
});
const facts = { group, marks: [], notes: [] as CheckedNote[], cards, epochs: [epoch(1, 2, [ana]), epoch(2, 6, [ana, ben])] };

describe("a group's key set", () => {
  test("names exactly the members who aren't gone, each once", () => {
    expect(setStand(set(3, 10, to(ana, ben, cy)), facts)).toBe("good");
    expect(setStand(set(3, 10, to(ana, ben)), facts)).toBe("bad");
    expect(setStand(set(3, 10, to(ana, ben, cy, cy)), facts)).toBe("bad");
    // a gone mark counts from the epoch after the one kept with it, and never makes an older set wrong
    expect(setStand(set(3, 10, to(ana, ben)), { ...facts, marks: [{ account: b64(cy), epoch: 2 }] })).toBe("good");
    expect(setStand(set(2, 10, to(ana, ben, cy)), { ...facts, marks: [{ account: b64(cy), epoch: 2 }] })).toBe("good");
  });

  test("is taken only from a member at its entry, in its own `to` under the card it names, on a line held, not gone and not left out", () => {
    const stranger = account(7);
    expect(setStand(set(3, 10, to(ana, ben, cy), { by: { account: stranger, rotations: 0, n: 1 } }), facts)).toBe("bad");
    expect(setStand(set(3, 10, to(ana, ben, cy), { by: { account: cy, rotations: 0, n: 2 } }), facts)).toBe("bad");
    expect(setStand(set(3, 10, to(ana, ben, cy), { by: { account: cy, rotations: 0, n: 1 } }), facts)).toBe("good");
    expect(
      setStand(set(3, 10, to(ana, ben, cy), { by: { account: cy, rotations: 0, n: 1 } }), {
        ...facts,
        cards: [card(ana), card(ben), { ...card(cy), held: null }],
      }),
    ).toBe("bad");
    // a card past `held` counts on the line the signer has now, and not on one they had before, which ended
    const past = { ...card(cy), statement: { n: 2, id: cy } };
    expect(setStand(set(3, 10, to(ana, ben, cy), { by: { account: cy, rotations: 0, n: 1 } }), { ...facts, cards: [card(ana), card(ben), past] })).toBe("good");
    expect(
      setStand(set(3, 10, to(ana, ben, cy), { by: { account: cy, rotations: 0, n: 1 } }), {
        ...facts,
        cards: [card(ana), card(ben), { ...past, current: false }],
      }),
    ).toBe("bad");
    // a gone signer, even where the set still names them for an epoch before the mark
    expect(setStand(set(2, 10, to(ana, ben, cy), { by: { account: cy, rotations: 0, n: 1 } }), { ...facts, marks: [{ account: b64(cy), epoch: 1 }] })).toBe(
      "bad",
    );
  });

  test("leaves someone out only on a note this device checked, at the statement it names", () => {
    const out = { out: [{ account: cy, n: 4, id: account(9) }] };
    expect(setStand(set(3, 10, to(ana, ben), out), facts)).toBe("note");
    const note: CheckedNote = { account: b64(cy), n: 4, id: account(9), rotations: 1 };
    expect(setStand(set(3, 10, to(ana, ben), out), { ...facts, notes: [note] })).toBe("good");
    expect(setStand(set(3, 10, to(ana, ben), out), { ...facts, notes: [{ ...note, n: 5 }] })).toBe("bad");
    // a note no higher than the card in the log leaves nobody out
    expect(setStand(set(3, 10, to(ana, ben), out), { ...facts, notes: [note], cards: [card(ana), card(ben), card(cy, 1, 1)] })).toBe("note");
    // held to their card at the set's entry (rule 45): once their new card with the note's count is in after it, the set that left them out stays good, as
    // their own device, which reads it only after its card went in, must open it to take them back; a set at an entry their new card came before doesn't
    const back = { ...facts, notes: [note], cards: [card(ana), card(ben), card(cy), card(cy, 1, 1)] };
    expect(setStand(set(3, 10, to(ana, ben), out), { ...back, rotationsAt: () => 0 })).toBe("good");
    expect(setStand(set(3, 10, to(ana, ben), out), { ...back, rotationsAt: () => 1 })).toBe("note");
    expect(setStand(set(3, 10, to(ana, ben), out), back)).toBe("note");
  });

  test("hands on only what someone in it missed from their newest invite on", () => {
    const missed = (of: Uint8Array, at: number) => ({ missed: [{ account: of, epoch: at, box: new Uint8Array(1) }] });
    // Cy, invited at 8, had no box in epoch 2, whose set names entry 6: before the invite
    expect(setStand(set(3, 10, to(ana, ben, cy), missed(cy, 2)), facts)).toBe("bad");
    // Ben had a box in epoch 2 already
    expect(setStand(set(3, 10, to(ana, ben, cy), missed(ben, 2)), facts)).toBe("bad");
    const later = { ...facts, epochs: [...facts.epochs, epoch(3, 8, [ana, ben])] };
    expect(setStand(set(4, 10, to(ana, ben, cy), missed(cy, 3)), later)).toBe("good");
    // one this device doesn't know yet is read first
    expect(setStand(set(5, 10, to(ana, ben, cy), missed(cy, 4)), later)).toBe("waits");
  });

  test("is due after an invite, a join, a leave, a removal or a rename, and for a new card or a gone member", () => {
    const newest = set(3, 10, to(ana, ben, cy));
    const due = (more: Partial<Parameters<typeof isSetDue>[0]> = {}) =>
      isSetDue({ newest, entries: [], group, marks: [], notes: [], cards, lacked: false, ...more });
    expect(due()).toBe(false);
    const entry = (kind: "invite" | "name" | "admin" | "leave", n: number) => ({
      id: account(0),
      n,
      kind,
      by: { account: ana, rotations: 0, n: 1 },
      of: ana,
      at: 0,
    });
    expect(due({ entries: [entry("name", 11), entry("admin", 12)] })).toBe(false);
    expect(due({ entries: [entry("invite", 11)] })).toBe(true);
    expect(due({ entries: [entry("leave", 9)] })).toBe(false);
    expect(due({ cards: [card(ana), card(ben, 0, 2), card(cy)] })).toBe(true);
    expect(due({ marks: [{ account: b64(cy), epoch: 3 }] })).toBe(true);
    expect(due({ lacked: true })).toBe(true);
    expect(due({ newest: undefined })).toBe(true);
  });

  test("that this device makes next is for every member who isn't gone, with what each missed and nobody twice", () => {
    const next = nextSet(ana, { ...facts, epochs: [...facts.epochs, epoch(3, 8, [ana, ben])] }, 4);
    expect(next?.to.map((each) => b64(each.account))).toEqual([b64(ben), b64(cy)]);
    expect(next?.missed).toEqual([{ account: cy, epoch: 3 }]);
    expect(next?.out).toEqual([]);
    const gone = nextSet(ana, { ...facts, marks: [{ account: b64(cy), epoch: 2 }] }, 3);
    expect(gone?.to.map((each) => b64(each.account))).toEqual([b64(ben)]);
    const left = nextSet(ana, { ...facts, notes: [{ account: b64(cy), n: 4, id: account(9), rotations: 1 }] }, 3);
    expect(left?.out).toEqual([{ account: cy, n: 4, id: account(9) }]);
  });
});
