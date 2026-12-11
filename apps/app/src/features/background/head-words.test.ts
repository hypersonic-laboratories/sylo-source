import { describe, expect, test } from "vitest";
import { filePathOf } from "../../../test-support/file-path";
import { readFileSync } from "../../ui/headlessChrome";
import { readOf } from "../sylo/journal/task-read";
import type { RunDetail } from "../sylo/journal/types";
import { liveThings } from "../things/live-model";
import { pastRun } from "../things/restore";
import { type EndedRun, restored, type Written, type WrittenBy } from "../things/runs";
import { headOf } from "./activity";
import { HEAD_LINES, headWords, outcomeWords, partsOf } from "./head-words";
import { FIXTURES, type HeadFixture } from "./head-words.fixtures";
import { type Task, taskFromDetail, taskIn } from "./task";

describe("headWords: every fixture gives its exact line and paragraph", () => {
  for (const f of FIXTURES) {
    test(f.name, () => {
      const head = headWords({ summary: f.summary, debrief: f.debrief, closing: f.closing });
      expect(head.line).toBe(f.line);
      expect(head.summary).toBe(f.paragraph);
    });
  }
});

describe("headWords: what must never show", () => {
  const sweep = FIXTURES.map((f) => [f.name, headWords({ summary: f.summary, debrief: f.debrief, closing: f.closing })] as const);
  test.each(sweep)("%s", (_name, head) => {
    if (head.summary !== undefined) {
      expect(head.summary).not.toBe(head.line);
      expect(head.line === undefined ? "" : head.line).not.toContain(head.summary);
      expect(head.summary).not.toContain("sylo-ui");
      expect(head.summary).not.toMatch(/ · /);
      expect(head.summary).not.toMatch(/ \| /);
    }
    expect(head.line).not.toBe("sylo-ui");
  });
});

describe("partsOf", () => {
  test("a laid-out block's text is prose and its table is structure, in order; markdown tables and lists are structure", () => {
    const parts = partsOf(`Intro.\n\n${FIXTURES.find((f) => f.line?.startsWith("Oldest is Lisbon, with a founding date near the 8th"))?.closing}\n\nOutro.`);
    expect(parts.map((p) => p.kind)).toEqual(["prose", "prose", "structure", "prose", "prose"]);
  });
});

describe("outcomeWords", () => {
  test("a stored line is plain words; a lone lowercase token or nothing is none", () => {
    expect(outcomeWords("**Two** flights")).toBe("Two flights");
    expect(outcomeWords("sylo-ui")).toBeUndefined();
    expect(outcomeWords("  ")).toBeUndefined();
    expect(outcomeWords(undefined)).toBeUndefined();
  });
});

describe("the one clamp", () => {
  test("is a number of lines for each text, owned here", () => {
    expect(HEAD_LINES).toEqual({ outcome: 3, summary: 4 });
  });
});

/** A fixture as the server's record of a done task: a `wrote` step with the whole words, the label cut at 80 as the loop cuts it. */
function stepsOf(closing: string) {
  const first = closing.split("\n").find((l) => l.trim() !== "") ?? closing;
  const label = first.length > 80 ? `${first.slice(0, 79).trimEnd()}…` : first;
  return [
    { stepId: "0", label: "Searching the web", at: 1500, state: "done" as const, kind: "search" as const },
    { stepId: "w1", label, at: 4000, state: "done" as const, kind: "wrote" as const, ...(label === closing ? {} : { words: closing }) },
  ];
}

const ENDED: Omit<EndedRun, "steps"> = { runId: "r", title: "x", startedAt: 1000, beats: [], thread: null, ending: "done", endedAt: 5000, stopSent: false };

describe("parity: one record, one head, whatever this device held of it", () => {
  const withReply = FIXTURES.filter((f) => f.closing !== undefined && f.debrief === undefined);
  for (const f of withReply as readonly (HeadFixture & { closing: string })[]) {
    test(f.name, () => {
      const steps = stepsOf(f.closing);
      const detail: RunDetail = {
        runId: "r",
        title: "x",
        steps: steps.map((s) => ({ id: s.stepId, state: s.state, label: s.label, at: s.at, kind: s.kind, ...("words" in s ? { words: s.words } : null) })),
        outcome: "done",
        startedAt: 1000,
        endedAt: 5000,
        ...(f.summary === undefined ? null : { summary: f.summary }),
      };
      const chat: WrittenBy = new Map([["r", [{ id: "m", at: 4000, text: f.closing, raw: f.closing } as Written]]]);
      const none: WrittenBy = new Map();
      const ended: EndedRun = { ...ENDED, steps, ...(f.summary === undefined ? null : { summary: f.summary }) };
      const past = pastRun(detail);
      const restoredRun = past === undefined ? undefined : restored({ going: [], ended: [] }, [past]).ended[0];
      const heard = taskIn({ going: [], ended: [ended] }, none, "r", new Map()) as Task;
      const tasks: Task[] = [
        heard, // live: the run_step words
        taskIn({ going: [], ended: [{ ...ended, steps: [] }] }, chat, "r", new Map()) as Task, // only the chat message
        taskIn({ going: [], ended: restoredRun === undefined ? [] : [restoredRun] }, none, "r", new Map()) as Task, // restored by pastRun
        taskFromDetail(detail), // the journal's read
      ];
      const readJournal = readOf(tasks[2], { kind: "ready", task: tasks[3] as Task });
      if (readJournal.kind === "ready") tasks.push(readJournal.task);
      const heads = tasks.map((t) => headOf(t));
      for (const head of heads) expect(head).toEqual(heads[0]);
      expect(heads[0]?.line).toBe(f.line);
      expect(heads[0]?.summary).toBe(f.paragraph);
      // the list's row says the head's line (a row of the Tasks tab, a task of the sheet), from the same record, however this device holds it
      for (const [book, written] of [
        [{ going: [], ended: [ended] }, none],
        [{ going: [], ended: [{ ...ended, steps: [] }] }, chat],
        [{ going: [], ended: restoredRun === undefined ? [] : [restoredRun] }, none],
      ] as const) {
        expect(liveThings(book, new Map(), "Sylo", written)[0]?.line).toBe(f.line);
      }
    });
  }
});

const ROOT = filePathOf(new URL("./", import.meta.url));

describe("one function for every platform", () => {
  test("the head's words and their screen have no branch on the platform", () => {
    for (const file of ["head-words.ts", "TaskHeader.tsx"]) {
      expect(readFileSync(`${ROOT}/${file}`, "utf8"), file).not.toMatch(/Platform\.(OS|select)/);
    }
  });
});

describe("the journal's read says how an ended task closed", () => {
  test("a task heard without its closing words takes them from the record, and a record without any never erases what was heard", () => {
    const words = "Oldest is Lisbon, around the 8th century BC. Rome follows. The rest are younger.";
    const detail: RunDetail = {
      runId: "r",
      title: "x",
      steps: [{ id: "w1", state: "done", label: "Oldest is Lisbon, around the 8th century BC. Rome follows. The…", at: 4000, kind: "wrote", words }],
      outcome: "done",
      startedAt: 1000,
      endedAt: 5000,
    };
    const heard = taskFromDetail({ ...detail, steps: [{ ...detail.steps[0], words: undefined } as RunDetail["steps"][number]] });
    expect(headOf(heard).summary).toBeUndefined();
    const read = readOf(heard, { kind: "ready", task: taskFromDetail(detail) });
    expect(read.kind === "ready" ? headOf(read.task) : undefined).toMatchObject({
      line: "Oldest is Lisbon, around the 8th century BC.",
      summary: "Rome follows. The rest are younger.",
    });
    const withClosing = taskFromDetail(detail);
    const bare = taskFromDetail({ ...detail, steps: [] });
    const kept = readOf(withClosing, { kind: "ready", task: bare });
    expect(kept.kind === "ready" ? kept.task.closing : undefined).toBe(words);
  });
});

describe("an account said nowhere else is never cut", () => {
  test("the task's own account (rule 874) is whole on screen: no line limit; a reply's paragraph keeps the limit", () => {
    const account = `${"I tried every time on Saturday and Sunday at Prado. ".repeat(8)}The last one said no tables until December.`;
    expect(headWords({ summary: "Nothing was free", debrief: account }).whole).toBe(true);
    expect(headWords({ summary: "Nothing was free", closing: "Nothing was free. Two were full." }).whole).toBeUndefined();
    const header = readFileSync(`${ROOT}/TaskHeader.tsx`, "utf8");
    expect(header).toMatch(/numberOfLines=\{whole === true \? undefined : HEAD_LINES\.summary\}/);
  });
  test("a block cut off while open is structure, never its cells as a sentence", () => {
    const cut = ["Oldest first.", "", "```sylo-ui", "root = Stack([t])", 't = Table([["Capital", "Founded"], ["Lisbon", "c. 8th c. BC"], ["Ro'].join("\n");
    expect(headWords({ closing: cut }).summary).toBeUndefined();
    expect(headWords({ summary: "sylo-ui", closing: cut }).line).toBe("Oldest first.");
  });
});
