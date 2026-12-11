/**
 * States for the app a task is making: the chat draws the app where the task's chip would stand (../AppCard.tsx). `/chat?state=<name>` plays them in the sample-data build,
 * and `/app-card?state=<building|installed|failed|all>` in a testing build (the build flag of pod apps, never a store build), where the real rows are drawn from a run book over an empty page.
 *
 *   building    "Building…" under a name the draft's id spoke
 *   installed   "Installed · Open", the app's own tile and name; the card opens /apps/a-habits
 *   failed      "Couldn't install" and the reason the server wrote
 *   all         the three, one under another, then a plain task chip
 */

import type { Run } from "@sylo/protocol/client/session";
import { setPodApps, setPodOffered } from "@/apps/registry";
import { podPackGlyphs, whenPodPack } from "@/design/glyphs/pod-glyph";
import { EMPTY_BOOK, heard, type RunBook } from "@/features/things/runs";
import { type ChatItem, useChat } from "../store";
import type { DevStates } from "./types";

type Started = NonNullable<Extract<ChatItem, { kind: "assistant" }>["started"]>;

function row(id: string, words: string, started: Started, at: number): ChatItem {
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
    started,
  };
}

const ASK = "Make me a habit tracker app";
const CHIP: Started = { runId: "run-flights", title: "Finding flights to Lisbon", emoji: "✈️" };
const BUILDING: Started = { runId: "run-habits", title: "Habit tracker", emoji: "🧩", app: { id: "a-habits", state: "building" } };
const INSTALLED: Started = { runId: "run-habits", title: "Habit tracker", emoji: "🧩", app: { id: "a-habits", state: "installed" } };
const FAILED: Started = {
  runId: "run-habits",
  title: "Habit tracker",
  emoji: "🧩",
  app: { id: "a-habits", state: "failed", why: "The draft never passed its check, so it was not installed" },
};

function show(...rows: readonly [string, Started][]) {
  const now = Date.now();
  useChat.setState((s) => ({
    items: [
      ...s.items,
      { kind: "user", id: `u-dev-${s.items.length}`, text: ASK, at: 0 },
      ...rows.map(([words, started], at) => row(`a-dev-app-${at}`, words, started, now - 5000 + at)),
    ],
  }));
}

/** The installed app's own tile and name come from the registry, as they do once the edge's list reaches the device. */
function installed() {
  setPodOffered(true);
  // listed once the glyph pack is in, as the sync lists it (usePodBundlesSync)
  whenPodPack(() => setPodApps([{ id: "a-habits", name: "Habits", kind: "view", source: { kind: "own" }, glyphs: podPackGlyphs("check-circle") }]));
}

/**
 * The run book a session's frames would have filled for the named state (a start, an update with the app, and for Installed and Failed its end): `startedRows` draws the rows
 * from it, as a signed-in chat does, so the wire, the book and the card are the ones a person's device runs.
 */
export function appCardBook(name: string): RunBook {
  const all = name === "all";
  const pick = (state: string) => all || name === state;
  const events: Parameters<typeof heard>[1][] = [];
  const at = Date.now() - 60_000;
  const run = (runId: string, title: string, extra: Partial<Run>): Run => ({ runId, title, state: "running", startedAt: at, emoji: "🧩", ...extra });
  if (pick("building")) events.push({ kind: "run_start", run: run("run-building", "Habit tracker", { app: { id: "a-habits", state: "building" } }) });
  if (pick("installed")) {
    const done = run("run-installed", "Habit tracker", { app: { id: "a-habits", state: "installed" } });
    events.push({ kind: "run_start", run: done }, { kind: "run_end", run: done, outcome: "done", at: at + 30_000 });
  }
  if (pick("failed")) {
    const failed = run("run-failed", "Habit tracker", { app: FAILED.app as NonNullable<Started["app"]> });
    events.push({ kind: "run_start", run: failed }, { kind: "run_end", run: failed, outcome: "done", at: at + 20_000 });
  }
  if (all) events.push({ kind: "run_start", run: run("run-flights", "Finding flights to Lisbon", { emoji: "✈️" }) });
  return events.reduce((book, event, i) => heard(book, event, at + i), EMPTY_BOOK);
}

/** Puts the installed app in the registry, as the edge's list does once it reaches the device. */
export function appCardInstalled(): void {
  installed();
}

/** The chat as the named state has it; anything else leaves the chat as it is. */
export function appCardFixture(name: string): void {
  if (name === "building") {
    show(["On it. I'll tell you when it's in.", BUILDING]);
  } else if (name === "installed") {
    installed();
    show(["Your habit tracker is in.", INSTALLED]);
  } else if (name === "failed") {
    show(["That didn't work out.", FAILED]);
  } else if (name === "all") {
    installed();
    show(["On it.", BUILDING], ["It is in.", INSTALLED], ["That didn't work out.", FAILED], ["I'll look for flights.", CHIP]);
  }
}

export const DEV: DevStates = {
  "app-card-building": () => appCardFixture("building"),
  "app-card-installed": () => appCardFixture("installed"),
  "app-card-failed": () => appCardFixture("failed"),
  "app-card-all": () => appCardFixture("all"),
};
