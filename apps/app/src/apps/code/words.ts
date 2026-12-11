/**
 * What the person said in their coding sessions, kept on this device only: the host does not echo a run's words back, so the first message, each
 * follow-up (and where among the host's lines it went) and the notes of a turn they ended would be gone at the next launch. They lie in the app's
 * sealed cache (core/cache), one slot, bounded, and wiped with it at sign-out; nothing of it goes to your Sylo.
 */
import { create } from "zustand";

import { flushCache, onCacheWipe } from "@/core/cache/cache";

import { REMOTE_ATTACH_MAX } from "./attach";
import type { Marker, Sent } from "./model";
import { next, type RowState } from "./send-row";

export const WORDS_SLOT = "code-words";
const VERSION = 1;
/** The runs kept, newest first, and the most sent words and notes kept for one. */
export const KEEP_RUNS = 20;
export const KEEP_ITEMS = 100;
/** The most reactions kept for one run. */
export const KEEP_REACTIONS = 200;

/** `reacted` with `id` set to `reaction` (taken back with null), the newest `KEEP_REACTIONS` of them. */
export function withReaction(reacted: Readonly<Record<string, string>> | undefined, id: string, reaction: string | null): Record<string, string> {
  const { [id]: _gone, ...rest } = reacted ?? {};
  const next = reaction === null ? rest : { ...rest, [id]: reaction };
  return Object.fromEntries(Object.entries(next).slice(-KEEP_REACTIONS));
}

export interface RunWords {
  readonly host: string;
  /** The first message, whole. */
  readonly first: string | undefined;
  readonly sent: readonly Sent[];
  readonly markers: readonly Marker[];
  /** The reactions the person gave to the program's words (the thread item's id to an emoji): theirs alone, nothing of it is sent to the computer or anyone else. */
  readonly reacted?: Readonly<Record<string, string>>;
  /** When it last changed (ms), for dropping the oldest. */
  readonly at: number;
}

/** A row as the version before the send-row machine kept it (`delivery`, `tried`, `unconfirmed`): read and moved to a state on restart, never written. */
export interface LegacySent {
  readonly id: string;
  readonly text: string;
  readonly after: number;
  readonly delivery: "sent" | "sending" | "failed";
  readonly tried?: { readonly key: string; readonly at: number };
  readonly unconfirmed?: true | "manual";
  readonly at?: number;
  readonly change?: Sent["change"];
  readonly attachments?: Sent["attachments"];
}
export type StoredSent = Sent | LegacySent;
type StoredRun = Omit<RunWords, "sent"> & { readonly sent: readonly StoredSent[] };

export interface KeptWords {
  readonly v: 1;
  readonly runs: Readonly<Record<string, StoredRun>>;
}

/**
 * Words kept on this device as they stand when the app starts again. A row the app was closed on while it went is not known to have failed: it is in doubt
 * (`unknown`) with the key it went with, and is checked with the computer when it is next reached, so it is never sent as new. One an earlier version kept is moved to a
 * state the same way, and one it kept as failed without a doubt is `manual`: nothing proves it did not land, so only the person's "Send again" sends it.
 */
export function afterRestart(sent: readonly StoredSent[], host: string, run: string, now: number = Date.now()): readonly Sent[] {
  return sent.map((m): Sent => {
    if ("state" in m) return { ...m, to: m.to ?? { host, run }, state: next(m.state, { on: "load", now }).state };
    const { delivery, tried, unconfirmed, ...rest } = m;
    const key = tried?.key ?? m.id;
    const at = tried?.at ?? m.at ?? now;
    const was: RowState =
      delivery === "sent"
        ? { kind: "delivered" }
        : delivery === "sending" || (unconfirmed === true && tried !== undefined)
          ? { kind: "unknown", key, at }
          : { kind: "manual", key };
    return { ...rest, to: { host, run }, state: next(was, { on: "load", now }).state };
  });
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isChange = (value: unknown): boolean => isRecord(value) && (value.model === undefined || typeof value.model === "string");
const isAttachment = (value: unknown): boolean => isRecord(value) && typeof value.id === "string" && typeof value.name === "string";
const isTo = (value: unknown): boolean =>
  isRecord(value) &&
  typeof value.host === "string" &&
  (value.run === undefined || typeof value.run === "string") &&
  (value.session === undefined || typeof value.session === "string");
const isState = (value: unknown): value is RowState => {
  if (!isRecord(value)) return false;
  switch (value.kind) {
    case "delivered":
      return true;
    case "not_sent":
      return value.reason === undefined || typeof value.reason === "string";
    case "manual":
      return typeof value.key === "string" && (value.late === undefined || value.late === true);
    case "sending":
    case "queued":
    case "unknown":
    case "checking":
      return typeof value.key === "string" && typeof value.at === "number";
    default:
      return false;
  }
};
const isSent = (value: unknown): value is StoredSent =>
  isRecord(value) &&
  (value.change === undefined || isChange(value.change)) &&
  (value.attachments === undefined ||
    (Array.isArray(value.attachments) && value.attachments.length <= REMOTE_ATTACH_MAX && value.attachments.every(isAttachment))) &&
  typeof value.id === "string" &&
  typeof value.text === "string" &&
  typeof value.after === "number" &&
  (value.seen === undefined || typeof value.seen === "number") &&
  (isRecord(value) && "state" in value
    ? isState(value.state) && (value.to === undefined || isTo(value.to))
    : (value.tried === undefined || (isRecord(value.tried) && typeof value.tried.key === "string" && typeof value.tried.at === "number")) &&
      (value.unconfirmed === undefined || value.unconfirmed === true || value.unconfirmed === "manual") &&
      (value.delivery === "sent" || value.delivery === "sending" || value.delivery === "failed"));
const isMarker = (value: unknown): value is Marker =>
  isRecord(value) && typeof value.id === "string" && typeof value.text === "string" && typeof value.after === "number";
const isRunWords = (value: unknown): value is StoredRun =>
  isRecord(value) &&
  typeof value.host === "string" &&
  (value.first === undefined || typeof value.first === "string") &&
  typeof value.at === "number" &&
  Array.isArray(value.sent) &&
  value.sent.every(isSent) &&
  Array.isArray(value.markers) &&
  value.markers.every(isMarker) &&
  (value.reacted === undefined || (isRecord(value.reacted) && Object.values(value.reacted).every((each) => typeof each === "string")));

export function isKeptWords(value: unknown): value is KeptWords {
  return isRecord(value) && value.v === VERSION && isRecord(value.runs) && Object.values(value.runs).every(isRunWords);
}

/** Whether a run holds words that have not reached their end: waiting in the outbox, or in doubt. Their run is never the one dropped (the outbox's own 20 and 7 days bound it). */
const holdsPending = (run: RunWords): boolean =>
  run.sent.some((m) => "state" in m && (m.state.kind === "queued" || m.state.kind === "unknown" || m.state.kind === "checking"));

/** The newest `KEEP_RUNS` runs, and any older run that still holds queued or in-doubt words, each with its newest `KEEP_ITEMS` words and notes. */
export function bounded(runs: Readonly<Record<string, RunWords>>): Record<string, RunWords> {
  const newest = Object.entries(runs)
    .sort(([, a], [, b]) => b.at - a.at)
    .filter(([, run], i) => i < KEEP_RUNS || holdsPending(run));
  return Object.fromEntries(newest.map(([key, run]) => [key, { ...run, sent: run.sent.slice(-KEEP_ITEMS), markers: run.markers.slice(-KEEP_ITEMS) }]));
}

interface WordsState {
  runs: Readonly<Record<string, RunWords>>;
  /** Sets what a run's person said so far; a `sending` word that was never settled is a failed one when it comes back. */
  keep: (key: string, host: string, change: (was: RunWords | undefined) => Partial<Omit<RunWords, "host" | "at">>) => void;
  clear: () => void;
}

/** Whether the rows differ in what the person can lose: one added, one gone, or one in another state (not a marker, nor a row's text that did not change). */
function rowsChanged(was: readonly StoredSent[], now: readonly StoredSent[]): boolean {
  if (was.length !== now.length) return true;
  return now.some((m, i) => {
    const before = was[i];
    return before === undefined || before.id !== m.id || ("state" in m ? m.state.kind : "") !== ("state" in before ? before.state.kind : "");
  });
}

export const useWords = create<WordsState>((set, get) => ({
  runs: {},
  keep: (key, host, change) => {
    const was = get().runs[key];
    set((s) => {
      const had = s.runs[key];
      const next: RunWords = {
        host,
        first: had?.first,
        sent: had?.sent ?? [],
        markers: had?.markers ?? [],
        ...(had?.reacted ? { reacted: had.reacted } : null),
        ...change(had),
        at: Date.now(),
      };
      return { runs: bounded({ ...s.runs, [key]: next }) };
    });
    // a row the person made, or that moved to another state, is written now and not 800 ms later: a reload or a closed tab in that window would lose it, and with it the
    // only sign that words were sent or not. Notes and the rest keep the debounced write.
    if (rowsChanged(was?.sent ?? [], get().runs[key]?.sent ?? [])) flushCache();
  },
  clear: () => set({ runs: {} }),
}));

// signing out, or another account on this device: the shelf is wiped, and what is held in memory goes with it, so the next account's slot never takes the last one's words
onCacheWipe(() => useWords.getState().clear());

/** Keeps (or, with null, takes back) the person's reaction to the reply `turn` of a session: theirs alone, on this device, never sent. */
export function keepReaction(session: string, host: string, turn: string, reaction: string | null): void {
  useWords.getState().keep(session, host, (was) => ({ reacted: withReaction(was?.reacted, turn, reaction) }));
}
