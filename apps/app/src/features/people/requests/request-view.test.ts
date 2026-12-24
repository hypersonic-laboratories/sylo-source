// What a card shows and offers (the people spec, rules 69 and 70), from the frame and the person's own contacts alone.
import { requestStates } from "@sylo/protocol/client/requests";
import { describe, expect, it } from "vitest";
import type { RequestCard } from "@/core/people/request-cards";
import { cardOf } from "@/core/people/test-requests";
import { nextExpiry, remindTimes, requestView, standingOf } from "./request-view.ts";

const NOW = 1_500;
const card = (fields: Parameters<typeof cardOf>[1] & { answerText?: string } = {}): RequestCard => {
  const { answerText, ...frame } = fields;
  const { type: _, ...held } = cardOf(1, frame);
  return { ...held, ...(answerText === undefined ? {} : { answerText }) };
};
const SAM = { name: "Sam Lee" };

describe("how a card stands", () => {
  it("is open or sent until its time, and expired from then on by this device's own clock", () => {
    expect(standingOf(card(), 1_999)).toEqual({ kind: "open" });
    expect(standingOf(card(), 2_000)).toEqual({ kind: "expired" });
    expect(standingOf(card({ way: "out", state: "sent" }), 1_999)).toEqual({ kind: "sent", until: 2_000 });
    expect(standingOf(card({ way: "out", state: "sent" }), 2_000)).toEqual({ kind: "expired" });
  });

  it("stays as it is past its time once it ended another way, and while it was never sent", () => {
    for (const state of ["sending", "withdrawn", "closed", "failed"] as const) {
      expect(standingOf(card({ way: "out", state }), 9_999).kind).toBe(state);
    }
  });

  it("says that what was withdrawn may have left, unless it was never sealed", () => {
    expect(standingOf(card({ way: "out", state: "withdrawn" }), NOW)).toEqual({ kind: "withdrawn", left: true });
    expect(standingOf(card({ way: "out", state: "withdrawn", at: undefined, exp: undefined }), NOW)).toEqual({ kind: "withdrawn", left: false });
  });

  it("says the computer's clock is ahead only where the card does", () => {
    expect(standingOf(card({ way: "out", state: "sending", clock: true }), NOW)).toEqual({ kind: "sending", clock: true });
    expect(standingOf(card({ way: "out", state: "sending" }), NOW)).toEqual({ kind: "sending", clock: false });
  });

  it("says what the person made of a request, and that they're on it once that is gone", () => {
    const answered = (linked?: "todo" | "reminder") => card({ state: "answered", linked, answer: { did: "on_it", at: 9, state: "sending" } });
    expect(standingOf(answered("todo"), NOW)).toEqual({ kind: "answered", answered: { what: "todo", at: 9, told: "sending" } });
    expect(standingOf(answered("reminder"), NOW)).toMatchObject({ answered: { what: "reminder" } });
    expect(standingOf(answered(), NOW)).toMatchObject({ answered: { what: "on_it" } });
  });

  it("gives an answer's words when they came, and none before", () => {
    const answered = { way: "out", state: "answered", answer: { long: true, at: 9 } } as const;
    expect(standingOf(card(answered), NOW)).toEqual({ kind: "answered", answered: { what: "words", text: undefined, at: 9 } });
    expect(standingOf(card({ ...answered, answerText: "Yes" }), NOW)).toMatchObject({ answered: { text: "Yes" } });
  });

  it("knows no state that says a sent item arrived, was opened or was refused", () => {
    expect([...requestStates].sort()).toEqual(["answered", "closed", "expired", "failed", "open", "sending", "sent", "withdrawn"]);
  });
});

describe("what a card offers", () => {
  const offers = (fields: Parameters<typeof card>[0], now = NOW) => requestView(card(fields), SAM, now).offers;

  it("is the four buttons on a request, and two on a question", () => {
    expect(offers({})).toEqual(["todo", "remind", "reply", "not_now"]);
    expect(offers({ kind: "ask" })).toEqual(["reply", "not_now"]);
  });

  it("is Withdraw on the person's own, while it is sending or sent", () => {
    expect(offers({ way: "out", state: "sending" })).toEqual(["withdraw"]);
    expect(offers({ way: "out", state: "sent" })).toEqual(["withdraw"]);
    expect(offers({ way: "out", state: "sent" }, 2_000)).toEqual([]);
    expect(offers({ way: "out", state: "failed" })).toEqual([]);
  });

  it("is nothing once the card ended, and nothing on a kind this version can't name", () => {
    expect(offers({}, 2_000)).toEqual([]);
    expect(offers({ state: "closed" })).toEqual([]);
    expect(offers({ kind: "other", text: undefined })).toEqual([]);
  });

  it("is the same for someone who isn't a contact any more, whose name it doesn't have", () => {
    expect(requestView(card(), undefined, NOW)).toMatchObject({ name: undefined, photo: undefined, offers: ["todo", "remind", "reply", "not_now"] });
  });
});

describe("the timer and the times", () => {
  it("wakes for the next card that expires, and for none that ended", () => {
    const cards = [card({ exp: 3_000 }), card({ exp: 2_500 }), card({ exp: 1_400 }), card({ exp: 1_600, state: "closed" })];
    expect(nextExpiry(cards, NOW)).toBe(2_500);
    expect(nextExpiry([], NOW)).toBeUndefined();
  });

  it("offers four times a reminder may have, soonest first, each ahead of now, at any hour of the day", () => {
    for (let hour = 0; hour < 24; hour += 1) {
      const now = new Date(2026, 11, 23, hour, 30).getTime();
      const times = remindTimes(now).map((time) => time.at);
      expect(times).toHaveLength(4);
      expect(new Set(times).size).toBe(4);
      expect(times.every((at, i) => at > (times[i - 1] ?? now))).toBe(true);
    }
    expect(remindTimes(new Date(2026, 11, 23, 14).getTime()).map((time) => time.id)).toEqual(["hour", "evening", "tomorrow", "week"]);
    expect(remindTimes(new Date(2026, 11, 23, 20).getTime()).map((time) => time.id)).toEqual(["hour", "tomorrow", "tomorrow_evening", "week"]);
  });
});
