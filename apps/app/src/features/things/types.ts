/**
 * Tasks (still `Thing` in the code): what Sylo is carrying for you, or keeping an eye on, over time. Facts only
 * (the agent sends facts, the app owns the look); the screen decides how each state reads.
 *
 * A task's state says where it stands, and the state says which section of the list it is in (`sectionOf`):
 *   needs     waiting on your answer (an approval, a choice); Sylo can't go on without you   (in progress)
 *   on        Sylo is in the middle of it (an errand with a next step of its own)             (in progress)
 *   watching  still to come: nothing to do until a time or a change; Sylo looks again on a schedule  (to do)
 *   done      finished (a receipt) · stopped: you called it off (a receipt too)               (done)
 *             failed: it ended without finishing · ended: it ended and this device can't say how (both a signed-in build's only)
 *
 * One shape, two sources (./source.ts). A signed-in build's things are your Sylo's background runs (./live.ts), and a run has only a
 * title, a state, a short label, the chat it belongs to and how it ended: every other part below is optional, the sample build fills
 * them (./mock.ts), and a screen draws a part only when the thing has it.
 */

import type { ReminderRepeat } from "@sylo/protocol/client/reminders";
import type { WorkSource } from "@sylo/protocol/client/work-source";

export type ThingState = "needs" | "on" | "watching" | "done" | "stopped" | "failed" | "ended";

/** What kind of carrying it is: an errand to finish, a watch to keep, a goal, a chore that repeats. */
export type ThingKind = "errand" | "watch" | "goal" | "chore";

/** One thing Sylo did, as the Work Ledger records a step (server-phrased, never a tool name). */
export type ThingStep = {
  id: string;
  label: string;
  /** When it finished (ms epoch). */
  at: number;
  state: "done" | "failed" | "declined";
  /** The site, shown as a letter disc (the phone never fetches it). */
  site?: string;
  /** Sub-actions, chained under the step ("Opened tap.pt → Filled Toronto to Lisbon"). */
  actions?: string[];
  /** What the step found or said, a few lines under its label (a run's message to you). */
  detail?: string;
};

/** A recurring look (a watch or a chore), anchored to the clock so its times are always consistent. */
export type Cadence = {
  /** Hours between looks. */
  every: number;
  /** The hour of day (0–23) the slots are counted from. */
  anchor: number;
  /** In words, for people: "every 6 hours", "every morning". */
  words: string;
  /** When the watch ends on its own, in words ("until the refund lands"). */
  until?: string;
  /** How many looks so far (the timeline lists the most recent ones). */
  looks: number;
  /** What each look is, as a step label ("Checked the refund on aircanada.com"). */
  lookLabel: string;
  lookSite?: string;
  /** What each look found, newest first (shown under the step). Repeats the last one beyond its length. */
  found: string[];
};

/** A number Sylo reads on every look (a price): oldest → newest, plus the line you set. */
export type Series = { unit: "$"; points: number[]; line?: number; lineLabel?: string };

/** The chat a thing belongs to: a signed-in build's runs each have one. */
export type ThingChat = {
  /** The side chat's thread; null for the main chat. */
  thread: string | null;
  /** Its name as the sidebar shows it ("Main chat", a side chat's title), or words for one that isn't in your list. */
  name: string;
  /** It is the main chat or a side chat in your list, so it can be put on screen. */
  listed: boolean;
};

export type Thing = {
  id: string;
  title: string;
  kind?: ThingKind;
  /** A run that works in a browser (client protocol, rule 279): its row wears the still of its page when there is one (features/sylo/StillImage.tsx). */
  browser?: true;
  /** The host a browser run's page is on, when it has said: its row wears that site's letter on the grey tile until a still arrives. */
  site?: string;
  state: ThingState;
  /** It waits on the person's hand in a browser (a hand-over to take, or a browser opened for them): its state reads "Needs you", not "Needs your OK". */
  hand?: true;
  /** It waits on an answer: the run put a question (a wait on the person that is not a hand-over). Its state reads "Needs your answer", not "Needs your OK". */
  asks?: true;
  /** It waits in line for a browser another task has (core/browser/tasks.ts `waitingForBrowser`): under way as far as the list goes, asking nothing of the person, with no bar to fill. */
  queued?: true;
  /** Sylo's latest line about it, first person, specific; a run's own short label of what it is doing now, when it has one. */
  line?: string;
  /** When that line was written (ms epoch). A run's label carries no time. */
  lineAt?: number;
  /** The chat it belongs to (a run's). */
  chat?: ThingChat;
  /** One short phrase for Mepedia's due line when it isn't a time ("Your yes"); the Tasks list says a waiting task needs your OK itself. */
  ask?: string;
  /** How far along it is, 0 to 100, when your Sylo says so. A task without it has no progress bar. */
  progress?: number;
  /** What it was asked to do, in a sentence or two for the person: a run's own brief. Absent from a task that has none. */
  brief?: string;
  /** What happens next, in Sylo's words. Watches derive the time from the cadence. */
  next?: string;
  /** A chore's next date (ms epoch), when it isn't a cadence of looks. */
  nextAt?: number;
  /** A chore's rhythm in words ("every 3 months"). */
  repeat?: string;
  /** On it: the step in progress right now (it reads as running, never as done). */
  doing?: { label: string; site?: string };
  /** Where it began: what you asked, in your words, and when. */
  origin?: { text: string; at: number };
  /** Where it stands: label/value rows (the approval card's rows). */
  facts?: { label: string; value: string }[];
  /** What Sylo did, newest first. Watches add their recent looks from the cadence. */
  steps?: ThingStep[];
  cadence?: Cadence;
  series?: Series;
  /**
   * What "Open in Chat" puts in the composer. Never sent for you: you read it,
   * change it if you like, and press send.
   */
  draft?: string;
  /** done / stopped / failed / ended: when (ms epoch), and the receipt's words. */
  closedAt?: number;
  receipt?: string;
  /** The state it had before it was closed, so Undo puts it back exactly. */
  before?: ThingState;
  /**
   * The one emoji at the head of its row (./emoji.ts): the one Sylo picked for a run, else its kind's own mark. A to-do's own is `todo.emoji`.
   */
  emoji?: string;
  /** Where it came from (client protocol, rule 1029): its row says so unless the conversation is where. Absent from the app's own first steps and from a reminder. */
  source?: WorkSource;
  /** A to-do, which you can tick: it is a record of yours, not a run (./todos.ts). Absent from a run and a routine. */
  todo?: TodoPart;
  /** A reminder, which only your Sylo sets and the person cancels (./reminders.ts). Absent from everything else. */
  reminder?: ReminderPart;
  /**
   * The id of the contact's card a to-do or a reminder was made from (client protocol, rule 1173). The title stays the fixed words, so what the other person wrote is in
   * no list, search, notice or prompt made from a thing: a row and a page draw it from the card itself (features/people/requests/RequestInTasks.tsx).
   */
  request?: string;
};

/**
 * What a reminder adds to a thing. A reminder is `watching` until it fires, when your Sylo drops it, so the list's sections place it as they
 * place any other task still to come; it is never ticked and never done here.
 */
export type ReminderPart = {
  /** When it next fires (ms epoch). */
  at: number;
  /** The zone its clock is read in, by its IANA name. */
  zone: string;
  repeat?: ReminderRepeat;
};

/**
 * What a to-do adds to a thing. A to-do is `watching` until it is ticked and `done` after, so the list's sections place it as they place
 * any other; its words come from the app's catalog of starters (./starter-words.ts), never from the record.
 */
export type TodoPart = {
  /** The catalog id of a starter; absent from a to-do the person wrote. */
  starter?: string;
  /** How it came to be done. */
  by?: "hand" | "chat" | "fact" | "already" | "derived";
  addedAt: number;
  doneAt?: number;
  /** What it is, first person, under its title. */
  description: string;
  /** Its one button, if it has one (a done to-do keeps its button only when it points somewhere you can change things). */
  cta: { label: string } | null;
  /** The emoji at the head of its row and page. */
  emoji?: string;
  /** The person gave it a name of their own. */
  renamed?: true;
};

/**
 * A sample thing (./mock.ts, ./store.ts): every part the designed week fills. The sample build's other screens (Today, Your Sylo's journal
 * and approvals) read these.
 */
export type SampleThing = Thing & Required<Pick<Thing, "kind" | "line" | "lineAt" | "facts" | "steps" | "draft">>;

/**
 * The three sections of the list. A task Sylo is in the middle of, or one waiting on you, is in progress; one still to come (a watch, a
 * routine) is to do; one that is over is done.
 */
export const SECTIONS = ["progress", "todo", "done"] as const;
export type Section = (typeof SECTIONS)[number];

export function sectionOf(state: ThingState): Section {
  switch (state) {
    case "needs":
    case "on":
      return "progress";
    case "watching":
      return "todo";
    case "done":
    case "stopped":
    case "failed":
    case "ended":
      return "done";
  }
}

/** It is over: finished, stopped, failed or ended unseen. */
export function isClosed(state: ThingState): boolean {
  return sectionOf(state) === "done";
}
