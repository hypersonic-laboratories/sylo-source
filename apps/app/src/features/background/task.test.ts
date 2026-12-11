import { describe, expect, test } from "vitest";

import type { EndedRun, GoingRun, RunBook, WrittenBy } from "../things/runs";
import { closingOf } from "./head-words";
import { groupWords, NO_TASKS, SIGNIN_WORDS, shown, span, statusWords, type Task, taskFromDetail, taskIn, tasksIn } from "./task";

const NONE: WrittenBy = new Map();
const CHATS = new Map([["side-1", "Gift for Mom"]]);

const going = (over: Partial<GoingRun> & Pick<GoingRun, "runId">): GoingRun => ({
  title: "find flights to Lisbon",
  startedAt: 1000,
  beats: [{ at: 1000, state: "running" }],
  thread: null,
  state: "running",
  stop: { kind: "none" },
  ...over,
});
const ended = (over: Partial<EndedRun> & Pick<EndedRun, "runId">): EndedRun => ({
  title: "find flights to Lisbon",
  startedAt: 1000,
  beats: [{ at: 1000, state: "running" }],
  thread: null,
  ending: "done",
  endedAt: 5000,
  stopSent: false,
  ...over,
});
const book = (g: GoingRun[], e: EndedRun[] = []): RunBook => ({ going: g, ended: e });
const step = (id: string, label: string, at: number, state: "running" | "done" | "failed" = "done") => ({ stepId: id, label, at, state });
const said = (id: string, label: string, at: number, kind: "steer" | "told") => ({ stepId: id, label, at, state: "done" as const, kind });

describe("a step's second line", () => {
  test("a step the run told with one line under it keeps it, on one line, in the live task and in the journal's", () => {
    const b = book([
      going({
        runId: "a",
        steps: [{ ...step("1", "Open a page in the browser", 2000), detail: "  bbc.com/news \n today " }, step("2", "Look at the page", 3000)],
      }),
    ]);
    const live = taskIn(b, NONE, "a", CHATS);
    expect(live?.steps.map((s) => s.detail)).toEqual(["bbc.com/news today", undefined]);
    const past = taskFromDetail({
      runId: "a",
      title: "headlines",
      steps: [{ id: "1", state: "done", label: "Open a page in the browser", at: 2000, detail: "bbc.com/news" }],
      outcome: "done",
      startedAt: 1000,
      endedAt: 5000,
    });
    expect(past.steps).toEqual([{ id: "1", label: "Open a page in the browser", at: 2000, state: "done", detail: "bbc.com/news" }]);
  });

  test("a task whose emoji came empty wears its kind’s mark, live and read from the journal, so its title always has one", () => {
    const b = book([going({ runId: "a", emoji: "" })]);
    expect(taskIn(b, NONE, "a", CHATS)?.emoji).toBe("🗂️");
    const past = taskFromDetail({ runId: "a", title: "headlines", steps: [], outcome: "done", startedAt: 1000, endedAt: 5000, emoji: "" });
    expect(past.emoji).toBe("🗂️");
    expect(taskFromDetail({ runId: "a", title: "headlines", steps: [], outcome: "done", startedAt: 1000, endedAt: 5000, emoji: "🚲" }).emoji).toBe("🚲");
  });

  test("what a step was given and what came back are kept on one line each, live and read from the journal, and an empty one is none (client protocol, rule 849)", () => {
    const b = book([
      going({
        runId: "a",
        steps: [
          { ...step("1", "I’m searching the web", 2000), call: ' sylo web search\n --query "flights" ', result: "Kayak: OAK to LIS" },
          { ...step("2", "Look at the page", 3000), call: "  ", result: "" },
        ],
      }),
    ]);
    const live = taskIn(b, NONE, "a", CHATS);
    expect(live?.steps[0]).toMatchObject({ call: 'sylo web search --query "flights"', result: "Kayak: OAK to LIS" });
    expect(live?.steps[1]).not.toHaveProperty("call");
    expect(live?.steps[1]).not.toHaveProperty("result");
    const past = taskFromDetail({
      runId: "a",
      title: "flights",
      steps: [{ id: "1", state: "done", label: "I’m searching the web", at: 2000, call: 'sylo web search --query "flights"', result: "Kayak: OAK to LIS" }],
      outcome: "done",
      startedAt: 1000,
      endedAt: 5000,
    });
    expect(past.steps[0]).toMatchObject({ call: 'sylo web search --query "flights"', result: "Kayak: OAK to LIS" });
  });

  test("a message the task wrote is in the record but is no activity row, live and read from the journal (client protocol, rule 849)", () => {
    const report = "Two direct flights.\n\nThe 07:10 is the cheaper, at **95 euros**.";
    const live = taskIn(
      book([
        going({ runId: "a", steps: [step("0", "I’m searching the web", 1000), { ...step("1", "Two direct flights.", 2000), kind: "wrote", words: report }] }),
      ]),
      NONE,
      "a",
      CHATS,
    );
    expect(live?.steps.map((each) => each.id)).toEqual(["0"]);
    const past = taskFromDetail({
      runId: "a",
      title: "flights",
      steps: [
        { id: "0", state: "done", label: "I’m searching the web", at: 1000 },
        { id: "1", state: "done", label: "Two direct flights.", at: 2000, kind: "wrote", words: report },
      ],
      outcome: "done",
      startedAt: 1000,
      endedAt: 5000,
    });
    expect(past.steps.map((each) => each.id)).toEqual(["0"]);
  });

  test("an empty line is no line", () => {
    const b = book([going({ runId: "a", steps: [{ ...step("1", "Open a page in the browser", 2000), detail: "   " }] })]);
    expect(taskIn(b, NONE, "a", CHATS)?.steps[0]).not.toHaveProperty("detail");
  });
});

describe("a task", () => {
  test("says the host\u2019s held-browser label in the one phrasing the app uses", () => {
    expect(shown("You\u2019re in control")).toBe("You have control");
    expect(shown("You're in control")).toBe("You have control");
  });

  test("a running task says what it is on now, and shows its own percentage only when the run has one", () => {
    const b = book([
      going({
        runId: "a",
        progress: 40,
        steps: [step("1", "found 14 flights", 2000), step("2", "comparing fees", 3000, "running")],
      }),
    ]);
    const t = taskIn(b, NONE, "a", CHATS);
    expect(t).toMatchObject({ status: "running", now: "Comparing fees", progress: 40, live: true, title: "Find flights to Lisbon" });
    // the step it is on is the last row of the rail, still running, as well as its now line
    expect(t?.steps.map((s) => [s.label, s.state])).toEqual([
      ["Found 14 flights", "done"],
      ["Comparing fees", "running"],
    ]);
    expect(taskIn(book([going({ runId: "b" })]), NONE, "b", CHATS)).not.toHaveProperty("progress");
  });

  test("a step still running that is not what its label says stays in the steps", () => {
    const t = taskIn(
      book([going({ runId: "a", label: "putting the two side by side", steps: [step("1", "reading United’s page", 2000, "running")] })]),
      NONE,
      "a",
      CHATS,
    );
    expect(t?.steps.map((s) => s.label)).toEqual(["Reading United’s page"]);
  });

  test("with no label its now line is the step it is on, then a plain fallback", () => {
    const reading = taskIn(book([going({ runId: "a", steps: [step("1", "reading reviews", 2000, "running")] })]), NONE, "a", CHATS);
    expect(reading?.now).toBe("Reading reviews");
    expect(reading?.steps.map((x) => [x.label, x.state])).toEqual([["Reading reviews", "running"]]);
    expect(taskIn(book([going({ runId: "a" })]), NONE, "a", CHATS)?.now).toBe("Working on it");
  });

  test("a waiting task needs you, and its question is its own words, else the last thing it wrote", () => {
    const asked = taskIn(book([going({ runId: "a", state: "waiting", question: "Which dinner, the Thai or the Greek?" })]), NONE, "a", CHATS);
    expect(asked).toMatchObject({ status: "needs", question: "Which dinner, the Thai or the Greek?", now: "Waiting for your answer" });
    const wrote: WrittenBy = new Map([["a", [{ id: "m", at: 2, text: "Do you want the window seat?" }]]]);
    expect(taskIn(book([going({ runId: "a", state: "waiting" })]), wrote, "a", CHATS)?.question).toBe("Do you want the window seat?");
  });

  test("how it ended: done brings back what it wrote, failed and stopped say so, an unseen end says it finished while you were away", () => {
    const wrote: WrittenBy = new Map([["d", [{ id: "m", at: 2, text: "Two nonstops are under $600. TAP is cheapest." }]]]);
    const b = book(
      [],
      [ended({ runId: "d" }), ended({ runId: "f", ending: "failed" }), ended({ runId: "s", ending: "stopped" }), ended({ runId: "u", ending: "unseen" })],
    );
    expect(taskIn(b, wrote, "d", CHATS)).toMatchObject({
      status: "done",
      now: "Done",
      result: "Two nonstops are under $600. TAP is cheapest.",
      live: false,
      endedAt: 5000,
    });
    expect(taskIn(b, NONE, "f", CHATS)).toMatchObject({ status: "failed", now: "I couldn’t finish this" });
    expect(taskIn(b, NONE, "s", CHATS)).toMatchObject({ status: "stopped", now: "Stopped" });
    expect(taskIn(b, NONE, "u", CHATS)).toMatchObject({ status: "done", now: "Finished while you were away" });
  });

  test("a step still running when its task ended ended with it", () => {
    const steps = [step("1", "a", 1), step("2", "b", 2, "running")];
    expect(taskIn(book([], [ended({ runId: "d", steps })]), NONE, "d", CHATS)?.steps.map((s) => s.state)).toEqual(["done", "done"]);
    expect(taskIn(book([], [ended({ runId: "f", ending: "failed", steps })]), NONE, "f", CHATS)?.steps.map((s) => s.state)).toEqual(["done", "failed"]);
    expect(taskIn(book([], [ended({ runId: "s", ending: "stopped", steps })]), NONE, "s", CHATS)?.steps.map((s) => s.state)).toEqual(["done", "declined"]);
  });

  test("the step a stop cut short reads Stopped, not Didn't work; a step that failed before keeps its words", () => {
    const cut = [step("1", "a", 1, "failed"), step("2", "b", 2, "done"), step("3", "c", 3, "failed")];
    expect(taskIn(book([], [ended({ runId: "s", ending: "stopped", steps: cut })]), NONE, "s", CHATS)?.steps.map((s) => s.state)).toEqual([
      "failed",
      "done",
      "declined",
    ]);
    expect(taskIn(book([], [ended({ runId: "f", ending: "failed", steps: cut })]), NONE, "f", CHATS)?.steps.map((s) => s.state)).toEqual([
      "failed",
      "done",
      "failed",
    ]);
  });

  test("a run that told no steps shows what this device heard of it", () => {
    const beats = [
      { at: 1, state: "running" as const },
      { at: 2, state: "running" as const, label: "reading reviews" },
      { at: 3, state: "running" as const, label: "checking Saturdays" },
    ];
    const t = taskIn(book([going({ runId: "a", beats })]), NONE, "a", CHATS);
    expect(t?.now).toBe("Checking Saturdays");
    expect(t?.steps.map((s) => [s.label, s.state])).toEqual([
      ["Reading reviews", "done"],
      ["Checking Saturdays", "running"],
    ]);
  });

  test("the tasks it started sit inside it as groups, oldest first, each with its own steps", () => {
    const b = book(
      [
        going({ runId: "a" }),
        going({ runId: "k2", parent: "a", title: "hotels", startedAt: 3000, steps: [step("1", "found 9", 3100)] }),
        going({ runId: "k1", parent: "a", title: "flights", startedAt: 2000 }),
      ],
      [ended({ runId: "k3", parent: "a", title: "visas", startedAt: 2500 })],
    );
    const t = taskIn(b, NONE, "a", CHATS);
    expect(t?.groups.map((g) => [g.title, g.status, g.steps.length])).toEqual([
      ["Flights", "running", 0],
      ["Visas", "done", 0],
      ["Hotels", "running", 1],
    ]);
  });

  test("the chat it belongs to is named, and a side chat this device does not list says so", () => {
    expect(taskIn(book([going({ runId: "a", thread: "side-1" })]), NONE, "a", CHATS)?.chat).toEqual({ thread: "side-1", name: "Gift for Mom", listed: true });
    expect(taskIn(book([going({ runId: "a", thread: "gone" })]), NONE, "a", CHATS)?.chat?.listed).toBe(false);
  });

  test("an unknown run is no task", () => {
    expect(taskIn(book([]), NONE, "x", CHATS)).toBeUndefined();
  });
});

describe("a task from the journal", () => {
  test("its steps in order, with the outcome it ended in", () => {
    const t = taskFromDetail({
      runId: "r",
      title: "lisbon flights",
      brief: "Find the best way to Lisbon.",
      steps: [
        { id: "2", state: "done", label: "booked TAP 1331", at: 20 },
        { id: "1", state: "done", label: "searched flights", at: 10 },
      ],
      outcome: "done",
      startedAt: 5,
      endedAt: 30,
    });
    expect(t).toMatchObject({ status: "done", now: "Done", live: false, endedAt: 30, brief: "Find the best way to Lisbon.", groups: [] });
    expect(t.steps.map((s) => s.label)).toEqual(["Searched flights", "Booked TAP 1331"]);
    expect(t.chat).toBeUndefined();
  });

  test("a failed one says so and a still-running one is live", () => {
    expect(taskFromDetail({ runId: "r", title: "x", steps: [], outcome: "failed", startedAt: 1, endedAt: 2 }).now).toBe("I couldn’t finish this");
    expect(taskFromDetail({ runId: "r", title: "x", steps: [{ id: "1", state: "running", label: "reading", at: 1 }], startedAt: 1 })).toMatchObject({
      live: true,
      now: "Reading",
    });
  });
});

describe("a chat's tasks", () => {
  const b = book(
    [
      going({ runId: "m1" }),
      going({ runId: "s1", thread: "side-1" }),
      going({ runId: "w", state: "waiting", startedAt: 2000 }),
      going({ runId: "h", parent: "m1" }),
    ],
    [ended({ runId: "m-old", endedAt: 100 }), ended({ runId: "m-new", endedAt: 9000 }), ended({ runId: "i", kind: "import", endedAt: 9500 })],
  );

  test("each chat has only its own, those waiting on you first, helpers and imports never listed", () => {
    expect(tasksIn(b, NONE, CHATS, null).running.map((t) => t.id)).toEqual(["w", "m1"]);
    expect(tasksIn(b, NONE, CHATS, "side-1").running.map((t) => t.id)).toEqual(["s1"]);
    expect(tasksIn(b, NONE, CHATS, "all").running.map((t) => t.id)).toEqual(["w", "m1", "s1"]);
  });

  test("the finished ones are those that ended since the start of today, newest first", () => {
    expect(tasksIn(b, NONE, CHATS, null, 1000).done.map((t) => t.id)).toEqual(["m-new"]);
    expect(tasksIn(b, NONE, CHATS, null).done.map((t) => t.id)).toEqual(["m-old", "m-new"]);
  });

  test("a chat with nothing has the one empty value", () => {
    expect(tasksIn(b, NONE, CHATS, "other")).toBe(NO_TASKS);
  });
});

describe("a step the loop cut at the frame's edge", () => {
  const cut = "Searching the web for “FlexiSpot E7 Pro price 2026 review specs height range w";

  test("is shown cut at a word, with an ellipsis, and its quote closed", () => {
    expect(cut.length).toBeGreaterThanOrEqual(78);
    const full = cut.padEnd(80, "x");
    expect(shown(full)).toBe("Searching the web for “FlexiSpot E7 Pro price 2026 review specs height range…”");
  });

  test("a step the loop cut at a word and closed with its own ellipsis keeps it, and a quote it left open is closed", () => {
    expect(shown("Searching the web for “the cheapest way to fly from Lisbon to Porto with a…")).toBe(
      "Searching the web for “the cheapest way to fly from Lisbon to Porto with a…”",
    );
    expect(shown("Reading the long page about…")).toBe("Reading the long page about…");
  });

  test("a label that fits, or already ends in a mark, is only given a capital", () => {
    expect(shown("searching the web for “dentists near work”")).toBe("Searching the web for “dentists near work”");
    expect(shown(`${"a".repeat(78)}.`)).toBe(`${"A"}${"a".repeat(77)}`);
  });
});

describe("the words", () => {
  test("status and duration", () => {
    expect(["running", "needs", "done", "failed", "stopped"].map((s) => statusWords(s as never))).toEqual([
      "Running",
      "Needs you",
      "Done",
      "Couldn’t finish",
      "Stopped",
    ]);
    expect([span(500), span(40_000), span(11 * 60_000), span(65 * 60_000), span(3_600_000)]).toEqual(["1 s", "40 s", "11 min", "1 h 5 min", "1 h"]);
  });
});

describe("what was said to a task while it ran", () => {
  test("a steer and what your Sylo passed on stay in the steps, in the order they happened and in the person's own words", () => {
    const t = taskIn(
      book([
        going({
          runId: "a",
          steps: [
            said("0", "no red-eyes", 1500, "told"),
            step("1", "found 14 flights", 2000),
            step("3", "comparing fees", 4000),
            said("2", "only after 10am", 3000, "steer"),
          ],
        }),
      ]),
      NONE,
      "a",
      CHATS,
    );
    expect(t?.steps.map((s) => [s.label, s.kind])).toEqual([
      ["no red-eyes", "told"],
      ["Found 14 flights", undefined],
      // sent while it compared, so after that step though the step is stamped later
      ["Comparing fees", undefined],
      ["only after 10am", "steer"],
    ]);
    // a step of the run's own has no kind at all, and a kind from a later protocol is dropped
    expect(t?.steps[1]).not.toHaveProperty("kind");
    const later = taskIn(book([going({ runId: "b", steps: [{ ...step("1", "x", 1), kind: "dance" } as never] })]), NONE, "b", CHATS);
    expect(later?.steps[0]).not.toHaveProperty("kind");
  });

  test("a stopped task cuts short the last step it took, never the steer after it", () => {
    const t = taskIn(
      book([], [ended({ runId: "a", ending: "stopped", steps: [step("1", "reading", 2000, "failed"), said("2", "stop that", 3000, "steer")] })]),
      NONE,
      "a",
      CHATS,
    );
    expect(t?.steps.map((s) => [s.kind ?? "step", s.state])).toEqual([
      ["step", "declined"],
      ["steer", "done"],
    ]);
    const past = taskFromDetail({
      runId: "r",
      title: "x",
      steps: [
        { id: "1", state: "failed", label: "reading", at: 2 },
        { id: "2", state: "done", label: "stop that", at: 3, kind: "steer" },
      ],
      outcome: "stopped",
      startedAt: 1,
    });
    expect(past.steps.map((s) => s.state)).toEqual(["declined", "done"]);
    expect(past.now).toBe("Stopped");
  });

  test("a steer is not what a running task is doing now", () => {
    const t = taskIn(book([going({ runId: "a", steps: [step("1", "reading", 2000), said("2", "only after 10am", 3000, "steer")] })]), NONE, "a", CHATS);
    expect(t?.now).toBe("Reading");
    expect(t?.steps.map((s) => s.label)).toEqual(["Reading", "only after 10am"]);
  });

  test("the journal's read carries the kind, the person's words as they wrote them, and the order they happened in", () => {
    const t = taskFromDetail({
      runId: "r",
      title: "x",
      steps: [
        { id: "1", state: "done", label: "searched flights", at: 25 },
        { id: "2", state: "done", label: "  only after   10am ", at: 20, kind: "steer" },
        { id: "3", state: "done", label: "Passed this on", at: 30, kind: "told" },
      ],
      outcome: "done",
      startedAt: 5,
    });
    expect(t.steps.map((s) => [s.label, s.kind])).toEqual([
      ["Searched flights", undefined],
      ["only after 10am", "steer"],
      ["Passed this on", "told"],
    ]);
    expect(t.now).toBe("Done");
  });

  test("words that reached the run are shown whole when the record kept them, never the label's cut", () => {
    const whole = "No overnight flights, and a window seat if there is one, and nothing that lands after eleven at night either";
    const t = taskFromDetail({
      runId: "r",
      title: "x",
      steps: [
        {
          id: "1",
          state: "done",
          label: "No overnight flights, and a window seat if there is one, and nothing that lands…",
          at: 20,
          kind: "told",
          words: whole,
        },
        { id: "2", state: "done", label: "Only after 10am", at: 30, kind: "steer" },
      ],
      outcome: "done",
      startedAt: 5,
    });
    expect(t.steps.map((s) => s.label)).toEqual([whole, "Only after 10am"]);
    const live = taskIn(
      book([going({ runId: "a", steps: [{ stepId: "0", label: "No overnight flights and a w…", at: 1500, state: "done", kind: "told", words: whole }] })]),
      NONE,
      "a",
      CHATS,
    );
    expect(live?.steps[0]?.label).toBe(whole);
  });
});

describe("the tasks a task started", () => {
  test("a helper is a group that knows whose it is", () => {
    const b = book([going({ runId: "p", title: "plan lisbon" }), going({ runId: "c", parent: "p", title: "baggage fees" })]);
    expect(taskIn(b, NONE, "p", CHATS)?.groups.map((g) => g.id)).toEqual(["c"]);
    expect(taskIn(b, NONE, "c", CHATS)).toMatchObject({ parentId: "p", parentTitle: "Plan lisbon" });
    expect(taskIn(b, NONE, "p", CHATS)).not.toHaveProperty("parentId");
  });

  test("a past task has the children its caller read, and its parent's title", () => {
    const child = taskFromDetail({ runId: "c", title: "bags", steps: [], outcome: "done", startedAt: 2, parent: "p" }, { parentTitle: "Lisbon" });
    expect(child).toMatchObject({ parentId: "p", parentTitle: "Lisbon" });
    const parent = taskFromDetail({ runId: "p", title: "lisbon", steps: [], outcome: "done", startedAt: 1, helpers: ["c"] }, { groups: [child] });
    expect(parent.groups.map((g) => g.id)).toEqual(["c"]);
    expect(taskFromDetail({ runId: "p", title: "lisbon", steps: [], startedAt: 1 }).groups).toEqual([]);
  });

  test("a helper's row says how it stands, counting only what it did", () => {
    const g = (status: Task["status"], steps: Task["steps"]) => ({ status, steps });
    const did = { id: "1", label: "x", at: 1, state: "done" } as const;
    const msg = { id: "2", label: "y", at: 2, state: "done", kind: "steer" } as const;
    expect(groupWords(g("done", [did, did, msg]))).toBe("Done · 2 steps");
    expect(groupWords(g("done", [did]))).toBe("Done · 1 step");
    expect(groupWords(g("running", []))).toBe("Working");
    expect(groupWords(g("failed", [msg]))).toBe("Couldn’t finish");
  });
});

describe("a browser task waiting on the person's hand", () => {
  const hand = going({
    runId: "h",
    title: "Booking Lume for 7pm Thursday",
    state: "waiting",
    handover: true,
    site: "opentable.com",
    label: "Tap Reserve to confirm 7:00 PM",
  });

  test("is the real task: its own title, the question it asks, and it needs a hand", () => {
    const t = taskIn(book([hand]), NONE, "h", CHATS);
    expect(t).toMatchObject({ title: "Booking Lume for 7pm Thursday", status: "needs", hand: true, question: "Tap Reserve to confirm 7:00 PM", live: true });
    expect(t?.now).toBe("Waiting for you in the browser");
  });

  test("a Vault wait whose label is the edge's own sign-in word shows that word, not a bare wait on the person", () => {
    const signingIn = going({ runId: "v", title: "Log in to Zapier", state: "waiting", handover: true, site: "zapier.com", label: "Signing in" });
    expect(taskIn(book([signingIn]), NONE, "v", CHATS)?.now).toBe("Signing in");
    const named = { ...signingIn, label: "Waiting for your OK on your computer" };
    expect(taskIn(book([named]), NONE, "v", CHATS)?.now).toBe("Waiting for your OK on your computer");
    // any other label keeps today's line, and so does a wait that carries none
    expect(taskIn(book([{ ...signingIn, label: "Tap Reserve to confirm 7:00 PM" }]), NONE, "v", CHATS)?.now).toBe("Waiting for you in the browser");
    expect(taskIn(book([{ ...going({ runId: "n", state: "waiting", handover: true, site: "zapier.com" }) }]), NONE, "n", CHATS)?.now).toBe(
      "Waiting for you in the browser",
    );
  });

  test("the sign-in words are plain: no card, no phone, no agent, assistant, bot or worker, no em dash", () => {
    expect(SIGNIN_WORDS.size).toBe(10);
    for (const word of SIGNIN_WORDS) {
      expect(word).not.toMatch(/\u2014|\u2013|\b(?:card|phone|agent|assistant|bot|worker)\b/i);
    }
  });

  test("the step it waits at is one it has reached, never a spinner", () => {
    const steps = [step("1", "found a table", 2000), step("2", "7:00 PM is open for two", 3000, "running")];
    const t = taskIn(book([{ ...hand, steps }]), NONE, "h", CHATS);
    expect(t?.steps.map((s) => [s.label, s.state])).toEqual([
      ["Found a table", "done"],
      ["7:00 PM is open for two", "done"],
    ]);
    // a task at work still spins on its running step
    const working = taskIn(book([going({ runId: "w", steps })]), NONE, "w", CHATS);
    expect(working?.now).toBe("7:00 PM is open for two");
  });

  test("a question the run states wins over its label", () => {
    const t = taskIn(book([{ ...hand, question: "Press Reserve" }]), NONE, "h", CHATS);
    expect(t?.question).toBe("Press Reserve");
  });

  test("a browser opened for the person is waiting on them too", () => {
    const t = taskIn(book([going({ runId: "o", title: "Your browser", state: "waiting", handover: true, open: true, site: "tap.pt" })]), NONE, "o", CHATS);
    expect(t).toMatchObject({ hand: true, title: "Browsing tap.pt" });
  });

  test("a waiting task with no browser hand-over is not marked", () => {
    const t = taskIn(book([going({ runId: "w", state: "waiting", question: "Which day?" })]), NONE, "w", CHATS);
    expect(t).not.toHaveProperty("hand");
    expect(t?.now).toBe("Waiting for your answer");
  });

  test("a task with no title of its own is named by its site, or by what it does, never Your browser", () => {
    expect(taskIn(book([going({ runId: "a", title: "Your browser", site: "shop.example.com" })]), NONE, "a", CHATS)?.title).toBe("Browsing shop.example.com");
    expect(taskIn(book([], [ended({ runId: "b", title: "Your browser" })]), NONE, "b", CHATS)?.title).toBe("Browsing the web");
  });
});

describe("a task whose server keeps older steps", () => {
  const detail = {
    runId: "a",
    title: "headlines",
    steps: [{ id: "s51", state: "done" as const, label: "Looked at the page", at: 2000 }],
    outcome: "done" as const,
    startedAt: 1000,
    endedAt: 5000,
  };

  test("says so when the read does, and not when it does not", () => {
    expect(taskFromDetail({ ...detail, earlier: true }).more).toBe(true);
    expect(taskFromDetail(detail)).not.toHaveProperty("more");
  });
});

describe("what a finished task closed with", () => {
  const wroteStep = { kind: "wrote", label: "Two direct flights.", words: "Two direct flights.\n\nThe 07:10 is **cheaper**." };
  test("the last chat message of the run, else the words of its last `wrote` step, else that step's label", () => {
    expect(closingOf([{ id: "m", at: 2, text: "From the chat." }], [wroteStep])).toBe("From the chat.");
    expect(closingOf([], [{ ...wroteStep, label: "Old", words: "Old words" }, wroteStep])).toBe(wroteStep.words);
    expect(closingOf([], [{ kind: "wrote", label: "Two direct flights." }])).toBe("Two direct flights.");
    expect(closingOf([], [{ kind: "search", label: "Searching" }])).toBeUndefined();
    expect(closingOf([], undefined)).toBeUndefined();
    // a label that is no words (the tag a laid-out block's fence opens with) is no result
    expect(closingOf([], [{ kind: "wrote", label: "sylo-ui" }])).toBeUndefined();
  });
  test("the closing is the whole message as written; a cut label is no closing, and a laid-out block reads as its plain words only as `result`", () => {
    const words = 'Two options.\n\n```sylo-ui\nroot = Stack([b])\nb = Buttons([Button("Hold easyJet"), Button("Other days")])\n```';
    expect(closingOf([], [{ kind: "wrote", label: "Two options.", words }])).toBe(words);
    expect(closingOf([], [{ kind: "wrote", label: "Oldest is Lisbon, a founding date…" }])).toBeUndefined();
    const steps = [{ ...step("1", "Two options.", 2000), kind: "wrote" as const, words }];
    const task = taskIn(book([], [ended({ runId: "d", steps })]), NONE, "d", CHATS);
    expect(task?.closing).toBe(words);
    expect(task?.result).toContain("You can say: Hold easyJet, Other days");
    expect(task?.result).not.toContain("root =");
  });
  test("a done task with no chat message has it as its result; a failed one has none", () => {
    const steps = [{ ...step("1", "Two direct flights.", 2000), kind: "wrote" as const, words: wroteStep.words }];
    expect(taskIn(book([], [ended({ runId: "d", steps })]), NONE, "d", CHATS)?.result).toBe("Two direct flights.\n\nThe 07:10 is cheaper.");
    expect(taskIn(book([], [ended({ runId: "f", ending: "failed", steps })]), NONE, "f", CHATS)?.result).toBeUndefined();
  });

  test("kept maps from run_detail", () => {
    const base = { runId: "r", title: "x", steps: [], outcome: "done" as const, startedAt: 5 };
    expect(taskFromDetail({ ...base, kept: { files: 3, bytes: 12_000_000 } }).kept).toEqual({ files: 3, bytes: 12_000_000 });
    expect(taskFromDetail(base).kept).toBeUndefined();
  });
});
