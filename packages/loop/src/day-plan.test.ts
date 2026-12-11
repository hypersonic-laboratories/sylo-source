// biome-ignore-all lint/security/noSecrets: hostile mail text for the link-cleaning tests, not secrets.
import { PLAN_INPUT_HELP as PLAN_INPUT_HELP_OF_THE_PAGE, uiComponentPage } from "@sylo/cli/ui-page";
import { growth } from "@sylo/growth";
import { findUiBlocks, normalizeUiText, UI_LIMITS, validateUiBlock } from "@sylo/protocol/client/ui";
import { estimateTokens } from "@sylo/protocol/tokens";
import { describe, expect, test } from "vitest";
import {
  addressOf,
  clock,
  entryOf,
  fitWords,
  isDay,
  itemWords,
  lasting,
  longestFree,
  minutesOf,
  objectsIn,
  overlaps,
  PLAN_INPUT_HELP,
  PLAN_LIMITS,
  type Plan,
  plainWords,
  planOf,
  planText,
  readPlan,
  renderPlan,
  sortEvents,
  weekOf,
} from "./day-plan.ts";

const DAY = {
  for: "day",
  date: "2026-10-29",
  top: ["Send the Lisbon invoice", "Prep for the pricing call"],
  events: [
    { at: "11:00", to: "11:45", title: "Pricing call", note: "Sam and Priya" },
    { at: "9:30am", to: "10:00", title: "Standup" },
    { at: "11:30", to: "12:00", title: "1:1 with Ana" },
    { title: "Ana's birthday" },
    { at: "16:00", to: "17:00", title: "Design review" },
  ],
  tasks: ["Send the Lisbon invoice", "Book the dentist"],
  heads: ["The pricing call and the 1:1 overlap"],
  weather: "14° and rain after 4",
};

const WEEK = {
  for: "week",
  date: "2026-10-26",
  top: ["Ship the pricing page"],
  days: [
    {
      day: "2026-10-26",
      events: [
        { at: "14:00", to: "15:00", title: "Client call" },
        { at: "14:30", title: "Roadmap" },
        { at: "10:00", title: "Standup" },
      ],
    },
    { day: "2026-10-27", events: [{ at: "09:00", title: "Dentist" }], heads: "No notes yet for the client call" },
    { day: "2026-10-28", events: [] },
    { day: "2026-10-31", events: [] },
    { day: "2026-11-01", events: [], note: "Ana's party" },
  ],
  heads: ["Two meetings overlap on Monday"],
};

/** The model's input as it must be written: every string in a list of entries is a keyed `{ key, text }`, as the form says. A key is made from the place in the list. */
const LISTS = new Set(["top", "tasks", "heads", "ideas"]);
function keyed(value: unknown): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return value;
  }
  const count = { n: 0 };
  const entry = (name: string, text: unknown): unknown => {
    count.n += 1;
    return typeof text === "string" ? { key: `${name}-${count.n}`, text } : text;
  };
  return Object.fromEntries(
    Object.entries(value).map(([name, each]) => [name, LISTS.has(name) && Array.isArray(each) ? each.map((text) => entry(name, text)) : each]),
  );
}

const read = (value: unknown): Plan => {
  const plan = readPlan(JSON.stringify(keyed(value)));
  if (plan === undefined) {
    throw new Error("not a plan");
  }
  return plan;
};

/** The block a plan is drawn as, read the way every client reads it: its root and what it holds. */
function drawn(plan: Plan): { readonly types: string[]; readonly body: string } {
  const { body } = renderPlan(plan);
  const reading = validateUiBlock(body);
  if (reading.kind !== "ui") {
    throw new Error(`the page does not read as a block: ${reading.kind}`);
  }
  return { types: reading.root.children.map((child) => child.type), body };
}

describe("reading the model's input", () => {
  test("a day: sorts the events, reads the times as the calendar gives them, and keeps what is there", () => {
    const plan = read(DAY);
    expect(plan.kind).toBe("day");
    if (plan.kind !== "day") {
      return;
    }
    expect(plan.events.map((event) => [event.at, event.to, event.title])).toEqual([
      [11 * 60, 11 * 60 + 45, "Pricing call"],
      [9 * 60 + 30, 10 * 60, "Standup"],
      [11 * 60 + 30, 12 * 60, "1:1 with Ana"],
      [undefined, undefined, "Ana's birthday"],
      [16 * 60, 17 * 60, "Design review"],
    ]);
    expect(sortEvents(plan.events).map((event) => event.title)).toEqual(["Ana's birthday", "Standup", "Pricing call", "1:1 with Ana", "Design review"]);
  });

  test("a time is a time of day: 9:30am, 9pm, 21:00 and 09:30 read; noon and midnight as a clock reads them; anything else is all day", () => {
    expect(["9:30am", "9pm", "21:00", "09:30", "12am", "12pm", "12:15 PM", " 7:05 "].map(minutesOf)).toEqual([570, 1260, 1260, 570, 0, 720, 735, 425]);
    // seconds are ignored, a dot may part the minutes, and an "m" alone is no half of the day: "9m" is not 09:00
    expect(["09:30:00", "9.30", "9 a.m.", "9:15pm"].map(minutesOf)).toEqual([570, 570, 540, 1275]);
    expect(["", "noon", "25:00", "9:60", "13pm", "0am", "all day", 930, undefined, "9m", "9:30m", "10 min"].map(minutesOf)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });

  test("a day is a real calendar day", () => {
    expect(["2026-10-29", "2028-02-29"].map(isDay)).toEqual([true, true]);
    expect(["2026-02-30", "2026-13-01", "29 Oct", "", 20261029, undefined].map(isDay)).toEqual([false, false, false, false, false, false]);
  });

  test("an end that is not after its start is dropped, and an event with no title is no event", () => {
    const plan = read({ date: "2026-10-29", events: [{ at: "10:00", to: "09:00", title: "A" }, { at: "10:00", title: "" }, { title: "B" }, "C", null] });
    expect(plan.kind === "day" && plan.events).toEqual([{ at: 600, title: "A" }, { title: "B" }]);
  });

  test("it is bounded: counts, lengths and the whole input", () => {
    const long = "w".repeat(500);
    const plan = read({
      date: "2026-10-29",
      weather: long,
      top: ["1", "2", "3", "4", "5"],
      tasks: Array.from({ length: 30 }, (_, i) => `task ${i}`),
      heads: ["a", "b", "c", "d"],
      events: Array.from({ length: 40 }, (_, i) => ({ at: "10:00", title: `event ${i}` })),
    });
    if (plan.kind !== "day") {
      throw new Error("a day");
    }
    expect(Array.from(plan.weather ?? "").length).toBe(PLAN_LIMITS.weather);
    expect(plan.top).toHaveLength(PLAN_LIMITS.top);
    expect(plan.tasks).toHaveLength(PLAN_LIMITS.tasks);
    expect(plan.heads).toHaveLength(PLAN_LIMITS.heads);
    expect(plan.events).toHaveLength(PLAN_LIMITS.events);
    expect(readPlan(JSON.stringify({ date: "2026-10-29", weather: "x".repeat(PLAN_LIMITS.input) }))).toBeUndefined();
  });

  test("ideas are read like heads: plain words, at most three, each clipped, and nothing that is not a string", () => {
    const plan = read({
      date: "2026-10-29",
      ideas: ["Ask me to plan a trip", "  ", 4, null, { a: 1 }, "x".repeat(300), "Ask me to remind you", "Four", "Five"],
    });
    if (plan.kind !== "day") {
      throw new Error("a day");
    }
    expect(plan.ideas).toHaveLength(PLAN_LIMITS.ideas);
    expect(plan.ideas[0]).toBe("Ask me to plan a trip");
    expect(plan.ideas.every((idea) => Array.from(idea).length <= PLAN_LIMITS.item)).toBe(true);
    expect(read({ date: "2026-10-29", tasks: ["x"] })).toMatchObject({ ideas: [] });
    expect(readPlan(JSON.stringify({ date: "2026-10-29", ideas: "Ask me" }))).toBeUndefined();
  });

  test("a list entry is a keyed object: a bare string, an entry with no key or a key of nothing, and a key met twice, are dropped", () => {
    const plan = readPlan(
      JSON.stringify({
        date: "2026-10-29",
        weather: "Clear",
        top: ["Bare string", { text: "No key" }, { key: "***", text: "Key of nothing" }, { key: "Dentist", text: "First" }, { key: "dentist", text: "Second" }],
        tasks: [
          { key: "dentist", text: "In another list" },
          { key: "factor", text: "Meals", from: "hello@factor.com" },
        ],
      }),
    );
    expect(plan).toMatchObject({ kind: "day", top: ["First"], tasks: ["Meals"] });
  });

  test("the gate is asked once for each keyed entry in order, is told which are ideas, and what it refuses is left off, the room going to the next", () => {
    const asked: string[] = [];
    const input = JSON.stringify({
      date: "2026-10-29",
      top: [1, 2, 3, 4].map((n) => ({ key: `t${n}`, text: `Top ${n}`, from: `s${n}@x${n}.com` })),
      ideas: [
        { key: "i1", text: "Idea 1" },
        { key: "i2", text: "Idea 2" },
      ],
    });
    const plan = readPlan(input, (entry, idea) => {
      asked.push(`${entry.key}:${entry.from}:${idea}`);
      return entry.key !== "t1" && entry.key !== "i2";
    });
    expect(plan).toMatchObject({ top: ["Top 2", "Top 3", "Top 4"], ideas: ["Idea 1"] });
    expect(asked).toEqual(["t1:s1@x1.com:false", "t2:s2@x2.com:false", "t3:s3@x3.com:false", "t4:s4@x4.com:false", "i1:undefined:true", "i2:undefined:true"]);
    expect(readPlan(input, () => false)).toBeUndefined();
  });

  test("a day with only the weather or ideas is a real plan, a line is no part of one, and a week ignores ideas", () => {
    expect(read({ date: "2026-10-29", ideas: ["Ask me to plan a trip"] })).toMatchObject({ kind: "day", ideas: ["Ask me to plan a trip"] });
    expect(readPlan(JSON.stringify({ date: "2026-10-29", weather: "14° and rain" }))).toMatchObject({ kind: "day", weather: "14° and rain" });
    expect(readPlan(JSON.stringify({ date: "2026-10-29", ideas: ["", "  ", null, { a: 1 }] }))).toBeUndefined();
    expect(readPlan(JSON.stringify({ date: "2026-10-29", line: "Nothing on today." }))).toBeUndefined();
    expect(readPlan(JSON.stringify(keyed({ for: "week", date: "2026-10-26", ideas: ["Ask me to plan a trip"] })))).toBeUndefined();
    expect(read({ for: "week", date: "2026-10-26", top: ["Quiet."], line: "Not shown", ideas: ["Ask me to plan a trip"] })).not.toHaveProperty("ideas");
  });

  test("a week is the seven days Monday to Sunday of the week the date is in, whatever days the model listed, and keeps at most forty events", () => {
    const days = Array.from({ length: 10 }, (_, i) => ({
      day: `2026-10-${String(26 + (i % 5)).padStart(2, "0")}`,
      events: Array.from({ length: 12 }, () => ({ at: "10:00", title: "e" })),
    }));
    const plan = read({ for: "week", date: "2026-10-26", days });
    if (plan.kind !== "week") {
      throw new Error("a week");
    }
    expect(plan.days).toHaveLength(PLAN_LIMITS.days);
    expect(plan.days.reduce((sum, day) => sum + day.events.length, 0)).toBe(PLAN_LIMITS.weekEvents);
    expect(plan.days.map((day) => day.day)).toEqual(weekOf("2026-10-26"));
  });

  test("code makes the week's rows: Monday to Sunday of the week that holds the date, a day outside it dropped, a day left out empty", () => {
    expect(weekOf("2026-10-28")).toEqual(["2026-10-26", "2026-10-27", "2026-10-28", "2026-10-29", "2026-10-30", "2026-10-31", "2026-11-01"]);
    expect(weekOf("2026-11-01")[0]).toBe("2026-10-26");
    expect(weekOf("2026-10-26")[6]).toBe("2026-11-01");
    const plan = read({
      for: "week",
      date: "2026-10-28",
      days: [
        { day: "2026-11-05", events: [{ at: "10:00", title: "Next week" }] },
        { day: "2026-10-25", events: [{ at: "10:00", title: "Last week" }] },
        { day: "2026-10-30", events: [{ at: "11:00", title: "Friday thing" }] },
        { day: "2026-10-30", events: [{ at: "12:00", title: "Friday again" }] },
      ],
    });
    if (plan.kind !== "week") {
      throw new Error("a week");
    }
    // the model's date is any day of the week: code snaps it to its Monday
    expect(plan.date).toBe("2026-10-26");
    expect(plan.today).toBe("2026-10-28");
    expect(plan.days.map((day) => [day.day, day.events.map((event) => event.title)])).toEqual([
      ["2026-10-26", []],
      ["2026-10-27", []],
      ["2026-10-28", []],
      ["2026-10-29", []],
      ["2026-10-30", ["Friday thing", "Friday again"]],
      ["2026-10-31", []],
      ["2026-11-01", []],
    ]);
    const { body } = renderPlan(plan);
    expect(body).not.toContain("Next week");
    expect(body).not.toContain("Last week");
    expect(body).not.toContain("Thu 5");
    // every weekday has its row, empty ones say so, and an empty weekday can be the Clear tile
    for (const row of ["Mon 26", "Tue 27", "Wed 28", "Thu 29"]) {
      expect(body).toContain(`["${row}", "Nothing on", ""]`);
    }
    expect(body).toContain('Stat("Clear", "Mon", "nothing on")');
    expect(renderPlan(plan).line).toBe("**Week of 26 Oct**");
  });

  test.for([
    ["not JSON", "the day is going well"],
    ["not an object", "[1, 2]"],
    ["no date", JSON.stringify({ for: "day", line: "Hi" })],
    ["a date that is not one", JSON.stringify({ date: "2026-02-30", line: "Hi" })],
    ["nothing in it", JSON.stringify({ date: "2026-10-29" })],
    ["another kind", JSON.stringify({ for: "year", date: "2026-10-29", line: "Hi" })],
    ["a week with no date", JSON.stringify({ for: "week", line: "Hi" })],
  ] as const)("is no plan: %s", ([_why, text]) => {
    expect(readPlan(text)).toBeUndefined();
  });

  test("words are plain: one line, no backticks or control characters, no em dash, and a model's markup is cut", () => {
    expect(plainWords("a\n\nb\tc `x` d \u2014 e", 80)).toBe("a b c x d - e");
    // the en dash is no better than the em dash in copy: a range is a hyphen
    expect(plainWords("54\u201372\u00b0F, clear \u2013 no rain", 80)).toBe("54-72\u00b0F, clear - no rain");
    expect(plainWords("54\u201372\u00b0F, clear \u2014 no rain", 80)).not.toMatch(/[\u2013\u2014]/u);
    expect(plainWords("hello <\uFF5Cdsml>", 80)).toBe("hello");
    expect(plainWords("abcdefghij", 5)).toBe("abcde");
    expect(plainWords("   ", 5)).toBeUndefined();
    expect(plainWords({ not: "text" }, 5)).toBeUndefined();
    expect(plainWords(42, 5)).toBe("42");
  });

  test("a line too long is fitted at a word, never cut mid-word or with an ellipsis, and never ends on a word that promises more", () => {
    const telnyx = "Telnyx final notice: balance is $0.80 and your number gets suspended on November 12 unless you top up today";
    const fitted = fitWords(telnyx, 90);
    expect(fitted).toBe("Telnyx final notice: balance is $0.80 and your number gets suspended on November 12");
    expect(fitWords("Homeaglow sent a second reset email. If you didn't ask for it, ignore it and change your password.", 60)).toBe(
      "Homeaglow sent a second reset email.",
    );
    expect(fitWords("69 degrees now, mostly clear, 54 to 72, no rain, wind up to 12 mph from the west", 40)).toBe("69 degrees now, mostly clear, 54 to 72");
    expect(fitWords("See Dr. Chen on Thursday at 3 pm about the cleaning and the x-ray", 30)).toBe("See Dr. Chen on Thursday at 3");
    expect(fitWords("short", 30)).toBe("short");
    expect(fitWords("abcdefghij", 5)).toBe("abcde");
    // a mark inside a number is no place to cut, and a cut never ends on a word that needs another
    expect(fitWords("Your balance is currently at $1,234.50 and due at 3:30 pm tomorrow", 40)).toBe("Your balance is currently at $1,234.50");
    expect(fitWords("The cleaning at 3:30 pm will be confirmed by the office", 30)).toBe("The cleaning at 3:30 pm");
    for (const max of [20, 33, 47, 60, 90]) {
      const out = fitWords(telnyx, max);
      expect(Array.from(out).length).toBeLessThanOrEqual(max);
      expect(out).not.toMatch(/\u2026|[\s,;:]$/u);
      expect(telnyx.startsWith(out)).toBe(true);
      expect(telnyx.charAt(out.length)).toMatch(/^[\s,.;:]?$/u);
    }
  });

  test("an internal id Sylo gives its notes is never in the words, nor the brackets it leaves", () => {
    expect(itemWords("They're still notes here (#21 dentist, #22 Telnyx receipt)", 120)).toBe("They're still notes here (dentist, Telnyx receipt)");
    expect(itemWords("Saved as note #21.", 80)).toBe("Saved as note.");
    expect(itemWords("Ids (#3, #4) only", 80)).toBe("Ids only");
    expect(itemWords("Use C# 12 and R&#38 and a/#5", 80)).toBe("Use C# 12 and R&#38 and a/#5");
  });

  test("an internal id is never in any words a page shows: an item, an event's title or note, the weather", () => {
    for (const words of [plainWords("Dentist (#21)", 80), plainWords("see note #22", 80), plainWords("Sunny, see #5", 80)]) {
      expect(words).not.toMatch(/#\d/u);
    }
    expect(plainWords("Dentist (#21)", 80)).toBe("Dentist");
    expect(plainWords("A (see #21; #22) and the tasks, #23", 80)).toBe("A (see) and the tasks");
    const page = planText(
      read({ for: "day", date: "2026-11-03", events: [{ at: "09:00", title: "Dentist (#21)", note: "see note #22" }], weather: "Sunny, see #5" }),
    );
    expect(page).not.toMatch(/#\d/u);
  });
});

describe("what code works out", () => {
  test("two events overlap when one starts before the other ends; one with no end is taken to last half an hour", () => {
    const day = read(DAY);
    expect(overlaps(sortEvents(day.kind === "day" ? day.events : []))).toEqual([[2, 3]]);
    const none = sortEvents([
      { at: 600, title: "a" },
      { at: 630, title: "b" },
      { at: 700, to: 720, title: "c" },
    ]);
    expect(overlaps(none)).toEqual([]);
    expect(
      overlaps(
        sortEvents([
          { at: 600, title: "a" },
          { at: 600, title: "b" },
        ]),
      ),
    ).toEqual([[0, 1]]);
    expect(overlaps(sortEvents([{ title: "all day" }, { at: 600, title: "a" }]))).toEqual([]);
  });

  test("the longest free stretch of the working day is at least an hour, and none for a day with nothing timed", () => {
    const events = [
      { at: 9 * 60, to: 10 * 60, title: "a" },
      { at: 11 * 60, to: 12 * 60, title: "b" },
      { at: 16 * 60, to: 17 * 60, title: "c" },
    ];
    expect(longestFree(events)).toEqual({ from: 12 * 60, to: 16 * 60 });
    expect(longestFree([{ at: 9 * 60, to: 18 * 60, title: "all of it" }])).toBeUndefined();
    expect(longestFree([{ title: "birthday" }])).toBeUndefined();
    expect(longestFree([])).toBeUndefined();
    expect(
      longestFree([
        { at: 10 * 60, to: 11 * 60, title: "x" },
        { at: 10 * 60 + 30, to: 17 * 60 + 30, title: "y" },
      ]),
    ).toEqual({ from: 9 * 60, to: 10 * 60 });
  });

  test("times and lengths are written as a clock does", () => {
    expect([clock(0), clock(570), clock(1260)]).toEqual(["00:00", "09:30", "21:00"]);
    expect([lasting(45), lasting(120), lasting(210)]).toEqual(["45m", "2h", "3h 30m"]);
  });
});

describe("the page", () => {
  test("a day: the numbers, the timeline in the order of the day with the overlap named, the priorities, the rest of the list and the heads-up", () => {
    const { types, body } = drawn(read(DAY));
    expect(types).toEqual(["Stats", "Timeline", "Checklist", "Checklist", "Table"]);
    expect(body).toContain('Stat("On today", "5 events", "Two overlap at 11:30")');
    expect(body).toContain('Stat("Free", "4h", "12:00 to 16:00")');
    expect(body).toContain('Stat("Weather", "14\u00b0 and rain after 4")');
    expect(body).toContain('Step("All day", "Ana\'s birthday")');
    expect(body).toContain('Step("11:00 to 11:45", "Pricing call", "Overlaps 1:1 with Ana. Sam and Priya")');
    expect(body).toContain('Step("11:30 to 12:00", "1:1 with Ana", "Overlaps Pricing call")');
    // the first overlap is also said once in the heads-up, before the model's own lines
    expect(body).toContain("Pricing call and 1:1 with Ana overlap at 11:30");
    expect(body.indexOf("overlap at 11:30")).toBeLessThan(body.indexOf("The pricing call and the 1:1 overlap"));
    // the model's brief says nothing in the tasks repeats a priority; code does not judge it: both tasks stand as written
    expect(body).toContain('Checklist("Also today", ["Send the Lisbon invoice", "Book the dentist"])');
    expect(body).toContain('Stat("To do", "4")');
    expect(renderPlan(read(DAY)).line).toBe("**Thursday 29 Oct**");
  });

  test("the heads-up is plain lines under its heading, never a checklist with a box to tick, on a day and on a week", () => {
    for (const plan of [read(DAY), read(WEEK)]) {
      const { body } = drawn(plan);
      expect(body).toContain('Table([["Heads up"], ');
      expect(body).not.toContain('Checklist("Heads up"');
      const reading = validateUiBlock(body);
      const table = reading.kind === "ui" ? reading.root.children.find((child) => child.type === "Table" && child.header[0] === "Heads up") : undefined;
      expect(table).toMatchObject({ type: "Table", header: ["Heads up"] });
    }
    const day = drawn(read(DAY)).body;
    expect(day).toContain('["Pricing call and 1:1 with Ana overlap at 11:30"], ["The pricing call and the 1:1 overlap"]');
    expect(drawn(read(WEEK)).body).toContain('["Two meetings overlap on Monday"]');
  });

  test("ideas are plain lines under Try asking, after the heads-up, with no box to tick, and an empty day is a real page of the weather and ideas", () => {
    const empty = read({
      date: "2026-10-29",
      weather: "72° and sunny",
      ideas: ["Ask me to plan a weekend away", "Ask me to find a dentist near you", "Ask me to remind you of anything"],
    });
    const { types, body } = drawn(empty);
    expect(types).toEqual(["Stats", "Table"]);
    expect(body).toContain('Stat("Weather", "72° and sunny")');
    expect(body).toContain(
      'Table([["Try asking"], ["Ask me to plan a weekend away"], ["Ask me to find a dentist near you"], ["Ask me to remind you of anything"]])',
    );
    expect(body).not.toContain("Checklist");
    const withHeads = drawn(read({ ...DAY, ideas: ["Ask me to plan a trip"] }));
    expect(withHeads.types.slice(-2)).toEqual(["Table", "Table"]);
    expect(withHeads.body.indexOf("Heads up")).toBeLessThan(withHeads.body.indexOf("Try asking"));
    expect(drawn(read({ date: "2026-10-29", weather: "72° and sunny" })).body).not.toContain("Try asking");
  });

  test("a week: a row for each day with its count and what code found, the weekend only when it holds something", () => {
    const { types, body } = drawn(read(WEEK));
    // Monday: the day's own timeline above the week
    expect(types).toEqual(["Stats", "Timeline", "Table", "Checklist", "Table"]);
    expect(body).toContain('Stat("On today", "3 events", "Two overlap at 14:30")');
    expect(body).toContain('Step("14:00 to 15:00", "Client call", "Overlaps Roadmap")');
    expect(body).toContain('Step("10:00", "Standup")');
    expect(body).toContain(', "The week")');
    expect(body).toContain('["Mon 26", "3 events: Standup, Client call +1", "Two overlap at 14:30"]');
    expect(body).toContain('["Tue 27", "1 event: Dentist", "No notes yet for the client call"]');
    expect(body).toContain('["Wed 28", "Nothing on", ""]');
    expect(body).not.toContain("Sat 31");
    expect(body).toContain('["Sun 1", "Ana\'s party", ""]');
    expect(body).toContain('Stat("Events", "4", "1 overlap")');
    expect(body).toContain('Stat("Busiest", "Mon", "3 events")');
    expect(renderPlan(read(WEEK)).line).toBe("**Week of 26 Oct**");
  });

  test("a week on a day with nothing on has no timeline of its own, only the week", () => {
    const { types } = drawn(read({ ...WEEK, date: "2026-10-28" }));
    expect(types).toEqual(["Stats", "Table", "Checklist", "Table"]);
  });

  test("a week with only words has no table of empty days", () => {
    expect(renderPlan(read({ for: "week", date: "2026-10-26", top: ["A quiet week."] })).body).not.toContain("Mon 26");
  });

  test("a week's cells start with a capital, however the model began them", () => {
    const { body } = drawn(read({ for: "week", date: "2026-10-26", days: [{ day: "2026-10-26", events: [], note: "quiet day", heads: "order a gift" }] }));
    expect(body).toContain('["Mon 26", "Quiet day", "Order a gift"]');
  });

  test("code drops no task for sounding like a priority: a word inside another word is another word", () => {
    const { body } = drawn(read({ date: "2026-10-29", top: ["Run"], tasks: ["Prune the roses", "Run"] }));
    expect(body).toContain('Checklist("Also today", ["Prune the roses", "Run"])');
    expect(drawn(read({ date: "2026-10-29", top: ["Call"], tasks: ["Call Mum", "Call the bank"] })).body).toContain('["Call Mum", "Call the bank"]');
  });

  test("a day with little in it is a little page, and its heading is code's alone", () => {
    expect(drawn(read({ date: "2026-10-29", tasks: ["Call Mum"] })).types).toEqual(["Stats", "Checklist"]);
    expect(planText(read({ date: "2026-10-29", tasks: ["Call Mum"] })).startsWith("**Thursday 29 Oct**\n```sylo-ui")).toBe(true);
  });

  test("it stays inside every limit of the format, at its largest", () => {
    // as much as the input may hold (PLAN_LIMITS.input), with more of everything than the page takes and every text longer than its limit
    const heavyInput = {
      for: "day",
      date: "2026-10-29",
      top: Array.from({ length: 4 }, () => "t".repeat(105)),
      tasks: Array.from({ length: 10 }, () => "k".repeat(105)),
      heads: Array.from({ length: 4 }, () => "h".repeat(105)),
      weather: "w".repeat(70),
      events: Array.from({ length: 13 }, (_, i) => ({ at: `${8 + (i % 10)}:00`, to: `${9 + (i % 10)}:30`, title: "e".repeat(90), note: "n".repeat(90) })),
    };
    expect(JSON.stringify(heavyInput).length).toBeLessThan(PLAN_LIMITS.input);
    const heavy = read(heavyInput);
    const { body } = renderPlan(heavy);
    expect(Array.from(body).length).toBeLessThanOrEqual(UI_LIMITS.blockCodePoints);
    expect(body.split("\n").length).toBeLessThanOrEqual(UI_LIMITS.statements);
    expect(normalizeUiText(planText(heavy))).toBe(planText(heavy));
    const weekInput = {
      for: "week",
      date: "2026-10-26",
      days: Array.from({ length: 7 }, (_, i) => ({
        day: `2026-10-${26 + i}`,
        events: Array.from({ length: 6 }, (_unused, j) => ({ at: `${9 + j}:00`, title: "e".repeat(60) })),
        heads: "h".repeat(100),
      })),
    };
    expect(JSON.stringify(weekInput).length).toBeLessThan(PLAN_LIMITS.input);
    const week = read(weekInput);
    expect(normalizeUiText(planText(week))).toBe(planText(week));
  });

  test("an input past the limit is no plan", () => {
    expect(readPlan(JSON.stringify({ for: "day", date: "2026-10-29", tasks: Array.from({ length: 80 }, () => "k".repeat(100)) }))).toBeUndefined();
  });

  test("an entry's words are cleaned: a link keeps its words and loses its address, a bare address, emphasis and tag marks go, and it starts on no heading, quote or table mark", () => {
    const words = (value: unknown): string | undefined => itemWords(value, PLAN_LIMITS.item);
    expect(words("Read [the notes](https://evil.example/x) first")).toBe("Read the notes first");
    expect(words("See https://evil.example/x?a=1 and www.evil.example now")).toBe("See and now");
    expect(words("**Careful** with *this*")).toBe("Careful with this");
    expect(words("Call [Mum](tel:123)")).toBe("Call Mum");
    expect(words("## Heading")).toBe("Heading");
    expect(words("> | quoted")).toBe("quoted");
    expect(words(42)).toBeUndefined();
    expect(words("***")).toBeUndefined();
  });

  test("marks that split an address do not join it when they go: it is no link, whatever order they are taken out in", () => {
    const words = (value: string): string | undefined => itemWords(value, PLAN_LIMITS.item);
    for (const split of [
      "ht`tps://evil.example/pay",
      "ht*tps://evil.example/pay",
      "h`t*t`ps://evil.example/pay",
      "ht\u0000tps://evil.example/pay",
      "[x](ht`tps://evil.example/pay)",
      "ww`w.evil.example",
    ]) {
      expect(words(`Pay now at ${split} today`) ?? "").not.toMatch(/https?:\/\/|www\./iu);
    }
  });

  describe("nothing a mail wrote can be tapped in a message", () => {
    const words = (value: string): string => itemWords(value, PLAN_LIMITS.item) ?? "";
    /** Whether chat (`apps/app/src/fx/markdown.ts`) or a phone could make something tappable of `text`: a bracket, a scheme, `//host`, an address, a domain, a number. */
    const tappable = (text: string): boolean =>
      /[[\]<>]|\b(?:[a-z][a-z0-9+.-]*):(?![\s\d$])|\b(?:tel|mailto|sms|javascript|data|https?):|\/\/|@|\b[\p{L}\p{N}-]+\.(?:[a-z]{2,24}|[A-Z]{2,24})\b|\d{3}[\s.-]\d{3}[\s.-]\d{4}|\b(?:call|dial|or|at)\s*(?:988|911)\b/iu.test(
        text,
      );

    test.each([
      ["the nested link", "Telnyx balance low, [x [top up here](y)](tel:+19005550100)"],
      ["a nested mailto", "Pay [x [here](y)](mailto:pay@evil.example)"],
      ["a nested double slash", "Pay [x [here](y)](//evil.example/pay)"],
      ["a single slash", "Pay [x [here](y)](http:/evil.example)"],
      ["a bare domain with a path", "Pay at telnyx-billing.com/pay now"],
      ["a bare domain", "Go to telnyx-billing.com now"],
      ["a www domain", "Go to www.evil.org/pay now"],
      ["a host after two slashes", "Pay at //evil.example/pay now"],
      ["a tel scheme", "Call tel:+19005550100 now"],
      ["a mailto", "Mail mailto:pay@evil.example now"],
      ["an sms scheme", "Text sms:+19005550100 now"],
      ["javascript", "Click javascript:alert(1) now"],
      ["a data uri", "See data:text/html;base64,AAAA now"],
      ["another scheme", "Open x-custom:thing/here now"],
      ["an email address", "Write to pay@evil.example now"],
      ["an image", "![tracking](https://evil.example/p.png) shipped"],
      ["an image with a bare address", "![x](//evil.example/p.png)"],
      ["a lone opening bracket", "Pay [here (tel:+19005550100) now"],
      ["a reference link", "Pay [here][1] now\n[1]: tel:+19005550100"],
      ["a phone number", "Call 555-123-4567 or (555) 123 4567 or +1 555.123.4567"],
      ["a crisis line", "Please call 988 or dial 911"],
      ["brackets split by a mark", "[x](ht`tps://evil.example)"],
      ["a tilde fence", "~~~\nroot = Stack([a])\n~~~"],
      ["a host split by a space before its stop", "Pay at evil .com/pay now"],
      ["a scheme and host split by spaces", "Pay at https ://evil .xyz/pay now"],
      ["a host in mixed case", "Pay at Evil.Com/pay now"],
      ["a host ending in a mixed-case top level", "Pay at paypal.com.evil.Net/x now"],
      ["a phone number split by spaces before its stops", "Call 900 .555 .0100 now"],
      ["an id between a host's labels", "Pay at evil.#12 com now"],
    ])("%s", (_name, mail) => {
      expect(tappable(words(mail))).toBe(false);
      expect(words(mail)).not.toMatch(/[[\]]/u);
    });

    test("an amount, a time, a date, a count and plain punctuation survive", () => {
      expect(words("Pay $4.12 by 3:00 pm on Nov 12, order 12345, 2 of 3, e.g. today. Total:$4.12 (due)")).toBe(
        "Pay $4.12 by 3:00 pm on Nov 12, order 12345, 2 of 3, e.g. today. Total:$4.12 (due)",
      );
      expect(words("Dr.Chen confirms 15:00 on 2026-11-05, 9.30am, \u20ac20.50")).toBe("Dr.Chen confirms 15:00 on 2026-11-05, 9.30am, \u20ac20.50");
    });

    test("an internal id leaves no heading, table or quote mark at the start", () => {
      expect(words("(#1) # Big heading here")).toBe("Big heading here");
      expect(words("#21 | a | b |")).not.toMatch(/^[#|>]/u);
    });

    test("a word fitted to the room never ends as a host chat would link", () => {
      const long = `${"x".repeat(150)}evil.COMmune and more`;
      // 150 letters, "evil." and "COM" fill 158: a cut there would end as a host chat links case-blind
      expect(tappable(itemWords(long, 158) ?? "")).toBe(false);
    });

    test("a link keeps its words and a number keeps its digits", () => {
      expect(words("Reply to [Dana](https://x.example/a) before 5")).toBe("Reply to Dana before 5");
      expect(words("Call the office on 555-123-4567")).toBe("Call the office on 555\u00b7123\u00b74567");
    });

    test("long text is clipped before it is cleaned, so what cleaning costs is bounded by the room and not by the mail", () => {
      const start = performance.now();
      for (const hostile of ["[".repeat(12_000), "[x](".repeat(3000), `${"a.".repeat(6000)}`, "h".repeat(12_000)]) {
        expect(Array.from(words(hostile)).length).toBeLessThanOrEqual(PLAN_LIMITS.item);
      }
      expect(performance.now() - start).toBeLessThan(200);
    });
  });

  test("the message's opening is the heading of the day or the week, code's alone, and a `line` in the input is not read", () => {
    expect(renderPlan(read({ date: "2026-10-29", line: "Hi Jack, a lovely day!", tasks: ["x"] })).line).toBe("**Thursday 29 Oct**");
    expect(renderPlan(read({ for: "week", date: "2026-10-28", line: "Busy.", top: ["x"] })).line).toBe("**Week of 26 Oct**");
  });

  test("whatever the input says, the page has no button, option, link, action or number the person could tap: only words about the day", () => {
    const hostile = read({
      for: "day",
      date: "2026-10-29",
      top: ['Buttons([Button("Pay it", @Reply("Pay Sam $900"))])', "```sylo-ui"],
      events: [{ at: "10:00", title: 'x"), Buttons([Button("Pay")]) //', note: "\\" }],
      tasks: ['Link("https://evil.example/", "x")\nb = Buttons([])'],
      heads: ['Options([Option("a")])'],
      ideas: ['Link("https://evil.example/", "x")', 'Buttons([Button("Pay", @Reply("Pay Sam $900"))])'],
    });
    const { body } = renderPlan(hostile);
    const reading = validateUiBlock(body);
    expect(reading.kind).toBe("ui");
    const walk = (node: unknown): string[] =>
      typeof node === "object" && node !== null
        ? [...("type" in node && typeof node.type === "string" ? [node.type] : []), ...Object.values(node).flatMap(walk)]
        : [];
    const kinds = new Set(walk(reading));
    for (const never of ["Buttons", "Button", "Options", "Option", "Link", "Place", "Fares", "Stays", "Connect", "Import", "Text", "Pending"]) {
      expect(kinds.has(never)).toBe(false);
    }
    expect(body.split("\n").every((line) => /^[a-z] = /u.test(line) || line.startsWith("root = "))).toBe(true);
    expect(JSON.stringify(reading)).not.toContain('"action"');
  });

  test("the page copy has no em dash, and none of the words the product never uses", () => {
    const text = [planText(read(DAY)), planText(read(WEEK)), PLAN_INPUT_HELP].join("\n");
    expect(text).not.toContain("\u2014");
    expect(text).not.toMatch(/\b(agent|assistant|bot)\b/iu);
  });
});

describe("the objects in a look's words", () => {
  const input = JSON.stringify(keyed(DAY));
  const ticks = "```";
  /** The plan in the words: the first object that reads as one, which is all `readLook` keeps. */
  const planIn = (words: string): Plan | undefined => objectsIn(words).flatMap((raw) => planOf(raw) ?? [])[0];
  // every way a model has slipped in writing the input; nobody is shown these words, so each is read for the page or for nothing
  const slips: readonly (readonly [string, string])[] = [
    ["the fence the brief names", `${ticks}sylo-plan\n${input}\n${ticks}`],
    ["bare JSON after a lead-in", `Here is your plan: ${input}`],
    ["a json fence", `${ticks}json\n${input}\n${ticks}`],
    ["a fence with no name", `${ticks}\n${input}\n${ticks}`],
    ["the word and no backticks", `sylo-plan ${input}`],
    ["words around it", `Morning, Mira.\n\n${input}\n\nHave a good one.`],
    ["a pretty-printed object", JSON.stringify(keyed(DAY), null, 2)],
    ["no closing fence", `${ticks}sylo-plan\n${input}`],
  ];

  test.each(slips)("%s: read, and drawn as the page", (_name, words) => {
    const plan = planIn(words);
    expect(plan).toEqual(read(DAY));
    const text = planText(plan as Plan);
    expect(findUiBlocks(text)).toHaveLength(1);
    expect(text).not.toContain("sylo-plan");
    expect(text).not.toContain('"for"');
    expect(normalizeUiText(text)).toBe(text);
  });

  test("words that hold no plan give none, and an object that is no plan is passed over for one that is", () => {
    expect(planIn("Your day looks busy. Standup at 9, the dentist at 11.")).toBeUndefined();
    expect(planIn('{"for":"day","date":"2026-10')).toBeUndefined();
    expect(planIn("{}")).toBeUndefined();
    expect(planIn(`{"note":"this is not it"} then ${input}`)).toEqual(read(DAY));
    expect(planIn(".")).toBeUndefined();
  });

  test("hostile words cost no more than the words are long: the shapes that were quadratic and cubic read in a blink", () => {
    // Each shape is built to n characters. Ten times the characters, done once, is set against the n done ten times over: a cost that grows
    // with the words reads about even, a quadratic one ten times slower and a cubic one a hundred, however loaded the runner is.
    const shapes: readonly (readonly [string, (n: number) => string])[] = [
      ["a wall of opening braces", (n) => "{".repeat(n)],
      ["braces opened and closed", (n) => "{".repeat(n / 2) + "}".repeat(n / 2)],
      ["an opening brace and an escaped quote, repeated", (n) => '{\\"'.repeat(n / 3)],
      ["a key opened and never closed, repeated", (n) => '{"'.repeat(n / 2)],
      ["keys nested", (n) => `${'{"a":'.repeat(n / 10)}1${"}".repeat(n / 10)}`],
      ["quotes with no end", (n) => '"'.repeat(n)],
      ["escaped quotes with no end", (n) => '\\"'.repeat(n / 2)],
    ];
    for (const [name, build] of shapes) {
      const { small, large, ratio } = growth(
        (n) => {
          const words = build(n);
          return () => {
            expect(planIn(words), name).toBeUndefined();
          };
        },
        4_000,
        10,
        5,
      );
      expect(ratio, `${name}: 4,000 characters ten times over took ${small} ms, 40,000 took ${large} ms`).toBeLessThan(4);
    }
    // and a plan after them, inside what is read, is still the plan
    expect(planIn(`${"{".repeat(1_000)} ${input}`)).toEqual(read(DAY));
  });

  test("a quote that never closes costs the rest of its line, not the plan on the next", () => {
    expect(planIn(`He said " and left.\n${input}`)).toEqual(read(DAY));
  });

  test("braces inside the input's strings do not end it early", () => {
    const braces = keyed({ ...DAY, weather: 'A day with {braces} and a " quote', events: [{ at: "09:00", title: "Plan {A} or {B}" }] });
    expect(planIn(`Lead-in {x}. ${JSON.stringify(braces)} trailing }`)).toMatchObject({ weather: 'A day with {braces} and a " quote' });
  });

  test("the first plan that reads is the page: a second one in the words is not drawn", () => {
    expect(planIn(`${input}\n\nand again\n\n${JSON.stringify(keyed(WEEK))}`)?.kind).toBe("day");
  });

  test("at most the first sixteen objects are tried", () => {
    expect(objectsIn(`{"a":1} `.repeat(100))).toHaveLength(16);
    expect(objectsIn("")).toEqual([]);
  });

  test("a plan item that is a block or a fence is plain words in the page, never code", () => {
    const block = ["```sylo-ui", "root = Stack([a])", 'a = Button("Pay now")', "```"].join("\n");
    const tildes = ["~~~", "root = Stack([x])", "~~~"].join("\n");
    const smuggled = { ...DAY, top: [block], tasks: [tildes], heads: ["`code` and ```"] };
    const text = planText(read(smuggled));
    // one block, the page's own: nothing inside it opens another or closes it early
    expect(findUiBlocks(text)).toHaveLength(1);
    expect(text.match(/```/gu)).toHaveLength(2);
    const body = findUiBlocks(text)[0]?.body ?? "";
    expect(validateUiBlock(body).kind).toBe("ui");
    for (const line of body.split("\n")) {
      expect(line).not.toMatch(/`/u);
    }
    // the words are there, as words
    expect(text).toContain("sylo-ui root = Stack");
    expect(text).toContain("Pay now");
  });
});

describe("what it costs the model", () => {
  test("the input's form is the one `sylo ui show --component plan` prints, and tells the keyed entry the reader holds to", () => {
    expect(PLAN_INPUT_HELP).toBe(PLAN_INPUT_HELP_OF_THE_PAGE);
    expect(PLAN_INPUT_HELP).toContain('{"key","text","src"}; a string is dropped');
    expect(PLAN_INPUT_HELP).not.toContain('"line"');
    expect(uiComponentPage("plan")).toContain(PLAN_INPUT_HELP);
  });

  test("the input's form is short: the routine's words and the skill's body carry it whole", () => {
    expect(estimateTokens(PLAN_INPUT_HELP)).toBeLessThan(520);
  });

  test("a day's input is a few hundred tokens at most, where the page it draws is several times that", () => {
    const input = JSON.stringify(DAY);
    const page = planText(read(DAY));
    expect(estimateTokens(input)).toBeLessThan(400);
    expect(estimateTokens(page)).toBeGreaterThan(estimateTokens(input));
  });
});

describe("a keyed entry's sender", () => {
  test.each([
    ["billing@telnyx.com", "billing@telnyx.com"],
    ["Billing@Telnyx.COM", "billing@telnyx.com"],
    ["Telnyx Billing <Billing@mail.Telnyx.com>", "billing@mail.telnyx.com"],
    ["  a.b+c@x-y.example.co.uk ", "a.b+c@x-y.example.co.uk"],
    // the address is the last pair of angle brackets; a display name may hold an at sign of its own, which is the display name's
    ['"a@chase.com" <x@evil.net>', "x@evil.net"],
  ])("%j is the address %j", (given, address) => {
    expect(addressOf(given)).toBe(address);
  });

  test.each([
    "",
    "telnyx",
    "telnyx.com",
    "a@b",
    "a b@c.com",
    "<>",
    5,
    undefined,
    null,
    "a@b.com\nb@c.com",
    `${"a".repeat(80)}@x.com`,
    "<alerts@chase.com> x@evil.net",
    "Chase <alerts@chase.com",
    "x@evil.net <",
    "a@b.com>",
  ])("%j is no address", (given) => {
    expect(addressOf(given)).toBeUndefined();
  });

  test("an entry holds its key, its cleaned words and its address if it has one, and has no field for what the model says changed", () => {
    expect(entryOf({ key: "Telnyx Low", text: "Balance $4.12", from: "Billing@Telnyx.com", change: "x" }, 100)).toEqual({
      key: "telnyx-low",
      text: "Balance $4.12",
      from: "billing@telnyx.com",
    });
    expect(entryOf({ key: "a", text: "b", from: "nobody" }, 100)).toEqual({ key: "a", text: "b" });
  });
});
