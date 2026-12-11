/**
 * A task: the one thing a person sees of your Sylo's background work. A run is a task; the runs a task starts for itself (its helpers) are
 * never a thing of their own, they sit inside it as groups of its steps. Pure: the run book (features/things/runs.ts), what the runs wrote and
 * the side chats' names go in, tasks come out, so every word of the detail, the sheet and the Tasks tab's Now section is tested without a screen.
 *
 *   const task = taskIn(book, written, id, chats);        // one task, nested groups included; undefined when this device never heard of it
 *   const { running, done } = tasksIn(book, written, chats, "main");   // one chat's tasks (a side chat's id, "main", or "all" for every chat)
 *   const past = taskFromDetail(detail);                  // a task from before this device connected, as the journal's read tells it
 *
 * What a run says today (client protocol 1.48 and on): its title, state, latest label, steps (the newest twenty), progress, brief, the chat
 * it belongs to, the helper it works for, a question while it waits, one line of what it found. Nothing else is made up: a task without a
 * percentage has no bar, and one without steps shows what this device heard of it.
 */

import { plural, t } from "@lingui/core/macro";
import type { TaskKept, TaskRecord } from "@sylo/protocol/client/frames";
import type { RunStep } from "@sylo/protocol/client/session";
import type { Href } from "expo-router";
// relative: the app's tests run this without the bundler's `@/` paths
import { heldElsewhereWord, holderOf } from "../../core/browser/holder";
import { isBrowserWait, quietWaitOf, waitingForBrowser, waitsOnPerson } from "../../core/browser/tasks";
import { plainLine, plainWords } from "../../fx/markdown";
import { titleWords } from "../../fx/plain-title";
import { plainText } from "../chat/reply";
import type { RunDetail } from "../sylo/journal/types";
import { kindEmoji } from "../things/emoji";
import { type ChatNames, chatOf } from "../things/live-model";
import { sentence, taskTitle } from "../things/run-title";
import type { Beat, EndedRun, GoingRun, RunBook, Written, WrittenBy } from "../things/runs";
import type { ThingChat } from "../things/types";
import { failedWords } from "./failed-words";
import { closingOf, outcomeWords } from "./head-words";

/** The task detail's address: the one screen every task opens (features/background/TaskDetail.tsx). */
export function taskHref(id: string): Href {
  return `/task/${encodeURIComponent(id)}` as Href;
}

/** Where a task stands, as the person reads it. `queued`: it waits in line for a browser another task has, which is no one's wait on the person. */
export type TaskStatus = "running" | "queued" | "needs" | "done" | "failed" | "stopped";

/**
 * What a step is, as the run's record says it (client protocol, rules 635 and 790): `search`, `read`, `memory`, `device` and `other` are things the run
 * did; `steer` is the person's own message and `told` what your Sylo passed on from the conversation, words that reached the run, whose label is the
 * whole of the words (rules 790 and 849) laid on one line. `hand` is only ever made here, for the person's own hand on a browser this device saw
 * (./browser-steps.ts). A step the record gave no kind (an older record, or a step this device derived from a label) has none.
 */
export type TaskStepKind = "search" | "read" | "memory" | "device" | "other" | "steer" | "told" | "hand";

/** The kinds that are words someone said to the run, not something the run did. */
const MESSAGES: ReadonlySet<TaskStepKind> = new Set(["steer", "told"]);

/** One step: what it did, and how that stands. `declined` is a step that was still going when its task was stopped. */
export type TaskStep = {
  readonly id: string;
  readonly label: string;
  readonly at: number;
  readonly state: "running" | "done" | "failed" | "declined";
  readonly kind?: TaskStepKind;
  /** The host a step was at, as the record says it (client protocol, rule 635); none for a step that names no site. */
  readonly site?: string;
  /** One more plain line about the step, under its words (client protocol, rule 849); none for a step without one. */
  readonly detail?: string;
  /** What the step was given (the command line, or the box's account of a browser call) and what came back, one line each, cut (client protocol, rule 849); none for a step that kept none. */
  readonly call?: string;
  readonly result?: string;
};

const KINDS: ReadonlySet<string> = new Set(["search", "read", "memory", "device", "other", "steer", "told"]);

/** The kind and site a wire step carries, kept as recorded: a kind this client does not know is dropped, not guessed at. */
const factsOf = (step: {
  readonly kind?: string | undefined;
  readonly site?: string | undefined;
}): { readonly kind?: TaskStepKind; readonly site?: string } => ({
  ...(step.kind !== undefined && KINDS.has(step.kind) ? { kind: step.kind as TaskStepKind } : null),
  ...(step.site === undefined || step.site === "" ? null : { site: step.site }),
});

/** A step's second line as shown: one line, and none when it is empty. */
const detailOf = (detail: string | undefined): { readonly detail: string } | null => {
  const line = detail?.trim().replace(/\s+/g, " ");
  return line === undefined || line === "" ? null : { detail: line };
};

/** A step's call or result as shown: one line as the run kept it, and none when it is empty. */
const lineOf = <K extends "call" | "result">(key: K, text: string | undefined): { readonly [Name in K]?: string } => {
  const line = text?.trim().replace(/\s+/g, " ");
  return line === undefined || line === "" ? {} : ({ [key]: line } as { readonly [Name in K]?: string });
};

/** A step's words as shown: what the run did is cut and capitalised as a line (`shown`); what a person said is theirs, only laid on one line. */
const wordsOf = (raw: string, kind: string | undefined): string => (kind === "steer" || kind === "told" ? raw.trim().replace(/\s+/g, " ") : shown(raw));

/** A step that is words someone said to the run, not something the run did. */
export const isMessage = (step: Pick<TaskStep, "kind">): boolean => step.kind !== undefined && MESSAGES.has(step.kind);

/**
 * The steps by when they happened, as before; the person's words and what was passed on stay where the server put them, after the step the
 * task was on, though that step is stamped when it ended and the words when they were sent (equal times keep the order they came in).
 */
const byTime = (steps: readonly TaskStep[]): TaskStep[] => {
  let anchor = Number.NEGATIVE_INFINITY;
  return steps
    .map((s, i) => {
      anchor = isMessage(s) ? anchor : s.at;
      return { s, i, key: anchor };
    })
    .sort((a, b) => a.key - b.key || a.i - b.i)
    .map((x) => x.s);
};

/** How a helper stands on its row in its task: "Done · 3 steps", "Working"; words someone said to it are not steps it took. */
export function groupWords(group: Pick<Task, "status" | "steps">): string {
  const n = group.steps.filter((s) => !isMessage(s)).length;
  const status = group.status === "running" ? t`Working` : statusWords(group.status);
  const steps = plural(n, { one: "# step", other: "# steps" });
  return n > 0 ? `${status} · ${steps}` : status;
}

export type Task = {
  readonly id: string;
  readonly title: string;
  /** The emoji Sylo picked for it (its kind's own mark until it has one), at the head of its title as on its row. */
  readonly emoji: string;
  readonly status: TaskStatus;
  /** The one line that moves, present tense while it works; for a waiting task what it needs, for a finished one what it brought back. */
  readonly now: string;
  /** How far along, 0 to 100, only when the run says so. */
  readonly progress?: number;
  readonly startedAt: number;
  readonly endedAt?: number;
  /** Its own steps, oldest first. */
  readonly steps: readonly TaskStep[];
  /** The server keeps steps older than the oldest of these (client protocol, rule 849): they are read a page at a time. */
  readonly more?: true;
  /** The tasks it started for itself, each its own timeline: rows in this one that open that task, never listed on their own. */
  readonly groups: readonly Task[];
  /** The task this one works for, and its title when this device knows it: a helper's screen says whose it is. */
  readonly parentId?: string;
  readonly parentTitle?: string;
  /** What it asks, word for word, while it waits on the person. */
  readonly question?: string;
  /** What it brought back, whole: the last thing it wrote in the chat when it finished, else the closing message its record keeps (`closingOf`). */
  readonly result?: string;
  /** The whole message it closed with, as written (Markdown and laid-out blocks): the head reads its structure (./head-words.ts); `result` is its plain words. */
  readonly closing?: string;
  /** One line of what it found, when it ended done and said so (client protocol, rule 634). */
  readonly summary?: string;
  /** Its own first-person account of what happened, written once when it ended (rule 874): none when it wrote none. */
  readonly debrief?: string;
  /** What it took, as counts the server made when it ended (client protocol, rule 322, capability `task_record`); read from the journal, none for a task still going or one that made no model call. */
  readonly record?: TaskRecord;
  /** The files it kept that the person still has, as the server counted them when the task was read (capability `task_kept`); none when it kept none. */
  readonly kept?: TaskKept;
  /** What it was asked to do. */
  readonly brief?: string;
  /** What it recorded to come next, and what it noted for the person, as lists: set only from fields the run records for them (none arrive yet), never read out of its prose. */
  readonly next?: readonly string[];
  readonly notes?: readonly string[];
  /** Everything it wrote in the chat, oldest first. */
  readonly wrote: readonly Written[];
  /** The chat it belongs to; absent for a task read from the journal, which names none. */
  readonly chat?: ThingChat;
  /** A Stop on its way, one that was not sent, or one your Sylo has not confirmed (features/things/runs.ts `StopAsk`). */
  readonly stop: "none" | "asked" | "unsent" | "unconfirmed";
  /** It is going or waiting on the person: this device can still talk to it. */
  readonly live: boolean;
  /** An import has its own page in Mepedia and is not one of the tasks listed. */
  readonly import: boolean;
  /** It waits on the person's hand in a browser: a hand-over to take, or a browser opened for them. Its way to answer is the live browser, not the chat. */
  readonly hand?: true;
  /** The person holds its browser, as your Sylo says, whether or not a view of theirs still drives it: it goes on once they hand it back. */
  readonly held?: true;
  /** It is a browser task (its run's kind): its detail shows its live browser and the steps this device saw it take (./browser-steps.ts). */
  readonly browser?: true;
  /** A browser task's site: the host its page is on now, or its last page was when it ended. A finished task's head says it ("On bbc.com"). */
  readonly site?: string;
  /** When the key this task holds ends (client protocol, rule 1024): it keeps working while no device is there until then. Set by the sheet, only while it is live. */
  readonly keepsUntil?: number;
};

/** The words the host gives a run while the person holds its browser. */
const HOST_IN_CONTROL = /^you[’']re in control$/i;

/** What a run's step and label frames hold, in characters: the loop cuts a longer one there with no mark. */
const FRAME = 80;

/**
 * A step's or label's words as shown. One that fills its frame was cut by the loop, often inside a word and inside a quote
 * (`Searching the web for “standing desk range 28 47.5 warra`): it is shown cut at a word, with an ellipsis, and the quote closed.
 */
export function shown(raw: string): string {
  const flat = plainLine(raw).trim().replace(/\s+/g, " ");
  // the host's label for a held browser ("You're in control", packages/loop) is said here as it is everywhere else
  if (HOST_IN_CONTROL.test(flat)) return t`You have control`;
  // the loop now cuts at a word and closes with its own ellipsis: keep it, and close a quote it left open
  if (flat.endsWith("…")) {
    const head = flat.slice(0, -1).replace(/[\s,;:–-]+$/, "");
    const open = (head.match(/“/g)?.length ?? 0) > (head.match(/”/g)?.length ?? 0);
    return head === "" ? "…" : `${head[0].toUpperCase()}${head.slice(1)}…${open ? "”" : ""}`;
  }
  if (Array.from(flat).length < FRAME || /[.!?”"]$/.test(flat)) return sentence(raw);
  const space = flat.lastIndexOf(" ");
  const head = (space > flat.length - 16 ? flat.slice(0, space) : flat).replace(/[\s,;:–-]+$/, "");
  const open = (head.match(/“/g)?.length ?? 0) > (head.match(/”/g)?.length ?? 0);
  return `${head[0].toUpperCase()}${head.slice(1)}…${open ? "”" : ""}`;
}

type AnyRun = GoingRun | EndedRun;

const endedOf = (run: AnyRun): run is EndedRun => "ending" in run;

/**
 * When the person stopped a task, the step the stop cut short reads "Stopped", not "Didn't work": it did not fail, it was called off. Only the
 * last step is the one a stop can cut, so a step that failed earlier keeps its words.
 */
function stoppedLast(steps: readonly TaskStep[]): readonly TaskStep[] {
  // words someone said are not a step the stop could cut short
  const last = steps.reduce((at, s, i) => (isMessage(s) ? at : at < 0 || s.at >= (steps[at]?.at ?? 0) ? i : at), -1);
  return steps.map((s, i) => (i === last && s.state === "failed" ? { ...s, state: "declined" } : s));
}

/** The steps the run told of; a run that told none has what this device heard of it, each change of its label a step. */
function stepsOf(run: AnyRun): readonly TaskStep[] {
  const told = run.steps ?? [];
  const ending = endedOf(run) ? run.ending : null;
  if (told.length > 0) {
    // a message the task wrote (`wrote`) is in the record for the timeline to show; the activity rows are what it did
    const steps = told
      .filter((s) => s.kind !== "wrote")
      .map(
        (s: RunStep): TaskStep => ({
          id: s.stepId,
          label: wordsOf(s.words ?? s.label, s.kind),
          at: s.at,
          ...factsOf(s),
          ...detailOf(s.detail),
          ...lineOf("call", s.call),
          ...lineOf("result", s.result),
          // a step still running when its task ended ended with it
          state: s.state === "running" && ending !== null ? (ending === "failed" ? "failed" : ending === "stopped" ? "declined" : "done") : s.state,
        }),
      );
    const ordered = byTime(steps);
    return ending === "stopped" ? stoppedLast(ordered) : ordered;
  }
  const heard = run.beats.filter((b: Beat) => b.label !== undefined);
  return heard.map((b, i) => ({
    id: `beat-${i}`,
    label: shown(b.label ?? ""),
    at: b.at,
    state: i === heard.length - 1 && ending === null ? "running" : "done",
  }));
}

/** Whether the run waits in line for a browser: the one test the Watch pane reads (core/browser/tasks.ts `waitingForBrowser`), applied to the run as the book holds it. */
export function queuedFor(run: AnyRun): boolean {
  return !endedOf(run) && waitingForBrowser(run);
}

function statusOf(run: AnyRun): TaskStatus {
  if (!endedOf(run)) return queuedFor(run) ? "queued" : waitsOnPerson(run) ? "needs" : "running";
  return run.ending === "failed" ? "failed" : run.ending === "stopped" ? "stopped" : "done";
}

/** A browser task waiting on the person's hand: a hand-over to take, or a browser opened for them (client protocol, rules 342 and 505). */
export function needsHand(run: AnyRun): boolean {
  return !endedOf(run) && run.state === "waiting" && (run.handover === true || run.open === true);
}

/**
 * The words a sign-in attempt on the edge gives its task while it works or waits (apps/edge box/signin-flow.ts `WORDS`; the edge test pins the same list). The edge
 * sends one as the update's label while the task waits on the Vault, and the line reads it, not a bare wait on the person.
 */
export const SIGNIN_WORDS: ReadonlySet<string> = new Set([
  "Signing in",
  "Filling your saved login",
  "Looking for the code in your mail",
  "Getting past a check",
  "Waiting for you",
  "Waiting for your code",
  "Waiting for the code the site texted you",
  "Waiting for you: turn on signing in for you on your computer",
  "Waiting for you: allow your saved login for this address, on your computer",
  "Waiting for your OK on your computer",
]);

/** The edge sends these in English and the line compares them as they come, so what a person reads is their twin in the language on screen. */
function signinWord(label: string): string {
  switch (label) {
    case "Signing in":
      return t`Signing in`;
    case "Filling your saved login":
      return t`Filling your saved login`;
    case "Looking for the code in your mail":
      return t`Looking for the code in your mail`;
    case "Getting past a check":
      return t`Getting past a check`;
    case "Waiting for you":
      return t`Waiting for you`;
    case "Waiting for your code":
      return t`Waiting for your code`;
    case "Waiting for the code the site texted you":
      return t`Waiting for the code the site texted you`;
    case "Waiting for you: turn on signing in for you on your computer":
      return t`Waiting for you: turn on signing in for you on your computer`;
    case "Waiting for you: allow your saved login for this address, on your computer":
      return t`Waiting for you: allow your saved login for this address, on your computer`;
    case "Waiting for your OK on your computer":
      return t`Waiting for your OK on your computer`;
    default:
      return label;
  }
}

function nowOf(run: AnyRun, steps: readonly TaskStep[], result: string | undefined, summary: string | undefined, asks: boolean): string {
  if (!endedOf(run)) {
    // what it asks is on the page in its own words, so the line only says it waits
    if (queuedFor(run)) return t`Waiting for the browser`;
    if (run.control === "person") return holderOf(run) === "other" ? heldElsewhereWord() : t`You have control`;
    if (run.state === "waiting") {
      // a Vault step a device on the person's computer is signing in by itself: it says so, and waits on no one (vault-step.ts)
      const quiet = quietWaitOf(run);
      if (quiet !== undefined) return quiet;
      // a sign-in attempt names its own wait (the edge's fixed words): "Signing in", or what it waits for
      if (run.label !== undefined && SIGNIN_WORDS.has(run.label)) return signinWord(run.label);
      if (!waitsOnPerson(run)) return t`Your browser is open`;
      return needsHand(run) ? t`Waiting for you in the browser` : asks ? t`Waiting for your answer` : t`Waiting on you`;
    }
    const going = steps.findLast((s) => s.state === "running") ?? steps.findLast((s) => !isMessage(s));
    return run.label !== undefined ? shown(run.label) : (going?.label ?? t`Working on it`);
  }
  switch (run.ending) {
    case "failed":
      return failedWords(run);
    case "stopped":
      return t`Stopped`;
    case "unseen":
      return t`Finished while you were away`;
    case "done":
      // what it brought back is on the page whole, below: the line does not say it twice
      return summary !== undefined && result === undefined ? summary : t`Done`;
  }
}

/** A closing message as the words it reads as (the chat's own plain text: a laid-out block as its words), or none when it has none. */
const closingWords = (closing: string | undefined): string | undefined => {
  const words = closing === undefined ? "" : plainText(closing).trim();
  return words === "" ? undefined : words;
};

function build(run: AnyRun, book: RunBook, written: WrittenBy, chats: ChatNames, depth: number): Task {
  const wrote = written.get(run.runId) ?? [];
  const status = statusOf(run);
  const ended = endedOf(run) ? run : null;
  const going = endedOf(run) ? null : run;
  const told = stepsOf(run);
  // what it brought back, whole and as words (the same words its row in the chat holds, so the two are matched as one)
  const closing = ended !== null && status === "done" ? closingOf(wrote, run.steps) : undefined;
  // a message posted in the chat is read as the chat row reads it (the same words its row holds, so the two are matched as one); a recorded one as the chat would
  const posted = ended !== null && status === "done" ? wrote.at(-1) : undefined;
  const result = posted === undefined ? closingWords(closing) : plainWords(posted.text) || undefined;
  const summary = outcomeWords(ended?.summary);
  const hand = going !== null && needsHand(going);
  // a hand-over says what it needs in its own words: the question, else its label ("Tap Reserve to confirm 7:00 PM")
  // (a task in line for a browser asks nothing: the last thing it wrote is not a question)
  const asked = going !== null && waitsOnPerson(going) ? (going.question ?? (hand ? going.label : undefined) ?? wrote.at(-1)?.text) : undefined;
  const question = asked === undefined ? undefined : plainLine(asked);
  const now = nowOf(run, told, result, summary, question !== undefined);
  // the step it is on stays on the rail, its ring turning (the head says it too, as the line under the title)
  // a task waiting on the person is not working: the step it waits at is one it has reached, never a spinner
  const waiting = going !== null && waitsOnPerson(going);
  const steps = told.map((s) => (waiting && s.state === "running" ? { ...s, state: "done" as const } : s));
  // a task in line is still at its wait for the browser: that step is going, not done (your Sylo writes it done, as a moment)
  const waitAt = status === "queued" ? steps.findLastIndex((s) => !isMessage(s) && isBrowserWait(s.label)) : -1;
  if (waitAt >= 0) steps[waitAt] = { ...(steps[waitAt] as TaskStep), state: "running" };
  const kids =
    depth >= 3
      ? []
      : [...book.going, ...book.ended]
          .filter((r) => r.parent === run.runId)
          .sort((a, b) => a.startedAt - b.startedAt)
          .map((r) => build(r, book, written, chats, depth + 1));
  const parent = run.parent === undefined ? undefined : [...book.going, ...book.ended].find((r) => r.runId === run.parent);
  return {
    id: run.runId,
    title: taskTitle(run.title, going?.site),
    emoji: run.emoji || kindEmoji(run.kind),
    status,
    now,
    ...(parent === undefined ? null : { parentId: parent.runId, parentTitle: sentence(parent.title) }),
    ...(going?.progress === undefined ? null : { progress: going.progress }),
    startedAt: run.startedAt,
    ...(ended ? { endedAt: ended.endedAt } : null),
    steps,
    groups: kids,
    ...(question === undefined ? null : { question }),
    ...(result === undefined ? null : { result }),
    ...(result === undefined || closing === undefined ? null : { closing }),
    ...(summary === undefined ? null : { summary }),
    ...(ended?.debrief === undefined ? null : { debrief: plainLine(ended.debrief) }),
    ...(run.brief === undefined ? null : { brief: plainWords(run.brief) }),
    wrote: wrote.map((w) => ({ id: w.id, at: w.at, text: plainWords(w.text) })),
    chat: chatOf(run.thread, chats),
    stop: going?.stop.kind ?? "none",
    live: going !== null,
    import: run.kind === "import",
    ...(hand ? { hand: true as const } : null),
    ...(going?.control === "person" ? { held: true as const } : null),
    ...(run.kind === "browser" ? { browser: true as const } : null),
    ...(run.kind === "browser" && (going?.site ?? ended?.site) ? { site: (going?.site ?? ended?.site) as string } : null),
  };
}

/** One task by its run's id, with the tasks it started nested inside; undefined when this device has not heard of it. */
export function taskIn(book: RunBook, written: WrittenBy, id: string, chats: ChatNames): Task | undefined {
  const run = book.going.find((r) => r.runId === id) ?? book.ended.find((r) => r.runId === id);
  return run === undefined ? undefined : build(run, book, written, chats, 0);
}

/**
 * A task from before this device connected, as the journal's read tells it: its steps and how it ended, with no chat. `kin` is what the caller read
 * of its family: the title of the task it works for, and the tasks it started (each read the same way); a task with no kin shows none.
 */
export function taskFromDetail(detail: RunDetail, kin: { readonly parentTitle?: string; readonly groups?: readonly Task[] } = {}): Task {
  const status: TaskStatus = detail.outcome === undefined ? "running" : detail.outcome === "done" ? "done" : detail.outcome === "failed" ? "failed" : "stopped";
  const mapped = detail.steps
    .filter((s) => s.kind !== "wrote")
    .map(
      (s): TaskStep => ({
        id: s.id,
        label: wordsOf(s.words ?? s.label, s.kind),
        at: s.at,
        ...factsOf(s),
        ...detailOf(s.detail),
        ...lineOf("call", s.call),
        ...lineOf("result", s.result),
        state: (s.state === "running" && detail.outcome !== undefined
          ? detail.outcome === "failed"
            ? "failed"
            : detail.outcome === "stopped"
              ? "declined"
              : "done"
          : s.state) as TaskStep["state"],
      }),
    );
  const ordered = byTime(mapped);
  const steps = detail.outcome === "stopped" ? stoppedLast(ordered) : ordered;
  const going = steps.findLast((s) => s.state === "running") ?? steps.findLast((s) => !isMessage(s));
  const now =
    status === "running"
      ? sentence(going?.label ?? t`Working on it`)
      : status === "failed"
        ? t`I couldn’t finish this`
        : status === "stopped"
          ? t`Stopped`
          : t`Done`;
  return {
    id: detail.runId,
    title: taskTitle(detail.title, undefined),
    emoji: detail.emoji || kindEmoji(detail.kind),
    status,
    now,
    startedAt: detail.startedAt,
    ...(detail.endedAt === undefined ? null : { endedAt: detail.endedAt }),
    steps,
    ...(detail.earlier === true ? { more: true as const } : null),
    groups: kin.groups ?? [],
    ...(detail.parent === undefined ? null : { parentId: detail.parent }),
    ...(detail.parent === undefined || kin.parentTitle === undefined ? null : { parentTitle: kin.parentTitle }),
    ...(detail.brief === undefined ? null : { brief: plainWords(detail.brief) }),
    ...(status !== "done" || outcomeWords(detail.summary) === undefined ? null : { summary: outcomeWords(detail.summary) as string }),
    ...(detail.debrief === undefined ? null : { debrief: plainLine(detail.debrief) }),
    ...(detail.record === undefined ? null : { record: detail.record }),
    ...(detail.kept === undefined ? null : { kept: detail.kept }),
    // a task read from the journal has no chat message of its run, but its record keeps the closing message as a `wrote` step
    ...(status === "done" && closingWords(closingOf([], detail.steps)) !== undefined
      ? { result: closingWords(closingOf([], detail.steps)) as string, closing: closingOf([], detail.steps) as string }
      : null),
    wrote: [],
    stop: "none",
    live: status === "running",
    import: detail.kind === "import",
  };
}

/** A task is listed on its own only when it is not a helper of another and not an import. */
const listed = (run: AnyRun): boolean => run.parent === undefined && run.kind !== "import";

export type ChatTasks = {
  /** Waiting on you first, then still at it, each in the order your Sylo started them. */
  readonly running: readonly Task[];
  /** Ended while this device has been connected, newest first. */
  readonly done: readonly Task[];
};

export const NO_TASKS: ChatTasks = { running: [], done: [] };

/**
 * The tasks of one chat: `thread` is a side chat's id, `null` the main chat's, `"all"` every chat's. A task belongs to the chat that started it.
 * `since` keeps from the finished ones only those that ended at or after it (the start of today); every running one is kept.
 */
export function tasksIn(book: RunBook, written: WrittenBy, chats: ChatNames, thread: string | null | "all", since = 0): ChatTasks {
  const mine = (r: AnyRun) => listed(r) && (thread === "all" || r.thread === thread);
  const running = book.going
    .filter(mine)
    .map((r) => build(r, book, written, chats, 0))
    .sort((a, b) => Number(b.status === "needs") - Number(a.status === "needs"));
  const done = book.ended.filter((r) => mine(r) && r.endedAt >= since).map((r) => build(r, book, written, chats, 0));
  return running.length === 0 && done.length === 0 ? NO_TASKS : { running, done };
}

/** How long, in the words people use: "40 s", "11 min", "1 h 5 min". */
export function span(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) {
    const s = Math.max(1, sec);
    return t`${s} s`;
  }
  const min = Math.floor(sec / 60);
  if (min < 60) return t`${min} min`;
  const h = Math.floor(min / 60);
  const rest = min % 60;
  return rest === 0 ? t`${h} h` : t`${h} h ${rest} min`;
}

/** The status as a word for its chip. */
export function statusWords(status: TaskStatus): string {
  switch (status) {
    case "running":
      return t`Running`;
    case "queued":
      return t`Waiting`;
    case "needs":
      return t`Needs you`;
    case "done":
      return t`Done`;
    case "failed":
      return t`Couldn’t finish`;
    case "stopped":
      return t`Stopped`;
  }
}

/** The status as the pill at the head of the detail says it: Completed, In progress, Needs you, Failed, Stopped. */
export function pillWords(status: TaskStatus): string {
  switch (status) {
    case "running":
      return t`In progress`;
    case "queued":
      return t`Waiting`;
    case "needs":
      return t`Needs you`;
    case "done":
      return t`Completed`;
    case "failed":
      return t`Failed`;
    case "stopped":
      return t`Stopped`;
  }
}

/** What it wrote in the chat that the detail has not already said at its head: a waiting task's question stands there, so the message that asked it does not come again. */
export function saidInChat(task: Pick<Task, "wrote" | "question">): readonly Written[] {
  return task.question === undefined ? task.wrote : task.wrote.filter((w) => plainLine(w.text) !== task.question);
}

/** What a screen reader hears of the status. */
export function statusLabel(task: Pick<Task, "status" | "title">): string {
  const title = titleWords(task.title);
  const status = statusWords(task.status).toLowerCase();
  return t`${title}, ${status}`;
}
