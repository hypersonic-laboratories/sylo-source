import { describe, expect, it } from "vitest";
import { rowGap } from "./row-gap";
import { continuesRun, endsRun, endsRunAt, rowOver, STAMP_GAP, stampLabel, stampsBefore } from "./stamps";
import type { AssistantItem, ChatItem, UserItem } from "./store";

// local times, as the app shows them
const at = (y: number, mo: number, d: number, h: number, mi: number) => new Date(y, mo - 1, d, h, mi).getTime();
const NOW = at(2026, 10, 10, 18, 0);

describe("stampsBefore", () => {
  it("puts a time over the chat's first message, and over one after a pause of STAMP_GAP or more", () => {
    // mid-hour, so the pause is the only reason for a time here
    const mid = NOW + 40 * 60_000;
    expect(stampsBefore(undefined, mid)).toBe(true);
    expect(stampsBefore(mid - STAMP_GAP, mid)).toBe(true);
    expect(stampsBefore(mid - STAMP_GAP + 1, mid)).toBe(false);
    expect(stampsBefore(mid - 60_000, mid)).toBe(false);
  });

  it("puts a time over the first message of each new clock hour, however close it is to the one before", () => {
    expect(stampsBefore(at(2026, 11, 10, 17, 59), at(2026, 11, 10, 18, 0))).toBe(true);
    expect(stampsBefore(at(2026, 11, 10, 18, 10), at(2026, 11, 10, 18, 20))).toBe(false);
    // the same hour of another day is a pause of a day, and a pause of hours is a new hour either way
    expect(stampsBefore(at(2026, 11, 9, 18, 30), at(2026, 11, 10, 18, 30))).toBe(true);
  });

  it("gives a thread of 30 messages 4 minutes apart over 2 hours a time at each hour it crosses (guard: fails without the hour rule)", () => {
    const start = at(2026, 11, 10, 17, 40);
    const times = Array.from({ length: 30 }, (_, i) => start + i * 4 * 60_000);
    const stamped = times.filter((t, i) => stampsBefore(times[i - 1], t)).map((t) => stampLabel(t, t));
    // 5:40 opens it; 6:00 and 7:00 are the first messages of their hours (5:40 + 4n lands on 6:00 and on 7:00 exactly)
    expect(stamped).toEqual(["5:40 PM", "6:00 PM", "7:00 PM"]);
    // and a run of rows is broken where a time is drawn, as it is by a pause
    const you = (id: string, t: number): UserItem => ({ kind: "user", id, text: "Hi", at: t });
    expect(continuesRun(you("a", at(2026, 11, 10, 17, 58)), you("b", at(2026, 11, 10, 18, 2)))).toBe(false);
    expect(continuesRun(you("a", at(2026, 11, 10, 18, 2)), you("b", at(2026, 11, 10, 18, 6)))).toBe(true);
  });

  it("puts none over a message with no time, and one after a message with none", () => {
    expect(stampsBefore(undefined, 0)).toBe(false);
    expect(stampsBefore(0, NOW)).toBe(true);
  });
});

describe("stampLabel", () => {
  it("says the time alone today, and Yesterday or the weekday within the week", () => {
    expect(stampLabel(at(2026, 10, 10, 15, 48), NOW)).toBe("3:48 PM");
    expect(stampLabel(at(2026, 10, 9, 15, 48), NOW)).toBe("Yesterday 3:48 PM");
    expect(stampLabel(at(2026, 10, 6, 9, 5), NOW)).toBe("Tuesday 9:05 AM");
  });

  it("says the date before that, with the year only when it isn't this one", () => {
    expect(stampLabel(at(2026, 10, 2, 15, 47), NOW)).toBe("Oct 2 at 3:47 PM");
    expect(stampLabel(at(2025, 12, 31, 23, 59), NOW)).toBe("Dec 31, 2025 at 11:59 PM");
  });
});

describe("endsRun", () => {
  const you = (id: string, at: number, more: Partial<UserItem> = {}): ChatItem => ({ kind: "user", id, text: "Hi", at, ...more });
  const sylo = (id: string, at: number, more: Partial<AssistantItem> = {}): ChatItem => ({
    kind: "assistant",
    id,
    trigger: "message",
    startedAt: at,
    firstEventAt: at,
    steps: [],
    text: "Hello",
    textAt: at,
    textDone: true,
    phase: "done",
    completedAt: at,
    ...more,
  });

  it("keeps the tail corner on the last bubble of a speaker's run only", () => {
    const items = [you("u1", NOW), you("u2", NOW + 1000), sylo("s1", NOW + 2000), sylo("s2", NOW + 3000)];
    expect(items.map((it) => endsRun(items, it.id))).toEqual([false, true, false, true]);
  });

  it("ends a run where the dots or a ledger come next, or a time stands between", () => {
    const dots = [sylo("s1", NOW), sylo("w", NOW, { text: "", textDone: false, phase: "waiting" })];
    expect(endsRun(dots, "s1")).toBe(true);
    const ledger = [
      sylo("s1", NOW),
      sylo("s2", NOW, { steps: [{ id: "a", label: "Reading", kind: "browser", state: "done", actions: [], startedAt: NOW, finishedAt: NOW }] }),
    ];
    expect(endsRun(ledger, "s1")).toBe(true);
    expect(endsRun([you("u1", NOW), you("u2", NOW + STAMP_GAP)], "u1")).toBe(true);
  });

  it("ends a run where something sits under the bubble or over the next: a question, Not sent, a quote", () => {
    const asked = { request: { kind: "choice", id: "c1", question: "Which?", options: [], multi: false }, at: NOW } as NonNullable<
      AssistantItem["requests"]
    >[number];
    expect(endsRun([sylo("s1", NOW, { requests: [asked] }), sylo("s2", NOW)], "s1")).toBe(true);
    expect(endsRun([you("u1", NOW, { delivery: "not_sent" }), you("u2", NOW)], "u1")).toBe(true);
    expect(endsRun([you("u1", NOW), you("u2", NOW, { text: "> Hello\n\nWhich one?" })], "u1")).toBe(true);
    // your Sylo's reply that quotes a message has its quote over its bubble too (client protocol, rule 261)
    expect(endsRun([sylo("s1", NOW), sylo("s2", NOW, { text: "> is it friday?\n\nYes, at 10." })], "s1")).toBe(true);
  });
});

describe("the run and the gap", () => {
  const you = (id: string, at: number, more: Partial<UserItem> = {}): ChatItem => ({ kind: "user", id, text: "Hi", at, ...more });
  const sylo = (id: string, at: number, more: Partial<AssistantItem> = {}): ChatItem => ({
    kind: "assistant",
    id,
    trigger: "message",
    startedAt: at,
    firstEventAt: at,
    steps: [],
    text: "Hello",
    textAt: at,
    textDone: true,
    phase: "done",
    completedAt: at,
    ...more,
  });
  const step = { id: "a", label: "Reading", kind: "browser", state: "done", actions: [], startedAt: NOW, finishedAt: NOW } as never;
  const pairs: [name: string, a: ChatItem, b: ChatItem][] = [
    ["reply, reply", sylo("a", NOW), sylo("b", NOW + 1000)],
    ["yours, yours", you("a", NOW), you("b", NOW + 1000)],
    ["yours, reply", you("a", NOW), sylo("b", NOW + 1000)],
    ["reply, yours", sylo("a", NOW), you("b", NOW + 1000)],
    ["after a pause", sylo("a", NOW), sylo("b", NOW + STAMP_GAP)],
    ["quote over yours", you("a", NOW), you("b", NOW, { text: "> Hi\n\nWhich?" })],
    ["not sent", you("a", NOW, { delivery: "not_sent" }), you("b", NOW)],
    ["ledger first", sylo("a", NOW), sylo("b", NOW, { steps: [step] })],
    ["no words", sylo("a", NOW), sylo("b", NOW, { text: "" })],
    ["a card under", sylo("a", NOW, { cards: [{}] as never }), sylo("b", NOW)],
    ["a card over", sylo("a", NOW), sylo("b", NOW, { cards: [{}] as never })],
    ["a note card under", sylo("a", NOW, { noted: [{}] as never }), sylo("b", NOW)],
    ["a call over", sylo("a", NOW), sylo("b", NOW, { phoneCall: { callId: "c" } as never })],
  ];

  it.each(pairs)("keeps the tail and the gap in step: %s", (_name, a, b) => {
    const items = [a, b];
    expect(endsRunAt(items, 0)).toBe(!continuesRun(a, b));
    expect(rowGap(a, b)).toBe(endsRunAt(items, 0) ? 16 : 4);
  });

  it("ends a reply's run when cards of any kind sit under its text", () => {
    const items = [sylo("a", NOW, { noted: [{}] as never }), sylo("b", NOW + 1000)];
    expect(endsRun(items, "a")).toBe(true);
    expect(endsRunAt([sylo("a", NOW, { todoed: [{}] as never }), sylo("b", NOW)], 0)).toBe(true);
    expect(endsRunAt([sylo("a", NOW), sylo("b", NOW)], 0)).toBe(false);
  });
});

describe("rowOver", () => {
  const you = (id: string, at: number): ChatItem => ({ kind: "user", id, text: "Hi", at });

  it("is the row right above, when no time stands between the two", () => {
    const items = [you("u1", NOW), you("u2", NOW + 1000), you("u3", NOW + 2000)];
    expect(rowOver(items, "u2")).toBe("u1");
    expect(rowOver(items, "u3")).toBe("u2");
  });

  it("is none at the top of the chat, under a time, or for a row that isn't there", () => {
    const items = [you("u1", NOW), you("u2", NOW + STAMP_GAP), you("u3", NOW + STAMP_GAP + 1000)];
    expect(rowOver(items, "u1")).toBeNull();
    expect(rowOver(items, "u2")).toBeNull();
    expect(rowOver(items, "u3")).toBe("u2");
    expect(rowOver(items, "u9")).toBeNull();
  });
});
