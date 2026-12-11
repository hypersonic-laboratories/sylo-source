/**
 * The header's line, from the wire's own shapes: the chat's snapshot (a reply, the presence, a browser task) through the same steps the screen
 * takes (presenceOf, threadItems, the run book, turnStatus, headerDoing). A finished reply with a task running says the task's line, whatever
 * the presence shows for the task.
 */
import type { PresenceFrame } from "@sylo/protocol/client/frames";
import type { Run } from "@sylo/protocol/client/session";
import { describe, expect, test } from "vitest";

import type { ChatSnapshot } from "@/core/chat/store";
import type { ThreadItem } from "@/core/chat/thread";
import { moodFor, usePresence } from "../../presence/store";

import { EMPTY_BOOK, seen } from "../things/runs";
import { doingTasks, headerDoing } from "./doing";
import type { AssistantItem } from "./store";
import { newMemo, presenceOf, threadItems } from "./thread-map";
import { turnStatus, turnWorks, WORKING_ON_IT } from "./turn-status";

const NOW = 1_800_000_000_000;

function snapshot(patch: Partial<ChatSnapshot>): ChatSnapshot {
  return {
    items: [],
    documents: [],
    steps: [],
    deletedMessages: [],
    presence: undefined,
    runs: [],
    cards: [],
    approvals: [],
    approvalReceipts: [],
    routineCards: [],
    routineReceipts: [],
    routines: undefined,
    routinesPausing: new Map(),
    routinesRenewing: new Set(),
    status: { kind: "connected" },
    isOpen: true,
    isOutdated: false,
    isReplying: false,
    notice: undefined,
    profile: undefined,
    appsRecord: undefined,
    hubStatus: undefined,
    prefsView: undefined,
    prefsHeld: undefined,
    erasing: [],
    erased: [],
    erasures: new Map(),
    historyLagging: false,
    history: { window: undefined, more: { before: false, after: false }, exhausted: new Set(), opened: new Set(), reading: false },
    hasSynced: true,
    isRestored: false,
    isSynced: true,
    keepsThreads: true,
    isSyncHeld: false,
    threads: new Map(),
    threadChanges: new Map(),
    hosts: [],
    ...patch,
  } as ChatSnapshot;
}

const person = (key: string, text: string): ThreadItem => ({ kind: "person", key, text, status: "sent", at: NOW - 9000 });
const reply = (key: string, text: string, isStreaming: boolean): ThreadItem => ({ kind: "sylo", key, text, isStreaming, at: NOW - 5000 });
const presence = (state: PresenceFrame["state"], label?: string): PresenceFrame => ({
  type: "presence",
  state,
  since: NOW - 6000,
  ...(label ? { label } : null),
});
/** A browser task as the wire announces it: running, on a site, no label of its own until it names a step. */
const browserTask = (extra: Partial<Run> = {}): Run => ({
  runId: "run-1",
  title: "Lisbon hotels under 150 euros",
  state: "running",
  startedAt: NOW - 4000,
  kind: "browser",
  site: "booking.com",
  ...extra,
});

/** What the screen shows under the name for one snapshot, run through the steps the chat screen takes. */
function lineFor(snap: ChatSnapshot, carry: { lastWork: string; turnEnded: boolean }): { status: string; task?: string } {
  const memo = newMemo();
  const { items, activeTurnId } = threadItems(snap, memo, NOW);
  const active = items.find((it) => it.id === activeTurnId) as AssistantItem | undefined;
  const next = presenceOf(snap, { asks: snap.cards.length, rows: false });
  const base = usePresence.getState().snapshot;
  const shown = { ...base, ...next };
  const mood = moodFor(shown, { listening: false, pullArmed: false, pleasedFlash: false } as never);
  const turn = turnStatus({
    offline: mood === "offline",
    needsYou: false,
    active,
    working: turnWorks(mood, shown.activity),
    elsewhere: mood === "working" && shown.activity?.turn !== true,
    step: shown.activity?.step,
    turnEnded: carry.turnEnded,
    lastWork: carry.lastWork,
  });
  carry.lastWork = turn.lastWork;
  const book = seen(EMPTY_BOOK, snap.runs, { isSynced: true, isOpen: true } as never, NOW);
  return headerDoing(turn.status, doingTasks(book, null), NOW);
}

describe("the header's line with a task running behind a finished reply", () => {
  const asked = person("p:1", "Research ten Lisbon hotels");
  const told = reply("s:1", "On it. It is running in the background. What's first on your plate?", false);

  test("while the reply is being written the line says so", () => {
    const carry = { lastWork: WORKING_ON_IT(), turnEnded: false };
    const now = lineFor(snapshot({ items: [asked, reply("s:1", "On it.", true)], presence: presence("thinking"), runs: [browserTask()] }), carry);
    expect(now.status).toBe("Writing…");
  });

  test("once the turn is over and the presence shows the task's work, the task's line is under the name, not the turn's last words", () => {
    const carry = { lastWork: WORKING_ON_IT(), turnEnded: false };
    // the reply was streaming: "Writing…" is held as the turn's last words
    lineFor(snapshot({ items: [asked, reply("s:1", "On it.", true)], presence: presence("thinking"), runs: [browserTask()] }), carry);
    expect(carry.lastWork).toBe("Writing…");
    // the turn ends; the server's presence is now the task's work
    const after = lineFor(
      snapshot({
        items: [asked, told],
        presence: presence("working", "Comparing breakfast on booking.com"),
        runs: [browserTask({ label: "I'm comparing breakfast on booking.com" })],
      }),
      carry,
    );
    expect(after).toEqual({ status: "Comparing breakfast on booking.com…", task: "run-1" });
  });

  test("a task with no step named yet still has its line (its title), and never the turn's old words or Done", () => {
    const carry = { lastWork: "Writing…", turnEnded: true };
    const after = lineFor(snapshot({ items: [asked, told], presence: presence("working", "Working in the browser"), runs: [browserTask()] }), carry);
    expect(after.task).toBe("run-1");
    expect(after.status).not.toBe("Writing…");
    expect(after.status).not.toBe("Done");
  });

  test("a command running with no task behind it is work, never the turn writing", () => {
    const carry = { lastWork: "Writing…", turnEnded: false };
    const after = lineFor(snapshot({ items: [asked, told], presence: presence("working", "Running code on your computer") }), carry);
    expect(after.status).toBe(WORKING_ON_IT());
  });
});
