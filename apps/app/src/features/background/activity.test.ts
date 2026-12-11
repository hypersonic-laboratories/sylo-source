import { describe, expect, test } from "vitest";
import { activitiesOf, detailsOf, headOf, liveLine, rowWords, tickEvery } from "./activity";
import type { Task, TaskStep } from "./task";

const step = (id: string, label: string, at: number, over: Partial<TaskStep> = {}): TaskStep => ({ id, label, at, state: "done", ...over });

const task = (over: Partial<Task>): Task => ({
  id: "r",
  title: "Lisbon flights",
  emoji: "✈️",
  status: "done",
  now: "Done",
  startedAt: 1000,
  steps: [],
  groups: [],
  wrote: [],
  stop: "none",
  live: false,
  import: false,
  ...over,
});

/** Labels as the record keeps them: the real shapes of the loop's command steps and of the worker's own `sylo task step --label`, and the sample's. */
const LABELS = [
  "I’m searching the web for “standing desks”",
  "I’m reading booking.com",
  "I am checking the fare rules",
  "I opened TAP’s baggage page",
  "I found 14 flights on TAP, United and Lufthansa",
  "I’m checking which of them have a table I like",
  "I'm reading United's page",
  "I read what I could about it",
  "Opened booking.com",
  "Saturday at 9:00 shows no tables",
  "Two nonstops are under $600: TAP and United",
  "You took control",
  "Reading page 12 of 40",
  "I’d rather not say",
  "Image of the table I like",
  "I",
  "I’m",
];

describe("a step's words: the recorded label, less a leading I", () => {
  test.each([
    ["I’m searching the web for “standing desks”", "Searching the web for “standing desks”"],
    ["I'm reading booking.com", "Reading booking.com"],
    ["I am checking the fare rules", "Checking the fare rules"],
    ["I opened TAP’s baggage page", "Opened TAP’s baggage page"],
    ["I found 14 flights on TAP, United and Lufthansa", "Found 14 flights on TAP, United and Lufthansa"],
    ["Opened booking.com", "Opened booking.com"],
    ["You took control", "You took control"],
    // the worker's own wording inside the label is its own: only the subject is taken off
    ["I’m checking which of them have a table I like", "Checking which of them have a table I like"],
    ["I read what I could about it", "Read what I could about it"],
  ])("%s", (label, want) => {
    expect(rowWords({ label })).toBe(want);
  });

  test("it never changes a tense or a word: the result is the label with at most one leading subject removed and the first letter capitalised", () => {
    const subject = /^I(?:['’]m|\s+am)?\s+(?=\S)/;
    for (const label of LABELS) {
      const rest = label.replace(subject, "");
      expect(rowWords({ label }), label).toBe(rest === "" ? rest : `${rest[0]?.toUpperCase()}${rest.slice(1)}`);
      // and nothing else moved: every word after the first is the recorded one
      expect(rowWords({ label }).slice(1), label).toBe(rest.slice(1));
    }
  });

  test("words someone said to the run are theirs: a steer or what was passed on is never changed", () => {
    expect(rowWords({ label: "I want only the cheap ones", kind: "steer" })).toBe("I want only the cheap ones");
    expect(rowWords({ label: "I’m allergic to nuts", kind: "told" })).toBe("I’m allergic to nuts");
  });

  test("no row of a step begins with I, I’m or I am", () => {
    for (const label of LABELS.filter((l) => !/^I(’m|'m)?$/.test(l))) expect(rowWords({ label }), label).not.toMatch(/^I(['’]m| am)?\s/);
  });
});

describe("activity rows", () => {
  test("each takes the time from its step to the next; the last of a task that ended takes until it ended; one still going takes none", () => {
    const rows = activitiesOf([
      step("1", "I’m reading a.com", 1000),
      step("2", "I’m reading b.com", 13_000),
      step("3", "I’m reading c.com", 20_000, { state: "running" }),
    ]);
    expect(rows.map((r) => r.took)).toEqual([12_000, 7_000, undefined]);
    expect(activitiesOf([step("1", "I’m reading a.com", 1000)], 9000)[0]?.took).toBe(8000);
  });

  test("words said to the run are not rows", () => {
    const rows = activitiesOf([step("1", "I’m reading a.com", 1000), step("2", "Only after 10am", 1500, { kind: "steer" })]);
    expect(rows.map((r) => r.id)).toEqual(["1"]);
  });

  test("a row's mark is the step's own kind and its site the step's own site; the words are not read for either", () => {
    const rows = activitiesOf([
      step("1", "Opened booking.com", 1000, { kind: "search", site: "tripadvisor.com", detail: "Hotel Santiago, 4.6 of 5" }),
      step("2", "I’m searching the web for hotels", 2000, { kind: "read" }),
      step("3", "I’m reading booking.com", 3000),
    ]);
    expect(rows[0]).toMatchObject({ kind: "search", site: "tripadvisor.com", detail: "Hotel Santiago, 4.6 of 5" });
    expect(rows[1]).toMatchObject({ kind: "read" });
    expect(rows[1]).not.toHaveProperty("site");
    // a step with no kind in its record has the plain mark and no site, however its words read
    expect(rows[2]).toMatchObject({ kind: "other", text: "Reading booking.com" });
    expect(rows[2]).not.toHaveProperty("site");
  });

  test("the person's own hand is not a time the run took", () => {
    const [hand] = activitiesOf([step("h", "You took control", 1000, { kind: "hand" }), step("n", "I’m reading a.com", 9000)]);
    expect(hand).toMatchObject({ kind: "hand" });
    expect(hand).not.toHaveProperty("took");
  });
});

describe("the head of the detail, as Sylo RS has it", () => {
  test("a completed task: its one line of what it found, then a short account, its own first-person one when it wrote it", () => {
    const done = task({
      status: "done",
      brief: "Check whether I need a visa for Portugal. Use the official page.",
      summary: "No visa needed for 90 days",
      result: "No visa needed for 90 days.\n\nYou don’t need a visa for up to 90 days. The page says so in plain words.",
    });
    expect(headOf(done)).toEqual({
      line: "No visa needed for 90 days",
      live: false,
      summary: "You don’t need a visa for up to 90 days. The page says so in plain words.",
    });
    expect(headOf({ ...done, debrief: "I read the official page and checked the 90 day rule against your dates." })).toEqual({
      line: "No visa needed for 90 days",
      live: false,
      summary: "I read the official page and checked the 90 day rule against your dates.",
      whole: true,
    });
  });

  test("the brief is never the head's: what it was asked is the timeline's first row", () => {
    const h = headOf(task({ status: "done", brief: "Sign in to npmjs and sign out." }));
    expect(JSON.stringify(h)).not.toContain("npmjs");
  });

  test("the one line is not said twice when it is all the task has (a task read from the journal has only that line)", () => {
    // a reply that opens with the outcome line goes on from it: the paragraph is what follows, never the line said twice
    const opens = { status: "done" as const, summary: "Longest is the Golden Gate, and it's the highest over the water too" };
    expect(
      headOf(
        task({ ...opens, result: "Longest is the Golden Gate, and it's the highest over the water too. Height and length are separate things.\nHere's both." }),
      ),
    ).toEqual({
      line: opens.summary,
      live: false,
      summary: "Height and length are separate things. Here's both.",
    });
    expect(headOf(task({ ...opens, result: `${opens.summary}.\n\nThe bridge is 2.7 km.` })).summary).toBe("The bridge is 2.7 km.");
    expect(headOf(task({ ...opens, result: `${opens.summary}.` })).summary).toBeUndefined();
    // only when the line is the whole sentence the reply opens with
    // a stored line that is only a short start of a sentence stands as the line, and the sentence is the paragraph
    expect(headOf(task({ status: "done", summary: "Two flights", result: "Two flights are cheapest." }))).toEqual({
      line: "Two flights",
      live: false,
      summary: "Two flights are cheapest.",
    });
    expect(headOf(task({ status: "done", summary: "Two", result: "Twofold the price." }))).toEqual({ line: "Two", live: false, summary: "Twofold the price." });
    expect(headOf(task({ status: "done", summary: "No visa needed for 90 days" }))).toEqual({ line: "No visa needed for 90 days", live: false });
    // nor when what it sent says the same line with a stop at its end
    expect(headOf(task({ status: "done", summary: "Signed in and out of npmjs", result: "Signed in and out of npmjs." }))).toEqual({
      line: "Signed in and out of npmjs",
      live: false,
    });
  });

  test("a task at work or waiting: what it is doing now, and no account yet", () => {
    expect(headOf(task({ status: "running", live: true, now: "I’m reading booking.com", result: "x" }))).toEqual({ line: "Reading booking.com", live: true });
    expect(headOf(task({ status: "needs", live: true, now: "" }))).toEqual({ live: false });
  });

  test("a failed or stopped task says its own account of what happened, whole, however long (it is said nowhere else)", () => {
    expect(headOf(task({ status: "failed", debrief: "Prado had no tables on Saturday." }))).toEqual({
      live: false,
      summary: "Prado had no tables on Saturday.",
      whole: true,
    });
    const long = `${"I tried every time on Saturday and Sunday at Prado and at the two places near it. ".repeat(4)}The last one said no tables until December.`;
    expect(long.length).toBeGreaterThan(360);
    expect(headOf(task({ status: "stopped", debrief: long })).summary).toBe(long);
  });
});

describe("the details card", () => {
  test("holds the structured next steps and notes only: not what it was asked, and not what it found (the head's)", () => {
    const d = detailsOf(
      task({
        brief: "Check whether I need a visa for Portugal. Use the official page.",
        summary: "No visa needed for 90 days",
        result: "No visa needed for 90 days.\n\nYou don’t need a visa for up to 90 days. The page says so in plain words.",
        next: ["Check the passport’s date."],
        notes: ["Passport valid 3 months past the trip."],
      }),
    );
    expect(d).toEqual({ blockers: [], next: ["Check the passport’s date."], notes: ["Passport valid 3 months past the trip."] });
  });

  test("next steps, notes and blockers are not read out of the closing message", () => {
    const text = "You don’t need a visa.\n\nNotes:\n- x\n\nNext steps:\n- y\n\nBlockers: none";
    const d = detailsOf(task({ status: "done", result: text }));
    expect(d.next).toEqual([]);
    expect(d.notes).toEqual([]);
    expect(d.blockers).toEqual([]);
  });

  test("a task waiting on the person is not blocked on what it asks: the head shows that in its own box", () => {
    expect(detailsOf(task({ status: "needs", question: "Which seat, window or aisle?", live: true })).blockers).toEqual([]);
  });

  test("a stopped or failed task is blocked on the steps that did not work, with the second line the run kept, the last two", () => {
    const steps = [
      step("0", "I’m reading a.com", 500, { state: "failed" }),
      step("1", "Saturday at 9:00 shows no tables", 1000, { state: "failed", detail: "The page says no tables are available." }),
      step("2", "I tried Friday and Sunday too", 2000, { state: "failed" }),
    ];
    expect(detailsOf(task({ status: "failed", steps })).blockers).toEqual([
      "Saturday at 9:00 shows no tables. The page says no tables are available.",
      "Tried Friday and Sunday too",
    ]);
  });

  test("a task cut short with nothing that failed has no blockers to name", () => {
    expect(detailsOf(task({ status: "stopped", steps: [step("3", "I’m reading booking.com", 3000, { state: "declined" })] })).blockers).toEqual([]);
  });

  test("a task that went well has no blockers, whatever step along the way did not work", () => {
    expect(detailsOf(task({ status: "done", steps: [step("1", "I’m reading a.com", 500, { state: "failed" })] })).blockers).toEqual([]);
  });

  test("a task with nothing to say leaves every part empty", () => {
    expect(detailsOf(task({ status: "running", live: true }))).toEqual({ blockers: [], next: [], notes: [] });
  });
});

describe("the line under the title", () => {
  test("a task at work or waiting says what it is doing, less a leading I; one that is over says none", () => {
    expect(liveLine({ status: "running", now: "I’m comparing baggage fees on the two nonstops" })).toBe("Comparing baggage fees on the two nonstops");
    expect(liveLine({ status: "queued", now: "Waiting for the browser" })).toBe("Waiting for the browser");
    expect(liveLine({ status: "needs", now: "Waiting for your answer" })).toBe("Waiting for your answer");
    expect(liveLine({ status: "done", now: "Done" })).toBeUndefined();
    expect(liveLine({ status: "stopped", now: "Stopped" })).toBeUndefined();
  });
});

describe("the sheet's clock", () => {
  test("an ended task's clock ticks at least every 30 s, a task at work's every second", () => {
    expect(tickEvery(false)).toBeLessThanOrEqual(30_000);
    expect(tickEvery(true)).toBe(1000);
  });
});
