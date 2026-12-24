// The Unlock Log screen's view (./model.ts) over snapshots shaped as the core gives them: the days and times in a zone, every member of an
// entry kept, where the screen's words come from, and the sample-data build's log. The same view over the real core is in live.test.ts.
import { describe, expect, test } from "vitest";

import type { LoggedIntent, UnlockLogEntry } from "@/core/unlock-log/entries";
import type { UnlockLogSnapshot } from "@/core/unlock-log/unlock-log-core";

import { checkWords, entryWords, failureWords, LOG_WORDS } from "../../core/unlock-log/words";
import { checkLines, entryRow, type LogView, logView, PAGE, shownThrough } from "./model";
import { sampleLog } from "./sample-log";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Monday 12 October 2026, 08:00 UTC. */
const NOW = Date.UTC(2026, 9, 12, 8, 0, 0);
const ALL = { through: undefined, shown: PAGE, filter: "all" } as const;

const SESSION: LoggedIntent = {
  id: "permission-session",
  kind: "session",
  device: { kind: "this", id: "device-this" },
  scopes: [
    { scope: "conversation", epoch: 3 },
    { scope: "core", epoch: 4 },
  ],
  nbf: NOW - HOUR,
  exp: NOW + 11 * HOUR,
};
const ROUTINE: LoggedIntent = {
  id: "permission-routine",
  kind: "routine",
  device: { kind: "listed", id: "device-mac", platform: "macos" },
  scopes: [{ scope: "core", epoch: 4 }],
  nbf: NOW - DAY,
  exp: NOW + 399 * DAY,
  routine: { id: "routine-morning", title: "Morning brief" },
};

function signed(seq: number, at: number): UnlockLogEntry {
  return { seq, at, writer: "app", suspect: [], kind: "intent", intent: SESSION };
}

function snapshot(entries: readonly UnlockLogEntry[], change: Partial<UnlockLogSnapshot> = {}): UnlockLogSnapshot {
  return {
    status: "ready",
    entries: [...entries].sort((a, b) => b.seq - a.seq),
    checks: { chain: { ok: true, seq: entries.length }, releases: { state: "unknown", restarts: [] } },
    readAt: NOW,
    ...change,
  };
}

type Listed = Extract<LogView, { kind: "log" }>;
function listed(view: LogView): Listed {
  if (view.kind !== "log") throw new Error(`the screen shows "${view.kind}", not the log`);
  return view;
}

describe("the days and the times", () => {
  // 12 October 2026: 23:30 on the 11th in Los Angeles, 20:30 on the 12th in Auckland; then one hour and one day earlier
  const late = Date.UTC(2026, 9, 12, 6, 30, 0);
  const log = snapshot([signed(1, late - DAY), signed(2, late - HOUR), signed(3, late)]);

  test("an entry sits under the day it was logged in the device's zone, at its time there", () => {
    const west = listed(logView(log, ALL, { now: NOW, zone: "America/Los_Angeles", locale: "en-US" }));
    expect(west.days.map((day) => [day.key, day.title, day.rows.map((row) => `${row.seq} ${row.time}`)])).toEqual([
      ["2026-10-11", "Yesterday", ["3 11:30 PM", "2 10:30 PM"]],
      ["2026-10-10", "Saturday, October 10", ["1 11:30 PM"]],
    ]);
    const east = listed(logView(log, ALL, { now: NOW, zone: "Pacific/Auckland", locale: "en-NZ" }));
    expect(east.days.map((day) => [day.key, day.title, day.rows.map((row) => row.seq)])).toEqual([
      ["2026-10-12", "Today", [3, 2]],
      ["2026-10-11", "Yesterday", [1]],
    ]);
    expect(east.days[0]?.rows[0]?.time).toMatch(/^0?7:30\s?pm$/i);
  });

  test("yesterday is the calendar day before, across a night the clocks changed, and another year is named", () => {
    // Lisbon's clocks went back at 01:00 UTC on 25 October 2026: that day had 25 hours
    const morning = Date.UTC(2026, 9, 26, 0, 30, 0);
    const days = listed(
      logView(snapshot([signed(1, Date.UTC(2025, 11, 31, 12, 0, 0)), signed(2, Date.UTC(2026, 9, 25, 0, 10, 0)), signed(3, morning - HOUR)]), ALL, {
        now: morning,
        zone: "Europe/Lisbon",
        locale: "en-GB",
      }),
    ).days;
    expect(days.map((day) => day.rows.map((row) => row.seq))).toEqual([[3, 2], [1]]);
    expect(days[0]?.title).toBe("Yesterday");
    expect(days[1]?.title).toMatch(/^Wednesday,? 31 December 2025$/);
  });

  test("entries the backend dated out of order stay in the log's order, and each run of a day is a group of its own", () => {
    // `at` is the backend's own clock (rule 65): nothing holds it to the order of the entries
    const noon = Date.UTC(2026, 9, 12, 12, 0, 0);
    const days = listed(
      logView(snapshot([signed(1, noon), signed(2, noon - DAY), signed(3, noon - HOUR), signed(4, noon - DAY + HOUR)]), ALL, {
        now: noon,
        zone: "UTC",
        locale: "en-GB",
      }),
    ).days;
    expect(days.map((day) => [day.title, day.rows.map((row) => row.seq)])).toEqual([
      ["Yesterday", [4]],
      ["Today", [3]],
      ["Yesterday", [2]],
      ["Today", [1]],
    ]);
    // a list draws each group by its key: two groups with one key would be drawn as one, or one of them not at all
    expect(new Set(days.map((day) => day.key)).size).toBe(4);
    expect(days.map((day) => day.day)).toEqual(["2026-10-11", "2026-10-12", "2026-10-11", "2026-10-12"]);
  });

  test("the last read is a time today and a day and a time before that", () => {
    const clock = { now: NOW, zone: "UTC", locale: "en-GB" } as const;
    expect(listed(logView(snapshot([], { readAt: NOW - HOUR }), ALL, clock)).lastRead).toBe("Last read 07:00");
    expect(listed(logView(snapshot([], { readAt: NOW - DAY }), ALL, clock)).lastRead).toBe("Last read Sun 11 Oct, 08:00");
  });

  test("on a twelve-hour clock the hour has no leading zero, as every other time in the app", () => {
    const clock = { now: NOW, zone: "America/Toronto", locale: "en-US" } as const;
    // 08:00 UTC is 4:00 AM in Toronto, never "04:00 AM"
    expect(listed(logView(snapshot([], { readAt: NOW }), ALL, clock)).lastRead).toBe("Last read 4:00 AM");
    expect(listed(logView(snapshot([], { readAt: NOW - DAY }), ALL, clock)).lastRead).toBe("Last read Sun, Oct 11, 4:00 AM");
  });
});

describe("an entry opened", () => {
  const clock = { now: NOW, zone: "UTC", locale: "en-GB" } as const;
  const facts = (entry: UnlockLogEntry) => entryRow(entry, clock).facts;
  const base = { seq: 12, at: NOW - 5000, suspect: [] } as const;

  test("keeps every member of a permission a device signed", () => {
    expect(facts({ ...base, writer: "app", kind: "intent", intent: ROUTINE })).toEqual([
      { label: "Entry", lines: ["Number 12"] },
      { label: "Logged", lines: ["Mon, 12 Oct 2026, 07:59:55 UTC"] },
      { label: "Sent by", lines: ["A device"], note: "As the backend labelled it" },
      { label: "Signed by", lines: ["Your Mac"] },
      { label: "Device id", lines: ["device-mac"], isCode: true },
      { label: "Valid", lines: ["From Sun, 11 Oct 2026, 08:00:00 UTC", "Until Mon, 15 Nov 2027, 08:00:00 UTC"] },
      { label: "Key versions", lines: ["memory: 4"], isCode: true },
      { label: "Routine id", lines: ["routine-morning"], isCode: true },
      { label: "Permission id", lines: ["permission-routine"], isCode: true },
    ]);
  });

  test("keeps every item a read or a change names, and the permission it was under", () => {
    const read: UnlockLogEntry = {
      ...base,
      writer: "backend",
      kind: "write",
      intent: "permission-session",
      under: SESSION,
      items: [
        { scope: "core", kind: "memory", id: "m1", version: 7 },
        { scope: "files", blob: "b9" },
      ],
    };
    expect(facts(read)).toEqual([
      { label: "Entry", lines: ["Number 12"] },
      { label: "Logged", lines: ["Mon, 12 Oct 2026, 07:59:55 UTC"] },
      { label: "Sent by", lines: ["The backend"], note: "As the backend labelled it" },
      { label: "Items", lines: ["memory · memory · m1 · version 7", "files · file b9"], isCode: true },
      { label: "Permission id", lines: ["permission-session"], isCode: true },
      { label: "Signed by", lines: ["This device"] },
      { label: "Device id", lines: ["device-this"], isCode: true },
      // the entry's own sentence names the permission only by its device or its routine: what kind it is stands here
      { label: "Kind", lines: ["session"], isCode: true },
      { label: "Valid", lines: ["From Mon, 12 Oct 2026, 07:00:00 UTC", "Until Mon, 12 Oct 2026, 19:00:00 UTC"] },
      { label: "Key versions", lines: ["conversation: 3", "memory: 4"], isCode: true },
    ]);
    // under a permission no device logged there is nobody to name: its id alone
    const unlogged: UnlockLogEntry = { ...base, writer: "backend", suspect: ["unlogged-intent"], kind: "read", intent: "permission-unknown", items: [] };
    expect(facts(unlogged).map((fact) => fact.label)).toEqual(["Entry", "Logged", "Sent by", "Permission id"]);
  });

  test("keeps a release's receipt, the run it was for, when the service released, and the code a failed check gave", () => {
    const release: UnlockLogEntry = {
      ...base,
      writer: "service",
      kind: "release",
      receipt: { id: "receipt-id", seq: 5, intent: "permission-routine", scopes: [{ scope: "core", epoch: 4 }], due: NOW - 60_000, at: NOW - 58_000 },
      under: ROUTINE,
      check: { code: "bad_signature" },
    };
    expect(facts(release).slice(2, 10)).toEqual([
      { label: "Sent by", lines: ["Your Sylo"], note: "As the backend labelled it" },
      { label: "Receipt", lines: ["Number 5"] },
      { label: "Run due", lines: ["Mon, 12 Oct 2026, 07:59:00 UTC"] },
      { label: "Released", lines: ["Mon, 12 Oct 2026, 07:59:02 UTC"], note: "By the key-release service's clock" },
      { label: "Key versions", lines: ["memory: 4"], isCode: true },
      { label: "Receipt id", lines: ["receipt-id"], isCode: true },
      { label: "Permission id", lines: ["permission-routine"], isCode: true },
      { label: "Refused as", lines: ["bad_signature"], isCode: true },
    ]);
    expect(facts(release).slice(10)).toEqual([
      { label: "Signed by", lines: ["Your Mac"] },
      { label: "Device id", lines: ["device-mac"], isCode: true },
      { label: "Kind", lines: ["routine"], isCode: true },
      { label: "Valid", lines: ["From Sun, 11 Oct 2026, 08:00:00 UTC", "Until Mon, 15 Nov 2027, 08:00:00 UTC"] },
      { label: "Key versions", lines: ["memory: 4"], isCode: true },
      { label: "Routine id", lines: ["routine-morning"], isCode: true },
    ]);
    expect(entryRow(release, clock)).toMatchObject({ standing: "failed", check: "problem", glyph: "released" });
  });

  test("names a writer and a kind of permission this version doesn't know as they are", () => {
    const odd: UnlockLogEntry = { ...base, writer: "relay", kind: "intent", intent: { ...SESSION, kind: "errand-two", device: { kind: "unlisted" } } };
    const labelled = Object.fromEntries(facts(odd).map((fact) => [fact.label, fact.lines]));
    expect(labelled).toMatchObject({ "Sent by": ["relay"], Kind: ["errand-two"], "Signed by": ["A device no longer on your account"] });
    expect(labelled["Device id"]).toBeUndefined();
  });

  test("its label for a screen reader says it is suspect and why before anything else, and ends each sentence once", () => {
    const suspect: UnlockLogEntry = { ...base, writer: "service", suspect: ["writer", "repeated"], kind: "read", intent: "x", under: SESSION, items: [] };
    const row = entryRow(suspect, clock);
    const words = entryWords(suspect);
    expect(row.label).toBe(
      `Shown as suspect. It came from someone other than who writes this kind of entry. It repeats an earlier entry. ${words.what}. ${words.who}. ${words.when}.`,
    );
    const release: UnlockLogEntry = {
      ...base,
      writer: "service",
      kind: "release",
      check: "verified",
      receipt: { id: "r", seq: 1, intent: "i", scopes: [], due: 0, at: 0 },
    };
    expect(entryRow(release, clock).label.endsWith("Its receipt checks out.")).toBe(true);
  });
});

describe("the list between reads", () => {
  const log = snapshot([signed(1, NOW - 3000), signed(2, NOW - 2000), signed(3, NOW - 1000)]);

  test("keeps its place when newer entries come, takes them when asked, and starts again after a failed check", () => {
    expect(shownThrough(undefined, log, false)).toBe(3);
    expect(shownThrough(2, log, false)).toBe(2);
    expect(shownThrough(2, log, true)).toBe(3);
    expect(shownThrough(0, log, false)).toBe(3);
    expect(shownThrough(2, { ...log, entries: [], checks: { ...log.checks, chain: { ok: false, code: "log_fork" } } }, false)).toBeUndefined();
    expect(shownThrough(2, { ...log, status: "unavailable" }, false)).toBeUndefined();
  });

  test("asking for only the suspect entries on a log with none shows every entry", () => {
    const view = listed(logView(log, { ...ALL, filter: "suspect" }, { now: NOW }));
    expect(view.filter).toBe("all");
    expect(view.days.flatMap((day) => day.rows)).toHaveLength(3);
  });

  test("a first read on its way, and one that failed, show no log at all", () => {
    const none = { status: "reading", entries: [], checks: { releases: { state: "unknown", restarts: [] } } } as const;
    expect(logView(none, ALL, { now: NOW })).toEqual({ kind: "reading", words: LOG_WORDS.reading });
    expect(logView({ ...none, status: "idle" }, ALL, { now: NOW })).toEqual({ kind: "reading", words: LOG_WORDS.reading });
    expect(logView({ ...none, status: "idle", failure: "unreachable" }, ALL, { now: NOW })).toEqual({
      kind: "unreached",
      words: "Couldn't reach your log just now. Nothing has been read yet.",
    });
    // each failure in its own words: the backend, this device's store, or its check
    for (const failure of ["unreachable", "storage", "crypto"] as const) {
      expect(logView({ ...none, status: "idle", failure }, ALL, { now: NOW })).toEqual({ kind: "unreached", words: failureWords(failure, false) });
      expect(listed(logView(snapshot([], { failure }), ALL, { now: NOW })).unreachable).toBe(failureWords(failure, true));
    }
  });
});

describe("where the screen's words come from", () => {
  test("the checks' lines are the core's whole answer, in its order", () => {
    const head = { seq: 2, id: "receipt" };
    const cases: UnlockLogSnapshot["checks"][] = [
      { releases: { state: "unknown", restarts: [] } },
      { chain: { ok: true, seq: 0 }, releases: { state: "none", since: NOW, restarts: [] } },
      { chain: { ok: true, seq: 9 }, releases: { state: "matched", since: NOW, head, restarts: [{ since: NOW, before: NOW - DAY, matched: head }] } },
      { chain: { ok: true, seq: 9 }, releases: { state: "pending", since: NOW, head, missing: [2], restarts: [] } },
      { chain: { ok: true, seq: 9 }, releases: { state: "missing", since: NOW, head, missing: [1, 2], restarts: [] } },
      { chain: { ok: true, seq: 9 }, releases: { state: "broken", since: NOW, code: "chain_broken", restarts: [] } },
      { chain: { ok: false, code: "log_stale" }, releases: { state: "unknown", restarts: [{ since: NOW, before: NOW - DAY }] } },
      { chain: { ok: false, code: "a_code_from_later" }, releases: { state: "unknown", restarts: [] } },
      { chain: { ok: true, seq: 9 }, releases: { state: "unknown", restarts: [] } },
      { chain: { ok: true, seq: 9 }, releases: { state: "uncheckable", since: NOW, restarts: [] } },
    ];
    for (const checks of cases) {
      const lines = checkLines(checks);
      const core = checkWords(checks);
      expect(lines.map((line) => line.text)).toEqual(core.lines);
      // a problem the core flags is a problem line here, and nothing else is
      expect(lines.some((line) => line.tone === "problem")).toBe(core.isProblem);
    }
    // releases not compared yet are the core's to say, and wait
    expect(checkLines({ chain: { ok: true, seq: 9 }, releases: { state: "unknown", restarts: [] } }).at(-1)).toEqual({
      key: "releases-0",
      text: "Releases haven't been compared with the key-release service's record yet.",
      tone: "waiting",
    });
    // a build that can't check receipts says so, with no tick and no alarm
    expect(checkLines({ chain: { ok: true, seq: 9 }, releases: { state: "uncheckable", since: NOW, restarts: [] } }).at(-1)?.tone).toBe("plain");
  });

  test("a tick is given only to a log that links up and to releases that all match", () => {
    const tones = (checks: UnlockLogSnapshot["checks"]) => checkLines(checks).map((line) => line.tone);
    const head = { seq: 1, id: "receipt" };
    expect(tones({ chain: { ok: true, seq: 3 }, releases: { state: "matched", since: NOW, head, restarts: [] } })).toEqual(["good", "good"]);
    expect(tones({ chain: { ok: true, seq: 0 }, releases: { state: "none", since: NOW, restarts: [] } })).toEqual(["plain", "plain"]);
    expect(tones({ chain: { ok: true, seq: 3 }, releases: { state: "pending", since: NOW, head, missing: [1], restarts: [] } })).toEqual(["good", "waiting"]);
    expect(tones({ chain: { ok: true, seq: 3 }, releases: { state: "unknown", restarts: [] } })).toEqual(["good", "waiting"]);
    // a log that failed its check is all that is said: nothing of releases compared with a log not shown, and no tick
    expect(tones({ chain: { ok: false, code: "log_fork" }, releases: { state: "matched", since: NOW, head, restarts: [] } })).toEqual(["problem"]);
    const view = (checks: UnlockLogSnapshot["checks"], entries: readonly UnlockLogEntry[] = []) =>
      listed(logView(snapshot(entries, { checks }), ALL, { now: NOW })).summary.standing;
    const matched = { chain: { ok: true, seq: 3 }, releases: { state: "matched", since: NOW, head, restarts: [] } } as const;
    expect(view(matched)).toBe("checked");
    // a suspect entry is a problem at the top, whatever the checks say
    expect(view(matched, [{ seq: 1, at: NOW, writer: "x", suspect: ["writer"], kind: "other", event: "x" }])).toBe("problem");
    expect(view({ ...matched, releases: { state: "unknown", restarts: [] } })).toBe("open");
  });
});

describe("the sample-data build's log", () => {
  const at = new Date(2026, 9, 12, 9, 41).getTime();

  test("is a few days of a believable log: one entry shown as suspect, one release not checked, and nothing a check contradicts", () => {
    const log = sampleLog(undefined, at);
    const view = listed(logView(log, ALL, { now: at }));
    expect(view.days.map((day) => day.title).slice(0, 2)).toEqual(["Today", "Yesterday"]);
    expect(view.days).toHaveLength(3);
    const rows = view.days.flatMap((day) => day.rows);
    expect(rows.map((row) => row.seq)).toEqual(log.entries.map((entry) => entry.seq));
    expect(rows.filter((row) => row.standing === "suspect")).toHaveLength(1);
    expect(log.entries.filter((entry) => entry.kind === "release").map((entry) => entry.kind === "release" && entry.check)).toEqual(["unchecked"]);
    // with no head listed the core checks no receipt, and says nothing of the releases: the sample holds that shape
    expect(log.checks).toEqual({ chain: { ok: true, seq: log.entries.length }, releases: { state: "unknown", restarts: [] } });
    expect(view.summary).toMatchObject({ standing: "problem", suspects: 1 });
    // numbered from 1 with none missing, newest first, in the order they were logged
    expect(log.entries.map((entry) => entry.seq)).toEqual(Array.from({ length: log.entries.length }, (_, n) => log.entries.length - n));
    expect(log.entries.every((entry, n) => n === 0 || entry.at <= (log.entries[n - 1]?.at ?? 0))).toBe(true);
    expect(log.entries.every((entry) => entry.at <= at)).toBe(true);
  });

  test("has every state the screen can meet, each drawn without a real log", () => {
    const kinds = (fixture: string) => logView(sampleLog(fixture, at), ALL, { now: at, locale: "en-GB" });
    expect(kinds("reading").kind).toBe("reading");
    expect(kinds("unavailable").kind).toBe("unavailable");
    expect(kinds("offline").kind).toBe("unreached");
    expect(listed(kinds("unreachable"))).toMatchObject({ unreachable: LOG_WORDS.unreachable, lastRead: "Last read 09:16" });
    expect(listed(kinds("empty")).empty).toEqual({ title: LOG_WORDS.empty, line: LOG_WORDS.intro });
    expect(listed(kinds("fork"))).toMatchObject({ days: [], summary: { standing: "problem" } });
    expect(listed(kinds("fork")).summary.fork?.setAside?.action).toBe("Set this key's checkpoints aside on this device");
    expect(listed(kinds("fork-listed")).summary.fork).not.toHaveProperty("setAside");
    expect(listed(kinds("checked")).summary).toMatchObject({ standing: "checked", suspects: 0 });
    expect(listed(kinds("long")).older).toBe(130);
    expect(listed(kinds("missing")).summary.standing).toBe("problem");
    expect(listed(kinds("broken")).days[0]?.rows.some((row) => row.standing === "failed")).toBe(true);
    expect(listed(kinds("restart")).summary.lines.some((line) => line.tone === "caution")).toBe(true);
    const suspects = sampleLog("suspects", at).entries.flatMap((entry) => entry.suspect);
    expect(new Set(suspects)).toEqual(
      new Set(["writer", "unauthenticated", "unopened", "pin-unsigned", "repeated", "unlogged-intent", "undecodable", "unknown-event"]),
    );
  });
});
