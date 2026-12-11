// What a routine's page says of its runs, its signature and what it does: plain steps over the Unlock Log's entries, so each is tested without the app.
import { describe, expect, it } from "vitest";

import type { LoggedIntent, ShownReceipt, UnlockLogEntry } from "../../core/unlock-log/entries";

import { factsOf, gistOf, lastRunLine, MOST_RUNS, ranNowAfter, ranWords, signedWords } from "./facts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = new Date(2026, 10, 3, 12, 0, 0).getTime();

const BASE = { writer: "app", suspect: [] as const };
const routine = { id: "r-1", title: "Morning plan" };

function intent(over: Partial<LoggedIntent> = {}): LoggedIntent {
  return { id: "i-1", kind: "routine", device: { kind: "this", id: "d-1" }, scopes: [], nbf: NOW - 5 * DAY, exp: NOW + DAY, routine, ...over };
}

function signed(seq: number, over: Partial<LoggedIntent> = {}, suspect: UnlockLogEntry["suspect"] = []): UnlockLogEntry {
  return { ...BASE, suspect, seq, at: seq, kind: "intent", intent: intent(over) };
}

function receipt(
  id: string,
  at: number,
  scopes = [
    { scope: "core", epoch: 1 },
    { scope: "connectors", epoch: 1 },
  ],
): ShownReceipt {
  return { id, seq: 1, intent: "i-1", scopes, due: at, at };
}

function released(seq: number, rcpt: ShownReceipt, under: LoggedIntent | undefined = intent(), suspect: UnlockLogEntry["suspect"] = []): UnlockLogEntry {
  return { ...BASE, suspect, seq, at: rcpt.at, kind: "release", receipt: rcpt, ...(under === undefined ? {} : { under }), check: "verified" };
}

describe("a run now, which leaves no receipt", () => {
  it("is carried beside the receipts' runs and absent when your Sylo lists none", () => {
    const entries: UnlockLogEntry[] = [released(1, receipt("a", NOW - DAY))];
    expect(factsOf(entries, "r-1", NOW - HOUR).ranNow).toBe(NOW - HOUR);
    expect(factsOf(entries, "r-1")).not.toHaveProperty("ranNow");
    expect(factsOf([], "r-1", NOW - HOUR)).toMatchObject({ runs: [], ranNow: NOW - HOUR });
  });

  it("is the last run when it is newer than the newest receipt's run, and not when it is older or the same", () => {
    const entries: UnlockLogEntry[] = [released(1, receipt("a", NOW - DAY)), released(2, receipt("b", NOW - 2 * HOUR))];
    expect(ranNowAfter(factsOf(entries, "r-1", NOW - HOUR))).toBe(NOW - HOUR);
    expect(ranNowAfter(factsOf(entries, "r-1", NOW - 3 * HOUR))).toBeUndefined();
    expect(ranNowAfter(factsOf(entries, "r-1", NOW - 2 * HOUR))).toBeUndefined();
    expect(ranNowAfter(factsOf(entries, "r-1"))).toBeUndefined();
    // a routine whose only run is a run now still has a last run
    expect(ranNowAfter(factsOf([], "r-1", NOW - HOUR))).toBe(NOW - HOUR);
  });
});

describe("a routine's runs and signature, from the Unlock Log", () => {
  it("lists the routine's releases, newest first, each once, with what it opened", () => {
    const entries: UnlockLogEntry[] = [
      released(5, receipt("a", NOW - HOUR)),
      released(4, receipt("b", NOW - DAY, [{ scope: "core", epoch: 1 }])),
      released(3, receipt("a", NOW - HOUR)),
      released(2, receipt("other", NOW - 2 * HOUR), intent({ routine: { id: "r-2", title: "Other" } })),
    ];
    const { runs } = factsOf(entries, "r-1");
    expect(runs.map((run) => run.id)).toEqual(["a", "b"]);
    expect(runs[0]?.opened).toBe("your memory and your connected accounts");
    expect(runs[1]?.opened).toBe("your memory");
  });

  it("keeps the most recent runs only", () => {
    const entries = Array.from({ length: MOST_RUNS + 5 }, (_, each) => released(each, receipt(`r${each}`, NOW - each * HOUR)));
    const { runs } = factsOf(entries, "r-1");
    expect(runs).toHaveLength(MOST_RUNS);
    expect(runs[0]?.id).toBe("r0");
  });

  it("names where and when the newest signature was made, and takes a renewal for no signature", () => {
    const entries: UnlockLogEntry[] = [
      signed(9, { kind: "renewal", nbf: NOW - HOUR, device: { kind: "listed", id: "d-3", platform: "web" } }),
      signed(8, { id: "i-2", nbf: NOW - 2 * DAY, device: { kind: "listed", id: "d-2", platform: "ios" } }),
      signed(1, { nbf: NOW - 9 * DAY }),
    ];
    expect(factsOf(entries, "r-1").signed).toEqual({ at: NOW - 2 * DAY, device: "your iPhone" });
    expect(factsOf([signed(1)], "r-1").signed).toEqual({ at: NOW - 5 * DAY, device: "this device" });
    expect(factsOf([signed(1, { device: { kind: "unlisted" } })], "r-1").signed?.device).toBe("a device no longer on your account");
    expect(factsOf([signed(1, { routine: { id: "r-2" } })], "r-1").signed).toBeUndefined();
  });

  it("leaves out an entry the log itself doubts", () => {
    const entries: UnlockLogEntry[] = [released(2, receipt("a", NOW - HOUR), intent(), ["writer"]), signed(1, {}, ["unauthenticated"])];
    expect(factsOf(entries, "r-1")).toEqual({ runs: [] });
  });

  it("says nothing of a release whose receipt or routine the log does not give", () => {
    const orphan: UnlockLogEntry = { ...BASE, seq: 3, at: 3, kind: "release", check: "unchecked" };
    const unplaced: UnlockLogEntry = { ...BASE, seq: 2, at: 2, kind: "release", receipt: receipt("a", NOW), check: "verified" };
    expect(factsOf([orphan, unplaced], "r-1")).toEqual({ runs: [] });
  });
});

describe("what it does, in a sentence", () => {
  it("is the first sentence of the person's own words", () => {
    expect(gistOf("Each morning, lay out my day. On Mondays, the week too.")).toBe("Each morning, lay out my day.");
    expect(gistOf("  Tell me what's on\n my calendar today and anything due.  ")).toBe("Tell me what's on my calendar today and anything due.");
    expect(gistOf("Is it Friday? Then say so.")).toBe("Is it Friday?");
    expect(gistOf("Look for used cars near $30.5k")).toBe("Look for used cars near $30.5k");
  });

  it("is cut at a word, with an ellipsis, when the sentence runs on", () => {
    const long = `Look at ${"everything new in my mail and calendar since you last told me something ".repeat(4)}and tell me.`;
    const gist = gistOf(long);
    expect(gist?.endsWith("…")).toBe(true);
    expect(gist?.length ?? 0).toBeLessThanOrEqual(85);
    expect(long.startsWith(gist?.slice(0, -1) ?? "?")).toBe(true);
  });

  it("stops at a clause, not mid-phrase, when the sentence runs on", () => {
    const words = "Each morning, lay out my day: my calendar, what's due, anything in my mail that needs me, and the weather where I am, in my units.";
    expect(gistOf(words)).toBe("Each morning, lay out my day: my calendar, what's due…");
  });

  it("does not end on a word that needs the next one", () => {
    expect(gistOf("Look over my notes and my calendar for the next few days and tell me everything that is on the list before noon")).toBe(
      "Look over my notes and my calendar for the next few days and tell me everything…",
    );
  });

  it("is none when the words are not readable yet", () => {
    expect(gistOf(undefined)).toBeUndefined();
    expect(gistOf("   ")).toBeUndefined();
  });
});

describe("how a run and a signature are said", () => {
  const at = (days: number, hour: number) => new Date(2026, 10, 3 - days, hour, 5, 0).getTime();
  const clock = (time: number) => new Date(time).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

  it("says the day as a person does, near and far", () => {
    expect(ranWords(at(0, 8), NOW)).toBe(`Today, ${clock(at(0, 8))}`);
    expect(ranWords(at(1, 8), NOW)).toBe(`Yesterday, ${clock(at(1, 8))}`);
    expect(ranWords(at(3, 8), NOW)).toBe(`${new Date(at(3, 8)).toLocaleDateString(undefined, { weekday: "short" })}, ${clock(at(3, 8))}`);
    expect(ranWords(at(9, 8), NOW)).toBe(`${new Date(at(9, 8)).toLocaleDateString(undefined, { month: "short", day: "numeric" })}, ${clock(at(9, 8))}`);
  });

  it("says what the last run opened, or nothing", () => {
    expect(lastRunLine({ id: "a", at: NOW, opened: "your memory" })).toBe("Opened your memory");
    expect(lastRunLine({ id: "a", at: NOW })).toBeUndefined();
    // a half-width card has room for two kinds; more are counted, and the Runs page names them
    expect(lastRunLine({ id: "a", at: NOW, opened: "your notes and your chat", kinds: 2 })).toBe("Opened your notes and your chat");
    expect(lastRunLine({ id: "a", at: NOW, opened: "your accounts, your chat and your notes", kinds: 3 })).toBe("Opened 3 kinds of your data");
  });

  it("says where and when it was signed in one sentence", () => {
    expect(signedWords({ at: at(5, 9), device: "your iPhone" })).toBe(
      `Signed on your iPhone, ${new Date(at(5, 9)).toLocaleDateString(undefined, { month: "short", day: "numeric" })}`,
    );
  });
});
