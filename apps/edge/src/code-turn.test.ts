// At the edge: what the desks hand code (the receipt's data), the words code answers in (`receiptText`), and the store's commit leaving code's message as it was written.
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { codeAuthored, offeredBy, offerLine, receiptText } from "@sylo/loop/code-reply";
import { isIntakeCall, readingModel, type Scripted, scriptedModel } from "@sylo/loop/testing";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { afterEach, describe, expect, it, vi } from "vitest";
import { keptSylo } from "./literal-lines.ts";
import { Offers } from "./offers.ts";
import { type OwnAct, type OwnActReceipt, OwnActs, type OwnActsHost } from "./own-acts.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

afterEach(() => {
  vi.restoreAllMocks();
  model.streamFn = undefined;
});

const EM = "—";
const EN = "–";
/** Friday 13 November 2026, 9:43 am, in UTC (the person's zone here). */
const FRIDAY = Date.UTC(2026, 10, 13, 9, 43);

const DENTIST_FACT = "{user} has a dentist appointment next Tuesday at 2 pm.";
const PRIVATE_FACTS: Record<string, string> = {
  "dentist forms are in the drawer": "{user}'s dentist forms are in the drawer.",
  "dentist Tuesday at 2 pm": "{user} has a dentist appointment Tuesday at 2 pm.",
};
const FORMS_FACT = "{user}'s dentist forms are in the drawer.";
const FACTS: Record<string, string> = {
  "Remember the dentist is Tuesday at 2": "{user}'s dentist appointment is Tuesday at 2.",
  "I have a dentist appointment Tuesday at 2 pm": "{user} has a dentist appointment Tuesday at 2 pm.",
  "dentist next Tuesday at 2 pm": DENTIST_FACT,
};

function host(said: string, over: Partial<OwnActsHost> = {}, now = FRIDAY) {
  const held = new Map<string, unknown>();
  const commands: string[] = [];
  const offersHeld = new Offers({ get: (key) => held.get(key), put: (key, value) => void held.set(key, value) }, () => now);
  const parts: OwnActsHost = {
    kv: { get: (key) => held.get(key), put: (key, value) => void held.set(key, value) },
    said: async (seq) => (seq === 7 ? { body: said, thread: undefined } : undefined),
    thread: () => undefined,
    turning: () => true,
    // The books' answer as the host shapes it: the data of what was written, and the printed line the person must never read.
    command: async (line) => {
      commands.push(line);
      const text = line.match(/--(?:text|title) '([^']*)'/u)?.[1] ?? "";
      const at = line.match(/--at (\S+)/u)?.[1];
      return {
        text: "Reminder set. Name the day or time you mean, or sylo remind list --id m-12",
        data: { text, ...(at === undefined ? {} : { at: Date.parse(`${at}:00Z`), zone: "UTC" }) },
      };
    },
    clock: (at) => ({ date: new Date(at).toISOString().slice(0, 10), time: new Date(at).toISOString().slice(11, 16) }),
    now: () => now,
    run: () => "started",
    turnId: () => "t1",
    instant: (date, time) => ({ at: Date.parse(`${date}T${time}:00Z`), zone: "UTC" }),
    offers: offersHeld,
    previousSaid: async () => undefined,
    log: () => undefined,
    ...over,
  };
  return { acts: new OwnActs(parts), commands, offers: offersHeld };
}

const lena: OwnAct = { kind: "remind", index: 0, text: "send Lena the photos", date: "2026-11-13" };

describe("the receipt's data, worded by code alone", () => {
  it("P1-b: a reminder's receipt is the template, and holds none of the command's printed line", async () => {
    const { acts } = host("Remind me to wish Sam happy birthday tomorrow at 9");
    const receipt = await acts.execute([7], { kind: "remind", index: 0, text: "wish Sam happy birthday", date: "2026-11-14", time: "09:00" });
    const said = receiptText(receipt, "UTC");
    expect(said).toBe('Reminder set for Saturday 14 November at 9 am: "wish Sam happy birthday".');
    for (const leak of ["sylo ", " id m-", "Name the day", "--"]) {
      expect(said).not.toContain(leak);
    }
  });

  it("P1-d: 'on Friday' said Friday 9:43 am is set today at noon, and said Friday 11:30 pm is refused by name", async () => {
    const early = host("Remind me to send Lena the photos on Friday");
    expect(receiptText(await early.acts.execute([7], lena), "UTC")).toBe('Reminder set for Friday 13 November at 12 pm: "send Lena the photos".');
    const late = host("Remind me to send Lena the photos on Friday", {}, Date.UTC(2026, 10, 13, 23, 30));
    const refused = await late.acts.execute([7], lena);
    expect(refused).toMatchObject({ outcome: "refused", code: "time_passed" });
    expect(receiptText(refused, "UTC")).toBe('Not set: "send Lena the photos". That time has passed today. Say a time and it is set.');
    expect(late.commands).toEqual([]);
  });

  it("P1-e: a reworded note is saved beside the near one and nothing is removed", async () => {
    const note: OwnAct = {
      kind: "note",
      index: 0,
      text: "Dentist appointment moved to Thursday at 3",
      fact: "{user}'s dentist appointment is moved to Thursday at 3.",
    };
    const { acts, commands } = host("Make a note: Dentist appointment moved to Thursday at 3", {
      note: async () => ({
        text: "Saved note #22.\nNote #19 may be the same thing changed: if this replaces it, run sylo note remove --id 19 (or edit it); if both stand, nothing more.",
      }),
    });
    const receipt = await acts.execute([7], note);
    expect(receipt).toMatchObject({ outcome: "ran", note: 22, near: 19 });
    expect(receiptText(receipt, "UTC")).toBe("Saved. Another note of yours is close to it, and both are kept.");
    expect(commands).toEqual([]);
  });

  it("R9-r2 guard 2: the command's near sentence follows the saved line on the same line, and the receipt still carries the near note's number", async () => {
    const note: OwnAct = { kind: "note", index: 0, text: "Dr. Park on Elm Street is my dentist", fact: "Dr. Park on Elm Street is {user}'s dentist." };
    const { acts } = host("Make a note: Dr. Park on Elm Street is my dentist", {
      note: async () => ({
        text: "Saved note #23. Note #19 may be the same thing changed: if this replaces it, run sylo note remove --id 19 (or edit it); if both stand, nothing more.",
      }),
    });
    const receipt = await acts.execute([7], note);
    expect(receipt).toMatchObject({ outcome: "ran", note: 23, near: 19 });
    expect(receiptText(receipt, "UTC")).toBe("Saved. Another note of yours is close to it, and both are kept.");
  });

  it("P1-c: the dashes he typed stay in code's message to the store and nowhere else", async () => {
    const typed = `Pay rent ${EM} due Friday ${EN} urgent`;
    const { acts } = host(`Add a to-do: ${typed}`);
    const said = receiptText(await acts.execute([7], { kind: "todo", index: 0, text: typed }), "UTC") ?? "";
    expect(said).toBe(`Added to your list: "${typed}".`);
    const message = { from: "sylo" as const, messageId: "m1", text: said };
    expect(keptSylo(codeAuthored(message)).text).toBe(said);
    // a mark survives a copy only when it is put back: no model's message ever carries it, so its em dash is still made plain
    expect(keptSylo({ ...codeAuthored(message) }).text).not.toContain(EM);
    expect(keptSylo(message).text).not.toContain(EM);
  });
});

describe("an offer is code's, from a note's own time; the model makes none", () => {
  const Say = "Make a note: call Sam tomorrow at 9 and also note that the dentist is Saturday at 3 pm";
  const sam: OwnAct = {
    kind: "note",
    index: 0,
    text: "call Sam tomorrow at 9",
    fact: "{user} will call Sam tomorrow at 9.",
    date: "2026-11-14",
    time: "09:00",
  };
  const dentist: OwnAct = {
    kind: "note",
    index: 1,
    text: "the dentist is Saturday at 3 pm",
    fact: "{user}'s dentist is Saturday at 3 pm.",
    date: "2026-11-14",
    time: "15:00",
  };
  const Line =
    'Want reminders for both: "call Sam tomorrow at 9" on Saturday 14 November at 9 am, and "the dentist is Saturday at 3 pm" on Saturday 14 November at 3 pm?';

  /** The turn of the note acts: each note saved, the offer settled on code's own message, and the person's next message (seq 13) as given. */
  async function turn(next: string, acts: readonly OwnAct[] = [sam, dentist], said = Say) {
    let saved = 0;
    const made = host(said, {
      said: async (seq) => ({ 7: said, 13: next })[seq as 7 | 13] === undefined ? undefined : { body: seq === 7 ? said : next, thread: undefined },
      note: async () => {
        saved += 1;
        return { text: `Saved note #${saved}.` };
      },
    });
    const receipts: OwnActReceipt[] = [];
    for (const act of acts) {
      receipts.push(await made.acts.execute([7], act));
    }
    const line = offerLine(offeredBy(receipts));
    if (line !== undefined) {
      made.offers.landed("t1", "", 12, `${receipts.map((each) => receiptText(each, "UTC")).join("\n\n")}\n\n${line}`);
    }
    return { ...made, receipts, line };
  }

  it("P2-b: two notes with times offer both, in one line made from the record, and the line is what the turn's offer shows", async () => {
    const { receipts, line, offers } = await turn("Yes please");
    expect(receipts.map((each) => receiptText(each, "UTC"))).toEqual(["Saved.", "Saved."]);
    expect(line).toBe(Line);
    expect(offers.open("")?.alternatives.map((each) => each.text)).toEqual(["call Sam tomorrow at 9", "the dentist is Saturday at 3 pm"]);
    expect(
      offers.open("")?.alternatives.map((each) => offerLine([{ text: each.text, at: each.at ?? 0, ...(each.zone === undefined ? {} : { zone: each.zone }) }])),
    ).toEqual([
      'Want a reminder for "call Sam tomorrow at 9" on Saturday 14 November at 9 am?',
      'Want a reminder for "the dentist is Saturday at 3 pm" on Saturday 14 November at 3 pm?',
    ]);
  });

  it("P2-b: every reply takes the offer for the turn's model, a no included, and sets nothing here", async () => {
    for (const next of ["Yes please", "just the first", "What is the weather?", "Yes but at 10", "No thanks"]) {
      const taken = await turn(next);
      expect(await taken.acts.answerOffer([13]), next).toBeUndefined();
      expect(taken.offers.open(""), next).toBeUndefined();
      expect(
        taken.offers.consumedBy(13)?.alternatives.map((each) => each.text),
        next,
      ).toEqual(["call Sam tomorrow at 9", "the dentist is Saturday at 3 pm"]);
    }
  });

  it("P2-b: a yes with no open offer sets nothing", async () => {
    const lone = await turn("Yes please", []);
    expect(lone.line).toBeUndefined();
    expect(await lone.acts.answerOffer([13])).toBeUndefined();
  });

  it("P2-c: a note without a time, or whose time its words do not name, makes no offer", async () => {
    const plain: OwnAct = { kind: "note", index: 0, text: "the dentist is Saturday", fact: "{user}'s dentist is Saturday." };
    const none = await turn("Yes please", [plain], "Make a note: the dentist is Saturday");
    expect(none.receipts.map((each) => receiptText(each, "UTC"))).toEqual(["Saved."]);
    expect(none.line).toBeUndefined();
    expect(await none.acts.answerOffer([13])).toBeUndefined();
    // a time the call guessed: the person's words name none, so the note is kept with no offer
    const guessed = await turn("Yes please", [{ ...plain, date: "2026-11-14", time: "15:00" }], "Make a note: the dentist is Saturday");
    expect(guessed.line).toBeUndefined();
    // a time that has gone by (the note is saved all the same)
    const past = await turn("Yes please", [{ ...sam, date: "2026-11-12" }]);
    expect(past.receipts.map((each) => receiptText(each, "UTC"))).toEqual(["Saved."]);
    expect(past.line).toBeUndefined();
  });

  it("a note replayed after a restart (the in-memory draft lost) makes the same offer again, from the data kept with the act", async () => {
    const kv = new Map<string, unknown>();
    const store = { get: (key: string) => kv.get(key), put: (key: string, value: unknown) => void kv.set(key, value) };
    const first = host(Say, { kv: store, note: async () => ({ text: "Saved note #5." }) });
    const receipt = await first.acts.execute([7], sam);
    expect(offerLine(offeredBy([receipt]))).toBe('Want a reminder for "call Sam tomorrow at 9" on Saturday 14 November at 9 am?');
    // the turn restarts before it committed: a new Offers over the same storage holds no draft, the act is found done
    const fresh = new Offers(store, () => FRIDAY);
    const restarted = host(Say, { kv: store, offers: fresh, note: async () => ({ text: "Saved note #5." }) });
    const again = await restarted.acts.execute([7], sam);
    expect(again).toMatchObject({ kind: "note", outcome: "ran", note: 5 });
    expect(receiptText(again, "UTC")).toBe("Saved.");
    expect(offerLine(offeredBy([again]))).toBe('Want a reminder for "call Sam tomorrow at 9" on Saturday 14 November at 9 am?');
    expect(fresh.shown("t1")).toBe(offerLine(offeredBy([again])));
    // an act with no offer is still told as done already
    const plain = host("Add a to-do: buy milk", { kv: store });
    expect(await plain.acts.execute([7], { kind: "todo", index: 3, text: "buy milk" })).toMatchObject({ outcome: "ran" });
    expect(await plain.acts.execute([7], { kind: "todo", index: 3, text: "buy milk" })).toMatchObject({ outcome: "already" });
  });

  it("the offer's time is the instant the intake picked, as it picked it: no next day and no default stands in for it", async () => {
    // a time of day with no date that has gone by today: the intake keeps no time for it, and an act that still carries one makes no offer for tomorrow
    const goneBy: OwnAct = { kind: "note", index: 0, text: "call Sam at 9", fact: "{user} will call Sam at 9.", time: "09:00" };
    const past = host("Make a note: call Sam at 9", { note: async () => ({ text: "Saved note #5." }) });
    const receipt = await past.acts.execute([7], goneBy);
    expect(offeredBy([receipt])).toEqual([]);
    expect(past.offers.shown("t1")).toBeUndefined();
    // a time of day today that is still ahead is offered for today, at that time
    const ahead = host("Make a note: call Sam at 3 pm", { note: async () => ({ text: "Saved note #6." }) });
    const later = await ahead.acts.execute([7], { kind: "note", index: 0, text: "call Sam at 3 pm", fact: "{user} will call Sam at 3 pm.", time: "15:00" });
    expect(later.at).toBe(Date.UTC(2026, 10, 13, 15, 0));
    // a date that is not a date makes none
    const bad = host("Make a note: call Sam at 3 pm", { note: async () => ({ text: "Saved note #7." }) });
    expect(
      offeredBy([
        await bad.acts.execute([7], {
          kind: "note",
          index: 0,
          text: "call Sam at 3 pm",
          fact: "{user} will call Sam at 3 pm.",
          date: "tomorrow",
          time: "15:00",
        }),
      ]),
    ).toEqual([]);
  });

  it("G12-c2: a private note that names a time offers its reminder by the note's number, and a word of the note is nowhere in the offer or the receipt", async () => {
    const words = "call Dr Moss about the biopsy tomorrow at 9";
    const secret: OwnAct = {
      kind: "note",
      index: 0,
      text: words,
      fact: "{user} will call Dr Moss about the biopsy tomorrow at 9.",
      date: "2026-11-14",
      time: "09:00",
      private: true,
    };
    const kv = new Map<string, unknown>();
    const store = { get: (key: string) => kv.get(key), put: (key: string, value: unknown) => void kv.set(key, value) };
    const first = host(`Make a private note: ${words}`, { kv: store, note: async () => ({ text: "Saved note #20. It is kept as sensitive." }) });
    const receipt = await first.acts.execute([7], secret);
    const said = [receiptText(receipt, "UTC"), offerLine(offeredBy([receipt])), first.offers.shown("t1"), JSON.stringify(first.offers.open(""))].join("\n");
    expect(said).not.toMatch(/Moss|biopsy|call Dr/u);
    expect(offerLine(offeredBy([receipt]))).toBe('Want a reminder for "your private note #20" on Saturday 14 November at 9 am?');
    expect(first.offers.shown("t1")).toBe(offerLine(offeredBy([receipt])));
    // the same after a restart replays the act from what was kept
    const fresh = new Offers(store, () => FRIDAY);
    const restarted = host(`Make a private note: ${words}`, { kv: store, offers: fresh, note: async () => ({ text: "Saved note #20." }) });
    const again = await restarted.acts.execute([7], secret);
    expect(`${offerLine(offeredBy([again]))}\n${fresh.shown("t1")}`).not.toMatch(/Moss|biopsy|call Dr/u);
    // a note that is not private still offers its own words
    const plain = host(`Make a note: ${words}`, { note: async () => ({ text: "Saved note #21." }) });
    expect(
      offerLine(
        offeredBy([
          await plain.acts.execute([7], {
            kind: "note",
            index: 0,
            text: words,
            fact: "{user} will call Dr Moss about the biopsy tomorrow at 9.",
            date: "2026-11-14",
            time: "09:00",
          }),
        ]),
      ),
    ).toContain(words);
  });

  it("an exact repeat of a note (already saved) makes no offer", async () => {
    const repeat = host(Say, { note: async () => ({ text: "Already in your notes as #4.", already: true }) });
    const receipt = await repeat.acts.execute([7], sam);
    expect(receipt).toMatchObject({ outcome: "already", note: 4 });
    expect(offeredBy([receipt])).toEqual([]);
  });
});

describe("a refusal that asks for a time keeps a record the next message completes", () => {
  const Late = Date.UTC(2026, 10, 13, 23, 30);
  const today: OwnAct = { kind: "remind", index: 0, text: "call Lena", date: "2026-11-13" };

  /** The turn of the refusal (message 7, committed as Sylo's message 8), then the person's next message 13 as given. */
  async function refusedThen(next: string, first: OwnAct = today, said = "Remind me today to call Lena", now = Late, over: Partial<OwnActsHost> = {}) {
    const made = host(
      said,
      {
        said: async (seq) =>
          ({ 7: said, 13: next, 14: "9 am" })[seq as 7 | 13 | 14] === undefined
            ? undefined
            : { body: { 7: said, 13: next, 14: "9 am" }[seq as 7 | 13 | 14], thread: undefined },
        ...over,
      },
      now,
    );
    const refusal = await made.acts.execute([7], first);
    made.offers.landed("t1", "", 8, receiptText(refusal, "UTC") ?? "");
    return { ...made, refusal };
  }

  it("P4-b: 'Remind me today to call Lena' at 23:30 is refused with the time line, then 'Sure, 9 am' sets it for tomorrow at 9 am, with code's receipt", async () => {
    const { acts, refusal, commands, offers } = await refusedThen("Sure, 9 am");
    expect(refusal).toMatchObject({ outcome: "refused", code: "time_passed" });
    expect(receiptText(refusal, "UTC")).toBe('Not set: "call Lena". That time has passed today. Say a time and it is set.');
    expect(offers.pending("")).toEqual({ kind: "remind", text: "call Lena" });
    // the next message answers no offer and no plain yes: the record is taken for the act, nothing is written by the answer itself
    expect(await acts.answerOffer([13])).toBeUndefined();
    expect(commands).toEqual([]);
    const set = await acts.execute([13], { kind: "remind", index: 0, text: "call Lena", date: "2026-11-14", time: "09:00" });
    expect(receiptText(set, "UTC")).toBe('Reminder set for Saturday 14 November at 9 am: "call Lena".');
    expect(commands).toEqual(["sylo remind add --text 'call Lena' --at 2026-11-14T09:00"]);
    // the record is spent: the turn's model has no second write of it
    expect(offers.spendPending(13, "call Lena")).toBe(false);
  });

  it("P4-b: 'Remind me to take out the trash' names no time, so code sets nothing and the turn's model asks; the answer 'tomorrow at 8' is the model's too, never set by code", async () => {
    const trash: OwnAct = { kind: "remind", index: 0, text: "take out the trash" };
    const { acts, refusal, commands, offers } = await refusedThen("tomorrow at 8", trash, "Remind me to take out the trash", FRIDAY, {
      previousSaid: async (seq) => (seq === 13 ? 7 : undefined),
    });
    expect(refusal).toMatchObject({ outcome: "refused", code: "model_reads" });
    expect(receiptText(refusal, "UTC")).toBeUndefined();
    expect(offers.pending("")).toBeUndefined();
    expect(await acts.answerOffer([13])).toBeUndefined();
    const answer = await acts.execute([13], { kind: "remind", index: 0, text: "take out the trash", date: "2026-11-14", time: "08:00" });
    expect(answer).toMatchObject({ outcome: "refused", code: "model_reads" });
    expect(receiptText(answer, "UTC")).toBeUndefined();
    expect(commands).toEqual([]);
  });

  it("P4-b: a message with no time lets the record lapse, and a later '9 am' sets nothing", async () => {
    const { acts, commands, offers } = await refusedThen("what's the weather");
    expect(await acts.answerOffer([13])).toBeUndefined();
    expect(offers.pending("")).toBeUndefined();
    const later = await acts.execute([14], { kind: "remind", index: 0, text: "call Lena", date: "2026-11-14", time: "09:00" });
    expect(later).toMatchObject({ outcome: "refused", code: "not_asked" });
    expect(commands).toEqual([]);
  });

  it("P4-b: any reply takes the record for the turn's model (whether it names a time is its to read) and only for that message, so a later time sets nothing: 'I have 3 kids', 'call me at 3', a bare '9'", async () => {
    for (const next of ["I have 3 kids", "call me at 3", "9", "Number 5 is fine"]) {
      const { acts, commands, offers } = await refusedThen(next);
      expect(await acts.answerOffer([13]), next).toBeUndefined();
      expect(offers.pending(""), next).toBeUndefined();
      expect(offers.pendingTakenBy(13), next).toEqual({ kind: "remind", text: "call Lena" });
      const later = await acts.execute([14], { kind: "remind", index: 0, text: "call Lena", date: "2026-11-14", time: "09:00" });
      expect(later, next).toMatchObject({ outcome: "refused", code: "not_asked" });
      expect(commands, next).toEqual([]);
    }
  });

  it("P4-b: a message that skips the intake lets the record lapse (lapsePending), so a later '9 am' sets nothing", async () => {
    const { acts, commands, offers } = await refusedThen("Sure, 9 am");
    expect(offers.pending("")).toEqual({ kind: "remind", text: "call Lena" });
    await acts.lapsePending([12]);
    expect(offers.pending("")).toBeUndefined();
    expect(await acts.answerOffer([13])).toBeUndefined();
    const later = await acts.execute([13], { kind: "remind", index: 0, text: "call Lena", date: "2026-11-14", time: "09:00" });
    expect(later).toMatchObject({ outcome: "refused", code: "not_asked" });
    expect(commands).toEqual([]);
    // with no record open it does nothing
    await acts.lapsePending([15]);
  });

  it("P4-b: the record authorises its own words only: other words with the time are not asked", async () => {
    const { acts, commands } = await refusedThen("Sure, 9 am");
    await acts.answerOffer([13]);
    const other = await acts.execute([13], { kind: "remind", index: 0, text: "water the plants", date: "2026-11-14", time: "09:00" });
    expect(other).toMatchObject({ outcome: "refused", code: "not_asked" });
    expect(commands).toEqual([]);
  });

  it("P4-b: a message that names no time (a plain yes) sets nothing here: the record lapses and the turn's model reads it", async () => {
    const { acts, commands } = await refusedThen("Yes please");
    expect(await acts.answerOffer([13])).toBeUndefined();
    expect(commands).toEqual([]);
  });

  it("P4-c: a model turn after the record may write that text once, and no other", async () => {
    const { acts, offers } = await refusedThen("Sure, 9 am");
    await acts.answerOffer([13]);
    expect(offers.spendPending(13, "water the plants")).toBe(false);
    expect(offers.spendPending(13, "call Lena")).toBe(true);
    expect(offers.spendPending(13, "call Lena")).toBe(false);
  });
});

describe("a planned act always gets code's answer", () => {
  const Early = Date.UTC(2026, 10, 14, 5, 20);
  const said = (map: Record<number, string>) => async (seq: number) => (map[seq] === undefined ? undefined : { body: map[seq], thread: undefined });

  it("P8-a: 'Remind me at 4 am today to call Lena' at 05:20 is code's time_passed line with a record, and 'Sure, 9 am' sets it in a code turn", async () => {
    const first = "Remind me at 4 am today to call Lena";
    const { acts, commands, offers } = host(first, { said: said({ 7: first, 13: "Sure, 9 am" }) }, Early);
    const past = await acts.execute([7], { kind: "remind", index: 0, text: "call Lena", date: "2026-11-14", time: "04:00" });
    expect(past).toMatchObject({ outcome: "refused", code: "time_passed" });
    expect(receiptText(past, "UTC")).toBe('Not set: "call Lena". That time has passed today. Say a time and it is set.');
    offers.landed("t1", "", 8, receiptText(past, "UTC") ?? "");
    expect(offers.pending("")).toEqual({ kind: "remind", text: "call Lena" });
    expect(commands).toEqual([]);
    expect(await acts.answerOffer([13])).toBeUndefined();
    const set = await acts.execute([13], { kind: "remind", index: 0, text: "call Lena", date: "2026-11-14", time: "09:00" });
    expect(receiptText(set, "UTC")).toBe('Reminder set for Saturday 14 November at 9 am: "call Lena".');
    expect(commands).toEqual(["sylo remind add --text 'call Lena' --at 2026-11-14T09:00"]);
  });

  it("P8-b: a bare fragment planned as a note is saved as an unasked note from the model's third-person fact line, with the near line; the same fragment again is 'Already in your notes'", async () => {
    const bare = "dentist next Tuesday at 2 pm";
    const wrote: { text: string; unasked: boolean | undefined }[] = [];
    const answers = [
      "Saved note #23. Note #19 may be the same thing changed: if this replaces it, run sylo note remove --id 19 (or edit it); if both stand, nothing more.",
      "Already kept.",
    ];
    const { acts } = host(bare, {
      note: async (text, unasked) => {
        wrote.push({ text, unasked });
        const out = answers.shift() ?? "";
        return { text: out, ...(out.startsWith("Already") ? { already: true as const } : {}) };
      },
    });
    const note: OwnAct = { kind: "note", index: 0, text: bare, fact: DENTIST_FACT, unasked: true };
    const first = await acts.execute([7], note);
    expect(receiptText(first, "UTC")).toBe("Saved. Another note of yours is close to it, and both are kept.");
    const again = host(bare, {
      note: async (text, unasked) => {
        wrote.push({ text, unasked });
        return { text: "Already in your notes as #23.", already: true as const };
      },
    });
    expect(receiptText(await again.acts.execute([7], note), "UTC")).toBe("Already kept.");
    expect(wrote).toEqual([
      { text: DENTIST_FACT, unasked: true },
      { text: DENTIST_FACT, unasked: true },
    ]);
  });

  it("P8-b, G12-b: a note needs only his own words (a lead decides only its authority); words that ask for something else, or a note with no ask and no mark, are not_asked", async () => {
    let wrote = 0;
    const note = async () => {
      wrote += 1;
      return { text: "Saved note #1." };
    };
    // his message holds more than the fragment: the fragment is still his own words, kept as an ordinary note
    const more = host("dentist next Tuesday at 2 pm and what is the weather?", { note });
    expect(await more.acts.execute([7], { kind: "note", index: 0, text: "dentist next Tuesday at 2 pm", fact: DENTIST_FACT, unasked: true })).toMatchObject({
      outcome: "ran",
      note: 1,
    });
    expect(wrote).toBe(1);
    // a note whose own words ask for something else is no fact to keep
    for (const text of ["Remind me to call Sam", "Delete the dentist note", "What is the dentist's name?"]) {
      const asking = host(text, { note });
      expect(await asking.acts.execute([7], { kind: "note", index: 0, text, unasked: true }), text).toMatchObject({ outcome: "refused", code: "not_asked" });
    }
    // and no mark, no ask: still refused
    const unmarked = host("dentist next Tuesday at 2 pm", { note });
    expect(await unmarked.acts.execute([7], { kind: "note", index: 0, text: "dentist next Tuesday at 2 pm" })).toMatchObject({
      outcome: "refused",
      code: "not_asked",
    });
    expect(wrote).toBe(1);
  });

  it("a note act with no fact line saves nothing: the person's own words are never written in its place", async () => {
    let wrote = 0;
    const { acts } = host("Make a note: dentist next Tuesday at 2 pm", {
      note: async () => {
        wrote += 1;
        return { text: "Saved note #1." };
      },
    });
    const receipt = await acts.execute([7], { kind: "note", index: 0, text: "dentist next Tuesday at 2 pm" });
    expect(receipt).toMatchObject({ outcome: "refused", code: "not_kept" });
    expect(wrote).toBe(0);
  });

  it("G12-b: 'Remember the dentist is Tuesday at 2' and 'I have a dentist appointment Tuesday at 2 pm' are saved as ordinary notes from the model's fact lines, with the near line beside #19", async () => {
    for (const typed of ["Remember the dentist is Tuesday at 2", "I have a dentist appointment Tuesday at 2 pm", "dentist next Tuesday at 2 pm"]) {
      const saved: { text: string; unasked: boolean | undefined }[] = [];
      const { acts } = host(typed, {
        note: async (text, unasked) => {
          saved.push({ text, unasked });
          return {
            text: "Saved note #21.\nNote #19 may be the same thing changed: if this replaces it, run sylo note remove --id 19 (or edit it); if both stand, nothing more.",
          };
        },
      });
      const receipt = await acts.execute([7], { kind: "note", index: 0, text: typed, fact: FACTS[typed] as string, unasked: true });
      expect(receipt, typed).toMatchObject({ outcome: "ran", note: 21, near: 19 });
      expect(receiptText(receipt, "UTC"), typed).toBe("Saved. Another note of yours is close to it, and both are kept.");
      expect(saved, typed).toEqual([{ text: FACTS[typed], unasked: true }]);
    }
  });

  it("G12-c: a private note he asked for is written sensitive, and code says it stays private without a word of it", async () => {
    const typed = "Make a sensitive note, keep it private: dentist forms are in the drawer";
    const written: { text: string; unasked: boolean | undefined; hidden: boolean | undefined }[] = [];
    const { acts } = host(typed, {
      note: async (text, unasked, hidden) => {
        written.push({ text, unasked, hidden });
        return { text: "Saved note #20. It is kept as sensitive." };
      },
    });
    const receipt = await acts.execute([7], { kind: "note", index: 0, text: "dentist forms are in the drawer", fact: FORMS_FACT, private: true });
    expect(written).toEqual([{ text: FORMS_FACT, unasked: false, hidden: true }]);
    expect(receipt).toMatchObject({ outcome: "ran", note: 20, private: true });
    expect(receiptText(receipt, "UTC")).toBe("Saved. It stays private.");
    // a note he did not ask to keep private is not made so, and says nothing of it
    const plain = host("Make a note: dentist forms are in the drawer", {
      note: async (_text, _unasked, hidden) => ({ text: hidden === true ? "Saved note #21. It is kept as sensitive." : "Saved note #21." }),
    });
    const ordinary = await plain.acts.execute([7], { kind: "note", index: 0, text: "dentist forms are in the drawer", fact: FORMS_FACT });
    expect(receiptText(ordinary, "UTC")).toBe("Saved.");
    // a repeat is "already", and says nothing of privacy
    const again = host(typed, { note: async () => ({ text: "Already in your notes as #20.", already: true as const }) });
    expect(
      receiptText(await again.acts.execute([7], { kind: "note", index: 0, text: "dentist forms are in the drawer", fact: FORMS_FACT, private: true }), "UTC"),
    ).toBe("Already kept.");
  });
});

describe("only code changes an item that exists; an edit act is code's", () => {
  const Sat9 = Date.UTC(2026, 10, 14, 9, 0);
  const remindRows = [
    { id: "m-1", text: "call Sam", at: Sat9, zone: "UTC" },
    { id: "m-2", text: "dentist", at: Date.UTC(2026, 10, 14, 15, 0), zone: "UTC" },
  ];
  /** The edit desk of a host: what was asked of it, and `edited` for each. */
  function editing(rows: readonly { id: string; text: string; at?: number; zone?: string; note?: number; repeats?: true }[]) {
    const changed: { what: string; id: string; text?: string | undefined; at?: number | undefined }[] = [];
    const removed: string[] = [];
    return {
      changed,
      removed,
      over: {
        removables: async () => rows,
        edit: async (what, id, change) => {
          changed.push({ what, id, text: change.text, at: change.at });
          return "edited" as const;
        },
        remove: async (_what, id) => {
          removed.push(id);
          return "removed" as const;
        },
      } satisfies Partial<OwnActsHost>,
    };
  }

  it("P9-c: 'Move the Sam reminder to 10' moves exactly that reminder to 10 am, in code's words, and removes nothing", async () => {
    const desk = editing(remindRows);
    const { acts } = host("Move the Sam reminder to 10", desk.over, Sat9 - 3_600_000);
    const receipt = await acts.execute([7], { kind: "edit", index: 0, what: "remind", words: "Sam", to: { time: "10:00" } });
    expect(receipt).toMatchObject({ kind: "edit", outcome: "ran" });
    expect(desk.changed).toEqual([{ what: "remind", id: "m-1", text: undefined, at: Date.UTC(2026, 10, 14, 10, 0) }]);
    expect(desk.removed).toEqual([]);
    expect(receiptText(receipt, "UTC")).toBe('Moved your reminder "call Sam" to Saturday 14 November at 10 am.');
  });

  it("P9-c: 'Change my dentist note to 4:30 pm' puts their time in note #19, and the other notes are untouched", async () => {
    const desk = editing([
      { id: "19", text: "dentist next Tuesday at 2 pm", note: 19 },
      { id: "20", text: "the bins go out Tuesday", note: 20 },
    ]);
    const { acts } = host("Change my dentist note to 4:30 pm", desk.over);
    const receipt = await acts.execute([7], { kind: "edit", index: 0, what: "note", words: "dentist", to: { time: "16:30" } });
    expect(desk.changed).toEqual([{ what: "note", id: "19", text: "dentist next Tuesday at 4:30 pm", at: undefined }]);
    expect(receiptText(receipt, "UTC")).toBe('Changed. It now says: "dentist next Tuesday at 4:30 pm".');
  });

  it("a note's change whose act carries no time still puts in the clock time the person typed", async () => {
    const desk = editing([{ id: "19", text: "dentist next Tuesday at 2 pm", note: 19 }]);
    const { acts } = host("Update the dentist note to 4:30 pm", desk.over);
    const receipt = await acts.execute([7], { kind: "edit", index: 0, what: "note", words: "dentist", to: {} });
    expect(desk.changed).toEqual([{ what: "note", id: "19", text: "dentist next Tuesday at 4:30 pm", at: undefined }]);
    expect(receiptText(receipt, "UTC")).toBe('Changed. It now says: "dentist next Tuesday at 4:30 pm".');
  });

  it("a time after the word note is no note number: 'Make my optician note 4:30 pm' changes the optician note and never note #4", async () => {
    const desk = editing([
      { id: "4", text: "the office wifi password is on the router", note: 4 },
      { id: "19", text: "the optician appointment is next Tuesday at 2 pm", note: 19 },
    ]);
    const { acts } = host("Make my optician note 4:30 pm", desk.over);
    const receipt = await acts.execute([7], { kind: "edit", index: 0, what: "note", words: "optician", to: { time: "16:30" } });
    expect(desk.changed).toEqual([{ what: "note", id: "19", text: "the optician appointment is next Tuesday at 4:30 pm", at: undefined }]);
    expect(receiptText(receipt, "UTC")).toBe('Changed. It now says: "the optician appointment is next Tuesday at 4:30 pm".');
  });

  it("P9-c: an edit whose words name several reminders changes none and asks which; one whose words name none is the turn's model's, by id", async () => {
    const desk = editing([...remindRows, { id: "m-3", text: "call Sam back", at: Date.UTC(2026, 10, 15, 9, 0), zone: "UTC" }]);
    const { acts } = host("Move the Sam reminder to 10", desk.over, Sat9 - 3_600_000);
    const several = await acts.execute([7], { kind: "edit", index: 0, what: "remind", words: "Sam", to: { time: "10:00" } });
    expect(desk.changed).toEqual([]);
    expect(several).toMatchObject({ kind: "edit", outcome: "refused", code: "which" });
    expect(receiptText(several, "UTC")).toMatch(
      /^Which reminder do you mean\?\n1\. Saturday 14 November, 9 am: call Sam\n2\. Sunday 15 November, 9 am: call Sam back\nNothing is changed yet\./u,
    );
    const none = host("Move the Lena reminder to 10", desk.over, Sat9 - 3_600_000);
    const missed = await none.acts.execute([7], { kind: "edit", index: 0, what: "remind", words: "Lena", to: { time: "10:00" } });
    expect(desk.changed).toEqual([]);
    expect(missed).toMatchObject({ outcome: "refused", code: "model_picks" });
    expect(receiptText(missed, "UTC")).toBeUndefined();
  });

  it("an edit is held to their own words: words not theirs change nothing in code (the turn's model picks), and a repeating reminder changes nothing", async () => {
    const desk = editing([{ id: "m-1", text: "call Sam", at: Sat9, zone: "UTC", repeats: true }]);
    const notTheirs = host("Move the Lena reminder to 10", desk.over, Sat9 - 3_600_000);
    expect(await notTheirs.acts.execute([7], { kind: "edit", index: 0, what: "remind", words: "Sam", to: { time: "10:00" } })).toMatchObject({
      outcome: "refused",
      code: "model_picks",
    });
    const repeating = host("Move the Sam reminder to 10", desk.over, Sat9 - 3_600_000);
    expect(await repeating.acts.execute([7], { kind: "edit", index: 0, what: "remind", words: "Sam", to: { time: "10:00" } })).toMatchObject({
      outcome: "refused",
    });
    expect(desk.changed).toEqual([]);
  });
});

// End to end in workerd with a scripted model: code decides the kind, a note needs only his own words, privacy he asks for is honoured, a time alone names a reminder on any day.
// Each turn here is a code turn: the model's calls are counted, and none is made.
describe("a code turn for the kind his words ask (lab)", { timeout: 120_000 }, () => {
  const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
  const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
  const WaitMs = 20_000;

  async function setUp() {
    const person = new TestPerson();
    const backend = new TestBackend(person);
    const real = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      return url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(new Request(input, init)) : real(input, init);
    });
    await keyRelease.fetch("https://keyrelease.internal/test/up");
    const device = await connect(person.name, modes);
    device.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "test/1.0", zone: "UTC" });
    const welcome = (await device.drain()).find((frame) => frame.type === "welcome" || frame.type === "rekey");
    const activationKey = welcome?.type === "welcome" || welcome?.type === "rekey" ? welcome.activationKey : undefined;
    if (activationKey === undefined) {
      throw new Error("no activation key");
    }
    const { id: _, ...session } = person.session(activationKey);
    device.send(session);
    await device.drain();
    return { person, device };
  }
  type World = Awaited<ReturnType<typeof setUp>>;
  type Replies = readonly Scripted[] | ((results: readonly string[], call: number) => Scripted);

  const presence = (device: Device): string | undefined => device.arrivals.flatMap(({ frame }) => (frame.type === "presence" ? [frame.state] : [])).at(-1);
  const idle = (device: Device): Promise<void> => vi.waitFor(() => expect(["idle", "needs-you"]).toContain(presence(device)), { timeout: WaitMs });
  const repliesOf = (device: Device): string[] =>
    device.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.from === "sylo" ? [frame.text] : []));
  const planOf = (items: readonly object[]) => scriptedModel([], { text: [JSON.stringify({ ack: "", items })] }, { answersIntake: true });

  /** One message of the person's under a plan; a turn that is code's alone ends when its reply arrives, with no model call. */
  async function say(world: World, text: string, items: readonly object[], replies: Replies = [{ text: ["unused"] }], modelRuns = false) {
    const { device } = world;
    const conversation = typeof replies === "function" ? readingModel(replies) : scriptedModel([...replies]);
    const intake = planOf(items);
    model.streamFn = (modelArg, context, options) => (isIntakeCall(context.messages) ? intake : conversation).streamFn(modelArg, context, options);
    const before = device.arrivals.length;
    const repliesBefore = repliesOf(device).length;
    device.send({ type: "send", clientMessageId: crypto.randomUUID(), text });
    await vi.waitFor(
      () => (modelRuns ? expect(conversation.calls.length).toBeGreaterThan(0) : expect(repliesOf(device).length).toBeGreaterThan(repliesBefore)),
      {
        timeout: WaitMs,
      },
    );
    await idle(device);
    await vi.waitFor(() => expect(device.arrivals.length).toBeGreaterThan(before), { timeout: WaitMs });
    return conversation;
  }

  /** The notes the person's Facts screen lists, newest first, as `[id, words, sensitive]`. */
  async function kept(world: World): Promise<(readonly [number, string, boolean])[]> {
    const requestId = crypto.randomUUID();
    world.device.send({ type: "notes_list", requestId });
    const { frame: page } = await world.device.until((frame) => frame.type === "notes_page" && frame.requestId === requestId, WaitMs);
    return page.type === "notes_page" ? page.notes.map((each) => [each.note, each.text, each.sensitive === true] as const) : [];
  }

  const day = (ahead: number): string => new Date(Date.now() + ahead * 86_400_000).toISOString().slice(0, 10);

  it("G12-a: the intake planned a note for 'Remind me to wish Sam happy birthday tomorrow at 9': code sets the reminder with the fixed words, and no model runs", async () => {
    const world = await setUp();
    const said = "Remind me to wish Sam happy birthday tomorrow at 9";
    const turn = await say(world, said, [{ words: said, route: "answer", act: { remind: { text: "wish Sam happy birthday", date: day(1), time: "09:00" } } }]);
    expect(turn.calls).toEqual([]);
    expect(repliesOf(world.device).at(-1)).toMatch(/^Reminder set for \w+ \d+ \w+ at 9 am: "wish Sam happy birthday"\.$/u);
    // no note was written for a reminder
    expect((await kept(world)).filter(([, words]) => /Sam/u.test(words))).toEqual([]);
  });

  it("G12-b: a note with no lead of his is saved from the model's fact line by code, and a question with no act still goes to the model", async () => {
    const world = await setUp();
    await say(world, "Make a note: call Sam tomorrow at 9", [
      {
        words: "Make a note: call Sam tomorrow at 9",
        route: "answer",
        act: { note: "call Sam tomorrow at 9" },
        keep: [{ fact: "{user} will call Sam tomorrow at 9.", quote: "call Sam tomorrow at 9" }],
      },
    ]);
    const before = (await kept(world)).length;
    const lines: [said: string, quote: string, fact: string][] = [
      ["Remember the dentist is Tuesday at 2", "the dentist is Tuesday at 2", "{user}'s dentist is Tuesday at 2."],
      ["I have a physio appointment Wednesday at 4 pm", "I have a physio appointment Wednesday at 4 pm", "{user} has a physio appointment Wednesday at 4 pm."],
      ["optician next Friday at 11 am", "optician next Friday at 11 am", "{user} has an optician visit next Friday at 11 am."],
    ];
    for (const [said, quote, fact] of lines) {
      const turn = await say(world, said, [{ words: said, route: "answer", act: { note: said }, keep: [{ fact, quote }] }]);
      expect(turn.calls, said).toEqual([]);
      expect(repliesOf(world.device).at(-1), said).toMatch(/^Saved\.( Another note of yours is close to it, and both are kept\.)?$/u);
    }
    expect((await kept(world)).length).toBe(before + 3);
    // no act: the model answers, as before
    const weather = "What's the weather";
    const asked = await say(world, weather, [{ words: weather, route: "answer", wants: "know", looks: true }], [{ text: ["Mild."] }], true);
    expect(asked.calls.length).toBeGreaterThan(0);
  });

  it("G12-c: 'Make a sensitive note, keep it private' is stored sensitive and says so, and a which-list names private notes by number alone", async () => {
    const world = await setUp();
    const make = (words: string) => `Make a sensitive note, keep it private: ${words}`;
    for (const words of ["dentist forms are in the drawer", "dentist Tuesday at 2 pm"]) {
      const turn = await say(world, make(words), [
        { words: make(words), route: "answer", act: { note: words, private: true }, keep: [{ fact: PRIVATE_FACTS[words] as string, quote: words }] },
      ]);
      expect(turn.calls).toEqual([]);
      expect(repliesOf(world.device).at(-1)).toMatch(/^Saved\. It stays private\.( Another note of yours is close to it, and both are kept\.)?$/u);
    }
    expect((await kept(world)).map(([, , sensitive]) => sensitive)).toEqual([true, true]);
    const remove = "Delete the dentist note";
    await say(world, remove, [{ words: remove, route: "answer", act: { remove: { kind: "note", words: "dentist" } } }]);
    const question = repliesOf(world.device).at(-1) ?? "";
    expect(question).toMatch(/^Which one: a private note[^\n]* or a private note[^\n]*\?$/u);
    // the label's day is the note's own date, whose weekday is whatever today is; only the note's words must be absent
    expect(question.replaceAll(/a private note from [A-Za-z]+ \d+ [A-Za-z]+/gu, "a private note")).not.toMatch(/drawer|Tuesday|forms/u);
  });

  it("G12-d: 'Cancel my 3pm and remind me at 5' with the 3 pm reminder tomorrow: both done, in one reply, and nothing follows", async () => {
    const world = await setUp();
    const set = "Remind me tomorrow at 3 pm to call the bank";
    await say(world, set, [{ words: set, route: "answer", act: { remind: { text: "call the bank", date: day(1), time: "15:00" } } }]);
    const said = "Cancel my 3pm and remind me at 5 to call Mum";
    const plan = [
      { words: "Cancel my 3pm", route: "answer", act: { remove: { kind: "remind", words: "3pm" } } },
      { words: "remind me at 5 to call Mum", route: "answer", act: { remind: { text: "call Mum", date: day(1), time: "17:00" } } },
    ];
    const turn = await say(world, said, plan);
    expect(turn.calls).toEqual([]);
    const reply = repliesOf(world.device).at(-1) ?? "";
    expect(reply).toContain('Cancelled your reminder: "call the bank".');
    expect(reply).toMatch(/Reminder set for .* at 5 pm: "call Mum"\./u);
    // nothing arrives after it (a follow-up of the model's would be a second message)
    const count = repliesOf(world.device).length;
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(repliesOf(world.device).length).toBe(count);
  });

  it("G12-d: two 3 pm reminders on different days: the which-list names both by day and time, and the 5 pm reminder is set in the same reply", async () => {
    const world = await setUp();
    for (const [ahead, text] of [
      [1, "call the bank"],
      [2, "call the dentist"],
    ] as const) {
      const set = `Remind me at 3 pm on ${day(ahead)} to ${text}`;
      await say(world, set, [{ words: set, route: "answer", act: { remind: { text, date: day(ahead), time: "15:00" } } }]);
    }
    const said = "Cancel my 3pm and remind me at 5 to call Mum";
    const plan = [
      { words: "remind me at 5 to call Mum", route: "answer", act: { remind: { text: "call Mum", date: day(1), time: "17:00" } } },
      { words: "Cancel my 3pm", route: "answer", act: { remove: { kind: "remind", words: "3pm" } } },
    ];
    const turn = await say(world, said, plan);
    expect(turn.calls).toEqual([]);
    // a line for each act, the which-question included, whichever order the plan lists them in
    const reply = repliesOf(world.device).at(-1) ?? "";
    expect(reply).toMatch(/Which reminder do you mean\?\n1\. .*3 pm: call the bank\n2\. .*3 pm: call the dentist/u);
    expect(reply).toMatch(/Reminder set for .* at 5 pm: "call Mum"\./u);
  });
});
