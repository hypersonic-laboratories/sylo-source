import { describe, expect, test } from "vitest";
import type { Task, TaskStep } from "./task";
import { inCaption, inLabel, stepCount, threadOf } from "./thread";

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

const shape = (t: Task) =>
  threadOf(t).map((e) =>
    e.kind === "work" ? `work:${e.steps.map((s) => s.id).join("+")}` : e.kind === "in" ? `in:${e.from}:${e.text}` : `${e.kind}:${"text" in e ? e.text : e.id}`,
  );

describe("a task's detail as a thread", () => {
  test("the brief opens it, the steps between two messages are one folded row, and what it wrote stands where it was written", () => {
    const t = task({
      brief: "Find me flights to Lisbon in March",
      steps: [step("1", "Searched the web", 2000), step("2", "Opened tap.pt", 3000), step("3", "Read the fares", 5000)],
      wrote: [{ id: "w1", at: 4000, text: "Found two nonstop options." }],
    });
    expect(shape(t)).toEqual(["brief:Find me flights to Lisbon in March", "work:1+2", "said:Found two nonstop options.", "work:3"]);
  });

  test("words that reached it are messages in the thread, whose they are from the kind, in the order the run gave", () => {
    const t = task({
      brief: "Plan Lisbon",
      steps: [
        step("1", "Searched the web", 2000),
        step("2", "No overnight flights, and a window seat if there is one", 2500, { kind: "told" }),
        step("3", "Compared fares", 3000),
        step("4", "Only after 10am", 3500, { kind: "steer" }),
        step("5", "Opened tap.pt", 4000),
      ],
    });
    expect(shape(t)).toEqual([
      "brief:Plan Lisbon",
      "work:1",
      "in:sylo:No overnight flights, and a window seat if there is one",
      "work:3",
      "in:you:Only after 10am",
      "work:5",
    ]);
  });

  test("a task that started helpers has a row for each among its work, by when it started", () => {
    const helper = task({ id: "h", title: "Baggage fees", startedAt: 2500 });
    const t = task({ steps: [step("1", "a", 2000), step("2", "b", 3000)], groups: [helper] });
    expect(shape(t)).toEqual(["work:1", "helper:h", "work:2"]);
  });

  test("a waiting task's question is not said twice", () => {
    const t = task({
      question: "Which one?",
      wrote: [
        { id: "w", at: 3000, text: "Which one?" },
        { id: "x", at: 2000, text: "Two fit." },
      ],
    });
    expect(shape(t)).toEqual(["said:Two fit."]);
  });

  test("a task read from the journal ends with the words it closed with, as its last message", () => {
    const t = task({ endedAt: 9000, summary: "Four of five done in order.", steps: [step("1", "Opened bbc.com", 2000)] });
    expect(shape(t)).toEqual(["work:1", "said:Four of five done in order."]);
    // one that has its own messages, or did not finish well, adds nothing
    expect(shape(task({ endedAt: 9000, summary: "Done.", wrote: [{ id: "w", at: 5000, text: "Here it is." }] }))).toEqual(["said:Here it is."]);
    expect(shape(task({ endedAt: 9000, status: "failed", summary: "Nope" }))).toEqual([]);
  });

  test("a task with nothing kept has an empty thread", () => {
    expect(threadOf(task({}))).toEqual([]);
  });

  test("a folded row counts its steps", () => {
    expect(stepCount([step("1", "a", 1)])).toBe("1 step");
    expect(stepCount([step("1", "a", 1), step("2", "b", 2)])).toBe("2 steps");
  });

  test("the captions say whose words they are and never call anyone an agent or an assistant", () => {
    const brief = threadOf(task({ brief: "Do it" }))[0];
    const told = { kind: "in", id: "2", at: 1, text: "Window seat", from: "sylo" } as const;
    const steer = { kind: "in", id: "3", at: 1, text: "After 10am", from: "you" } as const;
    if (brief?.kind !== "brief") throw new Error("a brief opens the thread");
    expect(inCaption(brief, "Sylo", "9:40 AM")).toBe("From Sylo · 9:40 AM");
    expect(inCaption(told, "Sylo", "9:41 AM")).toBe("Sylo · 9:41 AM");
    expect(inCaption(steer, "Sylo", "9:42 AM")).toBe("You · 9:42 AM");
    expect(inLabel(steer, "Sylo", "9:42 AM")).toBe("You said. After 10am. 9:42 AM");
    for (const words of [inCaption(brief, "Sylo", "x"), inCaption(told, "Sylo", "x"), inLabel(told, "Sylo", "x")])
      expect(words).not.toMatch(/agent|assistant|bot\b/i);
  });

  test("a brief that is the person's own message, from a task started before it was named for its work, is captioned as theirs, never as your Sylo's", () => {
    const words = "Actually, make it euros instead of dollars";
    const theirs = threadOf(task({ title: words, brief: words }))[0];
    if (theirs?.kind !== "brief") throw new Error("a brief opens the thread");
    expect(inCaption(theirs, "Max", "6:03 PM")).toBe("You · 6:03 PM");
    expect(inLabel(theirs, "Max", "6:03 PM")).toBe(`You said. ${words}. 6:03 PM`);
    const long = "Find three apartments under $2,400 near downtown Austin with laundry and check which allow cats";
    const cut = threadOf(task({ title: long.slice(0, 60).trim(), brief: long }))[0];
    if (cut?.kind !== "brief") throw new Error("a brief opens the thread");
    expect(inCaption(cut, "Max", "x")).toBe("You · x");
    const written = threadOf(task({ title: "Convert the pricing table to euros", brief: "Change the billing page's pricing table from dollars to euros." }))[0];
    if (written?.kind !== "brief") throw new Error("a brief opens the thread");
    expect(inCaption(written, "Max", "6:03 PM")).toBe("From Max · 6:03 PM");
  });
});
