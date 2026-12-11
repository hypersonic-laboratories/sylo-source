// What the list of lines shows, read from its view model: every state's words, the sections, the search and the filters, what a row says
// of what is being done to it, the put-back, forgetting everything, the export, and the sentences about forgetting, held to what is true.
import { describe, expect, it } from "vitest";

import { dayWords } from "../../things/time";
import type { NotedLine, NotedState } from "./source";
import * as words from "./view";
import { NO_FILTER, SEARCH_FROM } from "./view";

const NOW = new Date(2026, 9, 13, 9, 41, 0).getTime();
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NAME = "Sylo";

const LINES: readonly NotedLine[] = [
  { id: "7", text: "Prefers the aisle seat on long flights", at: NOW - 20 * MINUTE, by: "sylo", topic: "Travel" },
  { id: "6", text: "Allergic to penicillin", at: NOW - DAY - 2 * HOUR, by: "you", topic: "Health", changed: NOW - HOUR },
  { id: "5", text: "Works from home on Fridays", at: NOW - 3 * DAY, by: "import", from: "a file", batch: "b1" },
  { id: "4", text: "Takes coffee black", at: NOW - 6 * DAY, by: "import", batch: "b2" },
  { id: "3", text: "Ana’s birthday is 12 May", at: NOW - 31 * DAY, by: "sylo", topic: "Family" },
  { id: "2", text: "The dentist is Dr Osei", at: NOW - 32 * DAY, by: "sylo", topic: "Health" },
  { id: "1", text: "The car’s inspection is due in March", at: NOW - 400 * DAY, by: "sylo" },
];

/**
 * The sentences bind a number to its noun with a non-breaking space ("14 notes" never breaks across lines). The expectations below are
 * written with plain spaces, so everything a view function gives is read with plain ones here; one test checks the binding itself.
 */
function spaced<T>(value: T): T {
  if (typeof value === "string") return value.replaceAll("\u00A0", " ") as T;
  if (Array.isArray(value)) return (LINES === value ? value : value.map(spaced)) as T;
  if (value === null || typeof value !== "object" || LINES.includes(value as unknown as NotedLine)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, each]) => [key, spaced(each)])) as T;
}
const read =
  <A extends unknown[], R>(fn: (...args: A) => R) =>
  (...args: A): R =>
    spaced(fn(...args));
const notedView = read(words.notedView);
const notedSays = read(words.notedSays);
const rowDoingWords = read(words.rowDoingWords);
const putBackView = read(words.putBackView);
const saidWords = read(words.saidWords);
const forgetAllView = read(words.forgetAllView);
const exportView = read(words.exportView);
const { filterLines, heldBelow, notedLede, rowsMoved, searchLines, settledFilter, shownList } = words;

const ready = (lines: readonly NotedLine[] = LINES, more: Partial<NotedState> = {}): NotedState => ({ status: "ready", lines, more: false, ...more });
const view = (state: NotedState, more: Partial<Parameters<typeof notedView>[1]> = {}) => notedView(state, { name: NAME, now: NOW, can: true, ...more });

describe("the list", () => {
  it("groups the last week as Recently learned, then by month, with the year when it isn't this one", () => {
    const shown = view(ready());
    expect(shown.sections.map((section) => [section.title, section.rows.map((row) => row.id)])).toEqual([
      ["Recently learned", ["7", "6", "5", "4"]],
      ["September", ["3", "2"]],
      ["September 2025", ["1"]],
    ]);
    expect(shown.lede).toBe("Sylo notes what it judges worth keeping, and what you ask it to.");
    expect(shown.count).toBe("7 facts");
    expect(shown.again).toBeUndefined();
    expect(shown.problem).toBeUndefined();
    expect(shown.canChange).toBe(true);
  });

  it("says under each line its topic, who wrote it when that isn't your Sylo, and when", () => {
    const rows = view(ready()).sections.flatMap((section) => section.rows);
    expect(rows.map((row) => row.meta)).toEqual([
      "Travel · Today, 9:21 AM",
      "Health · You wrote this · Yesterday, 7:41 AM",
      "Brought in from a file · Sat, Oct 10, 9:41 AM",
      "Brought in · Wed, Oct 7, 9:41 AM",
      "Family · Sep 12, 9:41 AM",
      "Health · Sep 11, 9:41 AM",
      "Sep 8, 2025, 9:41 AM",
    ]);
    // each row carries the line as drawn: what is handed back when something is asked of it
    expect(rows[0]?.line).toBe(LINES[0]);
  });

  it("reads each line aloud whole, then its topic, who and when, and never runs them together", () => {
    const rows = view(ready()).sections.flatMap((section) => section.rows);
    expect(rows[0]?.label).toBe("Prefers the aisle seat on long flights. About Travel. Noted Today, 9:21 AM.");
    expect(rows[1]?.label).toBe("Allergic to penicillin. About Health. You wrote this, Yesterday, 7:41 AM.");
    expect(rows[2]?.label).toBe("Works from home on Fridays. Brought in from a file, Sat, Oct 10, 9:41 AM.");
  });

  it("says in the opened row who wrote the fact and when, and when its words last changed", () => {
    const rows = view(ready()).sections.flatMap((section) => section.rows);
    expect(rows[0]?.origin).toBe("Sylo noted this on Tue, Oct 13 at 9:21 AM.");
    expect(rows[1]?.origin).toBe("You wrote this on Mon, Oct 12 at 7:41 AM. Its words last changed on Tue, Oct 13 at 8:41 AM.");
    expect(rows[3]?.origin).toBe("Brought in on Wed, Oct 7 at 9:41 AM.");
  });

  it("counts what is loaded against what is kept while older facts are left", () => {
    expect(view(ready(LINES, { more: true, total: 240 })).count).toBe("7 of 240 facts loaded");
    expect(view(ready(LINES, { more: true })).count).toBe("7 facts shown, with older ones to load");
    expect(view(ready(LINES, { more: true })).more).toEqual({ label: "Show older facts", loading: false, busy: false });
    expect(view({ ...ready(LINES, { more: true }), status: "loadingMore" }).more).toEqual({ label: "Loading older facts…", loading: true, busy: true });
    // while the list is being checked or can't be reached, older notes aren't asked for
    expect(view({ ...ready(LINES, { more: true }), status: "offline" }).more?.busy).toBe(true);
  });
});

describe("a number and its noun", () => {
  it("are held together by a non-breaking space wherever facts are counted", () => {
    expect(words.notedView(ready(), { name: NAME, now: NOW }).count).toBe("7\u00A0facts");
    expect(words.forgetAllView(ready(), NAME).hold?.label).toBe("Hold to forget 7\u00A0facts");
    expect(words.putBackView({ count: 3, until: NOW, putting: false }, NAME).words).toBe("3\u00A0facts forgotten");
    expect(words.notedView(ready(), { name: NAME, now: NOW, query: "penicillin" }).result).toBe("1\u00A0fact has “penicillin”.");
  });
});

describe("every state has words", () => {
  const empty: NotedState = { status: "ready", lines: [], more: false };

  it("the first read is the page's bones, never an empty list", () => {
    expect(view({ status: "loading", lines: [], more: false })).toMatchObject({ loading: true, loadingLabel: "Reading what Sylo has noted", sections: [] });
  });

  it("nothing noted yet says what will show here, and nudges nothing", () => {
    const shown = view(empty);
    expect(shown.notice).toEqual({
      kind: "empty",
      title: "Nothing noted yet",
      line: "Sylo notes what it judges worth keeping, and what you ask it to. What it notes shows here.",
    });
    expect(shown.canChange).toBe(true);
    expect(JSON.stringify(shown)).not.toMatch(/Start in Chat|Remember that|only what you ask/);
  });

  it("the sentence over the list follows the person's setting: it never says your Sylo notes what it judges worth keeping while it adds nothing", () => {
    const JUDGES = /judges worth keeping/;
    expect(view(ready(), { keeps: "on" }).lede).toBe("Sylo notes what it judges worth keeping, and what you ask it to.");
    // "Remember new things" is off: it adds none, and can still correct or forget one when asked
    expect(view(ready(), { keeps: "off" }).lede).toBe(
      "“Remember new things” is off, so Sylo adds no new facts. It can still correct or forget one when you ask.",
    );
    // it can't read the setting: it adds none until the setting is set again, and the sentence says where
    expect(view(ready(), { keeps: "unreadable" }).lede).toBe(
      "Sylo can’t read your setting for what it keeps, so it is adding no facts. Set it again under “What Sylo keeps”.",
    );
    // no setting read yet: only what the list is
    expect(view(ready(), { keeps: "unknown" }).lede).toBe("The facts Sylo keeps about you.");
    for (const keeps of ["off", "unreadable", "unknown"] as const) {
      expect(view(ready(), { keeps }).lede, keeps).not.toMatch(JUDGES);
      expect(view(empty, { keeps }).notice?.line, keeps).not.toMatch(JUDGES);
      expect(notedLede(NAME, keeps), keeps).not.toMatch(JUDGES);
    }
    // a source with no setting at all reads as it always did
    expect(view(ready()).lede).toMatch(JUDGES);
    expect(notedLede("your Sylo", "unreadable")).toBe(
      "Your Sylo can’t read your setting for what it keeps, so it is adding no facts. Set it again under “What your Sylo keeps”.",
    );
  });

  it("nothing noted yet follows the setting too, and says a fact of the person's own still shows where one can be added", () => {
    expect(view(empty, { keeps: "off" }).notice).toEqual({
      kind: "empty",
      title: "Nothing noted yet",
      line: "“Remember new things” is off, so Sylo adds no new facts. It can still correct or forget one when you ask. A fact you add yourself shows here.",
    });
    expect(view(empty, { keeps: "unreadable" }).notice?.line).toBe(
      "Sylo can’t read your setting for what it keeps, so it is adding no facts. Set it again under “What Sylo keeps”. A fact you add yourself shows here.",
    );
    expect(view(empty, { keeps: "unknown" }).notice?.line).toBe("What Sylo notes about you shows here.");
    // a source that only reads offers no note of the person's own
    expect(view(empty, { keeps: "off", can: false }).notice?.line).toBe(
      "“Remember new things” is off, so Sylo adds no new facts. It can still correct or forget one when you ask.",
    );
  });

  it.each([
    [
      "offline",
      "Not connected",
      "This device isn’t connected to Sylo, so its facts can’t be read right now. They show here once it is.",
      undefined,
      "Not connected",
    ],
    ["locked", "Sylo is sealed", "Sylo is sealed, so this device can’t read your facts yet. They show here once it can.", undefined, "Sylo is sealed"],
    ["busy", "Sylo is busy", "Sylo couldn’t list your facts just now. Try again in a moment.", "Try again", "Sylo is busy"],
    ["unreachable", "Couldn’t read the facts", "Sylo’s facts couldn’t be read just now.", "Try again", "Not connected"],
  ] as const)("%s, with nothing read: why, and a way to read again where one helps", (status, title, line, again, cant) => {
    const shown = view({ status, lines: [], more: false });
    expect(shown.notice).toEqual({ kind: status, title, line, ...(again === undefined ? {} : { again }) });
    expect(shown.canChange).toBe(false);
    expect(shown.cant).toBe(cant);
    expect(shown.sections).toEqual([]);
  });

  it("an older Sylo: facts aren't available, never that none are kept, and nothing read before is shown under it", () => {
    const shown = view({ status: "unavailable", lines: LINES, more: false });
    expect(shown.notice).toEqual({
      kind: "unavailable",
      title: "Facts aren’t available yet",
      line: "Sylo is running a version that can’t show its facts here yet. That says nothing about whether it has any.",
    });
    expect(shown.sections).toEqual([]);
    expect(JSON.stringify(shown)).not.toMatch(/Nothing noted|no notes/i);
  });

  it.each([
    ["offline", "Not connected. This is what Sylo had noted when this device last heard from it.", undefined],
    ["locked", "Sylo is sealed, so this device can’t read your facts just now. This is how they stood when it last could.", undefined],
    ["busy", "Sylo couldn’t list your facts just now. What’s here is what was read before.", "Try again"],
    ["unreachable", "Couldn’t reach Sylo’s facts just now. What’s here is what was read before.", "Try again"],
  ] as const)("%s, over facts already read: they stay, with why they may be behind, and nothing can be changed", (status, problem, again) => {
    const shown = view({ status, lines: LINES, more: false });
    expect(shown.notice).toBeUndefined();
    expect(shown.problem).toBe(problem);
    expect(shown.again?.label).toBe(again);
    expect(shown.canChange).toBe(false);
    expect(shown.sections.flatMap((section) => section.rows)).toHaveLength(7);
  });

  it("a read again while the connection comes back says Checking…, takes no press, and changes nothing meanwhile", () => {
    const shown = view({ status: "loading", lines: LINES, more: false });
    expect(shown.again).toEqual({ label: "Checking…", reading: true, busy: true });
    expect(shown.canChange).toBe(false);
    expect(shown.cant).toBe("Not connected");
  });

  it("a read again on an open connection says Checking…, and a fact can still be changed: it is connected", () => {
    const shown = view({ status: "checking", lines: LINES, more: true });
    expect(shown.again).toEqual({ label: "Checking…", reading: true, busy: true });
    expect(shown.canChange).toBe(true);
    expect(shown.cant).toBeUndefined();
    expect(shown.problem).toBeUndefined();
    // older notes wait for the read to end, and so does forgetting everything
    expect(shown.more?.busy).toBe(true);
    expect(forgetAllView({ status: "checking", lines: LINES, more: false }, NAME)).toMatchObject({ lead: "Checking Sylo’s facts…", busy: true });
    expect(forgetAllView({ status: "checking", lines: LINES, more: false }, NAME).hold).toBeUndefined();
  });

  it("a source that only reads offers nothing, and gives no reason for controls that aren't there", () => {
    const shown = view(ready(), { can: false });
    expect(shown.canChange).toBe(false);
    expect(shown.cant).toBeUndefined();
  });
});

describe("search and the filters", () => {
  it("shows the search from a handful of facts, and keeps it while it holds a question", () => {
    expect(view(ready(LINES.slice(0, SEARCH_FROM - 1))).search).toBeUndefined();
    expect(view(ready(LINES.slice(0, SEARCH_FROM))).search).toEqual({
      placeholder: "Search these facts",
      hint: "Searches the facts shown here, on this device.",
    });
    expect(view(ready(LINES.slice(0, 2)), { query: "aisle" }).search).toBeDefined();
    expect(view(ready(LINES, { more: true })).search?.hint).toBe("Searches the facts loaded so far, on this device.");
  });

  it("finds the facts whose words or topic hold the question, and says how many", () => {
    expect(searchLines(LINES, "  PENICILLIN ").map((line) => line.id)).toEqual(["6"]);
    expect(searchLines(LINES, "health").map((line) => line.id)).toEqual(["6", "2"]);
    expect(searchLines(LINES, "")).toBe(LINES);
    expect(view(ready(), { query: "penicillin" }).result).toBe("1 fact has “penicillin”.");
    expect(view(ready(), { query: "the" }).result).toBe("3 facts have “the”.");
    expect(view(ready(), { query: "zebra" }).result).toBe("No fact here has “zebra”.");
    expect(view(ready(), { query: "zebra" }).sections).toEqual([]);
    // older notes not loaded yet were not looked through, and the result says so
    expect(view(ready(LINES, { more: true }), { query: "zebra" }).result).toBe("No fact here has “zebra”. Only the 7 facts loaded so far were looked through.");
  });

  it("offers who wrote the facts and what they are about, only where there is something to choose between", () => {
    const filters = view(ready()).filters;
    expect(filters?.by.map((chip) => [chip.label, chip.selected, chip.a11y])).toEqual([
      ["All", true, "Facts by anyone"],
      ["Sylo", false, "Facts Sylo wrote"],
      ["You", false, "Facts you wrote"],
      ["Brought in", false, "Facts brought in"],
    ]);
    expect(filters?.topics.map((chip) => [chip.label, chip.selected])).toEqual([
      ["Family", false],
      ["Health", false],
      ["Travel", false],
    ]);
    // one writer and no topics: nothing to narrow by
    expect(view(ready([{ id: "1", text: "A fact", at: NOW, by: "sylo" }])).filters).toBeUndefined();
    // one writer, with topics: the topics alone
    const one = view(ready(LINES.filter((line) => line.by === "sylo"))).filters;
    expect(one?.by).toEqual([]);
    expect(one?.topics.map((chip) => chip.label)).toEqual(["Family", "Health", "Travel"]);
  });

  it("narrows by a writer, by a topic, by both, and with the search, and says what matched", () => {
    expect(filterLines(LINES, NO_FILTER)).toBe(LINES);
    expect(filterLines(LINES, { by: "import", topic: null }).map((line) => line.id)).toEqual(["5", "4"]);
    expect(filterLines(LINES, { by: null, topic: "Health" }).map((line) => line.id)).toEqual(["6", "2"]);
    expect(filterLines(LINES, { by: "you", topic: "Health" }).map((line) => line.id)).toEqual(["6"]);
    const health = view(ready(), { filter: { by: null, topic: "Health" } });
    expect(health.result).toBe("2 facts match.");
    expect(health.sections.flatMap((section) => section.rows.map((row) => row.id))).toEqual(["6", "2"]);
    expect(health.filters?.topics.find((chip) => chip.label === "Health")).toMatchObject({ selected: true, filter: { by: null, topic: null } });
    expect(health.filters?.by.find((chip) => chip.label === "You")?.filter).toEqual({ by: "you", topic: "Health" });
    expect(view(ready(), { filter: { by: "you", topic: "Health" }, query: "dentist" }).result).toBe("No fact here matches with “dentist”.");
    expect(view(ready(), { filter: { by: "sylo", topic: null }, query: "the" }).result).toBe("3 facts match with “the”.");
    expect(view(ready(LINES, { more: true }), { filter: { by: "you", topic: null } }).result).toBe(
      "1 fact matches. Only the 7 facts loaded so far were looked through.",
    );
  });

  it("lets go of a filter whose writer or topic is no longer among the facts", () => {
    const filter = { by: "you" as const, topic: "Travel" };
    expect(settledFilter(LINES, filter)).toBe(filter);
    expect(settledFilter(LINES.slice(1), filter)).toEqual({ by: "you", topic: null });
    expect(settledFilter(LINES.slice(2), filter)).toEqual({ by: null, topic: null });
    // a forgotten note's topic is not left selected, hiding the whole list
    expect(view(ready(LINES.slice(1)), { filter: { by: null, topic: "Travel" } }).sections.flatMap((section) => section.rows)).toHaveLength(6);
  });
});

describe("lines arriving while the reader is down the page", () => {
  const ids = (lines: readonly NotedLine[]) => lines.map((line) => line.id);
  const drawn = ["5", "4", "3", "2", "1"];

  it("wait above the first line drawn, and show once the reader is back at the top", () => {
    expect(ids(heldBelow(LINES, drawn, true))).toEqual(drawn);
    expect(heldBelow(LINES, drawn, false)).toBe(LINES);
    expect(heldBelow(LINES, [], true)).toBe(LINES);
    expect(heldBelow(LINES.slice(2), drawn, true)).toEqual(LINES.slice(2));
  });

  it("hold to the next line still listed when the first one drawn has been forgotten", () => {
    const without = LINES.filter((line) => line.id !== "5");
    expect(ids(heldBelow(without, drawn, true))).toEqual(["4", "3", "2", "1"]);
    // nothing drawn is listed any more: every line is drawn
    expect(heldBelow(LINES.slice(0, 2), drawn, true)).toEqual(LINES.slice(0, 2));
  });
});

describe("what a row says of what is being done to it", () => {
  it("says it is on its way until your Sylo answers, and why it hasn't landed where there is a reason", () => {
    expect(rowDoingWords({ kind: "forgetting" }, NAME)).toEqual({ busy: true, words: "Forgetting…" });
    expect(rowDoingWords({ kind: "forgetting", held: "offline" }, NAME).words).toBe("Not connected. This is kept here and sent when this device is back.");
    expect(rowDoingWords({ kind: "forgetting", held: "locked" }, NAME).words).toBe("Sylo is sealed and can’t take this yet. It goes through once it can.");
    expect(rowDoingWords({ kind: "forgetting", held: "slow" }, NAME).words).toBe("Still waiting for Sylo to answer…");
  });

  it("a removal that didn't happen says the fact wasn't forgotten, and why", () => {
    const failed = (why: "offline" | "changed" | "busy" | "reread" | "unknown" | "refused" | "locked") =>
      rowDoingWords({ kind: "failed", what: "forget", why }, NAME).words;
    expect(failed("offline")).toBe("Not connected, so this wasn’t forgotten.");
    expect(failed("changed")).toBe("This fact changed just now, so it wasn’t forgotten. Read it again, then forget it if you still want to.");
    expect(failed("busy")).toBe("Sylo is busy just now, so this wasn’t forgotten. Try again in a moment.");
    expect(failed("reread")).toBe("Your facts were read again from Sylo, so this wasn’t forgotten. Try again.");
    expect(failed("unknown")).toBe("Couldn’t confirm this was forgotten. If it’s still listed, it wasn’t.");
    expect(failed("refused")).toBe("Sylo didn’t forget this.");
  });
});

describe("the put-back", () => {
  it("offers a forgotten fact back, by how many there are", () => {
    expect(putBackView({ count: 1, until: NOW, putting: false }, NAME)).toMatchObject({
      words: "Fact forgotten",
      action: { label: "Put back", busy: false },
      dismiss: "Dismiss",
    });
    expect(putBackView({ count: 3, until: NOW, putting: false }, NAME).words).toBe("3 facts forgotten");
    expect(putBackView({ count: 1, until: NOW, putting: false }, NAME).action?.hint).toBe(
      "Ten minutes after a fact is forgotten, this device lets go of its words.",
    );
  });

  it("says it is putting back, and takes no second press", () => {
    expect(putBackView({ count: 1, until: NOW, putting: true }, NAME)).toMatchObject({ words: "Putting back…", action: { busy: true } });
    expect(putBackView({ count: 1, until: NOW, putting: true, held: "offline" }, NAME).words).toBe(
      "Not connected. This is kept here and sent when this device is back.",
    );
  });

  it("says how far a put-back of many has got while it goes a minute at a time", () => {
    expect(putBackView({ count: 60, until: NOW, putting: true, back: 40 }, NAME).words).toBe("Putting back… 40 of 100 back so far.");
  });

  it("says how many came back where a put-back stopped part-way: never that nothing was put back", () => {
    const busy = putBackView({ count: 20, until: NOW, putting: false, failed: { why: "busy", count: 20, back: 40 } }, NAME);
    expect(busy).toMatchObject({ words: "40 facts put back. Sylo is busy just now, so 20 weren’t.", action: { label: "Try again" } });
    expect(putBackView({ count: 1, until: NOW, putting: false, failed: { why: "offline", count: 1, back: 1 } }, NAME).words).toBe(
      "1 fact put back. Not connected, so 1 wasn’t.",
    );
    expect(putBackView({ count: 0, until: 0, putting: false, failed: { why: "gone", count: 2, back: 3 } }, NAME).words).toBe(
      "3 facts put back. It was too late to put 2 facts back: ten minutes had passed.",
    );
    for (const why of ["full", "reread", "unknown", "locked"] as const) {
      const words = putBackView({ count: 5, until: NOW, putting: false, failed: { why, count: 5, back: 2 } }, NAME).words;
      expect(words, why).toMatch(/^2 facts put back\. /);
      expect(words, why).not.toMatch(/nothing was put back/);
    }
  });

  it("says why a put-back didn't work, and offers another try only while there is a fact left to put back", () => {
    const late = putBackView({ count: 0, until: 0, putting: false, failed: { why: "gone", count: 1 } }, NAME);
    expect(late.words).toBe("It was too late to put that fact back: ten minutes had passed.");
    expect(late.action).toBeUndefined();
    expect(putBackView({ count: 0, until: 0, putting: false, failed: { why: "gone", count: 2 } }, NAME).words).toBe(
      "It was too late to put 2 facts back: ten minutes had passed.",
    );
    const busy = putBackView({ count: 1, until: NOW, putting: false, failed: { why: "busy", count: 1 } }, NAME);
    expect(busy).toMatchObject({ words: "Sylo is busy just now, so nothing was put back.", action: { label: "Try again", busy: false } });
    expect(putBackView({ count: 1, until: NOW, putting: false, failed: { why: "offline", count: 1 } }, NAME).words).toBe(
      "Not connected, so nothing was put back.",
    );
    const reread = putBackView({ count: 0, until: 0, putting: false, failed: { why: "reread", count: 1 } }, NAME);
    expect(reread.words).toBe("Your facts were read again from Sylo, so this device can no longer put that fact back.");
    expect(reread.action).toBeUndefined();
    expect(putBackView({ count: 0, until: 0, putting: false, failed: { why: "reread", count: 2 } }, NAME).words).toBe(
      "Your facts were read again from Sylo, so this device can no longer put those facts back.",
    );
  });

  it("says once what landed: a toast where the page has no other words, aloud only where the bar is the words", () => {
    expect(saidWords({ seq: 3, kind: "forgotten", count: 1 })).toEqual({
      words: "Fact forgotten.",
      toast: false,
    });
    expect(saidWords({ seq: 4, kind: "put_back", count: 1 })).toEqual({ words: "Put back.", toast: true });
    expect(saidWords({ seq: 5, kind: "put_back", count: 2 }).words).toBe("2 facts put back.");
    expect(saidWords({ seq: 6, kind: "faded", count: 1, line: "n1" })).toEqual({ words: "Faded. It’s left out of lists.", toast: true });
    // a page's notes forgotten together are said once, with how many
    expect(saidWords({ seq: 6, kind: "forgotten", count: 3 })).toEqual({
      words: "3 facts forgotten.",
      toast: false,
    });
    expect(saidWords({ seq: 7, kind: "forgotten_late", count: 3 })).toEqual({
      words: "3 facts forgotten. The answer came too late for this device to offer them back.",
      toast: true,
    });
  });
});

describe("over Mepedia's pages", () => {
  const line = (id: string, about?: NotedLine["about"]): NotedLine => ({
    id,
    text: `Fact ${id}`,
    at: NOW - 3_600_000,
    by: "sylo",
    ...(about ? { about } : {}),
  });

  it("draws a page's facts as the list's rows, in the page's order, with no sections", () => {
    const rows = words.rowsOf([line("2"), line("1")], NOW, "Sylo");
    expect(rows.map((row) => row.id)).toEqual(["2", "1"]);
    expect(rows[0]).toEqual(words.notedView({ status: "ready", lines: [line("2")], more: false }, { name: "Sylo", now: NOW }).sections[0]?.rows[0]);
  });
});

describe("forgetting everything", () => {
  it("states how many facts are listed, what forgetting them does, and takes a hold for exactly that many", () => {
    const page = forgetAllView(ready(), NAME);
    expect(page.lead).toBe("Sylo will forget all 7 facts listed in Mepedia.");
    expect(page.body).toEqual([
      "Their words leave Sylo at once.",
      "They leave the stored history kept apart from Sylo as soon as Sylo reaches it, and aren’t sent there again.",
      "Backups can hold a copy for a limited time.",
      "A fact added after you hold stays.",
      "There’s no put-back for this. Export your facts first if you want a copy.",
    ]);
    expect(page.hold).toEqual({
      label: "Hold to forget 7 facts",
      action: "Forget all 7 facts listed",
      hint: "Hold until it fills. There is no put-back.",
      count: 7,
      newest: LINES[0],
    });
    expect(page).toMatchObject({ keep: "Keep them", offersExport: true, busy: false, settled: false });
    const one = forgetAllView(ready(LINES.slice(0, 1)), NAME);
    expect(one.lead).toBe("Sylo will forget the 1 fact listed in Mepedia.");
    expect(one.body[0]).toBe("Its words leave Sylo at once.");
    expect(one.hold).toMatchObject({ label: "Hold to forget 1 fact", action: "Forget the 1 fact listed", count: 1 });
    expect(one.keep).toBe("Keep it");
  });

  it("offers no hold until every fact is read, the list is current and there is something to forget", () => {
    expect(forgetAllView(ready(LINES, { more: true, readingAll: true, total: 240 }), NAME)).toMatchObject({
      lead: "Reading every fact first, so this page can say how many there are… 7 of 240 so far.",
      busy: true,
    });
    for (const state of [
      ready(LINES, { more: true, readingAll: true }),
      ready(LINES, { more: true }),
      { ...ready(), status: "loading" as const },
      { ...ready(), status: "checking" as const },
      { ...ready(), status: "offline" as const },
      { ...ready(), status: "locked" as const },
      { ...ready(), status: "busy" as const },
      ready([]),
    ]) {
      const page = forgetAllView(state, NAME);
      expect(page.hold, state.status).toBeUndefined();
      expect(page.offersExport).toBe(false);
    }
    expect(forgetAllView({ ...ready(), status: "offline" }, NAME).body).toEqual(["Nothing can be forgotten from here until they can."]);
    expect(forgetAllView(ready([]), NAME).lead).toBe("Sylo has no facts to forget.");
  });

  it("says forgetting until your Sylo answers, then how many it says went, never the number asked for", () => {
    expect(forgetAllView({ ...ready(), forgetAll: { kind: "forgetting", count: 7 } }, NAME)).toMatchObject({
      lead: "Forgetting 7 facts…",
      busy: true,
      settled: false,
    });
    expect(forgetAllView({ ...ready(), forgetAll: { kind: "forgetting", count: 7, held: "slow" } }, NAME).lead).toBe("Still waiting for Sylo to answer…");
    expect(forgetAllView({ ...ready([]), forgetAll: { kind: "done", count: 6 } }, NAME)).toMatchObject({
      lead: "Sylo forgot 6 facts.",
      body: [],
      keep: "Done",
      settled: true,
    });
    expect(forgetAllView({ ...ready([]), forgetAll: { kind: "done", count: 1 } }, NAME).lead).toBe("Sylo forgot 1 fact.");
    expect(forgetAllView({ ...ready([]), forgetAll: { kind: "done", count: 0 } }, NAME).lead).toBe("Sylo had no fact left to forget.");
    // a note added while the removal was on its way stayed, and the page says so
    expect(forgetAllView({ ...ready(LINES.slice(0, 1)), forgetAll: { kind: "done", count: 6 } }, NAME).body).toEqual(["1 fact added since is still kept."]);
  });

  it("says when nothing was forgotten, why, and what is still listed", () => {
    const failed = (why: "changed" | "offline" | "busy" | "unknown" | "locked" | "refused") =>
      forgetAllView({ ...ready(), forgetAll: { kind: "failed", why } }, NAME);
    expect(failed("changed")).toMatchObject({
      lead: "Couldn’t forget everything.",
      body: ["Your facts changed while this was open, so nothing was forgotten.", "7 facts are still listed."],
      settled: true,
    });
    expect(failed("offline").body[0]).toBe("This device isn’t connected, so nothing was forgotten.");
    expect(failed("busy").body[0]).toBe("Sylo is busy just now, so nothing was forgotten.");
    expect(failed("unknown").body[0]).toBe("Couldn’t confirm it. What is still listed wasn’t forgotten.");
    expect(failed("changed").hold).toBeUndefined();
  });
});

describe("the export", () => {
  it("says what it is and isn't, and offers both formats", () => {
    const panel = exportView(ready(), NAME);
    expect(panel.title).toBe("Export facts");
    expect(panel.line).toBe("A file of the facts listed here, made on this device. It isn’t an export of your whole account.");
    expect(panel.formats.map((each) => [each.format, each.label])).toEqual([
      ["markdown", "Markdown"],
      ["json", "JSON"],
    ]);
    expect(panel).toMatchObject({ busy: false, settled: false });
    expect(panel.cant).toBeUndefined();
  });

  it("says how far reading every fact has got, and takes no second press meanwhile", () => {
    expect(exportView({ ...ready(LINES, { more: true, total: 240 }), exporting: { kind: "reading", format: "json" } }, NAME)).toMatchObject({
      busy: true,
      status: "Reading every fact first… 7 of 240 so far.",
    });
    expect(exportView({ ...ready(), exporting: { kind: "sharing", format: "json", count: 7 } }, NAME)).toMatchObject({
      busy: true,
      status: "Making a file of 7 facts…",
    });
  });

  it("says what became of it, and never that a file of part of the facts is all of them", () => {
    const done = (how: "shared" | "downloaded" | "dismissed") =>
      exportView({ ...ready(), exporting: { kind: "done", format: "markdown", count: 7, how } }, NAME);
    expect(done("shared")).toMatchObject({ status: "Handed over a file of 7 facts.", settled: true, busy: false });
    expect(done("downloaded").status).toBe("Downloaded a file of 7 facts.");
    expect(done("dismissed").status).toBe("Closed without sharing. The file wasn’t kept.");
    const failed = (why: "offline" | "file" | "locked" | "busy") => exportView({ ...ready(), exporting: { kind: "failed", format: "json", why } }, NAME).status;
    expect(failed("offline")).toBe("Not connected, so the facts couldn’t all be read. Nothing was exported.");
    expect(failed("file")).toBe("Couldn’t make the file on this device. Nothing was exported.");
    expect(failed("busy")).toBe("Sylo is busy just now, so the facts couldn’t all be read. Nothing was exported.");
  });

  it("says why no export can be made right now, in place of asking", () => {
    expect(exportView({ ...ready(), status: "offline" }, NAME).cant).toBe("Not connected");
    expect(exportView({ ...ready(), status: "locked" }, NAME).cant).toBe("Sylo is sealed");
    expect(exportView(ready([]), NAME).cant).toBe("Nothing to export");
  });

  it("never says there is nothing to export of a list that holds nothing because it couldn't be read", () => {
    // away from the list (Settings → Data controls) the panel is drawn whatever the list's state: with nothing read, it says why
    const unread = (status: NotedState["status"]) => exportView({ ...ready([]), status }, NAME).cant;
    expect(unread("unavailable")).toBe("Not available yet");
    expect(unread("locked")).toBe("Sylo is sealed");
    expect(unread("busy")).toBe("Sylo is busy");
    expect(unread("offline")).toBe("Not connected");
    expect(unread("unreachable")).toBe("Not connected");
    expect(unread("loading")).toBe("Checking Sylo’s facts…");
    for (const status of ["unavailable", "locked", "busy", "offline", "unreachable", "loading"] as const) {
      expect(unread(status), status).not.toBe("Nothing to export");
      // and neither format takes a press
      expect(unread(status), status).toBeDefined();
    }
    // only a list read and found empty has nothing to export
    expect(unread("ready")).toBe("Nothing to export");
    expect(unread("checking")).toBe("Nothing to export");
    // with notes held, a read on its way says what the list's own controls say
    expect(exportView({ ...ready(), status: "loading" }, NAME).cant).toBe("Not connected");
  });

  it("says what it always said wherever Mepedia's own pages draw it: beside facts, or with older ones still to load", () => {
    // the list's foot, Forget everything and Remove an import draw the panel only with lines listed (or more to load): there, why no
    // file can be made is the list's own reason (cantWords) and nothing else, in every status, with and without an export behind it
    const statuses: NotedState["status"][] = ["loading", "checking", "loadingMore", "ready", "unreachable", "unavailable", "offline", "locked", "busy"];
    const held: NotedState[] = [ready(), ready([LINES[0]]), ready([], { more: true }), ready([], { more: true, total: 40 })];
    const after: Partial<NotedState>[] = [
      {},
      { exporting: { kind: "done", format: "json", count: 4, how: "downloaded" } },
      { exporting: { kind: "failed", format: "markdown", why: "offline" } },
    ];
    for (const status of statuses) {
      for (const state of held) {
        for (const more of after) {
          const panel = exportView({ ...state, ...more, status }, NAME);
          expect(panel.cant, `${status} ${state.lines.length} ${state.more}`).toBe(words.cantWords(status, NAME));
        }
      }
    }
  });
});

describe("what the words claim about forgetting", () => {
  /** Every sentence the list, its rows, its bar, its foot and the page that forgets everything can show, in every state. */
  function everything(): string {
    const whys = ["offline", "locked", "busy", "changed", "gone", "full", "reread", "unknown", "unreadable", "refused"] as const;
    const statuses = ["loading", "checking", "loadingMore", "ready", "unreachable", "unavailable", "offline", "locked", "busy"] as const;
    const said: unknown[] = [notedLede(NAME), ...(["off", "unreadable", "unknown"] as const).map((keeps) => notedLede(NAME, keeps))];
    for (const status of statuses) {
      for (const lines of [LINES, []]) {
        const state: NotedState = { status, lines, more: false };
        said.push(view(state), forgetAllView(state, NAME), exportView(state, NAME), notedSays({ status: "loading", lines: [], more: false }, state, NAME));
        for (const keeps of ["off", "unreadable", "unknown"] as const) said.push(view(state, { keeps }));
      }
    }
    for (const why of whys) {
      said.push(
        rowDoingWords({ kind: "failed", what: "forget", why }, NAME),
        putBackView({ count: 1, until: NOW, putting: false, failed: { why, count: 1 } }, NAME),
        forgetAllView({ ...ready(), forgetAll: { kind: "failed", why } }, NAME),
      );
    }
    said.push(words.forgetOne());
    for (const kind of ["forgotten", "forgotten_late", "put_back"] as const) said.push(saidWords({ seq: 1, kind, count: 1 }));
    for (const why of [...whys, "file", "changing"] as const) said.push(exportView({ ...ready(), exporting: { kind: "failed", format: "json", why } }, NAME));
    for (const how of ["shared", "offered", "downloaded", "dismissed"] as const)
      said.push(exportView({ ...ready(), exporting: { kind: "done", format: "markdown", count: 7, how } }, NAME));
    said.push(
      putBackView({ count: 2, until: NOW, putting: false }, NAME),
      forgetAllView({ ...ready([]), forgetAll: { kind: "done", count: 7 } }, NAME),
      forgetAllView({ ...ready(), forgetAll: { kind: "forgetting", count: 7 } }, NAME),
      exportView({ ...ready(), exporting: { kind: "done", format: "json", count: 7, how: "shared" } }, NAME),
    );
    return JSON.stringify(said);
  }

  it("mentions backups once, on the page that forgets everything, and only that they can hold a copy for a limited time", () => {
    const all = everything();
    const page = JSON.stringify(forgetAllView(ready(), NAME));
    expect(page.match(/backup/gi)).toHaveLength(1);
    expect(page).toContain("Backups can hold a copy for a limited time.");
    // nowhere else: not on the list, its rows, its bar or its foot
    const elsewhere = JSON.stringify([view(ready()), putBackView({ count: 1, until: NOW, putting: false }, NAME), exportView(ready(), NAME)]);
    expect(elsewhere).not.toMatch(/backup/i);
    expect(all.match(/backup/gi)?.length).toBeGreaterThan(0);
  });

  it("never says more than is true: not gone everywhere, not gone from backups, not that nothing is left or that it can't return", () => {
    const all = everything();
    expect(all).not.toMatch(/everywhere/i);
    expect(all).not.toMatch(/from (?:the |your |every |all )?backups?/i);
    expect(all).not.toMatch(/permanent|for good|forever|irreversibl|irrevocabl|erased|wiped|destroyed|deleted/i);
    expect(all).not.toMatch(
      /can(?:’|')?t (?:come|be brought) back|cannot (?:come|be brought) back|never (?:come|comes) back|no way back|can(?:’|')?t be (?:undone|recovered|restored)|cannot be (?:undone|recovered|restored)/i,
    );
    expect(all).not.toMatch(/nothing (?:is left|remains|of it)|no trace|every trace|completely|entirely|all copies/i);
    expect(all).not.toMatch(/never (?:saw|had|received|sees|gets)|the model|AI model/i);
    expect(all).not.toMatch(/all (?:of )?your (?:data|account|memories)|your whole account is|everything Sylo (?:knows|has)/i);
    // and nothing says a device's reads show in the Unlock Log
    expect(all).not.toMatch(/Unlock Log/i);
  });

  it("says forgetting everything covers the facts listed, and that a fact added afterwards stays", () => {
    const page = forgetAllView(ready(), NAME);
    expect(page.lead).toContain("facts listed in Mepedia");
    expect(page.hold?.action).toContain("listed");
    expect(page.body).toContain("A fact added after you hold stays.");
  });

  it("says plainly where there is no put-back, and offers one only for ten minutes from this device", () => {
    expect(forgetAllView(ready(), NAME).body.at(-1)).toBe("There’s no put-back for this. Export your facts first if you want a copy.");
    const all = everything();
    for (const claim of all.match(/[^."]*ten minutes[^."]*/g) ?? []) expect(claim).toMatch(/from this device|had passed|this device lets go/);
  });
});

describe("a fact's own Forget", () => {
  it("is a hold, in the same few words as every hold to forget, and promises no undo and no time", () => {
    expect(words.forgetOne()).toMatchObject({ hold: "Hold to forget", action: "Forget this fact" });
    expect(words.forgetOne().hint).toMatch(/hold/i);
    expect(Object.values(words.forgetOne()).join(" ")).not.toMatch(/undo|minutes?|put back|gone|everywhere/i);
  });
});

describe("what is said aloud when a read ends", () => {
  const reading: NotedState = { status: "loading", lines: [], more: false };

  it("says what the first read found, or why it found nothing", () => {
    expect(notedSays(reading, ready(), NAME)).toBe("7 facts.");
    expect(notedSays(reading, ready([]), NAME)).toBe("Nothing noted yet.");
    expect(notedSays(reading, { status: "unreachable", lines: [], more: false }, NAME)).toBe("Sylo’s facts couldn’t be read just now.");
    expect(notedSays(reading, { status: "offline", lines: [], more: false }, NAME)).toBe(
      "This device isn’t connected to Sylo, so its facts can’t be read right now. They show here once it is.",
    );
    expect(notedSays(reading, { status: "locked", lines: [], more: false }, NAME)).toBe(
      "Sylo is sealed, so this device can’t read your facts yet. They show here once it can.",
    );
  });

  it("says how many older facts came, and nothing when nothing changed", () => {
    const some = ready(LINES.slice(0, 3), { more: true });
    expect(notedSays({ ...some, status: "loadingMore" }, ready(), NAME)).toBe("4 older facts loaded.");
    expect(notedSays({ ...some, status: "loadingMore" }, { ...some, more: false }, NAME)).toBe("No older facts.");
    expect(notedSays(ready(), ready(), NAME)).toBeUndefined();
    const same = ready();
    expect(notedSays(same, same, NAME)).toBeUndefined();
    // a note arriving while the list is open is the list's own live words, not an announcement of a read
    expect(notedSays(ready(LINES.slice(1)), ready(), NAME)).toBeUndefined();
    expect(notedSays({ ...ready(LINES.slice(1)), status: "loading" }, ready(), NAME)).toBe("1 new fact.");
  });
});

describe("what a review of these words looked for", () => {
  it("a fact forgotten too late for its words to be kept is said to be forgotten, with no put-back claimed, where a person can read it", () => {
    expect(saidWords({ seq: 1, kind: "forgotten_late", count: 1 })).toEqual({
      words: "Fact forgotten. The answer came too late for this device to offer it back.",
      toast: true,
    });
    // the one that has a put-back says so, and leaves the screen to its bar
    expect(saidWords({ seq: 1, kind: "forgotten", count: 1 })).toEqual({
      words: "Fact forgotten.",
      toast: false,
    });
  });

  it("an export refused while a change is on its way says nothing was exported, and when to ask again", () => {
    const panel = exportView({ ...ready(), exporting: { kind: "failed", format: "markdown", why: "changing" } }, NAME);
    expect(panel).toMatchObject({
      busy: false,
      settled: true,
      status: "A change to your facts is still on its way. Nothing was exported: export again once it lands.",
    });
    for (const why of ["file", "changing", "locked", "busy", "offline"] as const) {
      expect(exportView({ ...ready(), exporting: { kind: "failed", format: "json", why } }, NAME).status, why).toContain("Nothing was exported");
    }
  });

  it("the rows moved when a line arrived, left, changed place, or reads otherwise under the same id", () => {
    expect(rowsMoved(LINES, LINES)).toBe(false);
    expect(rowsMoved(LINES, [...LINES])).toBe(false);
    expect(rowsMoved([], [])).toBe(false);
    expect(rowsMoved(LINES, LINES.slice(1))).toBe(true);
    expect(rowsMoved(LINES.slice(1), LINES)).toBe(true);
    expect(rowsMoved(LINES, [LINES[1], LINES[0], ...LINES.slice(2)] as NotedLine[])).toBe(true);
    // the same ids in the same places, one note corrected meanwhile: the words under the finger are not the ones it aimed at
    const corrected = LINES.map((line) => (line.id === "6" ? { ...line, text: "Allergic to nothing known" } : line));
    expect(corrected.map((line) => line.id)).toEqual(LINES.map((line) => line.id));
    expect(rowsMoved(LINES, corrected)).toBe(true);
  });

  it("the page that forgets everything is drawn for one list: its turn goes up whenever the list changes, the number or not", () => {
    const first = shownList(undefined, LINES);
    expect(first).toEqual({ lines: LINES, turn: 0 });
    // drawn again for the same list: the same turn, and the same object, so nothing starts over
    expect(shownList(first, LINES)).toBe(first);
    // one note forgotten and one added: as many as before, and another list
    const swapped: readonly NotedLine[] = [{ id: "8", text: "Noted meanwhile", at: NOW, by: "sylo" }, ...LINES.slice(0, -1)];
    expect(swapped).toHaveLength(LINES.length);
    expect(forgetAllView(ready(swapped), NAME).hold?.count).toBe(forgetAllView(ready(), NAME).hold?.count);
    const second = shownList(first, swapped);
    expect(second).toEqual({ lines: swapped, turn: 1 });
    expect(shownList(second, LINES).turn).toBe(2);
  });
});

describe("what breaking these words on purpose found unheld", () => {
  it("the last week is six days back and today: a fact seven days old is under its month", () => {
    const at = (days: number): NotedLine => ({ id: String(days), text: `Noted ${days} days ago`, at: NOW - days * DAY, by: "sylo" });
    const shown = view(ready([at(0), at(6), at(7)]));
    expect(shown.sections.map((section) => [section.title, section.rows.map((row) => row.id)])).toEqual([
      ["Recently learned", ["0", "6"]],
      ["October", ["7"]],
    ]);
  });

  it("never says nothing is noted, or that there is nothing to export, while older facts are still to be read", () => {
    const unread = ready([], { more: true });
    const shown = view(unread);
    expect(shown.notice).toBeUndefined();
    expect(JSON.stringify(shown)).not.toContain("Nothing noted yet");
    expect(shown.more).toEqual({ label: "Show older facts", loading: false, busy: false });
    expect(exportView(unread, NAME).cant).toBeUndefined();
    // with none held and none to read, both say so
    expect(view(ready([])).notice?.title).toBe("Nothing noted yet");
    expect(exportView(ready([]), NAME).cant).toBe("Nothing to export");
  });

  it("the hold is for the facts listed, whatever number your Sylo gives", () => {
    const page = forgetAllView(ready(LINES, { total: 9 }), NAME);
    expect(page.lead).toBe("Sylo will forget all 7 facts listed in Mepedia.");
    expect(page.hold).toMatchObject({ label: "Hold to forget 7 facts", action: "Forget all 7 facts listed", count: 7, newest: LINES[0] });
  });
});

describe("what an export says became of its file", () => {
  const done = (how: "shared" | "offered" | "downloaded" | "dismissed") =>
    exportView({ ...ready(), exporting: { kind: "done", format: "markdown", count: 7, how } }, NAME).status;

  it("says handed over only where the system said so, and no more than that the sheet was opened where it doesn't say", () => {
    expect(done("shared")).toBe("Handed over a file of 7 facts.");
    expect(done("offered")).toBe("Opened the share sheet with a file of 7 facts.");
    expect(done("downloaded")).toBe("Downloaded a file of 7 facts.");
    expect(done("dismissed")).toBe("Closed without sharing. The file wasn’t kept.");
  });
});

describe("who or what a line is about", () => {
  const ana = { name: "Ana", kind: "person" } as const;
  const lisbon = { name: "Lisbon", kind: "place" } as const;
  const trip = { name: "Lisbon trip", kind: "event" } as const;
  const acme = { name: "Acme", kind: "org" } as const;
  const FILED: readonly NotedLine[] = [
    { id: "6", text: "Ana moved to Lisbon", at: NOW - 20 * MINUTE, by: "sylo", about: [ana, lisbon] },
    { id: "5", text: "Flights are booked for the 3rd", at: NOW - HOUR, by: "you", topic: "Travel", about: [trip, lisbon, ana] },
    { id: "4", text: "Works at Acme", at: NOW - 2 * HOUR, by: "sylo", about: [acme] },
    { id: "3", text: "Takes coffee black", at: NOW - 3 * HOUR, by: "sylo" },
    { id: "2", text: "Allergic to penicillin", at: NOW - 4 * HOUR, by: "you" },
    { id: "1", text: "The car’s inspection is due in March", at: NOW - 5 * HOUR, by: "sylo", about: [] },
  ];

  it("draws a row's subjects as chips, the main one marked only beside others, and none for a line about nothing", () => {
    const rows = view(ready(FILED)).sections.flatMap((section) => section.rows);
    expect(rows[0]?.about).toEqual([
      { key: "0:ana", name: "Ana", kind: "person", kindWord: "Person", main: true },
      { key: "1:lisbon", name: "Lisbon", kind: "place", kindWord: "Place", main: false },
    ]);
    expect(rows[2]?.about).toEqual([{ key: "0:acme", name: "Acme", kind: "org", kindWord: "Organization", main: false }]);
    expect(rows[3]?.about).toEqual([]);
    expect(rows[5]?.about).toEqual([]);
  });

  it("leaves your Sylo off a fact's chips while there is one Sylo, and keeps the rest", () => {
    const sylo = { name: "Your Sylo", kind: "concept" } as const;
    expect(words.subjectChips([sylo])).toEqual([]);
    expect(words.subjectChips([sylo, { name: "Ana", kind: "person" }])).toEqual([
      { key: "0:ana", name: "Ana", kind: "person", kindWord: "Person", main: false },
    ]);
  });

  it("is heard with the line, the main one first", () => {
    const rows = view(ready(FILED)).sections.flatMap((section) => section.rows);
    expect(rows[0]?.label).toBe("Ana moved to Lisbon. Mainly about Ana, a person; also Lisbon, a place. Noted Today, 9:21 AM.");
    expect(rows[1]?.label).toBe(
      "Flights are booked for the 3rd. About Travel. Mainly about Lisbon trip, an event; also Lisbon, a place, and Ana, a person. You wrote this, Today, 8:41 AM.",
    );
    expect(rows[2]?.label).toBe("Works at Acme. About Acme, an organization. Noted Today, 7:41 AM.");
    expect(rows[3]?.label).toBe("Takes coffee black. Noted Today, 6:41 AM.");
    expect(words.subjectsHeard(undefined)).toBe("");
  });

  it("says a page named by a date as a date is said everywhere", () => {
    const now = Date.UTC(2026, 9, 20, 12);
    expect(words.subjectsHeard([{ name: "14 June", kind: "event" }], now)).toBe("About Jun 14, an event.");
    expect(
      words.subjectsHeard(
        [
          { name: "3 February 2027", kind: "event" },
          { name: "Lisbon", kind: "place" },
        ],
        now,
      ),
    ).toBe("Mainly about Feb 3, 2027, an event; also Lisbon, a place.");
  });

  it("is searched by name with the words", () => {
    expect(searchLines(FILED, "acme").map((line) => line.id)).toEqual(["4"]);
    expect(searchLines(FILED, "LISBON").map((line) => line.id)).toEqual(["6", "5"]);
    expect(searchLines(FILED, "trip").map((line) => line.id)).toEqual(["5"]);
    expect(view(ready(FILED), { query: "Acme" }).result).toBe("1 fact has “Acme”.");
  });

  it("is filtered by: each subject in use, grouped by kind as the palette groups them, and Not filed", () => {
    const filters = view(ready(FILED)).filters;
    expect(filters?.subjects.map((group) => [group.label, group.chips.map((chip) => [chip.label, chip.kind, chip.a11y])])).toEqual([
      ["People", [["Ana", "person", "Facts about Ana, a person"]]],
      ["Places", [["Lisbon", "place", "Facts about Lisbon, a place"]]],
      ["Plans", [["Lisbon trip", "event", "Facts about Lisbon trip, an event"]]],
      ["Work", [["Acme", "org", "Facts about Acme, an organization"]]],
    ]);
    expect(filters?.unfiled).toMatchObject({ label: "Not filed", selected: false, a11y: "Facts not filed under anyone or anything" });
    // pressed on, then off
    const lisbonChip = filters?.subjects[1]?.chips[0];
    const onLisbon = view(ready(FILED), { filter: lisbonChip?.filter as never });
    expect(onLisbon.sections.flatMap((section) => section.rows.map((row) => row.id))).toEqual(["6", "5"]);
    expect(onLisbon.result).toBe("2 facts match.");
    expect(onLisbon.filters?.subjects[1]?.chips[0]).toMatchObject({ selected: true, filter: NO_FILTER });
    // with a writer too
    const mine = view(ready(FILED), { filter: { ...NO_FILTER, by: "you", about: "lisbon" } });
    expect(mine.sections.flatMap((section) => section.rows.map((row) => row.id))).toEqual(["5"]);
    // the notes about nothing, an empty list among them
    const unfiled = view(ready(FILED), { filter: filters?.unfiled?.filter as never });
    expect(unfiled.sections.flatMap((section) => section.rows.map((row) => row.id))).toEqual(["3", "2", "1"]);
    expect(unfiled.filters?.unfiled).toMatchObject({ selected: true, filter: NO_FILTER });
  });

  // one chip for every subject in use made a row of chips without end: each group now shows its most named and says how many more (review)
  it("folds each group to its most named, the one chosen always among them, and says how many more there are", () => {
    const people = Array.from(
      { length: words.GROUP_FOLD + 3 },
      (_, i): NotedLine => ({
        id: String(100 + i),
        text: `Fact ${i}`,
        at: NOW - (i + 1) * HOUR,
        by: "sylo",
        about: [{ name: `Person ${String(i).padStart(2, "0")}`, kind: "person" }],
      }),
    );
    // the first is named twice, so it comes first
    const lines = [...people, { id: "99", text: "Again", at: NOW - 30 * HOUR, by: "sylo" as const, about: [{ name: "Person 00", kind: "person" as const }] }];
    const group = view(ready(lines)).filters?.subjects[0];
    if (group === undefined) throw new Error("no group");
    expect(group.chips).toHaveLength(words.GROUP_FOLD + 3);
    const folded = words.foldedGroup(group, false);
    expect(folded.chips.map((chip) => chip.label)).toEqual(["Person 00", "Person 01", "Person 02", "Person 03", "Person 04"]);
    expect(folded.more).toBe(3);
    expect(words.foldedGroup(group, true)).toEqual({ chips: group.chips, more: 0 });
    // the one chosen is shown folded, in its place among the most named
    const chosen = view(ready(lines), { filter: { ...NO_FILTER, about: "person 07" } }).filters?.subjects[0];
    if (chosen === undefined) throw new Error("no group");
    expect(words.foldedGroup(chosen, false).chips.map((chip) => chip.label)).toEqual(["Person 00", "Person 01", "Person 02", "Person 03", "Person 07"]);
    expect(words.foldedGroup(chosen, false).more).toBe(3);
    // a group no longer than the fold is shown whole, with nothing more
    expect(words.foldedGroup({ ...group, chips: group.chips.slice(0, words.GROUP_FOLD) }, false).more).toBe(0);
  });

  it("offers Not filed only where it narrows, and lets go of a subject, or Not filed, no longer among the lines", () => {
    // none filed: Not filed would be every line; all filed: none
    expect(view(ready(LINES)).filters?.unfiled).toBeUndefined();
    expect(view(ready(FILED.slice(0, 3))).filters?.unfiled).toBeUndefined();
    // a list of one writer and no topic still has its subjects to narrow by
    expect(view(ready(FILED.slice(2, 4).map((line) => ({ ...line, by: "sylo" as const })))).filters?.subjects).toHaveLength(1);
    expect(settledFilter(FILED, { ...NO_FILTER, about: "nobody" })).toEqual(NO_FILTER);
    expect(settledFilter(FILED.slice(0, 3), { ...NO_FILTER, about: words.NOT_FILED })).toEqual(NO_FILTER);
    const kept = { ...NO_FILTER, about: "ana" };
    expect(settledFilter(FILED, kept)).toBe(kept);
    expect(filterLines(FILED, { ...NO_FILTER, about: "ANA" })).toEqual([]);
  });
});

describe("sensitive and faded facts", () => {
  const withMarks: readonly NotedLine[] = [
    { id: "9", text: "Takes lithium every morning", at: NOW - 10 * MINUTE, by: "you", topic: "Health", sensitive: true },
    { id: "8", text: "Plays the cello", at: NOW - 30 * MINUTE, by: "sylo", faded: true },
    ...LINES,
  ];

  it("hides a sensitive fact's words, topic and subjects from the row's own label, and leaves its text for the screen to hold back", () => {
    const row = view(ready(withMarks))
      .sections.flatMap((section) => section.rows)
      .find((each) => each.id === "9");
    expect(row?.hidden?.label).toMatch(/^A sensitive fact\./);
    expect(row?.hidden?.label).not.toContain("lithium");
    expect(row?.hidden?.meta).not.toContain("Health");
  });

  it("never finds a sensitive fact by its words", () => {
    expect(searchLines(withMarks, "lithium")).toEqual([]);
    expect(searchLines(withMarks, "cello").map((line) => line.id)).toEqual(["8"]);
  });

  it("leaves a faded fact out of the list, and lists only the faded ones when asked", () => {
    const listed = view(ready(withMarks)).sections.flatMap((section) => section.rows.map((row) => row.id));
    expect(listed).not.toContain("8");
    expect(listed).toContain("9");
    const shown = view(ready(withMarks), { filter: { by: null, topic: null, faded: true } });
    expect(shown.sections.flatMap((section) => section.rows.map((row) => row.id))).toEqual(["8"]);
    expect(shown.faded).toEqual({ count: 1, showing: true });
    expect(view(ready(withMarks)).faded).toEqual({ count: 1, showing: false });
    expect(view(ready()).faded).toBeUndefined();
  });

  it("says what is on its way for a change of a fact, and why one didn't happen", () => {
    expect(rowDoingWords({ kind: "weighing" }, NAME)).toEqual({ busy: true, words: "Saving…" });
    expect(rowDoingWords({ kind: "failed", what: "weigh", why: "changed" }, NAME).words).toContain("wasn’t changed");
    expect(rowDoingWords({ kind: "failed", what: "weigh", why: "busy" }, NAME).words).toBe(
      "Sylo is busy just now, so this wasn’t changed. Try again in a moment.",
    );
    expect(rowDoingWords({ kind: "failed", what: "forget", why: "busy" }, NAME).words).toContain("wasn’t forgotten");
  });
});

describe("an export that leaves sensitive facts out", () => {
  it("says so under the file it handed over, and in the panel's own line", () => {
    const state = ready([
      { id: "1", text: "Likes tea", at: NOW, by: "you" },
      { id: "2", text: "Takes lithium", at: NOW, by: "you", sensitive: true },
    ]);
    expect(exportView(state, NAME).line).toContain("Facts marked sensitive are left out.");
    const done = exportView({ ...state, exporting: { kind: "done", format: "json", count: 1, how: "shared", leftOut: 1 } }, NAME);
    expect(done.status).toBe("Handed over a file of 1 fact. 1 fact marked sensitive was left out.");
    expect(exportView(ready(), NAME).line).not.toContain("sensitive");
  });
});

describe("when a fact stops being current", () => {
  const TOMORROW = "2026-10-14";
  const YESTERDAY = "2026-10-12";
  const day = (iso: string) => dayWords(new Date(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8))).getTime(), NOW);

  it("says Until for a day still to come, today included, and Ended once it has passed", () => {
    expect(words.endOf({ until: TOMORROW }, NOW)).toBe(`Until ${day(TOMORROW)}`);
    expect(words.endOf({ until: "2026-10-13" }, NOW)).toBe(`Until ${day("2026-10-13")}`);
    expect(words.endOf({ until: YESTERDAY }, NOW)).toBe(`Ended ${day(YESTERDAY)}`);
  });

  it("says Replaced for a fact a newer one took the place of, and nothing for one with no end", () => {
    expect(words.endOf({ until: YESTERDAY, replacedBy: "9" }, NOW)).toBe(`Replaced ${day(YESTERDAY)}`);
    expect(words.endOf({}, NOW)).toBeUndefined();
  });

  it("puts the end in the row's line and its spoken label, after when it was noted", () => {
    const lines: NotedLine[] = [{ id: "8", text: "Flying to Lisbon", at: NOW - HOUR, by: "sylo", until: YESTERDAY }];
    const row = view(ready(lines)).sections.flatMap((section) => section.rows)[0];
    // the view helpers here read a view with plain spaces, so the day does too
    const plain = day(YESTERDAY).replaceAll("\u00A0", " ");
    expect(row?.meta).toBe(`Today, 8:41 AM · Ended ${plain}`);
    expect(row?.label).toBe(`Flying to Lisbon. Noted Today, 8:41 AM. Ended ${plain}.`);
  });

  it("gives the end on its own too, which a page's compact row keeps when it leaves the rest of the line to the sheet", () => {
    const [replaced, upcoming, current] = words.rowsOf(
      [
        { id: "8", text: "Works at Lumen", at: NOW - HOUR, by: "sylo", until: YESTERDAY, replacedBy: "9" },
        { id: "7", text: "Flying to Lisbon", at: NOW - HOUR, by: "sylo", until: TOMORROW },
        { id: "9", text: "Works at Harbour Lettings", at: NOW, by: "sylo" },
      ],
      NOW,
      NAME,
    );
    expect(replaced?.end).toBe(`Replaced ${day(YESTERDAY)}`);
    expect(upcoming?.end).toBe(`Until ${day(TOMORROW)}`);
    expect(current?.end).toBeUndefined();
  });
});

describe("the preferences among a page's facts", () => {
  const lines: NotedLine[] = [
    { id: "1", text: "Takes coffee black", at: NOW, by: "sylo", claim: "preference" },
    { id: "2", text: "Lives in Lisbon", at: NOW, by: "sylo", claim: "state" },
    { id: "3", text: "Prefers the aisle seat", at: NOW, by: "you", claim: "preference" },
    { id: "4", text: "Has a sister", at: NOW, by: "sylo" },
  ];

  it("lists only the facts typed as preferences, by the page's ids and in the page's order", () => {
    expect(words.preferenceIds(lines, ["4", "3", "2", "1"])).toEqual(["3", "1"]);
  });

  it("leaves out a preference the page doesn't hold, and answers none when there are none", () => {
    expect(words.preferenceIds(lines, ["2", "4"])).toEqual([]);
    expect(words.preferenceIds(lines, ["1", "9"])).toEqual(["1"]);
    expect(words.preferenceIds([], ["1"])).toEqual([]);
  });

  describe("facts your Sylo has not typed yet (noted in chat, before the next sweep)", () => {
    const untyped: NotedLine[] = [
      { id: "1", text: "Dan loves spicy Thai food.", at: NOW, by: "sylo" },
      { id: "2", text: "Dan dislikes cilantro.", at: NOW, by: "sylo" },
      { id: "3", text: "Dan can't stand loud restaurants.", at: NOW, by: "sylo" },
      { id: "4", text: "Dan loves spicy Thai food and is vegetarian.", at: NOW, by: "sylo" },
      { id: "5", text: "Dan doesn't like mushrooms.", at: NOW, by: "sylo" },
      { id: "6", text: "Priya likes sushi.", at: NOW, by: "sylo", about: [{ name: "Priya", kind: "person" }] },
      { id: "7", text: "Dan moved from Boston to Austin in May.", at: NOW, by: "sylo" },
      { id: "8", text: "Dan is allergic to penicillin.", at: NOW, by: "sylo", sensitive: true },
      { id: "9", text: "Dan is vegetarian.", at: NOW, by: "sylo", key: "diet", value: "vegetarian" },
      { id: "10", text: "You prefer window seats.", at: NOW, by: "sylo" },
      { id: "11", text: "Dan likes his job", at: NOW, by: "sylo", claim: "state" },
    ];
    const all = untyped.map((line) => line.id);

    it("reads no word of a fact not typed yet: only its claim or the diet key makes it a preference", () => {
      expect(words.preferenceIds(untyped, all, "Dan Okafor")).toEqual(["9"]);
      expect(words.preferenceIds(untyped, all)).toEqual(["9"]);
    });

    it("leaves a fact about someone else, and one typed as another kind of claim, out, and takes one typed a preference in any words", () => {
      const out = words.preferenceIds(untyped, all, "Dan Okafor");
      expect(out).not.toContain("6");
      expect(out).not.toContain("11");
      const korean: NotedLine = { id: "k", text: "단은 매운 음식을 좋아해요", at: NOW, by: "sylo", claim: "preference" };
      expect(words.preferenceIds([korean], ["k"])).toEqual(["k"]);
    });
  });
});

describe("the day a fact brought in was said", () => {
  const imported = (over: Partial<NotedLine> = {}): NotedLine => ({
    id: "9",
    text: "Owns a 2005 Porsche",
    at: NOW,
    by: "import",
    from: "ChatGPT",
    day: "2024-07-14",
    ...over,
  });
  const said = dayWords(new Date(2024, 6, 14).getTime(), NOW);

  it("says the day said and not the day it came in, in the row and in the sheet", () => {
    expect(words.saidOn(imported(), NOW)).toBe(`Said ${said}`);
    const [row] = words.rowsOf([imported()], NOW, NAME);
    expect(row?.meta).toBe(`Brought in from ChatGPT · Said ${said}`);
    expect(row?.meta).not.toMatch(/\d:\d\d/);
    expect(row?.origin).toContain(`Said Sun, ${said}.`);
    expect(row?.label).toContain(`Brought in from ChatGPT, said ${said}.`);
  });

  it("leaves 'Brought in' out of the line under a fact whose source is named, which the source's chip or mark already says", () => {
    const [row] = words.rowsOf([imported({ sources: [{ source: "S1" }] })], NOW, NAME);
    expect(row?.meta).toBe(`Said ${said}`);
    expect(words.rowsOf([imported()], NOW, NAME)[0]?.meta).toBe(`Brought in from ChatGPT · Said ${said}`);
  });

  it("says nothing of it for a fact said the day it was kept, or with no known day; whoever kept a fact with another day says it", () => {
    const today = "2026-10-13";
    expect(words.saidOn(imported({ day: today }), NOW)).toBeUndefined();
    expect(words.saidOn(imported({ day: undefined }), NOW)).toBeUndefined();
    expect(words.saidOn(imported({ by: "sylo" }), NOW)).toBe(`Said ${said}`);
    expect(words.rowsOf([imported({ day: undefined })], NOW, NAME)[0]?.meta).toMatch(/Brought in from ChatGPT · .*\d:\d\d/);
  });

  it("orders an import's facts by the day said, the newest first", () => {
    const [old, recent, none] = [
      imported({ day: "2024-07-01" }),
      imported({ id: "8", day: "2024-08-01" }),
      imported({ id: "7", day: undefined, at: NOW - DAY }),
    ];
    expect([old, recent, none].sort((a, b) => words.factTime(b) - words.factTime(a)).map((line) => line.id)).toEqual(["7", "8", "9"]);
  });

  it("belongs to the day it was said, or to when it was kept where it was said that day or on none", () => {
    const kept = new Date(2026, 9, 13, 15, 30).getTime();
    expect(words.factTime({ by: "import", day: "2024-07-14", at: kept })).toBe(new Date(2024, 6, 14).getTime());
    expect(words.factTime({ by: "sylo", day: "2024-07-14", at: kept })).toBe(new Date(2024, 6, 14).getTime());
    expect(words.factTime({ by: "import", day: "2026-10-13", at: kept })).toBe(kept);
    expect(words.factTime({ by: "import", at: kept })).toBe(kept);
    expect(words.factTime({ by: "import", day: "not a day", at: kept })).toBe(kept);
  });
});
