// What an app may do with the person's notes and time (spec 2.4): read the notes that match, write a fact as a note in its own name, and set a reminder. Each is behind its own capability, which
// `AppCalls` checks first. Notes marked sensitive are never read for an app; a fact is a note marked as the app's and shown in its activity; a day's writes are capped.
import type { AppWriteResult, ReminderAdded } from "@sylo/cli/context";
import type { HubAppCaps } from "../hub-apps/caps.ts";
import { SyloError } from "../hub-apps/sandbox.ts";

export const MOST_NOTES = 20;
const MAX_QUERY = 200;
const MAX_FACT = 400;
const MAX_REMINDER_WORDS = 200;
const MAX_NOTE_WORDS = 1000;
const YEAR_MS = 366 * 86_400_000;

export interface AppNoteHit {
  readonly text: string;
  readonly at: number;
  readonly topic?: string;
}

/** The person's notes and time as the desk reaches them: absent parts answer `unavailable`. */
export interface AppMemory {
  /** The notes that match, never the sensitive ones. */
  notes(query: string, limit: number, signal: AbortSignal): Promise<readonly AppNoteHit[]>;
  /** A fact filed as a note in the name of the app `record`, with no card. */
  remember(fact: string, record: string, signal: AbortSignal): Promise<AppWriteResult>;
  /** A reminder at `at` (ms), in the person's own time zone. */
  remind(text: string, at: number): Promise<ReminderAdded>;
}

export interface MemoryWho {
  readonly record: string;
  readonly title: string;
  readonly signal: AbortSignal;
}

type Handler = (who: MemoryWho, args: Record<string, unknown>) => Promise<unknown>;

const words = (value: unknown, max: number): string => {
  if (typeof value !== "string" || value.trim() === "" || value.length > max) {
    throw new SyloError("invalid");
  }
  return value.trim();
};

function whenOf(value: unknown, now: number): number {
  let at = Number.NaN;
  if (typeof value === "number") {
    at = value;
  } else if (typeof value === "string") {
    at = Date.parse(value);
  }
  if (!Number.isFinite(at) || at <= now || at > now + YEAR_MS) {
    throw new SyloError("invalid");
  }
  return Math.floor(at);
}

/** The handlers of `memory.search`, `memory.facts`, `memory.propose` and `remind`. */
export function memoryHandlers(host: { readonly memory: AppMemory | undefined; readonly limits: HubAppCaps; readonly now: () => number }) {
  const memory = (): AppMemory => {
    if (host.memory === undefined) {
      throw new SyloError("unavailable");
    }
    return host.memory;
  };

  const read: Handler = async (who, args) => {
    const query = words(args.q ?? args.about, MAX_QUERY);
    const found = await memory().notes(query, MOST_NOTES, who.signal);
    return {
      notes: found
        .slice(0, MOST_NOTES)
        .map((note) => ({ text: note.text.slice(0, MAX_NOTE_WORDS), at: note.at, ...(note.topic === undefined ? {} : { topic: note.topic }) })),
    };
  };

  const handlers: Readonly<Record<string, Handler>> = {
    "memory.search": read,
    "memory.facts": read,
    "memory.propose": async (who, args) => {
      const fact = words(args.fact, MAX_FACT);
      const desk = memory();
      if (!host.limits.takeWrite(who.record, "facts")) {
        throw new SyloError("rate_limited", 3600);
      }
      const done = await desk.remember(fact, who.record, who.signal);
      if (done === "done" || done === "present") {
        return { proposed: done === "done" };
      }
      host.limits.giveWrite(who.record, "facts");
      if (done === "full") {
        throw new SyloError("drive_full");
      }
      throw new SyloError(done === "refused" ? "content_refused" : "unavailable");
    },
    remind: async (who, args) => {
      const text = words(args.text, MAX_REMINDER_WORDS);
      const at = whenOf(args.at, host.now());
      const desk = memory();
      if (!host.limits.takeWrite(who.record, "todos")) {
        throw new SyloError("rate_limited", 3600);
      }
      const added = await desk.remind(text, at);
      if (added.ok) {
        return { id: added.id, at: added.at };
      }
      host.limits.giveWrite(who.record, "todos");
      throw new SyloError(added.reason === "full" || added.reason === "limit" ? "drive_full" : "unavailable");
    },
  };
  return handlers;
}
