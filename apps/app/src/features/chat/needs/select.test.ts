// The needs dock's selector and the captions: a side chat's task shows in the main chat, labelled, and its cards are the task row's own, so an
// answer from the dock is the frame the row sends.
import { describe, expect, it } from "vitest";

import type { BrowserTask } from "@/core/browser/tasks";
import type { SigninCard } from "@/core/vault/signin-core";
import { heard, type RunBook } from "../../things/runs";
import { browserTaskRows, rowOf, runOfRow } from "../browser/live/items";
import { signinPlacer } from "../browser/live/signins";
import { captionOf, labelOf, needsOf } from "./select";

const AT = Date.UTC(2026, 9, 17, 12, 0, 0);

const task = (change: Partial<BrowserTask> = {}): BrowserTask => ({
  runId: "run-side",
  title: "Lisbon flights",
  thread: "side-1",
  startedAt: AT,
  state: "waiting",
  visits: [],
  labels: [],
  asks: [],
  ...change,
});

const card = (change: Partial<SigninCard> = {}): SigninCard => ({
  requestId: "req-1",
  cardId: "req-1",
  runId: "run-side",
  phase: "open",
  field: "password",
  site: "united.com",
  username: true,
  expires: AT + 540_000,
  offers: { saved: [], seeds: [], mail: false, form: true },
  where: { kind: "cloud" },
  ...change,
});

const run = (runId: string, thread: string | null, emoji?: string) => ({
  runId,
  title: runId === "run-side" ? "Lisbon flights" : "Main errand",
  state: "waiting" as const,
  startedAt: AT,
  ...(thread === null ? {} : { thread }),
  kind: "browser" as const,
  ...(emoji === undefined ? {} : { emoji }),
});

const book = (...runs: ReturnType<typeof run>[]): RunBook =>
  runs.reduce<RunBook>((b, r) => heard(b, { kind: "run_start", run: r }, AT), { going: [], ended: [] });

describe("what waits on the person, across chats", () => {
  it("lists a side chat's sign-in in the main chat, named by its task's emoji and title", () => {
    const tasks = [task({ asks: [{ id: "handover-run-side-1", since: AT + 1 }] })];
    const signins = signinPlacer(() => AT + 2).place([card()], tasks);
    const needs = needsOf({ tasks, signins, book: book(run("run-side", "side-1", "✈️")), thread: null });
    expect(needs).toHaveLength(1);
    expect(needs[0]).toMatchObject({ runId: "run-side", emoji: "✈️", title: "Lisbon flights" });
    expect(needs[0]?.row.requests?.map((r) => r.request.kind)).toEqual(["signin"]);
  });

  it("lists a side chat's hand-over, a check for people or a captcha, in the main chat", () => {
    const tasks = [task({ asks: [{ id: "handover-run-side-1", since: AT + 1, site: "united.com" }] })];
    const needs = needsOf({ tasks, book: book(run("run-side", "side-1")), thread: null });
    expect(needs[0]?.row.requests?.map((r) => r.request.kind)).toEqual(["handoff"]);
    // no emoji of its own: the kind's own mark
    expect(needs[0]?.emoji).toBe("🌐");
  });

  it("answers with the task row's own cards: the same row id, run and request ids, so the frames are the same", () => {
    const tasks = [task({ asks: [{ id: "handover-run-side-1", since: AT + 1 }] })];
    const signins = signinPlacer(() => AT + 2).place([card()], tasks);
    const [need] = needsOf({ tasks, signins, book: book(run("run-side", "side-1")), thread: null });
    const [own] = browserTaskRows(tasks, "side-1", signins);
    expect(need?.row.id).toBe(rowOf("run-side"));
    expect(runOfRow(need?.row.id)).toBe("run-side");
    expect(need?.row.id).toBe(own?.id);
    expect(need?.row.requests?.map((r) => r.request)).toEqual(own?.requests?.map((r) => r.request));
  });

  it("leaves out the chat on screen's own tasks, answered or ended asks, a browser opened for them and a task with no ask", () => {
    const open = { id: "h1", since: AT };
    const tasks = [
      task({ runId: "mine", thread: "side-1", asks: [open] }),
      task({ runId: "done", asks: [{ ...open, answer: { outcome: "done", at: AT + 1 } }] }),
      task({ runId: "ended", asks: [open], ended: { outcome: "done", at: AT + 2 } }),
      task({ runId: "offer", asks: [{ ...open, open: true }] }),
      task({ runId: "quiet", state: "running" }),
    ];
    expect(needsOf({ tasks, book: book(), thread: "side-1" })).toEqual([]);
  });

  it("shows nothing for a side chat's own ask in the main chat's reading of another chat", () => {
    const tasks = [task({ runId: "main-task", thread: undefined, asks: [{ id: "h1", since: AT }] })];
    expect(needsOf({ tasks, book: book(run("main-task", null)), thread: null })).toEqual([]);
    expect(needsOf({ tasks, book: book(run("main-task", null)), thread: "side-1" })).toHaveLength(1);
  });
});

describe("the caption over a task's message", () => {
  const b = book(run("run-side", "side-1", "✈️"), run("run-main", null, "🍽️"));

  it("names a side chat's task over its message in the main chat", () => {
    expect(captionOf({ runId: "run-side", book: b, thread: null, asking: false })).toEqual({ emoji: "✈️", title: "Lisbon flights" });
  });

  it("names any task over its question, in its own chat too", () => {
    expect(captionOf({ runId: "run-main", book: b, thread: null, asking: true })).toEqual({ emoji: "🍽️", title: "Main errand" });
    expect(captionOf({ runId: "run-main", book: b, thread: null, asking: false })).toBeUndefined();
  });

  it("shows nothing for an unknown run or a message with no run", () => {
    expect(captionOf({ runId: "run-unknown", book: b, thread: null, asking: true })).toBeUndefined();
    expect(captionOf({ runId: undefined, book: b, thread: null, asking: true })).toBeUndefined();
    expect(labelOf(b, "run-unknown")).toBeUndefined();
  });
});

describe("a hand-over seen from another chat", () => {
  it("is one pointer naming the owning chat, found by the run book when the task carries none, and never the card's chat itself", () => {
    const tasks = [task({ thread: undefined as never, asks: [{ id: "handover-run-side-1", since: AT + 1 }] })];
    const [need] = needsOf({ tasks, book: book(run("run-side", "side-1")), thread: null });
    expect(need).toMatchObject({ runId: "run-side", thread: "side-1", pointer: true });
    expect(needsOf({ tasks, book: book(run("run-side", "side-1")), thread: "side-1" })).toEqual([]);
  });

  it("keeps a sign-in as a card of its own, which is no pointer", () => {
    const tasks = [task({ asks: [] })];
    const signins = signinPlacer(() => AT + 2).place([card()], tasks);
    expect(needsOf({ tasks, signins, book: book(run("run-side", "side-1")), thread: null })[0]?.pointer).toBe(false);
  });
});
