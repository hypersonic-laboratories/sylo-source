/**
 * A signed-in build's Things, shaped for the designed screens: your Sylo's background runs as the list's things, the words around them,
 * and what a person can do with each. Pure: the run book (./runs.ts), the side chats' names and your Sylo's name in, the screens' source
 * (./shape.ts) out, so everything a signed-in person can read or press here is tested without a screen.
 *
 *   const source = liveSource({ book, chats, name, loading, unavailable }, { stop, reply, open });
 *
 * A run is said only by what is real of it (client protocol, rules 27 and 28): its title, when it started, whether it is running or waiting on
 * the person, its own short label, the chat it belongs to, and how it ended. Its activity is that, in order, with the changes this device
 * heard of (./runs.ts beats) and the messages the run wrote (./runs.ts `writtenBy`): a run carries no sites, readings, facts or draft, so the
 * parts of the designed page that draw those never show (./derive.ts `pageParts`). A routine is a task still to come: its schedule, its next
 * time, what it reads, and nothing it did, since your Sylo lists no history of one.
 */

import { t } from "@lingui/core/macro";
import type { RunStep } from "@sylo/protocol/client/session";
import { heldElsewhereWord, holderOf } from "../../core/browser/holder";
import { waitingForBrowser, waitingForRoom, waitsOnPerson } from "../../core/browser/tasks";
import { plainLine } from "../../fx/markdown";
import { closingOf, endedLine } from "../background/head-words";
import { addedWords } from "./derive";
import { kindEmoji } from "./emoji";
import { runTitle } from "./run-title";
import { type Beat, EMPTY_BOOK, type EndedRun, type GoingRun, NOTHING_WRITTEN, type RunBook, shownWords, type Written, type WrittenBy } from "./runs";
import type { ThingAct, ThingsSource, ThingsWords } from "./shape";
import type { Thing, ThingChat, ThingStep } from "./types";

/** The main chat's name, as the sidebar has it. */
export const mainChat = () => t`Main chat`;
/** A side chat this device doesn't list (erased here, or not yet heard of): it can't be named or opened. */
export const unlistedChat = () => t`a side chat that isn’t in your list`;

/** The side chats in the person's list, by thread: each one's title. */
export type ChatNames = ReadonlyMap<string, string>;

export function chatOf(thread: string | null, chats: ChatNames): ThingChat {
  if (thread === null) return { thread, name: mainChat(), listed: true };
  const title = chats.get(thread);
  return title === undefined ? { thread, name: unlistedChat(), listed: false } : { thread, name: title, listed: true };
}

/** What a waiting run says when its label says nothing: that it waits, and where to look, never what for. */
export const waitingLine = () => t`Waiting on you. Open chat to see what it needs.`;
/** What a browser task waiting on the person's hand says when it has not said what for. */
export const handLine = () => t`Needs you in the browser.`;
/** What a browser task says while the person holds its browser: the words the live view's header has. */
export const heldLine = () => t`You have control`;

/** What a beat says on a run's activity: a wait names itself and puts the run's own words under it; a change of label is the label. */
function beatStep(run: { readonly runId: string }, beat: Beat, i: number): ThingStep {
  const waiting = beat.state === "waiting";
  return {
    id: `${run.runId}-beat-${i}`,
    label: waiting ? t`Waiting on you` : plainLine(beat.label ?? t`Back at it`),
    at: beat.at,
    state: "done",
    ...(waiting && beat.label !== undefined ? { detail: plainLine(beat.label) } : null),
  };
}

/** What the activity says of how a run ended. */
function endStep(run: EndedRun): ThingStep {
  const label = { done: t`Finished`, stopped: t`Stopped`, failed: t`Didn’t finish`, unseen: t`Ended` }[run.ending];
  const detail = run.ending === "unseen" ? saidOfEnded(run) : null;
  return {
    id: `${run.runId}-end`,
    label,
    at: run.endedAt,
    state: run.ending === "failed" ? "failed" : run.ending === "done" ? "done" : "declined",
    ...(detail === null ? null : { detail }),
  };
}

/** What a step the run told of is on its activity: done or failed as told, and one still running when the run ended as the run ended. */
function runStepOf(run: GoingRun | EndedRun, step: RunStep): ThingStep {
  const ending = "ending" in run ? run.ending : null;
  const state: ThingStep["state"] =
    step.state === "failed" ? "failed" : step.state === "done" || ending === null || ending === "done" ? "done" : ending === "failed" ? "failed" : "declined";
  return { id: `${run.runId}-step-${step.stepId}`, label: plainLine(step.label), at: step.at, state };
}

/**
 * A run's activity, newest first: what it started with, each change this device heard of, the steps the run told of, what it wrote to the
 * person, and how it ended. The beat or step a running run is on now is `doing`, the step in progress, never a finished one.
 */
export function activityOf(run: GoingRun | EndedRun, written: readonly Written[], name: string): { steps: ThingStep[]; doing?: { label: string } } {
  const ended = "ending" in run ? run : null;
  const told = run.steps ?? [];
  // the last step still running is what a run still going is doing now; a run that told of steps has them for its record, so its labels
  // (which echo the step it was on) add no entries of their own
  const stepNow = ended === null ? told.findLast((step) => step.state === "running") : undefined;
  const now = ended === null && stepNow === undefined && run.beats.at(-1)?.state === "running" ? run.beats.at(-1) : undefined;
  const heard = run.beats.filter(
    (beat, i) => beat !== now && !(i === 0 && beat.state === "running" && beat.label === undefined) && !(beat.state === "running" && told.length > 0),
  );
  const posted = t`${name} posted an update`;
  const chronological: ThingStep[] = [
    { id: `${run.runId}-start`, label: addedWords(run.title), at: run.startedAt, state: "done" as const },
    ...heard.map((beat) => beatStep(run, beat, run.beats.indexOf(beat))),
    // a step of a run still going that is still running hasn't finished: the newest is `doing`, and one before it is no entry until it ends
    ...told.filter((step) => !(ended === null && step.state === "running")).map((step) => runStepOf(run, step)),
    ...written.map((w): ThingStep => ({ id: w.id, label: posted, at: w.at, state: "done", detail: plainLine(w.text) })),
    ...(ended === null ? [] : [endStep(ended)]),
  ].sort((a, b) => a.at - b.at);
  const label = shownWords(stepNow?.label) ?? (now === undefined ? undefined : (shownWords(now.label) ?? t`In progress`));
  return { steps: chronological.reverse(), ...(label === undefined ? null : { doing: { label } }) };
}

function goingThing(run: GoingRun, chats: ChatNames, written: readonly Written[], name: string): Thing {
  // in line for a browser another task has, or for a place among the tasks that go at once: it waits for no one's hand, so it reads as under way, with what it waits for as its line
  const queued = waitingForBrowser(run) || waitingForRoom(run);
  const waiting = waitsOnPerson(run);
  // the person holds its browser: its row says so in the words the live view's header has, and asks them for nothing but the hand-back
  const held = waiting && run.control === "person";
  const hand = waiting && (run.handover === true || run.open === true || held);
  // a hand-over says what it needs, in its own words
  const line = held
    ? holderOf(run) === "other"
      ? heldElsewhereWord()
      : heldLine()
    : hand
      ? (run.question ?? run.label ?? handLine())
      : (run.label ?? (waiting ? waitingLine() : undefined));
  const { steps, doing } = activityOf(run, written, name);
  return {
    id: run.runId,
    title: runTitle(run.title, run.site),
    emoji: run.emoji || kindEmoji(run.kind),
    ...(run.source === undefined ? null : { source: run.source }),
    ...(run.kind === "browser" ? { browser: true as const } : null),
    ...(run.kind === "browser" && run.site ? { site: run.site } : null),
    state: waiting ? "needs" : "on",
    ...(queued ? { queued: true as const } : null),
    ...(hand ? { hand: true as const } : null),
    ...(waiting && !hand && run.question !== undefined ? { asks: true as const } : null),
    ...(line === undefined ? null : { line }),
    chat: chatOf(run.thread, chats),
    steps,
    ...(run.progress === undefined ? null : { progress: run.progress }),
    ...(run.brief === undefined ? null : { brief: run.brief }),
    ...(doing === undefined ? null : { doing }),
  };
}

/** A receipt's words: a run that finished is its title; any other end says which. */
function receiptOf(run: EndedRun): string {
  const title = run.title;
  switch (run.ending) {
    case "done":
      return run.title;
    case "stopped":
      return t`Stopped: ${title}`;
    case "failed":
      return t`Didn’t finish: ${title}`;
    case "unseen":
      return t`Ended: ${title}`;
  }
}

/** A run's line is read from its reply, which is long, for every ended run each time the book changes: it is kept while its summary and closing are the same strings. */
const lines = new Map<string, { readonly summary: string | undefined; readonly closing: string | undefined; readonly line: string | undefined }>();
const MAX_LINES = 1500;

function lineOf(run: EndedRun, written: readonly Written[]): string | undefined {
  const closing = closingOf(written, run.steps);
  const kept = lines.get(run.runId);
  if (kept !== undefined && kept.summary === run.summary && kept.closing === closing) return kept.line;
  // a task that did not finish says what it told the person in the chat (its first sentence), else the line the record kept
  const told = run.ending !== "done" && written.length > 0;
  const line = (told ? endedLine(undefined, closing) : undefined) ?? endedLine(run.summary, closing);
  if (lines.size >= MAX_LINES) lines.clear();
  lines.set(run.runId, { summary: run.summary, closing, line });
  return line;
}

function endedThing(run: EndedRun, chats: ChatNames, written: readonly Written[], name: string): Thing {
  // what the run last wrote is its finding: the description of a task that is done; a row read back after a restart has no chat words, so the line the
  // record kept stands (what it found, or the first sentence of what it told the person when it did not finish)
  // (the head of its detail reads the same two things the same way: ../background/head-words.ts, so the row and the page say one line)
  const finding = lineOf(run, written);
  return {
    id: run.runId,
    title: runTitle(run.title, undefined),
    emoji: run.emoji || kindEmoji(run.kind),
    ...(run.source === undefined ? null : { source: run.source }),
    ...(run.kind === "browser" ? { browser: true as const } : null),
    // a finished browser task says where its last page was, as a running one does
    ...(run.kind === "browser" && run.site ? { site: run.site } : null),
    state: run.ending === "unseen" ? "ended" : run.ending,
    ...(finding === undefined ? null : { line: finding }),
    chat: chatOf(run.thread, chats),
    steps: activityOf(run, written, name).steps,
    ...(run.brief === undefined ? null : { brief: run.brief }),
    closedAt: run.endedAt,
    receipt: receiptOf(run),
  };
}

/**
 * The list: the runs still going in the order your Sylo announced them, then what ended while the app has been open, newest first. Routines live
 * in Tasks' Routines only. A helper (a run with a `parent`) is no row of its own: it is inside its task, on the task's detail.
 */
export function liveThings(book: RunBook, chats: ChatNames, name: string, written: WrittenBy = NOTHING_WRITTEN): Thing[] {
  const wrote = (runId: string) => written.get(runId) ?? [];
  const own = (run: GoingRun | EndedRun) => run.parent === undefined;
  return [
    ...book.going.filter(own).map((run) => goingThing(run, chats, wrote(run.runId), name)),
    ...book.ended.filter(own).map((run) => endedThing(run, chats, wrote(run.runId), name)),
  ];
}

export function liveWords(): ThingsWords {
  return {
    on: t`In progress`,
    doneNote: t`Finished and stopped, newest first.`,
    emptyTitle: t`No tasks yet.`,
    emptyLede: t`What I take on in the background, and what I do on a schedule, shows here.`,
    activityNote: t`What this device has seen of it since it connected.`,
    footnote: () => null,
    pageNote: null,
  };
}

/**
 * Why the list can't be read: never yet (`unread`), not any more (`offline`), or connected to a Sylo that is sealed, with no keys to read
 * what it holds until a device brings them (`sealed`).
 */
export type Unread = "unread" | "offline" | "sealed";

/** Why the list can't be read right now, in words. */
export function unavailableWords(why: Unread, name: string): string {
  switch (why) {
    case "unread":
      return t`Can’t reach ${name} right now.`;
    case "offline":
      return t`Offline. This is how things last stood.`;
    case "sealed":
      return t`${name} is sealed, so this can’t be read yet. Anything here is how it last stood.`;
  }
}

/** What the run link knows of the list's read (./run-link.ts `useRuns`). */
export type ListRead = { readonly linked: boolean; readonly hasSynced: boolean; readonly isOffline: boolean; readonly isSealed: boolean };

/**
 * Whether the list is on its way, or can't be read and why. `waited`: the first read has taken longer than the screen gives it. Before a
 * first read its bones show, then words (never bones that stay); after one, what was last heard shows under the words. A sealed Sylo's
 * empty sync is no read of the list: nothing in the background is never said of it.
 */
export function listRead(at: ListRead, waited: boolean): { readonly loading: boolean; readonly unavailable: Unread | null } {
  if (!at.linked || !at.hasSynced) return at.isOffline || waited ? { loading: false, unavailable: "unread" } : { loading: true, unavailable: null };
  return { loading: false, unavailable: at.isOffline ? "offline" : at.isSealed ? "sealed" : null };
}

/** What became of what was asked of a run still going, in words; null while there is nothing to say (a stop on its way says so on its button). */
export function saidOfGoing(run: GoingRun, name: string): string | null {
  switch (run.stop.kind) {
    case "unsent":
      return t`Not stopped: this device is offline. Try again once it’s connected.`;
    case "unconfirmed":
      return t`${name} hasn’t confirmed the stop yet. You can press Stop again.`;
    default:
      return null;
  }
}

/** What an ended run's page says beside its state: how a stop sent from here came out, or why the ending isn't known. */
export function saidOfEnded(run: EndedRun): string | null {
  switch (run.ending) {
    case "stopped":
      return null;
    case "done":
      return run.stopSent ? t`It finished before the stop reached it.` : null;
    case "failed":
      return run.stopSent ? t`It ended without finishing, before the stop reached it.` : t`It ended without finishing.`;
    case "unseen":
      return run.stopSent
        ? t`It ended while this device wasn’t connected, so it can’t say whether the stop reached it.`
        : t`It ended while this device wasn’t connected, so it can’t say how.`;
  }
}

export type LiveInput = {
  readonly book: RunBook;
  /** What each run has written to the person (./runs.ts `writtenBy`). */
  readonly written?: WrittenBy;
  readonly chats: ChatNames;
  /** Your Sylo's name. */
  readonly name: string;
  /** The first read is on its way. */
  readonly loading: boolean;
  /** The list can't be read, and why; null while it can. */
  readonly unavailable: Unread | null;
};

/** What a press reaches: each goes through the chat (./run-link.ts, features/chat/live-chat.ts), never around it. */
export type LiveDoes = {
  /** Asks your Sylo to stop the run. */
  readonly stop: (runId: string) => void;
  /** Puts the run's chat on screen with the composer aimed at it. */
  readonly reply: (runId: string) => void;
  /** Puts a chat on screen. */
  readonly open: (thread: string | null) => void;
};

export function liveSource(input: LiveInput, does: LiveDoes): ThingsSource {
  const { book, chats, name } = input;
  const things = liveThings(book, chats, name, input.written);
  const goingOf = (thing: Thing) => book.going.find((run) => run.runId === thing.id);
  const endedOf = (thing: Thing) => book.ended.find((run) => run.runId === thing.id);

  const openChat = (thing: Thing): ThingAct | null => {
    const chat = thing.chat;
    if (!chat?.listed) return null;
    const chatName = chat.name;
    return { id: "open-chat", label: t`Open chat`, hint: t`Shows ${chatName}`, run: () => does.open(chat.thread) };
  };

  return {
    things,
    loading: input.loading,
    unavailable: input.unavailable === null ? null : unavailableWords(input.unavailable, name),
    words: liveWords(),
    // what it waits for is asked in its chat, so the card's one act is the way there
    answer: openChat,
    openChat,
    acts: (thing) => {
      const run = goingOf(thing);
      // a sealed Sylo's chat holds no run to stop or reply to until it is read again: nothing is offered that could only do nothing
      if (run === undefined || input.unavailable === "sealed") return [];
      const stopping = run.stop.kind === "asked";
      const stop: ThingAct = {
        id: "stop",
        label: stopping ? t`Stopping…` : t`Stop`,
        hint: stopping ? t`Waiting for ${name} to say it has stopped` : t`Asks ${name} to stop this. It can’t be started again from here.`,
        busy: stopping,
        final: true,
        run: () => does.stop(run.runId),
      };
      // a reply is written in the run's own chat, so there is none to a run whose chat can't be put on screen
      if (!thing.chat?.listed) return [stop];
      const reply: ThingAct = {
        id: "reply",
        label: t`Reply to it`,
        hint: t`Opens its chat, aimed at it. Nothing is sent until you send it.`,
        run: () => does.reply(run.runId),
      };
      return [reply, stop];
    },
    said: (thing) => {
      const run = goingOf(thing);
      // sealed: whether it is still going isn't known and no Stop shows, so nothing is said of pressing one again
      if (run !== undefined) return input.unavailable === "sealed" ? null : saidOfGoing(run, name);
      const ended = endedOf(thing);
      return ended === undefined ? null : saidOfEnded(ended);
    },
    undo: null,
  };
}

/** The source before any chat is linked: nothing listed, nothing to press. */
export function unlinkedSource(name: string, loading: boolean): ThingsSource {
  return liveSource(
    { book: EMPTY_BOOK, chats: new Map(), name, loading, unavailable: loading ? null : "unread" },
    { stop: () => {}, reply: () => {}, open: () => {} },
  );
}
