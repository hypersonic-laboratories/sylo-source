// The offer record: the turn's alternatives are one set, one open offer a thread, lapsing on any other message, a later reply with none, and after a day.
import { offerLine } from "@sylo/loop/code-reply";
import { asksFor } from "@sylo/loop/own-words";
import { describe, expect, it } from "vitest";
import { OFFER_LIFE_MS, Offers, offeredOf } from "./offers.ts";

/** Saturday 14 November 2026 at 3 pm and Sunday 15 November at 10 am, in UTC. */
const SAT = Date.UTC(2026, 10, 14, 15, 0);
const SUN = Date.UTC(2026, 10, 15, 10, 0);
const draft = (text: string, at: number) =>
  ({ kind: "remind", text, shown: offerLine([{ text, at, zone: "UTC" }]) ?? "", done: "Reminder set for the time shown.", at, zone: "UTC" }) as const;
const remind = draft("Call Sam", SAT);
const plumber = draft("Call the plumber", SUN);
const todo = {
  kind: "todo",
  text: "Renew passport",
  shown: 'Want me to add "Renew passport" to your list?',
  done: 'Added "Renew passport" to Tasks.',
} as const;
const kv = (): { get(key: string): unknown; put(key: string, value: unknown): void } => {
  const map = new Map<string, unknown>();
  return { get: (key) => map.get(key), put: (key, value) => void map.set(key, value) };
};

describe("Offers", () => {
  it("opens exactly the turn's one alternative", () => {
    const offers = new Offers(kv(), () => 5_000);
    offers.make("t1", remind);
    expect(offers.shown("t1")).toBe('Want a reminder for "Call Sam" on Saturday 14 November at 3 pm?');
    const made = offers.settle("t1", "main", 12);
    expect(made?.alternatives).toEqual([remind]);
    expect(made?.each).toBe(false);
    expect(offers.open("main")?.alternatives[0]?.text).toBe("Call Sam");
    expect(offers.open("side")).toBeUndefined();
  });

  it("P3-a: every draft of a turn is an alternative of its set, shown in one line that names each, and a plain yes resolves them all", () => {
    const offers = new Offers(kv(), () => 5_000);
    offers.make("t1", remind, true);
    offers.make("t1", plumber, true);
    expect(offers.shown("t1")).toBe(
      'Want reminders for both: "Call Sam" on Saturday 14 November at 3 pm, and "Call the plumber" on Sunday 15 November at 10 am?',
    );
    const made = offers.settle("t1", "main", 12);
    expect(made?.alternatives).toEqual([remind, plumber]);
    expect(made?.each).toBe(true);
    const taken = offers.resolve("main", 13, true);
    expect(taken?.alternatives.map((each) => each.text)).toEqual(["Call Sam", "Call the plumber"]);
    expect(offers.consumedBy(13)?.alternatives).toHaveLength(2);
    expect(offers.open("main")).toBeUndefined();
  });

  it("P3-b: an alternative of another kind is a second item of the set, not a new offer", () => {
    const offers = new Offers(kv(), () => 5_000);
    offers.make("t1", remind);
    offers.make("t1", todo);
    expect(offers.shown("t1")).toBe(`${remind.shown} ${todo.shown}`);
    expect(offers.settle("t1", "main", 12)?.alternatives.map((each) => each.kind)).toEqual(["remind", "todo"]);
  });

  it("a taken mixed offer of a reminder and a to-do carries both kinds, so the yes asks for each (not only the first alternative's)", () => {
    const offers = new Offers(kv(), () => 5_000);
    offers.make("t1", remind);
    offers.make("t1", todo);
    offers.settle("t1", "main", 12);
    offers.resolve("main", 13, true);
    const taken = offeredOf(offers.consumedBy(13));
    expect(taken?.kinds).toEqual(["remind", "todo"]);
    for (const kind of ["remind", "todo"] as const) {
      expect(asksFor(kind, { said: ["Yes"], offered: taken })).toBe(true);
    }
    expect(offeredOf(undefined)).toBeUndefined();
  });

  it("makes the same alternative twice one alternative", () => {
    const offers = new Offers(kv(), () => 5_000);
    offers.make("t1", remind);
    offers.make("t1", remind);
    expect(offers.settle("t1", "main", 12)?.alternatives).toEqual([remind]);
  });

  it("is consumed by a yes once, lapses on anything else, and on a later reply that offers nothing", () => {
    const offers = new Offers(kv(), () => 5_000);
    offers.make("t1", remind);
    offers.settle("t1", "main", 12);
    expect(offers.resolve("main", 13, true)?.answeredBy).toBe(13);
    expect(offers.consumedBy(13)?.alternatives[0]?.text).toBe("Call Sam");
    expect(offers.open("main")).toBeUndefined();
    expect(offers.resolve("main", 14, true)).toBeUndefined();

    offers.make("t2", remind);
    offers.settle("t2", "main", 20);
    expect(offers.resolve("main", 21, false)).toBeUndefined();
    expect(offers.open("main")).toBeUndefined();

    offers.make("t3", remind);
    offers.settle("t3", "main", 30);
    offers.settle("t4", "main", 31);
    expect(offers.open("main")).toBeUndefined();
  });

  it("P1-s: a later message of Sylo's in the thread that shows no offer lapses the open one; another thread's and the offer's own message do not", () => {
    const offers = new Offers(kv(), () => 5_000);
    offers.make("t1", remind);
    expect(offers.landed("t1", "main", 12, `Saved. ${offers.shown("t1")}`)?.messageSeq).toBe(12);
    // the same message again, or one the thread saw before it, lapses nothing
    expect(offers.landed("t0", "main", 12, "Saved.")).toBeUndefined();
    expect(offers.open("main")?.messageSeq).toBe(12);
    expect(offers.landed("t0", "side", 14, "Another thread.")).toBeUndefined();
    expect(offers.open("main")?.messageSeq).toBe(12);
    // a later message of another turn with no offer line is the one a yes answers now
    expect(offers.landed("t2", "main", 13, "The weather is fine.")).toBeUndefined();
    expect(offers.open("main")).toBeUndefined();
  });

  it("R9-a1-1: a later message of the turn that made the offer (the model's answer to the rest of a mixed message) lapses it, so a yes answers that message and not the code line before it", () => {
    const offers = new Offers(kv(), () => 5_000);
    offers.make("t1", remind);
    offers.landed("t1", "main", 12, `Saved note #3. ${offers.shown("t1")}`);
    expect(offers.open("main")?.messageSeq).toBe(12);
    expect(offers.landed("t1", "main", 13, "It is cloudy today.")).toBeUndefined();
    expect(offers.open("main")).toBeUndefined();
    // the offer's own message again (a later write of the same seq) lapses nothing
    offers.make("t3", remind);
    offers.landed("t3", "main", 20, `Saved. ${offers.shown("t3")}`);
    expect(offers.landed("t3", "main", 20, `Saved. ${remind.shown}`)).toBeUndefined();
    expect(offers.open("main")?.messageSeq).toBe(20);
  });

  it("P3-a: a set's own message carries its line, and a yes resolves the whole set", () => {
    const offers = new Offers(kv(), () => 5_000);
    offers.make("t1", remind, true);
    offers.make("t1", plumber, true);
    const line = offers.shown("t1") ?? "";
    expect(offers.landed("t1", "main", 12, `Saved both.\n\n${line}`)?.alternatives).toHaveLength(2);
    expect(offers.open("main")?.alternatives).toHaveLength(2);
  });

  it("P1-s: a draft let go (the reply was replaced, or the turn read outside content) is never shown or opened", () => {
    const offers = new Offers(kv(), () => 5_000);
    offers.make("t1", remind);
    offers.drop("t1");
    expect(offers.shown("t1")).toBeUndefined();
    expect(offers.landed("t1", "main", 12, `Saved. ${remind.shown}`)).toBeUndefined();
    expect(offers.open("main")).toBeUndefined();
  });

  it("lapses after a day", () => {
    let now = 1_000;
    const offers = new Offers(kv(), () => now);
    offers.make("t1", remind);
    offers.settle("t1", "main", 12);
    now += OFFER_LIFE_MS + 1;
    expect(offers.open("main")).toBeUndefined();
    expect(offers.resolve("main", 13, true)).toBeUndefined();
  });
});

describe("Offers: a pending record", () => {
  const line = 'Not set: "call Lena". That time has passed today. Say a time and it is set.';

  /** A turn that refused a reminder for want of a time, its refusal line committed as message 12 of `main`. */
  function refused(now = () => 5_000) {
    const offers = new Offers(kv(), now);
    offers.pend("t1", "call Lena", line);
    expect(offers.shown("t1")).toBe(line);
    offers.landed("t1", "main", 12, `${line}\n\nsomething else`);
    return offers;
  }

  it("P4-b: the refusal line settles a record that is no offer: pending, never open, with an offer's life", () => {
    const offers = refused();
    expect(offers.pending("main")).toEqual({ kind: "remind", text: "call Lena" });
    expect(offers.open("main")).toBeUndefined();
    expect(offers.consumedBy(13)).toBeUndefined();
    expect(offers.pending("side")).toBeUndefined();
  });

  it("P4-b: a message that names the time takes it once; any other message lets it lapse", () => {
    const taken = refused();
    expect(taken.resolvePending("main", 13, true)).toEqual({ kind: "remind", text: "call Lena" });
    expect(taken.pending("main")).toBeUndefined();
    expect(taken.pendingTakenBy(13)).toEqual({ kind: "remind", text: "call Lena" });
    expect(taken.pendingTakenBy(14)).toBeUndefined();
    const lapsed = refused();
    expect(lapsed.resolvePending("main", 13, false)).toBeUndefined();
    expect(lapsed.pending("main")).toBeUndefined();
    expect(lapsed.pendingTakenBy(13)).toBeUndefined();
  });

  it("P4-c: the record's authority is for its exact text, once", () => {
    const offers = refused();
    offers.resolvePending("main", 13, true);
    expect(offers.spendPending(13, "water the plants")).toBe(false);
    expect(offers.spendPending(14, "call Lena")).toBe(false);
    expect(offers.spendPending(13, "call   Lena")).toBe(true);
    expect(offers.spendPending(13, "call Lena")).toBe(false);
  });

  it("a later message of Sylo's that is no refusal lets it lapse, and a day does too", () => {
    const offers = refused();
    offers.landed("t2", "main", 20, "It is sunny.");
    expect(offers.pending("main")).toBeUndefined();
    let now = 5_000;
    const old = refused(() => now);
    now += OFFER_LIFE_MS + 1;
    expect(old.pending("main")).toBeUndefined();
  });

  it("a turn's offer outranks a pending record, and a second refusal keeps the first", () => {
    const offers = new Offers(kv(), () => 5_000);
    offers.pend("t1", "call Lena", line);
    offers.pend("t1", "other", "Not set: other");
    expect(offers.shown("t1")).toBe(line);
    offers.make("t2", remind);
    offers.pend("t2", "call Lena", line);
    expect(offers.shown("t2")).toBe('Want a reminder for "Call Sam" on Saturday 14 November at 3 pm?');
  });
});
