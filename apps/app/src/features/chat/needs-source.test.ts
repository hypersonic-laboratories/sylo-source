// "Needs you" has one source: a browser task that is live right now and waits on the person. An offer (a browser opened for them), a hand-over they
// turned down and a task that is over never hold the header's line, the Chat badge or the presence, and a newer task's steps show beside them.
import type { Run } from "@sylo/protocol/client/session";
import { describe, expect, it } from "vitest";

import { BrowserTasks } from "../../core/browser/tasks";
import type { GoingRun, RunBook } from "../things/runs";
import { browserTaskRows } from "./browser/live/items";
import { doingTasks, headerDoing } from "./doing";
import { NEEDS_YOU, READY } from "./name-pill";
import { oldestNeed } from "./need-find";
import { openAsks } from "./open-asks";
import type { AssistantItem } from "./store";
import { turnStatus } from "./turn-status";

const AT = Date.UTC(2026, 10, 4, 12, 0, 0);
const run = (change: Partial<Run> = {}): Run => ({ runId: "first", title: "Finding ramen", state: "running", startedAt: AT, kind: "browser", ...change });
const offer = (change: Partial<Run> = {}) =>
  run({ state: "waiting", handover: true, open: true, site: "google.com", label: "Opened your browser on google.com", ...change });
const handover = (change: Partial<Run> = {}) =>
  run({ state: "waiting", handover: true, site: "x-kom.pl", label: "Asked you to take control on x-kom.pl", ...change });

const going = (runId: string, extra: Partial<GoingRun> = {}): GoingRun => ({
  runId,
  title: "Comparing power banks",
  startedAt: AT + 1000,
  beats: [],
  thread: null,
  state: "running",
  stop: { kind: "none" },
  ...extra,
});

/** The chat's rows for the tasks as the app draws them, and what the header would then say. */
function header(tasks: BrowserTasks, book: RunBook = { going: [], ended: [] }) {
  const rows = browserTaskRows(tasks.tasks, null) as AssistantItem[];
  const need = oldestNeed(rows);
  const status = turnStatus({ offline: false, needsYou: need !== null, active: undefined, working: false, turnEnded: false, lastWork: "" }).status;
  return { rows, need, asks: rows.reduce((n, row) => n + openAsks(row).length, 0), line: headerDoing(status, doingTasks(book, null), 0).status };
}

describe("what holds the header's Needs you", () => {
  it("is not a browser opened for the person: an offer asks nothing of them", () => {
    const tasks = new BrowserTasks(() => AT);
    tasks.seen([offer()]);
    const { rows, need, asks, line } = header(tasks);
    // the card still carries its Take control and Not now
    expect(rows[0]?.requests).toHaveLength(1);
    expect(need).toBeNull();
    expect(asks).toBe(0);
    expect(line).toBe(READY());
  });

  it("is a hand-over the task really waits on, until they say Not now", () => {
    const tasks = new BrowserTasks(() => AT);
    tasks.seen([handover()]);
    expect(header(tasks).line).toBe(NEEDS_YOU());
    expect(header(tasks).need).toMatchObject({ kind: "ask", ask: { source: "Take control on x-kom.pl" } });
    const ask = tasks.get("first")?.asks[0]?.id ?? "";
    tasks.declined("first", ask);
    expect(header(tasks).line).toBe(READY());
    // the task still reports the wait while its stop is on its way: it is the one they turned down, never a new ask
    tasks.seen([handover()]);
    expect(header(tasks).need).toBeNull();
  });

  it("is never a task that is over, whatever it was asking when it ended", () => {
    for (const outcome of ["done", "failed"] as const) {
      const tasks = new BrowserTasks(() => AT);
      tasks.seen([handover()]);
      expect(header(tasks).need).not.toBeNull();
      tasks.heard({ kind: "run_end", run: run(), outcome, at: AT + 5000 });
      const { need, asks, rows } = header(tasks);
      expect(need).toBeNull();
      expect(asks).toBe(0);
      expect(rows[0]?.requests?.[0]?.answer).toMatchObject({ outcome: "done", picked: ["closed"] });
    }
    // a run one sync no longer lists is only marked; a later sync that still leaves it out says it ended while this device was away
    const away = new BrowserTasks(() => AT);
    away.seen([handover()]);
    away.seen([], true, 1);
    expect(header(away).need).not.toBeNull();
    away.seen([], true, 2);
    expect(header(away).need).toBeNull();
  });

  it("lets a newer task's steps show beside an offer the person ignored", () => {
    const tasks = new BrowserTasks(() => AT);
    tasks.seen([offer()]);
    const next = going("second", { label: "I'm reading cyberport.at" });
    const book: RunBook = { going: [going("first", { state: "waiting", handover: true, open: true, label: "Opened your browser" }), next], ended: [] };
    expect(header(tasks, book).line).toBe("Reading cyberport.at…");
  });

  it("lets a newer task's steps show once Not now has been said to the first task, and while its stop is on its way", () => {
    const tasks = new BrowserTasks(() => AT);
    tasks.seen([handover()]);
    tasks.declined("first", tasks.get("first")?.asks[0]?.id ?? "");
    const book: RunBook = {
      going: [going("first", { state: "waiting", handover: true, label: "Asked you" }), going("second", { label: "I'm reading cyberport.at" })],
      ended: [],
    };
    expect(header(tasks, book).line).toBe("Reading cyberport.at…");
  });

  it("still holds the line when a browser the person holds is handed over to them, or a second task asks while the first runs", () => {
    const tasks = new BrowserTasks(() => AT);
    tasks.seen([run(), handover({ runId: "second" })]);
    expect(header(tasks).line).toBe(NEEDS_YOU());
  });
});
