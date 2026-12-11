import { uiGlance } from "@sylo/cli/ui-page";
import { describe, expect, test } from "vitest";
import { MAX_PENDING_REPORTS, reportText, TASK_RESULTS_KEY, TASK_WORK_HEAD, type TaskReport, TaskReports } from "./task-report.ts";
import { memoryStore } from "./testing.ts";

const report = (runId: string, over: Partial<TaskReport> = {}): TaskReport => ({
  runId,
  title: "Flights",
  ending: "done",
  text: `Words of ${runId}.`,
  at: 0,
  done: true,
  ...over,
});

describe("the inbox of task results", () => {
  test("an id is never given twice, not even after every result is gone", async () => {
    const store = memoryStore();
    const reports = new TaskReports(store.checkpoints);
    await reports.post(report("a", { thread: "side" }));
    expect((await reports.pending()).map((each) => each.id)).toEqual([1]);
    // The thread is erased and nothing else is kept: the count must outlive the results.
    await reports.forget("side");
    expect(await reports.pending()).toEqual([]);
    await reports.post(report("b"));
    expect((await reports.pending()).map((each) => each.id)).toEqual([2]);
    await reports.consume([2]);
    await reports.post(report("c"));
    expect((await reports.pending()).map((each) => each.id)).toEqual([3]);
  });

  test("an id comes back in a new object over the same store, as it does after a restart", async () => {
    const store = memoryStore();
    await new TaskReports(store.checkpoints).post(report("a", { thread: "side" }));
    await new TaskReports(store.checkpoints).forget("side");
    await new TaskReports(store.checkpoints).post(report("b"));
    expect((await new TaskReports(store.checkpoints).pending()).map((each) => each.id)).toEqual([2]);
  });

  test("a result a turn took goes back as it was, with its id, and is not told twice if its end is posted again", async () => {
    const reports = new TaskReports(memoryStore().checkpoints);
    await reports.post(report("a"));
    const [first] = await reports.pending();
    await reports.consume([1]);
    expect(await reports.pending()).toEqual([]);
    expect(await reports.post(report("a"))).toBe(false);
    expect(await reports.restore([1, 99])).toEqual([1]);
    expect(await reports.pending()).toEqual([first]);
    // Restoring twice, or one that is pending, does nothing.
    expect(await reports.restore([1])).toEqual([]);
    expect(await reports.post(report("a"))).toBe(false);
    await reports.consume([1]);
    expect(await reports.post(report("a"))).toBe(false);
  });

  test("results restored keep their order beside newer ones", async () => {
    const reports = new TaskReports(memoryStore().checkpoints);
    await reports.post(report("a"));
    await reports.post(report("b"));
    await reports.consume([1]);
    await reports.post(report("c"));
    await reports.restore([1]);
    expect((await reports.pending()).map((each) => each.report?.runId)).toEqual(["a", "b", "c"]);
  });

  test("an erased thread takes its taken results with it, so none can come back", async () => {
    const reports = new TaskReports(memoryStore().checkpoints);
    await reports.post(report("a", { thread: "side" }));
    await reports.consume([1]);
    await reports.forget("side");
    expect(await reports.restore([1])).toEqual([]);
    expect(await reports.pending()).toEqual([]);
  });

  test("a result pushed out by too many waiting is remembered as told, so a restart does not post it again", async () => {
    const reports = new TaskReports(memoryStore().checkpoints);
    for (let n = 0; n <= MAX_PENDING_REPORTS; n++) {
      await reports.post(report(`run-${n}`));
    }
    expect(await reports.pending()).toHaveLength(MAX_PENDING_REPORTS);
    expect(await reports.post(report("run-0"))).toBe(false);
    expect(await reports.pending()).toHaveLength(MAX_PENDING_REPORTS);
  });
});

describe("what the model reads as a task's result", () => {
  test("a finished task's words come with the format of a UI block, so a reply can lay them out without having read its page", () => {
    const text = reportText({ title: "Post offices", ending: "done", text: "Fruitvale, 0.3 mi, until 4:30pm." });
    expect(text).toContain("Fruitvale, 0.3 mi, until 4:30pm.");
    expect(text).toContain(uiGlance());
    expect(text.indexOf("Fruitvale")).toBeLessThan(text.indexOf(uiGlance()));
  });

  test("a task that stopped or ended without finishing carries none of it", () => {
    expect(reportText({ title: "Post offices", ending: "stopped", text: "half" })).not.toContain("sylo-ui");
    expect(reportText({ title: "Post offices", ending: "failed", text: "", why: "no page" })).not.toContain("sylo-ui");
  });
});

describe("what a task keeps beside its words", () => {
  const kept = { next: ["Book the 9:40 flight"], notes: ["The fare leaves out a bag"], blockers: ["The airline site asked for a login"] };

  test("reportText puts them after the words, under plain labels, and before the format of a UI block", () => {
    const text = reportText({ title: "Flights", ending: "done", text: "Two direct flights.", ...kept });
    expect(text).toContain(
      "Two direct flights.\n\nNext steps it suggests:\n- Book the 9:40 flight\n\nNotes:\n- The fare leaves out a bag\n\nWhat blocked it:\n- The airline site asked for a login",
    );
    expect(text.indexOf("What blocked it:")).toBeLessThan(text.indexOf(uiGlance()));
  });

  test("they ride a task that stopped or failed too, and a list left out leaves its label out", () => {
    const stopped = reportText({ title: "Flights", ending: "stopped", text: "half", notes: ["Only half was read"] });
    expect(stopped).toContain("This is what it wrote before it ended:\n\nhalf\n\nNotes:\n- Only half was read");
    expect(stopped).not.toContain("Next steps it suggests:");
    const failed = reportText({ title: "Flights", ending: "failed", text: "", why: "no page", blockers: ["The site is down"] });
    expect(failed).toBe('The task "Flights" ended without finishing: no page.\n\nWhat blocked it:\n- The site is down');
  });

  test("a task that kept none reads as it did", () => {
    expect(reportText({ title: "Flights", ending: "stopped", text: "half" })).toBe(
      'They stopped the task "Flights". This is what it wrote before it ended:\n\nhalf',
    );
    expect(reportText({ title: "Flights", ending: "done", text: "Words.", next: [], notes: [""] })).not.toContain("Notes:");
  });

  test("a result kept before they existed is still read, and one with a malformed list is dropped as a whole, never read as text", async () => {
    const store = memoryStore();
    const old = { id: 1, runId: "a", title: "Flights", ending: "done" as const, text: "Old words.", at: 0, done: true };
    await store.checkpoints.put(TASK_RESULTS_KEY, new TextEncoder().encode(JSON.stringify({ next: 2, items: [old], taken: [], held: [] })));
    const reports = new TaskReports(store.checkpoints);
    expect((await reports.pending()).map((each) => each.text)).toEqual([reportText(old)]);
    await store.checkpoints.put(
      TASK_RESULTS_KEY,
      new TextEncoder().encode(JSON.stringify({ next: 2, items: [{ ...old, next: "Book it" }], taken: [], held: [] })),
    );
    expect(await reports.pending()).toEqual([]);
  });

  test("they are kept with the result and read back through a new object, as after a restart", async () => {
    const store = memoryStore();
    await new TaskReports(store.checkpoints).post(report("a", kept));
    expect((await new TaskReports(store.checkpoints).waiting())[0]).toMatchObject(kept);
    expect((await new TaskReports(store.checkpoints).pending())[0]?.text).toContain("Next steps it suggests:");
  });
});

describe("what the task ran, beside its words (O-S2rem)", () => {
  const work = "ran sylo browser open booking -> Hotel Aurora 142 EUR, Casa Lumen 128 EUR";

  test("post keeps `work`, and the result holds the fixed line and the work after the words", async () => {
    const reports = new TaskReports(memoryStore().checkpoints);
    await reports.post(report("a", { text: "It picked Casa Lumen.", work }));
    expect((await reports.waiting())[0]?.work).toBe(work);
    const text = (await reports.pending())[0]?.text ?? "";
    expect(text).toContain(`${TASK_WORK_HEAD}\n${work}`);
    expect(text.indexOf("It picked Casa Lumen.")).toBeLessThan(text.indexOf(TASK_WORK_HEAD));
    expect(text.indexOf(TASK_WORK_HEAD)).toBeLessThan(text.indexOf(uiGlance()));
  });

  test("with no work there is no header", async () => {
    const reports = new TaskReports(memoryStore().checkpoints);
    await reports.post(report("a"));
    expect((await reports.pending())[0]?.text).not.toContain(TASK_WORK_HEAD);
    expect(reportText({ title: "Flights", ending: "done", text: "Words.", work: "  " })).not.toContain(TASK_WORK_HEAD);
  });

  test("a task that did not finish hands over its work as well", () => {
    expect(reportText({ title: "Flights", ending: "failed", text: "half", why: "no page", work })).toContain(`${TASK_WORK_HEAD}\n${work}`);
  });

  test("a result sealed before `work` existed is read as it was", async () => {
    const store = memoryStore();
    await new TaskReports(store.checkpoints).post(report("a"));
    const [item] = await new TaskReports(store.checkpoints).waiting();
    expect(item).not.toHaveProperty("work");
  });
});
