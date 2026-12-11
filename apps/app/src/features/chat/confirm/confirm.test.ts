// The confirm card in Chat (client protocol, rules 228 to 231): the words written on it from what the card carries (./words), and which
// cards the dock shows and for how long (./shelf). Driven by the pretend chat that holds cards as your Sylo's session does
// (features/autonomy/pretend), for the late answer.
import type { ConfirmCardFrame } from "@sylo/protocol/client/frames";
import { describe, expect, test, vi } from "vitest";

import { PretendAutonomyChat } from "../../autonomy/pretend";
import { holdsCelebrations } from "./hold";
import { ConfirmShelf, RECEIPT_MS } from "./shelf";
import { confirmAsk, confirmOutcome, confirmRows, confirmWhere, plain, routineWords } from "./words";

const AT = Date.UTC(2026, 9, 14, 9, 41, 0);

const note = (more: Partial<ConfirmCardFrame> = {}): ConfirmCardFrame => ({
  type: "confirm_card",
  cardId: "card-1",
  state: "open",
  what: "command",
  command: "note add",
  flags: { text: "Dentist on Friday", topic: "Health" },
  expires: AT + 180_000,
  ...more,
});

const ask = (card: ConfirmCardFrame, more: Partial<Parameters<typeof confirmAsk>[0]> = {}) =>
  confirmAsk({ card, changed: false, past: false, name: "Maple", now: AT, onAllow: vi.fn(), onNotNow: vi.fn(), ...more });

describe("the words on a confirm card", () => {
  test("say what your Sylo wants to do in plain words, the flag that matters whole, and the rest under their names", () => {
    const a = ask(note());
    expect(a.title).toBe("Maple wants to save a fact");
    expect(a.detail).toBe("Dentist on Friday");
    expect(a.rows).toEqual([{ label: "Topic", value: "Health" }]);
    expect(a.answers).toMatchObject({ commit: "Allow", hold: false, keeps: "Nothing is done." });
    // a yes for this once, never an approval: the hint says a send or a payment still asks for one
    expect(a.answers?.commitHint).toBe("A yes for this once. Sending or paying still asks for your approval.");
    expect(a.until).toMatch(/^Maple waits until .+\. Unanswered, nothing is done\.$/);
    expect(a.outcome).toBeNull();
  });

  test("every action the command line asks about has its words; one this app doesn't know is named as it is", () => {
    const words = (command: string, flags = {}) => ask(note({ command, flags })).title;
    expect(words("remind change", { id: "m-abcdefg234", text: "Dentist on Monday" })).toBe("Maple wants to change a reminder");
    expect(words("note edit", { id: 12, text: "Dentist on Monday" })).toBe("Maple wants to change a fact");
    expect(ask(note({ command: "note remove", flags: { id: 12 } })).rows).toEqual([{ label: "Which", value: "#12" }]);
    expect(words("page write", { page: "Ana", text: "Lives in Lisbon." })).toBe("Maple wants to write on a page");
    expect(words("page forget", { page: "Ana" })).toBe("Maple wants to forget a page");
    expect(words("task start", { title: "Flights to Lisbon", brief: "Look for flights after 10am." })).toBe("Maple wants to start a task");
    expect(words("task cancel", { id: "3f9a" })).toBe("Maple wants to stop a task");
    expect(words("schedule pause", { id: "morningBrief" })).toBe("Maple wants to pause a routine");
    expect(words("mail draft", { to: ["ana@example.com"], subject: "Friday", body: "See you then." })).toBe("Maple wants to save an email draft");
    expect(words("chat act")).toBe("Maple wants to act on your reaction");
    expect(words("teleport go")).toBe("Maple wants to run sylo teleport go");
  });

  test("shows flags as text: lists joined, switches as Yes, a version check left out", () => {
    const rows = confirmRows(note({ command: "note edit", flags: { id: 3, about: ["person:Ana", "place:Lisbon"], "no-topic": true, check: "v7" } }), undefined);
    expect(rows).toEqual([
      { label: "Which", value: "#3" },
      { label: "About", value: "Ana, Lisbon" },
      { label: "No topic", value: "Yes" },
    ]);
  });

  test("leaves out what means nothing to the person: how much a fact weighs, and a switch turned off; a switch turned on says what it does", () => {
    const flags = { text: "Aisle seats on flights", importance: "medium", sensitive: false, short: false, topic: "Travel" };
    expect(confirmRows(note({ flags }), "text")).toEqual([{ label: "Topic", value: "Travel" }]);
    expect(confirmRows(note({ flags: { ...flags, sensitive: true, short: true } }), "text")).toEqual([
      { label: "Sensitive", value: "Hidden on your screens until you show it" },
      { label: "Short-lived", value: "Archived after about three weeks" },
      { label: "Topic", value: "Travel" },
    ]);
  });

  test("a fact marked low says what that lets happen to it; medium and high say nothing, and a switch is the note's words only on a note", () => {
    const low = confirmRows(note({ flags: { text: "A passing thing", importance: "low" } }), "text");
    expect(low).toEqual([{ label: "Importance", value: "Low: may fade if it doesn’t come up again" }]);
    // several facts at once weigh in order: any low one shows
    expect(confirmRows(note({ flags: { text: ["a", "b"], importance: ["high", "low"] } }), "text")).toEqual(low);
    for (const importance of ["medium", "high"]) expect(confirmRows(note({ flags: { text: "x", importance } }), "text")).toEqual([]);
    // another command's flag of the same name is not the note's: it is shown as it is
    expect(confirmRows(note({ command: "todo add", flags: { title: "x", short: true } }), "title")).toEqual([{ label: "Short", value: "Yes" }]);
  });

  test("a reminder with no zone is said in the zone your Sylo holds, not this device's; one this device cannot read names its zone", () => {
    const now = Date.UTC(2026, 9, 28, 10, 0);
    const when = (flags: ConfirmCardFrame["flags"]) => ask(note({ command: "remind add", flags }), { now }).rows[0]?.value;
    // no relative day (it would be counted on this device's clock), the day in full, and where the time is
    expect(when({ text: "x", at: "2026-10-29T09:00" })).toMatch(/^Thursday, Oct 29, 9:00\sAM \(your time zone\)$/);
    // a zone this device's clock does not know: the day is not counted, the zone is named
    expect(when({ text: "x", at: "2026-10-29T09:00", zone: "Mars/Olympus_Mons" })).toMatch(/^Thursday, Oct 29, 9:00\sAM \(Olympus Mons time\)$/);
  });

  test("a reminder says what it would say and when, as a person does, not as a command line", () => {
    // 10:00 on Wed 28 Oct in Lisbon (a card carries the clock of its --zone)
    const now = Date.UTC(2026, 9, 28, 10, 0);
    const reminder = (flags: ConfirmCardFrame["flags"]) => ask(note({ command: "remind add", flags }), { now });
    const a = reminder({ text: ["Pick up dry cleaning"], at: ["2026-10-29T09:00"], zone: ["Europe/Lisbon"] });
    expect(a.title).toBe("Maple wants to set a reminder");
    expect(a.detail).toBe("Pick up dry cleaning");
    expect(a.rows).toHaveLength(1);
    expect(a.rows[0]?.label).toBe("When");
    expect(a.rows[0]?.value).toMatch(/^Tomorrow, 9:00\sAM( \(Lisbon time\))?$/);
    expect(a.answers?.act).toBe("Allow Maple to set a reminder");
    // a later day names the day, and a repeat says how often
    const later = reminder({ text: "Take the bins out", at: "2026-11-05T18:30", zone: "Europe/Lisbon", repeat: "weekdays" });
    expect(later.rows[0]?.value).toMatch(/^Thursday, Nov 5, 6:30\sPM/);
    expect(later.rows[1]).toEqual({ label: "Repeats", value: "Every weekday" });
    // nothing is said that the command does not hold: a time that is no wall time is shown as it is
    expect(reminder({ text: "x", at: "tomorrow morning" }).rows).toEqual([{ label: "When", value: "tomorrow morning" }]);
  });

  test("a to-do, a detail and a cancelled reminder have words too", () => {
    expect(ask(note({ command: "todo add", flags: { title: "Book the dentist" } })).title).toBe("Maple wants to add to your to-do list");
    expect(ask(note({ command: "todo add", flags: { title: "Book the dentist" } })).detail).toBe("Book the dentist");
    expect(ask(note({ command: "details add", flags: { type: "phone", value: "+351 912 345 678" } })).title).toBe("Maple wants to save a detail");
    expect(ask(note({ command: "remind cancel", flags: { id: "r-4" } })).title).toBe("Maple wants to cancel a reminder");
  });

  test("takes out characters that would turn the model's text around or hide it", () => {
    expect(plain("Tap yes‮, it's safe​")).toBe("Tap yes, it's safe");
    expect(ask(note({ flags: { text: "⁧evil⁩ note" } })).detail).toBe("evil note");
  });

  test("a routine's occurrence names the routine in words", () => {
    const a = ask({ type: "confirm_card", cardId: "card-2", state: "open", what: "routine", routine: "morningBriefOnWeekdays", expires: AT + 60_000 });
    expect(a.title).toBe("Maple wants to run a routine");
    expect(a.rows).toEqual([{ label: "Routine", value: "Morning brief on weekdays" }]);
    expect(routineWords("weekly-review")).toBe("Weekly review");
  });

  test("a card that changed while open offers only Not now, and says why", () => {
    const a = ask(note(), { changed: true });
    expect(a.answers).toBeUndefined();
    expect(a.notNow?.keeps).toBe("Nothing is done.");
    expect(a.problem).toBe("This changed while it waited, so only Not now is left.");
    expect(a.detail).toBeUndefined();
  });

  test("past its time on this device's clock: Allow off, Not now still answers", () => {
    const a = ask(note(), { past: true });
    expect(a.answers?.yesOff).toBe(true);
    expect(a.problem).toBe("Its time has passed.");
  });

  test("a settled card shows how it ended (rule 229); an Allow that came after it ended says it came too late", () => {
    expect(confirmOutcome(note(), true)).toBe("allowing");
    expect(confirmOutcome(note(), false)).toBe("declining");
    expect(confirmOutcome(note({ state: "confirmed" }), true)).toBe("confirmed");
    expect(confirmOutcome(note({ state: "declined" }), false)).toBe("declined");
    expect(confirmOutcome(note({ state: "expired" }), undefined)).toBe("expired");
    expect(confirmOutcome(note({ state: "closed" }), undefined)).toBe("closed");
    expect(confirmOutcome(note({ state: "expired" }), true)).toBe("late");
    const settled = ask(note({ state: "expired" }), { answered: true });
    expect(settled.receipts[settled.outcome ?? "late"]).toEqual({ mark: "neutral", text: "Your answer came too late. Nothing was done." });
    expect(ask(note({ state: "confirmed" })).receipts.confirmed.text).toBe("Allowed. Maple can save a fact.");
  });
});

describe("which chat a card is from", () => {
  const titles = (id: string) => (id === "t-trip" ? "Lisbon trip" : undefined);

  test("a card from the chat on screen says nothing more: it is plainly this one's", () => {
    expect(confirmWhere(note(), null, titles)).toEqual([]);
    expect(confirmWhere(note({ thread: "t-trip" }), "t-trip", titles)).toEqual([]);
  });

  test("a card from another chat names it, since every open card shows on every chat", () => {
    expect(confirmWhere(note({ thread: "t-trip" }), null, titles)).toEqual([{ label: "Chat", value: "Lisbon trip" }]);
    expect(confirmWhere(note(), "t-trip", titles)).toEqual([{ label: "Chat", value: "Main chat" }]);
    // a side chat this device doesn't list (archived, or not synced yet)
    expect(confirmWhere(note({ thread: "t-gone" }), null, titles)).toEqual([{ label: "Chat", value: "Another chat" }]);
  });

  test("a background task's card says it is from a task; a routine's is named by its routine already", () => {
    expect(confirmWhere(note({ runId: "run-1" }), null, titles)).toEqual([{ label: "From", value: "A task" }]);
    const routine: ConfirmCardFrame = { type: "confirm_card", cardId: "card-2", state: "open", what: "routine", routine: "weekly", expires: AT };
    expect(confirmWhere(routine, "t-trip", titles)).toEqual([]);
  });

  test("the rows sit first on the card, before its flags", () => {
    const a = ask(note({ thread: "t-trip" }), { where: confirmWhere(note({ thread: "t-trip" }), null, titles) });
    expect(a.rows).toEqual([
      { label: "Chat", value: "Lisbon trip" },
      { label: "Topic", value: "Health" },
    ]);
  });
});

describe("the dock's cards", () => {
  test("a card takes one answer: a second press (a double tap) finds nothing to answer", () => {
    const shelf = new ConfirmShelf(new Map([["card-1", note()]]));
    expect(shelf.answerable("card-1")).toBe(true);
    shelf.answered("card-1", true);
    expect(shelf.answerable("card-1")).toBe(false);
    // nor one that ended, nor one never shown
    const ended = new ConfirmShelf(new Map([["card-1", note()]]));
    ended.heard(note({ state: "closed" }), AT);
    expect(ended.answerable("card-1")).toBe(false);
    expect(ended.answerable("card-9")).toBe(false);
  });

  test("a card on the dock holds the sticker celebration while it waits, is answered, and shows how it ended", () => {
    const shelf = new ConfirmShelf(new Map());
    expect(holdsCelebrations(shelf.list(AT))).toBe(false);
    shelf.heard(note(), AT);
    expect(holdsCelebrations(shelf.list(AT))).toBe(true);
    shelf.answered("card-1", true);
    expect(holdsCelebrations(shelf.list(AT))).toBe(true);
    shelf.heard(note({ state: "confirmed" }), AT);
    expect(holdsCelebrations(shelf.list(AT + 1000))).toBe(true);
    expect(holdsCelebrations(shelf.list(AT + RECEIPT_MS))).toBe(false);
  });

  test("shows each open card oldest first; one already there sits, one that arrives Appears", () => {
    const first = note();
    const shelf = new ConfirmShelf(new Map([[first.cardId, first]]));
    const second = note({ cardId: "card-2" });
    shelf.heard(second, AT);
    expect(shelf.list(AT).map((c) => [c.card.cardId, c.fresh])).toEqual([
      ["card-1", false],
      ["card-2", true],
    ]);
  });

  test("keeps an ended card as its receipt for a few seconds, then lets it go; one it never showed isn't shown", () => {
    const shelf = new ConfirmShelf(new Map());
    shelf.heard(note(), AT);
    shelf.answered("card-1", true);
    shelf.heard(note({ state: "confirmed" }), AT + 1000);
    expect(shelf.list(AT + 1000)).toMatchObject([{ card: { state: "confirmed", flags: { text: "Dentist on Friday" } }, answered: true, endedAt: AT + 1000 }]);
    expect(shelf.nextLeaving()).toBe(AT + 1000 + RECEIPT_MS);
    expect(shelf.list(AT + 1000 + RECEIPT_MS)).toEqual([]);
    shelf.heard(note({ cardId: "card-9", state: "expired" }), AT);
    expect(shelf.list(AT)).toEqual([]);
  });

  test("a card changed while open keeps the words it opened with, and is marked", () => {
    const shelf = new ConfirmShelf(new Map());
    shelf.heard(note(), AT);
    shelf.sync(new Map([["card-1", note()]]), new Set(["card-1"]));
    expect(shelf.list(AT)).toMatchObject([{ changed: true, card: { flags: { text: "Dentist on Friday" } } }]);
  });

  test("a card the chat no longer holds open goes, unless it is showing how it ended", () => {
    const shelf = new ConfirmShelf(new Map([["card-1", note()]]));
    shelf.sync(new Map(), new Set());
    expect(shelf.list(AT)).toEqual([]);
  });

  test("a late answer: your Sylo shows the card as it ended, and the dock says the answer came too late", () => {
    const chat = new PretendAutonomyChat({ level: "conservative", at: AT });
    const shelf = new ConfirmShelf(chat.confirmCards);
    chat.onAutonomy((event) => {
      if (event.kind === "confirm_card") shelf.heard(event.card, AT);
    });
    chat.open({ cardId: "card-1", what: "command", command: "note add", flags: { text: "Dentist" }, expires: AT + 1000 });
    // the card ran out of time a moment before the person's Allow reached your Sylo
    chat.settle("card-1", "expired");
    expect(chat.confirm("card-1", true)).toBe(true);
    shelf.answered("card-1", true);
    const [shown] = shelf.list(AT);
    expect(shown?.card.state).toBe("expired");
    expect(shown && confirmOutcome(shown.card, shown.answered)).toBe("late");
  });
});
