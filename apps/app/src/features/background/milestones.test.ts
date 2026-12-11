import { describe, expect, test } from "vitest";
import { activitiesOf } from "./activity";
import { digestOf, echoes, focusOf, goingOn, headLiveWords, type Line, workLines } from "./milestones";
import type { Task, TaskStep } from "./task";

const step = (id: string, label: string, at: number, over: Partial<TaskStep> = {}): TaskStep => ({ id, label, at, state: "done", ...over });

const task = (over: Partial<Task>): Task => ({
  id: "r",
  title: "Standing desks",
  emoji: "🔎",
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

const lines = (steps: TaskStep[]) => workLines(activitiesOf(steps));
const search = (n: number, at = n * 1000) => step(`s${n}`, `I’m searching the web for “q${n}”`, at, { kind: "search" });
const read = (n: number, at = n * 1000) => step(`r${n}`, `I’m reading site${n}.com`, at, { kind: "read", site: `site${n}.com` });

const text = (out: readonly Line[]) => out.map((l) => (l.kind === "work" ? l.text : ""));
const sum = (n: number) => step(`m${n}`, "Work out a sum", n * 1000, { kind: "other" });
const mail = (id: string, at: number, state: TaskStep["state"] = "done") =>
  step(id, "Search your email and list the messages found", at, { kind: "other", state, detail: "invoice OR bill OR payment due" });
const calendarFail = (at: number) => step("cal", "Look at your calendar", at, { kind: "other", state: "failed" });

/** Shaped like the bike-shops task: over 30 steps, sums, searches and reads interleaved, one search that failed. */
const bike = (): TaskStep[] => {
  const out: TaskStep[] = [];
  let n = 0;
  const at = () => 1000 * ++n;
  for (let i = 0; i < 24; i++) {
    out.push(step(`s${i}`, `I’m searching the web for “bike shop ${i}”`, at(), { kind: "search", state: i === 7 ? "failed" : "done" }));
    if (i % 6 === 0) out.push(step(`m${i}`, "Work out a sum", at(), { kind: "other" }));
    if (i % 8 === 0) out.push(step(`r${i}`, `I’m reading shop${i}.com`, at(), { kind: "read", site: `shop${i}.com` }));
  }
  out.push(step("m-last", "Work out a sum", at(), { kind: "other" }), step("m-last2", "Work out a sum", at(), { kind: "other" }));
  return out;
};

describe("merging steps of one kind across a task", () => {
  test("searching and reading are one line with a count of each and its sources, even interleaved with other steps", () => {
    const out = lines([search(1), search(2), read(3), step("m", "I’m opening your notes", 3500, { kind: "memory" }), read(4), read(5), search(6), read(7)]);
    expect(text(out)).toEqual(["Searched the web 3 times · read 4 pages", "Opening your notes"]);
    expect(out[0]).toMatchObject({ sweep: true, state: "done", sources: ["site3.com", "site4.com", "site5.com", "site7.com"] });
  });

  test("a single search or read stays the step as recorded, with no chips", () => {
    expect(lines([read(1)])[0]).toMatchObject({ sweep: false, text: "Reading site1.com" });
  });

  test("steps with the same words are one line wherever they were, and no step is judged by its words to be a sum", () => {
    const out = lines([sum(1), search(2), sum(3), sum(4), read(5), sum(6), sum(7), sum(8)]);
    expect(text(out)).toEqual(["Work out a sum · 6 times", "Searched the web once · read 1 page"]);
    expect(text(lines([sum(1)]))).toEqual(["Work out a sum"]);
  });

  test("a failed search folds into the web line instead of standing alone", () => {
    const bad = step("bad", "I’m searching the web for “nothing”", 3000, { kind: "search", state: "failed" });
    const out = lines([search(1), search(2), bad, search(4)]);
    expect(text(out)).toEqual(["Searched the web 3 times · 1 didn’t work"]);
    expect(out[0]).toMatchObject({ state: "done", failed: 1 });
  });

  test("when every try of a kind failed the line says so in a person’s words, with no query", () => {
    const bad = (id: string, at: number) => step(id, "I’m searching the web for “secret query”", at, { kind: "search", state: "failed" });
    expect(text(lines([bad("a", 1000), bad("b", 2000), bad("c", 3000)]))).toEqual(["Couldn’t search the web (3 tries)"]);
  });

  test("the same step that failed twice, split by another failure, is one line in a person’s words", () => {
    const out = lines([mail("a", 1000, "failed"), calendarFail(2000), mail("b", 3000, "failed")]);
    expect(text(out)).toEqual(["Couldn’t search your email (2 tries)", "Couldn’t look at your calendar"]);
    for (const l of out) {
      expect(l).toMatchObject({ state: "failed" });
      expect(l.kind === "work" && l.detail).toBeFalsy();
      expect(l.kind === "work" && l.text).not.toMatch(/Didn|invoice|list the messages/);
    }
  });

  test("a failed step that carries a query or a page is said without it", () => {
    expect(text(lines([step("a", "Search “standing desks”", 1000, { kind: "other", state: "failed" })]))).toEqual(["Couldn’t search"]);
  });

  test("a gerund step that failed reads as what went wrong", () => {
    expect(text(lines([step("a", "Checking your calendar", 1000, { kind: "other", state: "failed" })]))).toEqual([
      "Something went wrong while checking your calendar",
    ]);
  });

  test("a repeated step is one line with a count; one that failed among others folds in", () => {
    const open = (id: string, at: number, state: TaskStep["state"] = "done") => step(id, "Opening your notes", at, { kind: "memory", state });
    expect(text(lines([open("a", 1000), open("b", 2000), open("c", 3000, "failed")]))).toEqual(["Opening your notes · 3 times · 1 didn’t work"]);
  });

  test("a stopped step says Stopped, and a step still going keeps the line running", () => {
    const [stopped] = lines([step("b", "I was on a page", 2000, { kind: "other", state: "declined" })]);
    expect(stopped).toMatchObject({ state: "declined" });
    const [l] = lines([search(1), step("r", "I’m reading live.com", 2000, { kind: "read", state: "running" })]);
    expect(l).toMatchObject({ state: "running" });
  });

  test("the bike task’s steps open to two lines, every step still counted", () => {
    const steps = bike();
    expect(steps.length).toBeGreaterThan(30);
    const d = digestOf(task({ steps, endedAt: 99_000 }));
    expect(d.steps).toBe(steps.length);
    expect(text(d.lines)).toEqual(["Searched the web 23 times · read 3 pages · 1 didn’t work", "Work out a sum · 6 times"]);
  });

  test("the bills task’s two failed email searches, split by a calendar failure, are two lines", () => {
    const d = digestOf(task({ steps: [mail("a", 1000, "failed"), calendarFail(2000), mail("b", 3000, "failed")], endedAt: 9000 }));
    expect(text(d.lines)).toEqual(["Couldn’t search your email (2 tries)", "Couldn’t look at your calendar"]);
    expect(d.failed).toBe(3);
  });

  test("steps merge across what was said to the run, at the first place they happened", () => {
    const d = digestOf(task({ steps: [search(1), search(2), step("m", "Only the cheap ones", 2500, { kind: "steer" }), search(3), search(4)] }));
    expect(d.lines.map((l) => (l.kind === "moment" ? `moment:${l.from}` : l.kind))).toEqual(["work", "moment:you"]);
    expect(text(d.lines.filter((l) => l.kind === "work"))).toEqual(["Searched the web 4 times"]);
  });
});

describe("what a task at work is on", () => {
  const running = (steps: TaskStep[]) => digestOf(task({ status: "running", steps })).lines;

  test("the latest line of work is on, as going on, whatever its words are", () => {
    const ls = running([search(1), search(2), search(3), sum(4), step("m", "Work out a sum", 5000, { kind: "other", state: "running" })]);
    expect(focusOf(ls)?.words).toBe("Work out a sum · 2 times");
  });

  test("it names the latest milestone, not the first", () => {
    expect(focusOf(running([search(1), step("n", "Opening your notes", 2000, { kind: "memory" }), sum(3)]))?.words).toBe("Work out a sum");
  });

  test("the line under a running task’s title is the task's own words, said as going on, and none is skipped for what it says", () => {
    const t = task({
      status: "running",
      now: "Work out a sum",
      steps: [search(1), search(2), step("m", "Work out a sum", 3000, { kind: "other", state: "running" })],
    });
    expect(headLiveWords(t, t.now)).toBe(t.now);
    const keeping = task({
      status: "running",
      now: "Opened your notes",
      steps: [search(1), step("p", "Opened your notes", 2000, { kind: "memory", state: "running" })],
    });
    expect(headLiveWords(keeping, keeping.now)).toBe("Opening your notes");
    expect(headLiveWords(task({ status: "done", now: "Done" }), "Done")).toBe("Done");
  });
});

describe("the digest of a task", () => {
  test("the message a done task closed with is the result, first, and not a line of the story; the handoff is the first line", () => {
    const text = "You don’t need a visa.";
    const d = digestOf(
      task({ brief: "Check the visa", result: text, endedAt: 9000, steps: [step("1", "I opened a page", 2000)], wrote: [{ id: "w", at: 3000, text }] }),
    );
    expect(d.result).toEqual({ text, at: 3000 });
    expect(d.lines.map((l) => (l.kind === "moment" ? `moment:${l.from}` : l.kind))).toEqual(["moment:brief", "work"]);
  });

  test("a message it wrote on the way is a line; the one it closed with is not", () => {
    const d = digestOf(
      task({
        result: "Done.",
        steps: [step("1", "I opened a page", 2000)],
        wrote: [
          { id: "w", at: 1500, text: "Looking now." },
          { id: "z", at: 3000, text: "Done." },
        ],
      }),
    );
    expect(d.lines.filter((l) => l.kind === "moment").map((l) => (l.kind === "moment" ? l.from : ""))).toEqual(["back"]);
    expect(d.result?.text).toBe("Done.");
  });

  test("an empty result is none, and an earlier message with the same words as the closing one stays a line", () => {
    expect(digestOf(task({ result: "", summary: "", endedAt: 9000, steps: [step("1", "I opened a page", 2000)] })).result).toBeUndefined();
    const d = digestOf(
      task({
        result: "Done.",
        steps: [step("1", "I opened a page", 2000)],
        wrote: [
          { id: "a", at: 1500, text: "Done." },
          { id: "b", at: 3000, text: "Done." },
        ],
      }),
    );
    expect(d.result).toEqual({ text: "Done.", at: 3000 });
    expect(d.lines.filter((l) => l.kind === "moment" && l.from === "back")).toHaveLength(1);
  });

  test("a task that is not done has no result: what it wrote stays a line", () => {
    const d = digestOf(task({ status: "stopped", steps: [step("1", "I opened a page", 2000)], wrote: [{ id: "w", at: 3000, text: "Stopping here." }] }));
    expect(d.result).toBeUndefined();
    expect(d.lines.at(-1)).toMatchObject({ kind: "moment", from: "back" });
  });

  test("it counts every step, and how many did not work, however they merge", () => {
    const d = digestOf(
      task({
        steps: [
          search(1),
          read(2),
          read(3),
          step("x", "I tried", 4000, { kind: "other", state: "failed" }),
          step("y", "I tried", 5000, { kind: "other", state: "failed" }),
        ],
      }),
    );
    expect(d).toMatchObject({ steps: 5, failed: 2 });
    expect(d.lines).toHaveLength(2);
  });
});

describe("polish", () => {
  test("a card that every sentence of the lede and the paragraph already says is an echo; one with a sentence of its own is not", () => {
    expect(
      echoes("Not connected, so I couldn’t find them. I’ll pull them in once it is.", [
        "Not connected, so I couldn’t find them",
        "I’ll pull them in once it is.",
      ]),
    ).toBe(true);
    expect(echoes("Connect it in Settings. Not connected, so I couldn’t find them.", ["Not connected, so I couldn’t find them"])).toBe(false);
    expect(echoes("Different news. Another fact entirely.", ["Not connected"])).toBe(false);
  });
  test("a sentence with a figure, a time or a detail of its own is never taken for the lede", () => {
    expect(echoes("Your table is booked for Friday at 7pm for two.", ["Your table is booked for Friday at 8pm for two"])).toBe(false);
    expect(echoes("The fare is $450 on March 3.", ["The fare is $540 on March 3"])).toBe(false);
    expect(echoes("Flight booked for Monday; confirmation is ABC123.", ["Flight booked for Tuesday"])).toBe(false);
    expect(echoes("Done.", ["Nothing is done yet, I know"])).toBe(false);
    expect(echoes("The fare is $450 on March 3, as I found it.", ["The fare is $450 on March 3"])).toBe(false);
    expect(echoes("The fare is $450 on March 3.", ["The fare is $450 on March 3, as I found it."])).toBe(true);
  });
  test("a step beside a spinner is said as going on", () => {
    expect(goingOn("Opened museumca.org")).toBe("Opening museumca.org");
    expect(goingOn("Read the menu")).toBe("Reading the menu");
    expect(goingOn("Checking prices")).toBe("Checking prices");
    expect(headLiveWords(task({ status: "running", now: "Opened museumca.org" }), "Opened museumca.org")).toBe("Opening museumca.org");
  });
});
