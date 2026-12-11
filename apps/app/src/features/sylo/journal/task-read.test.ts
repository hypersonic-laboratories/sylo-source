import { describe, expect, test } from "vitest";

import { taskFromDetail } from "../../background/task";
import { type JournalRead, journalReducer, NO_JOURNAL_READ, readOf, readTask } from "./task-read";
import { JournalRefusal, type RunDetail } from "./types";

const detail = (runId: string, over: Partial<RunDetail> = {}): RunDetail => ({
  runId,
  title: `run ${runId}`,
  steps: [],
  outcome: "done",
  startedAt: 1,
  ...over,
});

function reader(runs: Record<string, RunDetail>) {
  const asked: string[] = [];
  const read = async (id: string) => {
    asked.push(id);
    const found = runs[id];
    if (!found) throw new JournalRefusal("unknown");
    return found;
  };
  return { read, asked };
}

describe("reading a past task with its family", () => {
  test("a task's helpers become its groups, and one that cannot be read is left out", async () => {
    const { read } = reader({ p: detail("p", { helpers: ["a", "gone", "b"] }), a: detail("a", { parent: "p" }), b: detail("b", { parent: "p" }) });
    const task = await readTask("p", read);
    expect(task.groups.map((g) => g.id)).toEqual(["a", "b"]);
    expect(task.groups[0]).toMatchObject({ parentId: "p" });
  });

  test("at most eight helpers are read", async () => {
    const ids = Array.from({ length: 12 }, (_, i) => `h${i}`);
    const { read, asked } = reader({ p: detail("p", { helpers: ids }), ...Object.fromEntries(ids.map((id) => [id, detail(id)])) });
    const task = await readTask("p", read);
    expect(task.groups).toHaveLength(8);
    expect(asked).toHaveLength(9);
  });

  test("a helper's screen names the task it works for, when that can be read", async () => {
    const { read } = reader({ c: detail("c", { parent: "p" }), p: detail("p", { title: "lisbon trip" }) });
    expect(await readTask("c", read)).toMatchObject({ parentId: "p", parentTitle: "Lisbon trip" });
    const lonely = await readTask("c", reader({ c: detail("c", { parent: "p" }) }).read);
    expect(lonely.parentId).toBe("p");
    expect(lonely).not.toHaveProperty("parentTitle");
  });

  test("the task's own read failing fails the whole", async () => {
    await expect(readTask("nope", reader({}).read)).rejects.toBeInstanceOf(JournalRefusal);
  });
});

describe("what the task sheet shows of a task", () => {
  const ended = taskFromDetail(detail("r", { steps: [{ id: "s1", state: "done", label: "only after 10am", at: 5, kind: "steer" }] }));
  const forgotten = taskFromDetail(detail("r", { steps: [{ id: "s1", state: "done", label: "Deleted message", at: 5, kind: "steer" }] }));

  test("a task that ended shows the steps the server reads now, so a message deleted since is gone from it", () => {
    const shown = readOf(ended, { kind: "ready", task: forgotten });
    expect(shown.kind === "ready" && shown.task.steps.map((s) => s.label)).toEqual(["Deleted message"]);
    expect(readOf(ended, { kind: "failed", why: "offline" })).toEqual({ kind: "ready", task: ended });
  });

  test("a task this device holds is never loading: while the journal reads, ended or going, it is shown as heard", () => {
    expect(readOf(ended, { kind: "loading" })).toEqual({ kind: "ready", task: ended });
    const going = { ...ended, live: true };
    expect(readOf(going, { kind: "loading" })).toEqual({ kind: "ready", task: going });
    // only a task the device never heard of waits on the read
    expect(readOf(undefined, { kind: "loading" })).toEqual({ kind: "loading" });
  });

  test("a task that goes from live to over while the journal read is pending is on the screen at every step, never a skeleton", () => {
    const running = { ...ended, live: true };
    let state: JournalRead<"offline"> = NO_JOURNAL_READ;
    const seen: string[] = [];
    const show = (heard: typeof ended) => seen.push(readOf(heard, state.read).kind);
    // opened live: the read starts and answers
    state = journalReducer(state, { type: "ask", id: "r" });
    show(running);
    state = journalReducer(state, { type: "answer", id: "r", read: { kind: "ready", task: running } });
    show(running);
    // Stop: the task is over, the read is asked again and is pending
    state = journalReducer(state, { type: "ask", id: "r" });
    show(ended);
    state = journalReducer(state, { type: "answer", id: "r", read: { kind: "ready", task: forgotten } });
    show(ended);
    expect(seen).toEqual(["ready", "ready", "ready", "ready"]);
    expect(state.read).toMatchObject({ kind: "ready" });
  });

  test("a read taken while the task was going is added to, never swapped in, once the task is over: rows heard since stay, nothing shows running", () => {
    const step = (id: string, at: number, state: "running" | "done" = "done") => ({ id, state, label: `step ${id}`, at });
    // the sheet opened while the task ran: the journal's snapshot holds a, with b going
    const snapshot = taskFromDetail(detail("r", { outcome: undefined, steps: [step("a", 10), step("b", 20, "running")] }));
    // then the person pressed Stop: heard has the rows since, and the last one declined
    const stopped = {
      ...taskFromDetail(detail("r", { outcome: "stopped", steps: [step("a", 10), step("b", 20), step("c", 30)] })),
      live: false,
    };
    const shown = readOf(stopped, { kind: "ready", task: snapshot });
    expect(shown.kind === "ready" && shown.task.steps.map((s) => s.id)).toEqual(["a", "b", "c"]);
    expect(shown.kind === "ready" && shown.task.steps.some((s) => s.state === "running")).toBe(false);
  });

  test("the journal's read is kept when asked again for the same task, restarted for another, and a late answer for a task left is dropped", () => {
    const ready: JournalRead<"offline"> = { id: "a", read: { kind: "ready", task: ended } };
    expect(journalReducer(ready, { type: "ask", id: "a" })).toBe(ready);
    expect(journalReducer(ready, { type: "ask", id: "b" })).toEqual({ id: "b", read: { kind: "loading" } });
    expect(journalReducer(ready, { type: "answer", id: "z", read: { kind: "failed", why: "offline" } })).toBe(ready);
    // a failed read that is tried again waits visibly
    const failed: JournalRead<"offline"> = { id: "a", read: { kind: "failed", why: "offline" } };
    expect(journalReducer(failed, { type: "ask", id: "a" })).toEqual({ id: "a", read: { kind: "loading" } });
  });

  test("a task going keeps the steps before the twenty the server tells a device, read from the server, and none twice or still going", () => {
    const step = (id: string, at: number, state: "running" | "done" = "done") => ({ id, state, label: `step ${id}`, at, detail: `line ${id}` });
    const heard = {
      ...taskFromDetail(detail("r", { outcome: undefined, steps: [step("s3", 30), step("s4", 40)] })),
      live: true,
    };
    const kept = taskFromDetail(
      detail("r", { outcome: undefined, steps: [step("s1", 10), step("s2", 20), step("s3", 30), step("s4", 40), step("s5", 50, "running")] }),
    );
    const shown = readOf(heard, { kind: "ready", task: kept });
    expect(shown.kind === "ready" && shown.task.steps.map((s) => s.id)).toEqual(["s1", "s2", "s3", "s4"]);
    expect(shown.kind === "ready" && shown.task.steps.map((s) => s.detail)).toEqual(["line s1", "line s2", "line s3", "line s4"]);
    expect(readOf(heard, { kind: "loading" })).toEqual({ kind: "ready", task: heard });
    expect(readOf(heard, { kind: "failed", why: "offline" })).toEqual({ kind: "ready", task: heard });
  });

  test("a task whose server keeps still older steps says so, going or ended, so the sheet can ask for them", () => {
    const step = (id: string, at: number) => ({ id, state: "done" as const, label: `step ${id}`, at });
    const heard = { ...taskFromDetail(detail("r", { outcome: undefined, steps: [step("s30", 300)] })), live: true };
    const page = taskFromDetail(detail("r", { outcome: undefined, earlier: true, steps: [step("s29", 290), step("s30", 300)] }));
    const going = readOf(heard, { kind: "ready", task: page });
    expect(going.kind === "ready" && going.task.more).toBe(true);
    expect(going.kind === "ready" && going.task.steps.map((s) => s.id)).toEqual(["s29", "s30"]);
    const done = readOf(ended, { kind: "ready", task: { ...forgotten, more: true } });
    expect(done.kind === "ready" && done.task.more).toBe(true);
    const whole = readOf(heard, { kind: "ready", task: taskFromDetail(detail("r", { outcome: undefined, steps: [step("s30", 300)] })) });
    expect(whole.kind === "ready" && whole.task).not.toHaveProperty("more");
  });

  test("a task going is shown as it is heard, and one never heard is the read alone", () => {
    const going = { ...ended, live: true };
    expect(readOf(going, { kind: "ready", task: forgotten })).toEqual({ kind: "ready", task: going });
    expect(readOf(undefined, { kind: "failed", why: "offline" })).toEqual({ kind: "failed", why: "offline" });
  });
});
