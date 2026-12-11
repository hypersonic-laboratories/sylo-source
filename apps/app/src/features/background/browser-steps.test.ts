import { describe, expect, test } from "vitest";

import type { BrowserTask } from "../../core/browser/tasks";
import { seenSteps, withBrowserSteps } from "./browser-steps";
import type { Task, TaskStep } from "./task";

const AT = 1_000_000;
const browser = (over: Partial<BrowserTask> = {}): BrowserTask => ({
  runId: "run-1",
  title: "Booking Lume",
  startedAt: AT,
  state: "running",
  visits: [],
  labels: [],
  asks: [],
  ...over,
});
const task = (over: Partial<Task> = {}): Task => ({
  id: "run-1",
  title: "Booking Lume",
  emoji: "🌐",
  status: "running",
  now: "Working on it",
  startedAt: AT,
  steps: [],
  groups: [],
  wrote: [],
  stop: "none",
  live: true,
  import: false,
  browser: true,
  ...over,
});
const labels = (t: Task) => t.steps.map((s) => s.label);

describe("the steps of a browser task", () => {
  test("a task that never heard a label or a site keeps what it has", () => {
    const t = task();
    expect(withBrowserSteps(t, browser())).toBe(t);
    expect(withBrowserSteps(t, undefined)).toBe(t);
  });

  test("a task that is not a browser one is left alone", () => {
    const t = task({ browser: undefined });
    expect(withBrowserSteps(t, browser({ visits: [{ site: "a.com", at: AT + 1 }] }))).toBe(t);
  });

  test("each site, each label, each ask and the person's hold become steps in order, in the task's own words", () => {
    const b = browser({
      visits: [
        { site: "opentable.com", at: AT + 1000 },
        { site: "lume.pt", at: AT + 5000 },
      ],
      labels: [{ label: "Opening a new tab", at: AT + 3000 }],
      asks: [{ id: "h1", since: AT + 6000, site: "lume.pt" }],
      control: { since: AT + 8000 },
      handedBack: { at: AT + 9000, note: "a secret note" },
    });
    const t = withBrowserSteps(task({ now: "Waiting for you in the browser", status: "needs" }), b);
    expect(labels(t)).toEqual([
      "Opened opentable.com",
      "Opening a new tab",
      "Opened lume.pt",
      "Asked you to take control on lume.pt",
      "You took control",
      "You handed it back",
    ]);
    // the person's note is theirs: it never becomes a step here
    expect(JSON.stringify(t.steps)).not.toContain("secret");
    expect(t.steps.every((s) => s.state === "done")).toBe(true);
  });

  test('a wait on the Vault is no step: a sign-in a device answers never reads "Asked you to take control", while a real hand-over after it still does', () => {
    const b = browser({
      visits: [{ site: "lume.pt", at: AT + 1000 }],
      asks: [
        { id: "h1", since: AT + 2000, site: "lume.pt", vault: true, answer: { outcome: "done", at: AT + 14_000 } },
        { id: "h2", since: AT + 20_000, site: "lume.pt" },
      ],
    });
    expect(seenSteps(b).map((s) => s.label)).toEqual(["Opened lume.pt", "Asked you to take control on lume.pt"]);
    expect(seenSteps(browser({ asks: [{ id: "h1", since: AT, vault: true }] }))).toEqual([]);
  });

  test("a hold met together with its page (a reload) is never listed above the page's Opened, the site arriving a few ms after the hold", () => {
    const b = browser({ visits: [{ site: "a.com", at: AT + 8 }], control: { since: AT } });
    expect(labels(withBrowserSteps(task({ now: "You have control", status: "needs" }), b))).toEqual(["Opened a.com", "You took control"]);
    expect(labels({ ...task(), steps: seenSteps(b) })).toEqual(["Opened a.com", "You took control"]);
  });

  test("a hold taken well after the page opened, or before any page did, keeps its own time", () => {
    const later = browser({ visits: [{ site: "a.com", at: AT }], control: { since: AT + 5000 } });
    expect(seenSteps(later).map((s) => [s.label, s.at])).toEqual([
      ["Opened a.com", AT],
      ["You took control", AT + 5000],
    ]);
    const blank = browser({ visits: [{ site: "a.com", at: AT + 5000 }], control: { since: AT } });
    expect(seenSteps(blank).map((s) => s.label)).toEqual(["You took control", "Opened a.com"]);
  });

  test("the line the task is on now is not also the last step of the rail", () => {
    const b = browser({ visits: [{ site: "a.com", at: AT + 1 }], labels: [{ label: "Looking at the listings", at: AT + 2 }] });
    const t = withBrowserSteps(task({ now: "Looking at the listings" }), b);
    expect(labels(t)).toEqual(["Opened a.com"]);
    // once it is over, nothing is its now line
    const over = withBrowserSteps(task({ now: "Done", status: "done", live: false }), b);
    expect(labels(over)).toEqual(["Opened a.com", "Looking at the listings"]);
  });

  test("a step the run told wins over a seen one of the same words, and no step is dropped for what it says", () => {
    const told: TaskStep[] = [
      { id: "s1", label: "On a.com", at: AT + 10, state: "done" },
      { id: "s2", label: "Looking at the listings", at: AT + 20, state: "done" },
    ];
    const b = browser({ visits: [{ site: "a.com", at: AT + 10 }], labels: [{ label: "Looking at the listings", at: AT + 21 }] });
    const t = withBrowserSteps(task({ steps: told, now: "Working on it" }), b);
    expect(t.steps.map((s) => [s.id, s.label])).toEqual([
      ["s1", "On a.com"],
      ["browser-visit-1000010-0", "Opened a.com"],
      ["s2", "Looking at the listings"],
    ]);
  });

  test("a label is a step whatever its words say, in any language: none of them is read", () => {
    const b = browser({
      visits: [{ site: "a.com", at: AT + 1 }],
      labels: [
        { label: "On a.com", at: AT + 2 },
        { label: "You’re in control", at: AT + 3 },
        { label: "a.com에서 확인 중", at: AT + 4 },
      ],
    });
    expect(seenSteps(b).map((s) => s.label)).toEqual(["Opened a.com", "On a.com", "You’re in control", "a.com에서 확인 중"]);
  });

  test("a visit the server worked out from the record stays, with its time, whatever time this device heard the same page", () => {
    const told: TaskStep[] = [
      { id: "visit-1", label: "Opened a.com", at: AT, state: "done" },
      { id: "visit-2", label: "Opened b.com", at: AT + 1, state: "done" },
      { id: "s1", label: "Reading the page", at: AT + 50, state: "done" },
    ];
    const b = browser({
      visits: [
        { site: "a.com", at: AT + 10 },
        { site: "b.com", at: AT + 90 },
      ],
    });
    const t = withBrowserSteps(task({ steps: told, status: "done", live: false, now: "Done" }), b);
    // (the record dates each page from when the task got its browser, as a device that reads the task cold sees it: so does this one)
    expect(labels(t)).toEqual(["Opened a.com", "Opened b.com", "Reading the page"]);
    expect(t.steps.find((s) => s.label === "Opened a.com")?.at).toBe(AT);
  });

  test("a visit the server worked out of a site this device never saw stays", () => {
    const told: TaskStep[] = [
      { id: "visit-1", label: "Opened a.com", at: AT, state: "done" },
      { id: "visit-2", label: "Opened b.com", at: AT + 1, state: "done" },
    ];
    const b = browser({ visits: [{ site: "a.com", at: AT + 10 }] });
    const t = withBrowserSteps(task({ steps: told, status: "done", live: false, now: "Done" }), b);
    expect(labels(t)).toEqual(["Opened a.com", "Opened b.com"]);
  });

  test("words someone said stay after the step they followed", () => {
    const told: TaskStep[] = [
      { id: "s1", label: "Opening a new tab", at: AT + 100, state: "done" },
      { id: "m1", label: "Only after 10am", at: AT + 150, state: "done", kind: "steer" },
    ];
    const b = browser({ visits: [{ site: "a.com", at: AT + 200 }] });
    const t = withBrowserSteps(task({ steps: told }), b);
    expect(labels(t)).toEqual(["Opening a new tab", "Only after 10am", "Opened a.com"]);
  });

  test("seen steps are bounded by the labels the task keeps and made only of host names and its own words", () => {
    const many = Array.from({ length: 50 }, (_, i) => ({ label: `Step ${i}`, at: AT + i }));
    expect(seenSteps(browser({ labels: many }))).toHaveLength(50);
  });
});

describe("a browser task read after a reload reads the same as the one this device watched", () => {
  // what the run's record says of a task whose person was asked, took control and handed it back: the moments your Sylo wrote as steps
  const said = (label: string, at: number, id: string): TaskStep => ({ id, label, at, state: "done" });
  const wrote = [
    said("Opening your browser", AT + 1000, "m1"),
    said("Opened en.wikipedia.org", AT, "visit-1"),
    said("Opened your browser on en.wikipedia.org", AT + 2000, "m2"),
    said("You took control", AT + 3000, "m3"),
    said("You handed it back", AT + 4000, "m4"),
  ];
  // what this device heard while it watched: the same moments, with its own times
  const watched = browser({
    visits: [{ site: "en.wikipedia.org", at: AT + 500 }],
    labels: [{ label: "Opening your browser", at: AT + 900 }],
    asks: [{ id: "h1", since: AT + 2100, site: "en.wikipedia.org", open: true, answer: { outcome: "done", at: AT + 3000 } }],
    control: { since: AT + 3100 },
    handedBack: { at: AT + 4100 },
  });

  test("the steps and their count are the record's whether or not this device saw them happen", () => {
    const cold = withBrowserSteps(task({ steps: wrote, live: false, status: "stopped" }), undefined);
    const warm = withBrowserSteps(task({ steps: wrote, live: false, status: "stopped" }), watched);
    expect(labels(warm).sort()).toEqual(labels(cold).sort());
    expect(warm.steps).toHaveLength(5);
    expect(labels(cold)).toContain("You handed it back");
  });

  test("without the record's moments a reload loses them, which is what the record now keeps", () => {
    const bare = task({ steps: [said("Opened en.wikipedia.org", AT, "visit-1")], live: false, status: "stopped" });
    expect(withBrowserSteps(bare, watched).steps.length).toBeGreaterThan(bare.steps.length);
    expect(withBrowserSteps(bare, undefined).steps).toHaveLength(1);
  });

  // a stopped task that waited for the browser, was taken over and handed back: its head counts four steps, and each is a row of its list (the
  // last two sit under the sheet's foot in a short window until it is scrolled, so a read of what is on screen finds three)
  describe("a stopped task that waited for the browser, was taken over and handed back", () => {
    const wire = (id: string, label: string, at: number): TaskStep => ({ id, label, at, state: "done" });
    const stopped = task({
      status: "stopped",
      live: false,
      now: "Stopped",
      steps: [
        wire("m1", "Waiting for the browser", AT),
        wire("visit-1", "Opened en.wikipedia.org", AT),
        wire("m2", "You took control", AT + 5000),
        wire("m3", "You handed it back", AT + 6000),
      ],
    });
    const seen = browser({
      state: "waiting",
      visits: [{ site: "en.wikipedia.org", at: AT + 4000 }],
      labels: [{ label: "Waiting for the browser", at: AT }],
      control: { since: AT + 5000 },
      handedBack: { at: AT + 6000 },
    });

    test("this device that saw it lists every step its head counts, the visit at the time the record gives, as a cold read does", () => {
      const listed = withBrowserSteps(stopped, seen);
      expect(labels(listed)).toEqual(["Waiting for the browser", "Opened en.wikipedia.org", "You took control", "You handed it back"]);
      expect(listed.steps.find((s) => s.label.startsWith("Opened"))?.at).toBe(AT);
      expect(listed.steps.find((s) => s.label.startsWith("Opened"))?.at).toBe(
        withBrowserSteps(stopped, undefined).steps.find((s) => s.label.startsWith("Opened"))?.at,
      );
    });

    test("a device that has seen nothing of it lists them the same, from what the record tells", () => {
      const listed = withBrowserSteps(stopped, undefined);
      expect(labels(listed)).toEqual(labels(stopped));
    });

    test("one that has the hand-back only from this device (the server's step not yet heard) still lists it, once", () => {
      const heard = { ...stopped, steps: stopped.steps.filter((s) => s.id !== "m3") };
      const listed = withBrowserSteps(heard, seen);
      expect(labels(listed).filter((label) => label === "You handed it back")).toHaveLength(1);
      expect(listed.steps).toHaveLength(4);
    });
  });
});

describe("a task still going, read cold after the app restarted while the person holds its browser", () => {
  const wire = (id: string, label: string, at: number): TaskStep => ({ id, label, at, state: "done" });
  // what your Sylo's record gives as the task is synced to a device that just started: the pages it reached, dated when it got there, and the hold
  const record = [
    wire("m1", "Opened en.wikipedia.org", AT),
    wire("m2", "You took control", AT + 60_000),
    wire("m3", "You handed it back", AT + 70_000),
    wire("m4", "You took control", AT + 80_000),
  ];
  // this device first heard of the task minutes later: its own clock for the page and the hold
  const LATER = AT + 300_000;
  const heard = browser({
    state: "waiting",
    visits: [{ site: "en.wikipedia.org", at: LATER }],
    control: { since: LATER },
  });

  test("Opened is the time the page was reached, not the time this device heard of it, and it comes before You took control", () => {
    const cold = withBrowserSteps(task({ steps: record, status: "needs", now: "You have control", held: true }), heard);
    expect(cold.steps.map((s) => [s.label, s.at - AT])).toEqual([
      ["Opened en.wikipedia.org", 0],
      ["You took control", 60_000],
      ["You handed it back", 70_000],
      ["You took control", 80_000],
    ]);
  });

  test("the same task read again later, with a later heard time, reads the same", () => {
    const again = browser({ ...heard, visits: [{ site: "en.wikipedia.org", at: LATER + 240_000 }], control: { since: LATER + 240_000 } });
    const one = withBrowserSteps(task({ steps: record, status: "needs", now: "You have control", held: true }), heard);
    const two = withBrowserSteps(task({ steps: record, status: "needs", now: "You have control", held: true }), again);
    expect(two.steps).toEqual(one.steps);
  });
});

describe("a task in line for a browser", () => {
  const WAIT = "Waiting for the browser";
  const line = browser({ state: "waiting", labels: [{ label: WAIT, at: AT + 1000 }] });
  const states = (t: Task) => t.steps.map((s) => [s.label, s.state]);

  test("its wait is going, not done, when only this device saw it (a task begun before your Sylo wrote the step)", () => {
    expect(states(withBrowserSteps(task({ status: "queued", live: true, now: WAIT }), line))).toEqual([[WAIT, "running"]]);
  });

  test("its wait is going when the wire told it, too", () => {
    const wire: TaskStep = { id: "m1", label: WAIT, at: AT + 500, state: "done" };
    expect(states(withBrowserSteps(task({ status: "queued", live: true, now: WAIT, steps: [wire] }), line))).toEqual([[WAIT, "running"]]);
  });

  test("it is done once the task has its browser (the line it is on now is its now line, not a step)", () => {
    const again = browser({
      state: "waiting",
      labels: [
        { label: WAIT, at: AT + 1000 },
        { label: "Looking at the listings", at: AT + 5000 },
      ],
    });
    expect(states(withBrowserSteps(task({ status: "running", now: "Looking at the listings" }), again))).toEqual([[WAIT, "done"]]);
  });
});
