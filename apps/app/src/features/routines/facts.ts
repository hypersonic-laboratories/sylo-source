// What a routine's page says besides its schedule: a one-sentence gist of what it does, when it last ran, and where and when it was signed. Plain data, so each
// step is tested without the app. The runs and the signature come from the Unlock Log this device already reads and checks (src/core/unlock-log): every time a
// routine's keys were released is a run that opened the person's data, and its newest routine intent names the device that signed it and when. Nothing is
// asked of your Sylo for them, and nothing here is new on the wire.

import { t } from "@lingui/core/macro";
import { i18n } from "@/i18n";
import type { LoggedIntent, UnlockLogEntry } from "../../core/unlock-log/entries";
import { deviceWords, scopeWord } from "../../core/unlock-log/words";

/** How many runs the page keeps for its history. */
export const MOST_RUNS = 20;

/** One run: when it ran, and what it opened of the person's data, in their words. */
export interface RunFact {
  /** The receipt's id: what makes a release that was logged twice count once. */
  readonly id: string;
  readonly at: number;
  /** What the run opened: "your notes and your chat", or none while the receipt names nothing the person has a word for. */
  readonly opened?: string;
  /** How many kinds of data `opened` names (more than two do not fit a small card, which says the count instead). */
  readonly kinds?: number;
}

/** Where and when the routine's newest signature was made. */
export interface SignedFact {
  readonly at: number;
  /** "this device", "your iPhone", "a browser": how the Unlock Log words the device, in the middle of a sentence. */
  readonly device: string;
}

export interface RoutineFacts {
  /** Newest first, at most `MOST_RUNS`. */
  readonly runs: readonly RunFact[];
  readonly signed?: SignedFact;
  /**
   * When the last run now of the routine ended `done`, as your Sylo lists it (capability `routine_ran_now`). A run now takes no key release, so it leaves no receipt in
   * the log: this time is all there is of it, and the page shows it beside the receipts' runs.
   */
  readonly ranNow?: number;
}

export const NO_FACTS: RoutineFacts = Object.freeze({ runs: [] });

/** The device's words for the middle of a sentence: "this device", "your iPhone", "a browser". */
function deviceInSentence(device: LoggedIntent["device"]): string {
  const words = deviceWords(device);
  return words === "This device" ? "this device" : `${words.charAt(0).toLowerCase()}${words.slice(1)}`;
}

/** The kinds of data a receipt names, each once, in the person's words (the same words the Unlock Log uses): ["your notes", "your chat"]. */
function openedList(scopes: readonly { readonly scope: string }[]): string[] {
  const words = [...new Set(scopes.map((each) => scopeWord(each.scope)))].filter((word) => word !== "data" && !word.startsWith("routine's"));
  return words.map((word) => (word.startsWith("your ") ? word : `your ${word}`));
}

/** "your notes and your chat". */
function openedWords(own: readonly string[]): string | undefined {
  if (own.length === 0) {
    return undefined;
  }
  const head = own.slice(0, -1).join(", ");
  const last = own.at(-1) ?? "";
  return own.length === 1 ? own[0] : t`${head} and ${last}`;
}

/**
 * The runs and the signature the log holds for one routine. `entries` come newest first, as the log gives them. A suspect entry (one this device could not
 * check) is left out, as a page that shows the log's facts must not show what the log itself doubts.
 */
export function factsOf(entries: readonly UnlockLogEntry[], routine: string, ranNow?: number): RoutineFacts {
  const runs: RunFact[] = [];
  const seen = new Set<string>();
  let signed: SignedFact | undefined;
  for (const entry of entries) {
    if (entry.suspect.length > 0) {
      continue;
    }
    if (entry.kind === "release" && entry.receipt !== undefined && entry.under?.routine?.id === routine && !seen.has(entry.receipt.id)) {
      seen.add(entry.receipt.id);
      const list = openedList(entry.receipt.scopes);
      const opened = openedWords(list);
      runs.push({ id: entry.receipt.id, at: entry.receipt.at, ...(opened === undefined ? {} : { opened, kinds: list.length }) });
    } else if (entry.kind === "intent" && entry.intent?.kind === "routine" && entry.intent.routine?.id === routine) {
      // the person signs a routine, and signs it again for each change: the newest one is where and when it stands signed
      if (signed === undefined || entry.intent.nbf > signed.at) {
        signed = { at: entry.intent.nbf, device: deviceInSentence(entry.intent.device) };
      }
    }
  }
  return {
    runs: runs.sort((a, b) => b.at - a.at).slice(0, MOST_RUNS),
    ...(signed === undefined ? {} : { signed }),
    ...(ranNow === undefined ? {} : { ranNow }),
  };
}

/**
 * What fits the Instructions card on a phone: three lines of its headline type are about 95 characters, and a word wrap wastes some, so the gist is held under
 * this. The card's own three-line clamp stays as the safety for large text sizes, but the gist is cut here, at a place a person would stop, so the clamp never
 * has to cut mid-thought.
 */
const GIST_MAX = 84;

/** Words a phrase cannot end on ("and the next…"): a cut at a word gives them up, so the ellipsis follows a word that means something. */
const DANGLING = /(?:\s+(?:and|or|but|the|a|an|of|to|for|in|on|at|by|with|from|that|then|my|your|our|their|its|is|are))+$/i;

function dropDangling(text: string): string {
  const kept = text.replace(DANGLING, "").replace(/[\s,;:.]+$/, "");
  return kept.length >= GIST_MAX / 2 ? kept : text;
}

/**
 * What the routine does in one sentence: the first sentence of the person's own words. When that runs past the card it is cut where a person would stop: at the
 * last comma, colon or semicolon that leaves most of the room used, else at a word, and an ellipsis says there is more. Where the words are not readable yet
 * (keys not open) there is none.
 */
export function gistOf(instructions: string | undefined): string | undefined {
  const text = instructions?.trim().replace(/\s+/g, " ");
  if (text === undefined || text === "") {
    return undefined;
  }
  const sentence = /^.*?[.!?](?=\s|$)/.exec(text)?.[0] ?? text;
  if (sentence.length <= GIST_MAX) {
    return sentence;
  }
  // one past the limit, so a break that lands exactly on it still counts
  const room = sentence.slice(0, GIST_MAX + 1);
  const clause = Math.max(room.lastIndexOf(", "), room.lastIndexOf(": "), room.lastIndexOf("; "));
  const space = room.lastIndexOf(" ");
  const at = clause >= GIST_MAX * 0.6 ? clause : space >= GIST_MAX / 2 ? space : GIST_MAX;
  return `${dropDangling(sentence.slice(0, at).replace(/[\s,;:.]+$/, ""))}…`;
}

const DAY_MS = 86_400_000;

function startOfDay(at: number): number {
  const day = new Date(at);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
}

function clockOf(at: number): string {
  return i18n.date(at, { hour: "numeric", minute: "2-digit" });
}

/** A time behind us, as a person says it: "Today, 8:00 AM", "Yesterday, 8:00 AM", "Mon, 8:00 AM" within the week, else "Oct 31, 8:00 AM". */
export function ranWords(at: number, now: number): string {
  const days = Math.round((startOfDay(now) - startOfDay(at)) / DAY_MS);
  const time = clockOf(at);
  if (days <= 0) {
    return t`Today, ${time}`;
  }
  if (days === 1) {
    return t`Yesterday, ${time}`;
  }
  if (days < 7) {
    const day = i18n.date(at, { weekday: "short" });
    return t`${day}, ${time}`;
  }
  const day = i18n.date(at, { month: "short", day: "numeric" });
  return t`${day}, ${time}`;
}

/** The most kinds of data the card under "Last run" names; past it the card says how many, and the Runs page names them all. */
const TILE_KINDS = 2;

/** The line under the last run: what it opened, which is what the log can say of it, short enough for a half-width card. */
export function lastRunLine(run: RunFact): string | undefined {
  if (run.opened === undefined) {
    return undefined;
  }
  const { kinds, opened } = run;
  return kinds !== undefined && kinds > TILE_KINDS ? t`Opened ${kinds} kinds of your data` : t`Opened ${opened}`;
}

/** The words under "Last run" for a run now. */
export const ranNowLine = (): string => t`Run now`;

/** The time of the run now that is newer than the newest receipt run, when there is one: what the Last run tile shows in its place. */
export function ranNowAfter(facts: Pick<RoutineFacts, "runs" | "ranNow">): number | undefined {
  const { ranNow } = facts;
  return ranNow !== undefined && ranNow > (facts.runs[0]?.at ?? 0) ? ranNow : undefined;
}

/** The signature as one quiet sentence: where and when. */
export function signedWords(signed: SignedFact): string {
  const { device } = signed;
  const day = i18n.date(signed.at, { month: "short", day: "numeric" });
  return t`Signed on ${device}, ${day}`;
}
