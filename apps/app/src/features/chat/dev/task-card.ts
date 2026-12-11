/**
 * `/chat?state=task-card` (the sample-data build): the running-task card in each state, the to-do capsule, and the Receipt beside them, over a run book
 * filled the way a session's frames fill it, so the card, the book and the words are the ones a person's device runs.
 */

import type { Run } from "@sylo/protocol/client/session";
import { useRuns } from "@/features/things/run-link";
import { EMPTY_BOOK, heard } from "@/features/things/runs";
import { standInTaskCardOps } from "../live-chat";
import { type ChatItem, useChat } from "../store";
import type { DevStates } from "./types";

type Started = NonNullable<Extract<ChatItem, { kind: "assistant" }>["started"]>;

const HOTELS = "Finding hotels in Lisbon";

function seed(): void {
  const at = Date.now() - 4 * 60_000;
  const run = (runId: string, extra: Partial<Run> = {}): Run => ({ runId, title: HOTELS, state: "running", startedAt: at, emoji: "🏨", ...extra });
  const events: Parameters<typeof heard>[1][] = [];
  events.push({ kind: "run_start", run: run("run-started") });
  events.push({ kind: "run_start", run: run("run-working", { label: "Comparing 14 hotels near Alfama", progress: 55 }) });
  events.push({ kind: "run_start", run: run("run-asking", { state: "waiting", question: "Is $240 a night your limit?", progress: 70 }) });
  const done = run("run-done");
  events.push({ kind: "run_start", run: done }, { kind: "run_end", run: done, outcome: "done", at: at + 4 * 60_000, summary: "Found 3 hotels under $240" });
  const failed = run("run-failed", { title: "Booking a table at Bar Alfama" });
  events.push({ kind: "run_start", run: failed }, { kind: "run_end", run: failed, outcome: "failed", at: at + 2 * 60_000 });
  const stopped = run("run-stopped", { title: "Comparing flights to Porto", emoji: "✈️" });
  events.push({ kind: "run_start", run: stopped }, { kind: "run_end", run: stopped, outcome: "stopped", at: at + 90_000 });
  const long = run("run-long", {
    title: "Comparing renters insurance quotes from Lemonade, State Farm and Geico",
    emoji: "🛡️",
    label: "Reading the Geico quote for the Brooklyn apartment",
    progress: 30,
  });
  events.push({ kind: "run_start", run: long });
  useRuns.setState({ book: events.reduce((book, event, i) => heard(book, event, at + i), EMPTY_BOOK) });
}

function row(id: string, words: string, extra: Partial<Extract<ChatItem, { kind: "assistant" }>>, at: number): ChatItem {
  return {
    kind: "assistant",
    id,
    trigger: "message",
    startedAt: at,
    firstEventAt: at,
    steps: [],
    text: words,
    textAt: at,
    textDone: true,
    phase: "done",
    completedAt: at,
    workedMs: null,
    ...extra,
  };
}

const card = (runId: string, title: string, emoji: string): Started => ({ runId, title, emoji });

function show(): void {
  seed();
  // the sample chat has no Sylo to take the two silent ops: its cards offer Undo and Try again so they can be seen
  standInTaskCardOps(true);
  const now = Date.now();
  const rows: [string, Partial<Extract<ChatItem, { kind: "assistant" }>>][] = [
    ["On it.", { started: card("run-started", HOTELS, "🏨") }],
    ["", { started: card("run-working", HOTELS, "🏨") }],
    ["", { started: card("run-long", "Comparing renters insurance quotes from Lemonade, State Farm and Geico", "🛡️") }],
    ["", { started: card("run-asking", HOTELS, "🏨") }],
    ["", { started: card("run-done", HOTELS, "🏨") }],
    ["", { started: card("run-failed", "Booking a table at Bar Alfama", "🏨") }],
    ["", { started: card("run-stopped", "Comparing flights to Porto", "✈️") }],
    // a run this device no longer holds (a card from an earlier launch): a quiet link to the task
    ["", { started: card("run-past", "Finding a plumber in Brooklyn", "🔧") }],
    ["Got it.", { todoed: [{ id: "todo-dev", kind: "todo", target: "t-devoatmilk", change: "added", standing: "current", title: "Buy oat milk", count: 8 }] }],
    ["Done.", { todoed: [{ id: "todo-dev-gone", kind: "todo", target: "t-devgone000", change: "added", standing: "gone", title: "Buy oat milk", count: 7 }] }],
  ];
  useChat.setState((s) => ({
    items: [
      ...s.items,
      { kind: "user", id: `u-dev-${s.items.length}`, text: "Find me a hotel in Lisbon", at: 0 },
      ...rows.map(([words, extra], i) => row(`a-dev-task-${i}`, words, extra, now - 5000 + i)),
    ],
  }));
}

export const DEV: DevStates = { "task-card": show };
