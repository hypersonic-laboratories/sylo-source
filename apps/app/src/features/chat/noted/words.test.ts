// Every word a receipt can say, read from the receipts' own words (./words) and the sample chat's (./sample): what each standing reads
// as, what is offered, and what none of it may claim about forgetting.
import { describe, expect, it } from "vitest";

import type { NotedHeld, NotedWhy } from "../../mepedia/noted/source";
import type { NotedAct, NotedReceipt, NotedStanding, NotedWhat, ReceiptSubject, ReceiptView } from "./receipt";
import { sampleView } from "./sample";
import { becameSaid, filingTitle, landedSaid, newTeller, receiptView, type Told, tellReceipts } from "./words";

const NAME = "Sylo";
const NOTE = "Prefers the aisle seat on long flights";

const WHATS: readonly NotedWhat[] = ["added", "changed", "forgot"];
const STANDINGS: readonly NotedStanding[] = [
  "made",
  "removing",
  "undoing",
  "putting",
  "removed",
  "undone",
  "back",
  "changed_since",
  "gone_since",
  "reread",
  "unsure",
];
const ACTS: readonly NotedAct[] = ["remove", "undo", "put_back"];
const WHYS: readonly NotedWhy[] = ["offline", "locked", "busy", "changed", "gone", "full", "reread", "unknown", "refused"];
const HELDS: readonly NotedHeld[] = ["offline", "locked", "slow"];

const ANA = { name: "Ana", kind: "person" } as const;
const MAYA = { name: "Maya", kind: "person" } as const;
const LISBON = { name: "Lisbon", kind: "place" } as const;
const ALFAMA = { name: "Alfama", kind: "place" } as const;
/** A subject on a receipt, with whether its page stands. */
const on = (subject: { name: string; kind: ReceiptSubject["kind"] }, page = true): ReceiptSubject => ({ ...subject, page });

const receipt = (what: NotedWhat, standing: NotedStanding, more: Partial<NotedReceipt> = {}): NotedReceipt => ({ id: "noted-1", what, standing, ...more });
const view = (what: NotedWhat, standing: NotedStanding, more: Partial<NotedReceipt> = {}): ReceiptView => receiptView(receipt(what, standing, more), NAME);
/** What a person reads on a capsule, as one line. */
const read = (v: ReceiptView) =>
  [v.title, v.text, v.pending, v.line, v.acts.map((act) => act.label).join(" · ")].filter((part) => part !== undefined && part !== "").join(" | ");

/** Every receipt the holder could hand a row, and more besides: each standing, with and without words, an act, a failure, a wait. */
function everyReceipt(): NotedReceipt[] {
  const all: NotedReceipt[] = [];
  for (const what of WHATS) {
    for (const standing of STANDINGS) {
      for (const text of [NOTE, undefined]) {
        const base = receipt(what, standing, text === undefined ? {} : { text });
        all.push(base);
        for (const can of ACTS) all.push({ ...base, can });
        for (const held of HELDS) all.push({ ...base, held });
        for (const act of ACTS) for (const why of WHYS) all.push({ ...base, failed: { act, why } }, { ...base, failed: { act, why }, can: act });
        // who or what it is about, with its words: a page that stands and one that doesn't, and a change of subjects alone
        if (text !== undefined) {
          all.push(
            { ...base, about: [on(ANA), on(LISBON, false)] },
            { ...base, about: [on(MAYA)], filing: { added: [MAYA], taken: [ANA] } },
            { ...base, about: [on(MAYA)], filing: { added: [MAYA], taken: 1 } },
          );
        }
      }
    }
  }
  return all;
}

/** Every sentence a receipt can put on screen or say aloud, in every standing. */
function everything(): string {
  const all = everyReceipt();
  const said: unknown[] = all.map((each) => receiptView(each, NAME));
  for (const each of all) said.push(landedSaid(each, NAME));
  for (const before of [receipt("added", "made", { text: NOTE, can: "remove" }), receipt("forgot", "made", { text: NOTE, can: "put_back" })]) {
    for (const now of all) said.push(becameSaid(before, now, NAME));
  }
  return JSON.stringify(said);
}

describe("what a receipt reads as", () => {
  it("says what your Sylo did, shows the fact, and offers the one way back", () => {
    expect(read(view("added", "made", { text: NOTE, can: "remove" }))).toBe(`Remembered | ${NOTE} | Remove`);
    expect(read(view("changed", "made", { text: NOTE, can: "undo" }))).toBe(`Changed | ${NOTE} | Undo`);
    expect(read(view("forgot", "made", { text: NOTE, can: "put_back" }))).toBe(`Forgot | ${NOTE} | Put back`);
  });

  it("says something is on its way where the action was, and offers nothing meanwhile", () => {
    expect(read(view("added", "removing", { text: NOTE }))).toBe(`Remembered | ${NOTE} | Removing…`);
    expect(read(view("changed", "undoing", { text: NOTE }))).toBe(`Changed | ${NOTE} | Undoing…`);
    expect(read(view("forgot", "putting", { text: NOTE }))).toBe(`Forgot | ${NOTE} | Putting back…`);
    expect(read(view("added", "putting", { text: NOTE }))).toBe(`Removed | ${NOTE} | Putting back…`);
    // whatever the receipt says it can do, nothing is offered while something is on its way
    for (const standing of ["removing", "undoing", "putting"] as const) {
      for (const can of ACTS) expect(view("added", standing, { text: NOTE, can }).acts).toEqual([]);
    }
  });

  it("says why something on its way is waiting", () => {
    expect(view("added", "removing", { text: NOTE, held: "offline" }).line).toBe("Not connected. This is kept here and sent when this device is back.");
    expect(view("changed", "undoing", { text: NOTE, held: "locked" }).line).toBe("Sylo is sealed and can’t take this yet. It goes through once it can.");
    expect(view("added", "removing", { text: NOTE, held: "slow" }).line).toBe("Still waiting for Sylo to answer…");
  });

  it("says what became of it once it is done", () => {
    expect(read(view("added", "removed", { text: NOTE, can: "put_back" }))).toBe(`Removed | ${NOTE} | Put back`);
    expect(read(view("changed", "undone", { text: NOTE }))).toBe(`Changed back | ${NOTE}`);
    expect(read(view("forgot", "back", { text: NOTE }))).toBe(`Put back | ${NOTE}`);
    expect(read(view("added", "back", { text: NOTE }))).toBe(`Put back | ${NOTE}`);
  });

  it("is a plain record once the way back is over: what happened, no words that are no longer the fact's, nothing to press", () => {
    expect(read(view("changed", "made", { text: NOTE }))).toBe(`Changed | ${NOTE}`);
    expect(read(view("forgot", "made"))).toBe("Forgot | It can’t be put back from this device.");
    expect(read(view("added", "removed"))).toBe("Removed | It can’t be put back from this device.");
    expect(read(view("added", "changed_since"))).toBe("Remembered | This fact was changed since.");
    expect(read(view("changed", "changed_since"))).toBe("Changed | This fact was changed since.");
    expect(read(view("added", "gone_since"))).toBe("Remembered | This fact was forgotten since.");
    expect(read(view("changed", "reread"))).toBe("Changed | Your facts were read again from Sylo, so this can’t be taken back from here.");
  });

  it("says why a press did nothing, for each way back", () => {
    const failed = (act: NotedAct, why: NotedWhy, more: Partial<NotedReceipt> = {}) =>
      view(act === "undo" ? "changed" : act === "remove" ? "added" : "forgot", "made", { failed: { act, why }, ...more }).line;
    expect(failed("remove", "offline", { text: NOTE })).toBe("Not connected, so this wasn’t removed.");
    expect(failed("remove", "changed", { text: NOTE })).toBe("This fact changed since, so it wasn’t removed. It reads as shown now.");
    expect(failed("remove", "changed")).toBe("This fact changed since, so it wasn’t removed.");
    expect(failed("remove", "busy", { text: NOTE })).toBe("Sylo is busy just now, so this wasn’t removed. Try again in a moment.");
    expect(failed("remove", "locked", { text: NOTE })).toBe("Sylo is sealed, so this wasn’t removed.");
    expect(failed("remove", "refused", { text: NOTE })).toBe("Sylo didn’t remove this.");
    expect(failed("remove", "unknown")).toBe("Couldn’t confirm this was removed. Mepedia shows what is kept.");
    expect(failed("undo", "offline", { text: NOTE })).toBe("Not connected, so this wasn’t undone.");
    expect(failed("undo", "changed", { text: NOTE })).toBe("This fact changed again since, so it wasn’t undone. It reads as shown now.");
    expect(failed("undo", "gone")).toBe("This fact was forgotten since, so it wasn’t undone.");
    expect(failed("undo", "busy", { text: NOTE })).toBe("Sylo is busy just now, so this wasn’t undone. Try again in a moment.");
    expect(failed("undo", "unknown")).toBe("Couldn’t confirm this was undone. Mepedia shows how the fact reads.");
    expect(failed("undo", "refused", { text: NOTE })).toBe("Sylo didn’t undo this.");
    // a put-back's are the notes' own bar's, for one note
    expect(failed("put_back", "gone")).toBe("It was too late to put that fact back: ten minutes had passed.");
    expect(failed("put_back", "offline", { text: NOTE, can: "put_back" })).toBe("Not connected, so nothing was put back.");
    expect(failed("put_back", "busy", { text: NOTE, can: "put_back" })).toBe("Sylo is busy just now, so nothing was put back.");
    expect(failed("put_back", "full", { text: NOTE, can: "put_back" })).toBe("Sylo is keeping as many facts as it can, so nothing was put back.");
    expect(failed("put_back", "reread")).toBe("Your facts were read again from Sylo, so this device can no longer put that fact back.");
    expect(failed("put_back", "locked", { text: NOTE, can: "put_back" })).toBe("Sylo is sealed, so nothing was put back.");
    expect(failed("put_back", "unknown")).toBe("Couldn’t confirm it was put back. Mepedia shows what is kept.");
    expect(failed("put_back", "refused", { text: NOTE, can: "put_back" })).toBe("Sylo didn’t put it back.");
  });

  it("marks a fact that is out of the facts quietly, with a minus, and a kept one with what was done to it", () => {
    expect(view("added", "made", { text: NOTE })).toMatchObject({ mark: "plus", quiet: false });
    expect(view("changed", "made", { text: NOTE })).toMatchObject({ mark: "pencil", quiet: false });
    expect(view("changed", "undone", { text: NOTE })).toMatchObject({ mark: "pencil", quiet: false });
    expect(view("forgot", "made", { text: NOTE })).toMatchObject({ mark: "minus", quiet: true });
    expect(view("added", "removed")).toMatchObject({ mark: "minus", quiet: true });
    expect(view("added", "gone_since")).toMatchObject({ mark: "minus", quiet: true });
    expect(view("forgot", "back", { text: NOTE })).toMatchObject({ mark: "plus", quiet: false });
  });

  it("offers an action only as a button that says what it does", () => {
    expect(view("added", "made", { text: NOTE, can: "remove" }).acts).toEqual([
      { key: "remove", label: "Remove", hint: "Sylo forgets this fact. It can be put back for ten minutes, from this device." },
    ]);
    expect(view("changed", "made", { text: NOTE, can: "undo" }).acts).toEqual([
      { key: "undo", label: "Undo", hint: "Changes the fact back to how it read before." },
    ]);
    expect(view("forgot", "made", { text: NOTE, can: "put_back" }).acts).toEqual([
      { key: "put_back", label: "Put back", hint: "Ten minutes after a fact is forgotten, this device lets go of its words." },
    ]);
    // never more than one, and none without the holder saying it can
    for (const each of everyReceipt()) {
      const acts = receiptView(each, NAME).acts;
      expect(acts.length).toBeLessThanOrEqual(1);
      if (each.can === undefined) expect(acts).toEqual([]);
    }
  });

  it("reads to a screen reader as whole sentences: what happened, the fact, what is on its way, what became of it", () => {
    expect(view("added", "made", { text: NOTE, can: "remove" }).label).toBe(`Remembered: ${NOTE}.`);
    expect(view("added", "removing", { text: "Ana’s birthday is 12 May." }).label).toBe("Remembered: Ana’s birthday is 12 May. Removing…");
    expect(view("forgot", "made").label).toBe("Forgot. It can’t be put back from this device.");
    expect(view("added", "made", { text: NOTE, can: "remove", failed: { act: "remove", why: "offline" } }).label).toBe(
      `Remembered: ${NOTE}. Not connected, so this wasn’t removed.`,
    );
  });

  it("names what it says now without a word of the fact, so a press kept for a rest holds none", () => {
    for (const each of everyReceipt()) expect(receiptView(each, NAME).reading).not.toMatch(/aisle|Ana|Maya|Lisbon/);
    // and a different standing, act, failure, wait or amount of words is a different reading
    const readings = new Set(everyReceipt().map((each) => `${each.what}|${receiptView(each, NAME).reading}`));
    expect(readings.size).toBe(everyReceipt().length);
  });
});

describe("who or what a fact is about", () => {
  /** What a person reads of the subjects: each chip's name, and whether it opens. */
  const chipsOf = (v: ReceiptView) => (v.chips ?? []).map((chip) => `${chip.name}${chip.opens ? " ›" : ""}`).join(" · ");

  it("shows the fact's subjects under its words as chips, the main one first, on every kind of receipt", () => {
    const about = [on(ANA), on(LISBON)];
    expect(chipsOf(view("added", "made", { text: NOTE, can: "remove", about }))).toBe("Ana › · Lisbon ›");
    expect(chipsOf(view("changed", "made", { text: NOTE, can: "undo", about }))).toBe("Ana › · Lisbon ›");
    expect(chipsOf(view("forgot", "made", { text: NOTE, can: "put_back", about }))).toBe("Ana › · Lisbon ›");
    expect(chipsOf(view("forgot", "back", { text: NOTE, about }))).toBe("Ana › · Lisbon ›");
    expect(chipsOf(view("added", "removed", { text: NOTE, can: "put_back", about }))).toBe("Ana › · Lisbon ›");
    expect(chipsOf(view("changed", "undone", { text: NOTE, about }))).toBe("Ana › · Lisbon ›");
    // the main one is marked only where there are others to tell it from
    expect(view("added", "made", { text: NOTE, about }).chips?.map((chip) => chip.main)).toEqual([true, false]);
    expect(view("added", "made", { text: NOTE, about: [on(ANA)] }).chips?.map((chip) => chip.main)).toEqual([false]);
  });

  it("draws a subject whose page no device knows to stand as a chip that opens nothing", () => {
    const v = view("forgot", "made", { text: NOTE, can: "put_back", about: [on(ANA, false), on(LISBON)] });
    expect(chipsOf(v)).toBe("Ana · Lisbon ›");
    expect(v.chips?.map((chip) => [chip.label, chip.hint])).toEqual([
      ["Ana, person", ""],
      ["Open Lisbon, place", "Opens its page in Mepedia."],
    ]);
  });

  it("shows no subject without the fact's words: the receipt holds none of them then", () => {
    for (const standing of STANDINGS) {
      for (const what of WHATS) expect(view(what, standing, { about: [on(ANA)] }).chips).toBeUndefined();
    }
    expect(view("added", "made", { text: NOTE }).chips).toBeUndefined();
  });

  it("shows three subjects at most", () => {
    expect(chipsOf(view("added", "made", { text: NOTE, about: [on(ANA), on(LISBON), on(ALFAMA), on(MAYA)] }))).toBe("Ana › · Lisbon › · Alfama ›");
  });

  it("is heard with the receipt, and each chip that opens a page is a button named for it", () => {
    expect(view("added", "made", { text: NOTE, can: "remove", about: [on(ANA), on(LISBON)] }).label).toBe(
      `Remembered: ${NOTE}. Mainly about Ana, a person; also Lisbon, a place.`,
    );
    expect(view("added", "made", { text: NOTE, about: [on(ANA)] }).chips?.[0]).toMatchObject({ label: "Open Ana, person", hint: "Opens its page in Mepedia." });
  });

  it("says plainly what a change of subjects alone did, naming what it was taken off while the words before are held", () => {
    const filed = (added: (typeof ANA | typeof MAYA | typeof LISBON)[], taken: readonly (typeof ANA | typeof LISBON)[] | number, about = added) =>
      filingTitle({ added, taken }, about);
    expect(filed([ANA], [])).toBe("Filed under Ana");
    expect(filed([ANA, LISBON], [])).toBe("Filed under Ana and Lisbon");
    expect(filed([MAYA], [ANA])).toBe("Moved from Ana to Maya");
    expect(filed([MAYA], 1)).toBe("Moved to Maya");
    expect(filingTitle({ added: [], taken: [ANA] }, [LISBON])).toBe("Taken off Ana");
    expect(filingTitle({ added: [], taken: [ANA, LISBON] }, [])).toBe("Taken off Ana and Lisbon");
    expect(filingTitle({ added: [], taken: 2 }, [])).toBe("Unfiled");
    expect(filingTitle({ added: [], taken: 1 }, [LISBON])).toBe("Taken off a subject");
    expect(filingTitle({ added: [], taken: 2 }, [LISBON])).toBe("Taken off 2\u00A0subjects");
    expect(filingTitle({ added: [MAYA], taken: [ANA, LISBON] }, [MAYA])).toBe("Moved from Ana and Lisbon to Maya");
    expect(filingTitle({ added: [], taken: [] }, [LISBON, ANA])).toBe("Now mainly about Lisbon");
    expect(filingTitle({ added: [], taken: [] }, [])).toBe("Changed");
  });

  it("titles a change your Sylo made to subjects alone as that, until the receipt says something else", () => {
    const filing = { added: [MAYA], taken: [ANA] };
    const about = [on(MAYA)];
    expect(read(view("changed", "made", { text: NOTE, can: "undo", about, filing }))).toBe(`Moved from Ana to Maya | ${NOTE} | Undo`);
    expect(read(view("changed", "undoing", { text: NOTE, about, filing }))).toBe(`Moved from Ana to Maya | ${NOTE} | Undoing…`);
    expect(read(view("changed", "made", { text: NOTE, about, filing: { added: [MAYA], taken: 1 } }))).toBe(`Moved to Maya | ${NOTE}`);
    // once it was changed back, or moved on, the title says that
    expect(view("changed", "undone", { text: NOTE, about, filing }).title).toBe("Changed back");
    expect(view("changed", "changed_since", { filing }).title).toBe("Changed");
    // and the change is said aloud as what it did
    expect(landedSaid(receipt("changed", "made", { text: NOTE, about, filing }), NAME)).toBe(
      "Sylo changed who or what a fact is about: Moved from Ana to Maya.",
    );
  });

  it("reads otherwise when a chip comes to open a page, or what a change took is no longer named", () => {
    const base = receipt("forgot", "made", { text: NOTE, can: "put_back" });
    const shut = receiptView({ ...base, about: [on(ANA, false)] }, NAME).reading;
    const open = receiptView({ ...base, about: [on(ANA)] }, NAME).reading;
    expect(shut).not.toBe(open);
    const named = receiptView(receipt("changed", "made", { text: NOTE, about: [on(MAYA)], filing: { added: [MAYA], taken: [ANA] } }), NAME).reading;
    const counted = receiptView(receipt("changed", "made", { text: NOTE, about: [on(MAYA)], filing: { added: [MAYA], taken: 1 } }), NAME).reading;
    expect(named).not.toBe(counted);
  });
});

describe("what the words claim about forgetting", () => {
  it("never says more than is true: not gone everywhere, not gone from backups, not for good, not that it can't return", () => {
    const all = everything();
    expect(all).not.toMatch(/everywhere/i);
    expect(all).not.toMatch(/backups?/i);
    expect(all).not.toMatch(/permanent|for good|forever|irreversibl|irrevocabl|erased|wiped|destroyed|deleted/i);
    expect(all).not.toMatch(
      /can(?:’|')?t (?:come|be brought) back|cannot (?:come|be brought) back|never (?:come|comes) back|no way back|can(?:’|')?t be (?:undone|recovered|restored)|cannot be (?:undone|recovered|restored)/i,
    );
    expect(all).not.toMatch(/nothing (?:is left|remains|of it)|no trace|every trace|completely|entirely|all copies/i);
    expect(all).not.toMatch(/never (?:saw|had|received|sees|gets)|the model|AI model/i);
    expect(all).not.toMatch(/Unlock Log/i);
  });

  it("speaks of ten minutes only where it is true: in what an action does, as a removal lands, and when a put-back came too late", () => {
    const all = everything();
    for (const claim of all.match(/[^."]*ten minutes[^."]*/g) ?? []) expect(claim).toMatch(/from this device|had passed|this device lets go/);
    // never on the capsule's own lines, which stay on screen while those minutes pass
    for (const each of everyReceipt()) {
      const { title, line, pending } = receiptView(each, NAME);
      const onScreen = [title, pending, line?.includes("ten minutes had passed") ? undefined : line].join(" ");
      expect(onScreen).not.toMatch(/ten minutes/);
    }
  });

  it("says a fact can't be put back only of this device", () => {
    for (const claim of everything().match(/[^."]*(?:can’t|can no longer)[^."]*put[^."]*/g) ?? [])
      expect(claim).toMatch(/from this device|this device can no longer/);
  });

  it("uses the app's words for what happened, and never a word for what a Sylo is not", () => {
    const titles = new Set(everyReceipt().map((each) => receiptView(each, NAME).title));
    // and a change of who or what a note is about alone, said as what it did (filingTitle, above)
    expect([...titles].sort()).toEqual(["Changed", "Changed back", "Forgot", "Moved from Ana to Maya", "Moved to Maya", "Put back", "Remembered", "Removed"]);
    expect(everything()).not.toMatch(/\b(?:agents?|assistants?|chatbots?|bots?|ais?|machines?|tasks?)\b/i);
  });
});

describe("what is said aloud", () => {
  it("tells a receipt as it lands, with the fact", () => {
    expect(landedSaid(receipt("added", "made", { text: NOTE }), NAME)).toBe(`Sylo remembered: ${NOTE}`);
    expect(landedSaid(receipt("changed", "made", { text: NOTE }), NAME)).toBe(`Sylo changed a fact. It now reads: ${NOTE}`);
    expect(landedSaid(receipt("forgot", "made", { text: NOTE }), NAME)).toBe(`Sylo forgot a fact: ${NOTE}`);
    expect(landedSaid(receipt("forgot", "made"), NAME)).toBe("Sylo forgot a fact.");
    // a long note is not read out whole as it lands: the receipt reads all of it
    expect(landedSaid(receipt("added", "made", { text: "word ".repeat(100) }), NAME).length).toBeLessThan(190);
  });

  it("tells what became of it: removed (and for how long it can come back), changed back, put back, or why not", () => {
    const made = receipt("added", "made", { text: NOTE, can: "remove" });
    expect(becameSaid(made, receipt("added", "removing", { text: NOTE }), NAME)).toBeUndefined();
    expect(becameSaid(receipt("added", "removing", { text: NOTE }), receipt("added", "removed", { text: NOTE, can: "put_back" }), NAME)).toBe(
      "Removed. You can put it back for ten minutes, from this device.",
    );
    // a removal whose words this device no longer holds says nothing of putting it back
    expect(becameSaid(receipt("added", "removing", { text: NOTE }), receipt("added", "removed"), NAME)).toBe("Removed.");
    expect(becameSaid(receipt("changed", "undoing", { text: NOTE }), receipt("changed", "undone", { text: NOTE }), NAME)).toBe("Changed back.");
    expect(becameSaid(receipt("forgot", "putting", { text: NOTE }), receipt("forgot", "back", { text: NOTE }), NAME)).toBe("Put back.");
    expect(becameSaid(made, { ...made, failed: { act: "remove", why: "offline" } }, NAME)).toBe("Not connected, so this wasn’t removed.");
    expect(becameSaid(made, receipt("added", "gone_since"), NAME)).toBe("This fact was forgotten since.");
    // the way back running out is not an event to interrupt with: the receipt says it when read
    expect(becameSaid(receipt("changed", "made", { text: NOTE, can: "undo" }), receipt("changed", "made", { text: NOTE }), NAME)).toBeUndefined();
    expect(becameSaid(made, { ...made }, NAME)).toBeUndefined();
  });

  it("tells each receipt once: as it lands on the chat on screen, and as it comes to stand otherwise", () => {
    const made = receipt("added", "made", { text: NOTE, can: "remove" });
    const none = { thread: null, shown: new Map<string, Told>() };
    const one = new Map([[made.id, made]]);
    const landed = tellReceipts(none, null, one, NAME);
    expect(landed.said).toEqual([`Sylo remembered: ${NOTE}`]);
    // what is remembered of it: how it stood and the name for what it said
    expect(landed.told).toEqual({ thread: null, shown: new Map([[made.id, { standing: "made", reading: receiptView(made, NAME).reading }]]) });
    expect(tellReceipts(landed.told, null, one, NAME).said).toEqual([]);
    // the same reading in a new object (the row was drawn again) says nothing
    expect(tellReceipts(landed.told, null, new Map([[made.id, { ...made }]]), NAME).said).toEqual([]);
    const removed = receipt("added", "removed", { text: NOTE, can: "put_back" });
    expect(tellReceipts(landed.told, null, new Map([[made.id, removed]]), NAME).said).toEqual([
      "Removed. You can put it back for ten minutes, from this device.",
    ]);
  });

  it("reads out nothing that was already there when a chat came on screen: the first look, and the first after another chat", () => {
    const made = receipt("added", "made", { text: NOTE, can: "remove" });
    const one = new Map([[made.id, made]]);
    const first = tellReceipts(null, null, one, NAME);
    expect(first.said).toEqual([]);
    expect([...first.told.shown.keys()]).toEqual([made.id]);
    expect(first.told.thread).toBeNull();
    // a side chat opened: its receipts, others than the main chat's, were there before it was looked at
    const sides = new Map([["noted-7", { ...receipt("changed", "made", { text: NOTE, can: "undo" }), id: "noted-7" }]]);
    const side = tellReceipts(first.told, "side-1", sides, NAME);
    expect(side.said).toEqual([]);
    expect(side.told.thread).toBe("side-1");
    // and one that lands there afterwards is told
    const other = receipt("forgot", "made", { text: NOTE, can: "put_back" });
    expect(tellReceipts(side.told, "side-1", new Map([...sides, ["noted-2", { ...other, id: "noted-2" }]]), NAME).said).toEqual([
      `Sylo forgot a fact: ${NOTE}`,
    ]);
    // back in the main chat, the one it had is not read out again
    expect(tellReceipts(side.told, null, one, NAME).said).toEqual([]);
  });

  it("remembers no word of a fact between looks: how each receipt stood, and a name for what it said", () => {
    const shown = new Map<string, NotedReceipt>();
    let n = 0;
    for (const each of everyReceipt()) shown.set(`noted-${++n}`, { ...each, id: `noted-${n}`, ...(each.text === undefined ? {} : { text: `${NOTE} ${n}` }) });
    const { told } = tellReceipts(null, null, shown, NAME);
    expect(told.shown.size).toBe(shown.size);
    const kept = JSON.stringify([told.thread, [...told.shown]]);
    expect(kept).not.toContain("aisle");
    expect(kept).not.toContain("Prefers");
    for (const remembered of told.shown.values()) expect(Object.keys(remembered).sort()).toEqual(["reading", "standing"]);
  });

  it("the mirror's teller says each thing once, in the order the receipts stand, and forgets with the chat", () => {
    const said: string[] = [];
    const teller = newTeller((words) => said.push(words));
    const made = receipt("added", "made", { text: NOTE, can: "remove" });
    const other = { ...receipt("forgot", "made", { text: NOTE, can: "put_back" }), id: "noted-2" };
    // the first look at a chat reads nothing out
    teller.look(null, new Map([[made.id, made]]), NAME);
    expect(said).toEqual([]);
    // one lands, and the one already there is removed: each is said, once
    const removed = receipt("added", "removed", { text: NOTE, can: "put_back" });
    const both = new Map([
      [made.id, removed],
      [other.id, other],
    ]);
    teller.look(null, both, NAME);
    expect(said).toEqual(["Removed. You can put it back for ten minutes, from this device.", `Sylo forgot a fact: ${NOTE}`]);
    teller.look(null, both, NAME);
    teller.look(null, new Map(both), NAME);
    expect(said).toHaveLength(2);
    // the chat let go: what the next one shows at its first look is not read out, even under the same names
    teller.forget();
    const back = { ...other, standing: "back" as const, can: undefined };
    teller.look(null, new Map([[other.id, back]]), NAME);
    expect(said).toHaveLength(2);
    // and from then on it is told again
    teller.look(null, new Map([[other.id, { ...back, standing: "gone_since" as const, text: undefined }]]), NAME);
    expect(said.at(-1)).toBe("This fact was forgotten since.");
  });
});

describe("a sensitive fact", () => {
  const SECRET = "Allergic to penicillin";
  const sensitive = { note: "7" };
  const hidden = (what: NotedWhat, standing: NotedStanding, more: Partial<NotedReceipt> = {}) =>
    receiptView(receipt(what, standing, { text: SECRET, sensitive, ...more }), NAME);

  it("hides its words behind the one wording, in the capsule and for a screen reader, until it is shown", () => {
    const v = hidden("added", "made", { can: "remove" });
    expect(v.text).toBeUndefined();
    expect(v.hidden).toEqual(sensitive);
    expect(v.label).toBe("Remembered: A sensitive fact.");
    expect(v.acts.map((act) => act.key)).toEqual(["remove"]);
    expect(JSON.stringify(v)).not.toContain("penicillin");
    const shown = receiptView(receipt("added", "made", { text: SECRET, sensitive, can: "remove" }), NAME, true);
    expect(shown.text).toBe(SECRET);
    expect(shown.hidden).toBeUndefined();
    expect(shown.label).toBe(`Remembered: ${SECRET}.`);
  });

  it("names no subject while hidden, not in a chip, the sentence or the title of a filing", () => {
    const more = { about: [on(ANA)], filing: { added: [ANA], taken: [] as ReceiptSubject[] } };
    const v = hidden("changed", "made", more);
    expect(v.chips).toBeUndefined();
    expect(v.title).toBe("Changed");
    expect(v.label).not.toContain("Ana");
    expect(receiptView(receipt("changed", "made", { text: SECRET, sensitive, ...more }), NAME, true).title).toBe("Filed under Ana");
  });

  it("is hidden whatever its standing, with Put back and Undo still offered", () => {
    for (const standing of STANDINGS) {
      for (const what of WHATS) {
        const v = hidden(what, standing, { can: "put_back" });
        expect(JSON.stringify(v)).not.toContain("penicillin");
      }
    }
    expect(hidden("forgot", "made", { can: "put_back" }).acts.map((act) => act.label)).toEqual(["Put back"]);
    expect(hidden("changed", "made", { can: "undo" }).acts.map((act) => act.label)).toEqual(["Undo"]);
  });

  it("is never read out, shown or not, as it lands or as it changes", () => {
    const heard = [
      landedSaid(receipt("added", "made", { text: SECRET, sensitive }), NAME),
      landedSaid(receipt("changed", "made", { text: SECRET, sensitive }), NAME),
      landedSaid(receipt("forgot", "made", { text: SECRET, sensitive }), NAME),
      becameSaid(receipt("added", "removing", { text: SECRET, sensitive }), receipt("added", "removed", { text: SECRET, sensitive, can: "put_back" }), NAME),
    ];
    expect(heard[0]).toBe("Sylo remembered a sensitive fact.");
    expect(heard[1]).toBe("Sylo changed a sensitive fact.");
    expect(heard[2]).toBe("Sylo forgot a sensitive fact.");
    expect(JSON.stringify(heard)).not.toContain("penicillin");
    const said = tellReceipts(null, null, new Map([["noted-1", receipt("added", "made", { text: SECRET, sensitive })]]), NAME);
    const again = tellReceipts(said.told, null, new Map([["noted-1", receipt("added", "removed", { text: SECRET, sensitive })]]), NAME);
    expect(JSON.stringify(again.said)).not.toContain("penicillin");
  });

  it("changes what the capsule reads as when shown, so a press waits for the new capsule to rest", () => {
    const base = receipt("added", "made", { text: SECRET, sensitive, can: "remove" });
    expect(receiptView(base, NAME).reading).not.toBe(receiptView(base, NAME, true).reading);
    expect(receiptView(base, NAME).reading).not.toContain("penicillin");
  });
});

describe("the sample chat's receipt", () => {
  it("reads as it always has", () => {
    const kept = { place: "mepedia" as const, id: "f-1", pageId: "you", text: "Takes the aisle seat", say: true };
    expect(sampleView(kept, NAME)).toEqual({
      mark: "plus",
      quiet: false,
      title: "Added to Mepedia",
      acts: [
        { key: "undo", label: "Undo", hint: "Takes it off your page in Mepedia" },
        { key: "view", label: "View", hint: "Opens your page in Mepedia at this line" },
      ],
      label: "Added to Mepedia: Takes the aisle seat",
      reading: "kept",
    });
    expect(sampleView({ ...kept, undone: true }, NAME)).toEqual({
      mark: "minus",
      quiet: true,
      title: "Taken off your page",
      acts: [],
      label: "Taken off your page",
      reading: "off",
    });
    const way = { place: "ways" as const, id: "w-1", text: "Short replies in the morning", say: true };
    expect(sampleView(way, NAME)).toMatchObject({
      title: "Added to your ways",
      acts: [
        { key: "undo", label: "Undo", hint: "Takes it out of your ways" },
        { key: "view", label: "View", hint: "Opens it in Your ways, on Sylo’s page" },
      ],
    });
    expect(sampleView({ ...way, undone: true }, NAME)).toMatchObject({ title: "Taken out of your ways", acts: [] });
  });
});

describe("a chip with no page to open", () => {
  it("is a plain chip, though the receipt marks its subject as standing", () => {
    const made = receipt("added", "made", { text: NOTE, about: [on(ANA), on(LISBON)] });
    const chips = receiptView(made, NAME, false, (subject) => subject === "Ana").chips ?? [];
    expect(chips.map((chip) => chip.opens)).toEqual([true, false]);
    expect(chips[1]?.hint).toBe("");
    expect(chips[1]?.label).not.toMatch(/^Open/);
  });
});
