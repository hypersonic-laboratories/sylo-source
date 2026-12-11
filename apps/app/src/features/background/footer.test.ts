import { describe, expect, test } from "vitest";

import { footerActs, hasFooter, type TaskActs } from "./footer";
import type { Task } from "./task";

const task = (over: Partial<Task> = {}): Task => ({
  id: "t1",
  title: "Find flights to Lisbon",
  emoji: "✈️",
  status: "running",
  now: "Comparing fees",
  startedAt: 1000,
  steps: [],
  groups: [],
  wrote: [],
  stop: "none",
  live: true,
  import: false,
  ...over,
});
const all: TaskActs = { stop: () => {}, reply: () => {}, open: () => {} };
const keys = (t: Task, a = all) => footerActs(t, a).acts.map((x) => x.key);

describe("a task's footer", () => {
  test("a running task offers Reply in chat and Stop, in that order, however many steps it has", () => {
    const steps = Array.from({ length: 8 }, (_, i) => ({ id: `s${i}`, label: `Step ${i}`, at: 1000 + i, state: "done" as const }));
    const t = task({ steps });
    expect(footerActs(t, all).acts.map((a) => a.label)).toEqual(["Reply in chat", "Stop"]);
    expect(hasFooter(t, all)).toBe(true);
  });

  test("a task waiting on an answer offers Answer in chat in the same place", () => {
    const t = task({ status: "needs", question: "Which airline?" });
    expect(footerActs(t, all).acts.map((a) => [a.label, a.testID])).toEqual([
      ["Answer in chat", "task-answer"],
      ["Stop", "task-stop"],
    ]);
  });

  test("a finished task offers its chat when it has one in the list, and no Stop", () => {
    const done = task({ status: "done", live: false, endedAt: 5000, chat: { name: "Main", thread: null, listed: true } });
    expect(keys(done)).toEqual(["open"]);
    expect(keys({ ...done, chat: { name: "Main", thread: null, listed: false } })).toEqual([]);
    expect(hasFooter({ ...done, chat: undefined }, all)).toBe(false);
  });

  test("a Stop on its way shows Stopping… and is not pressable again; a stop that did not land says so", () => {
    const asked = footerActs(task({ stop: "asked" }), all).acts.find((a) => a.key === "stop");
    expect(asked).toMatchObject({ label: "Stopping…", dimmed: true });
    expect(footerActs(task({ stop: "unsent" }), all).note).toMatch(/offline/);
    expect(footerActs(task({ stop: "unconfirmed" }), all).note).toMatch(/press Stop again/);
    expect(footerActs(task(), all).note).toBeNull();
  });

  test("an act the host cannot do is not offered, so a task with nothing to do has no footer", () => {
    expect(keys(task(), { stop: all.stop })).toEqual(["stop"]);
    expect(hasFooter(task(), {})).toBe(false);
  });

  test("a browser task waiting on your hand offers Take control first and Stop, never Reply or Answer in chat", () => {
    const t = task({ status: "needs", hand: true, question: "Tap Reserve to confirm 7:00 PM" });
    const acts: TaskActs = { ...all, takeover: () => {} };
    expect(footerActs(t, acts).acts.map((a) => [a.key, a.label, a.variant, a.testID])).toEqual([
      ["takeover", "Take control", "ink", "task-takeover"],
      ["stop", "Stop", "secondary", "task-stop"],
    ]);
  });

  test("a hand-over whose browser this chat does not hold falls back to the chat's reply", () => {
    const t = task({ status: "needs", hand: true, question: "Tap Reserve to confirm 7:00 PM" });
    expect(keys(t)).toEqual(["reply", "stop"]);
  });

  test("a waiting task that needs no browser is unchanged, even when the host can take over", () => {
    const t = task({ status: "needs", question: "Which airline?" });
    const acts: TaskActs = { ...all, takeover: () => {} };
    expect(footerActs(t, acts).acts.map((a) => [a.label, a.testID])).toEqual([
      ["Answer in chat", "task-answer"],
      ["Stop", "task-stop"],
    ]);
  });
});
