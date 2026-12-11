import type { AppWrites } from "@sylo/cli/context";
import type { ChatView } from "@sylo/loop/chats";
import type { Run } from "@sylo/protocol/client/session";
import type { WorkSource } from "@sylo/protocol/client/work-source";
import type { DreamingDesk } from "./dreaming-desk.ts";
import type { JournalItemsDesk } from "./journal-items-desk.ts";

/** What a Hub app's writes are made of: the desks that keep them, and the side chat the work is in (undefined in the main chat or where the work has none). */
export interface AppWriters {
  readonly journal: () => Pick<JournalItemsDesk, "writeApp">;
  readonly dreaming: () => Pick<DreamingDesk, "proposeApp">;
  /** Where the work is now: its side chat (none in the main chat), or undefined when the work is no longer running, and a write is then refused. */
  readonly work: () => WorkPlace | undefined;
}

/** Where a running turn or task is: the side chat it is in, absent for the main chat or work that has none. */
export interface WorkPlace {
  readonly thread?: string | undefined;
}

/**
 * The place of the work a Hub app's tool call belongs to, read when the line is written and from the work named, never from whatever runs now: a turn only while it
 * is the turn running here (a call that outlived its stopped turn finds the next turn, maybe in another chat, and is refused rather than filed there), a task only
 * while it is live and then its own side chat and no other task's. Work that is not running has no place, and nothing is written for it.
 */
export function workThread(
  origin: "turn" | "run",
  id: string,
  from: { readonly chat: Pick<ChatView, "thread" | "current">; readonly runs: { live(): readonly Pick<Run, "runId" | "thread">[] } },
): WorkPlace | undefined {
  if (origin === "turn") {
    return from.chat.current() === id ? { thread: from.chat.thread() } : undefined;
  }
  const run = from.runs.live().find((each) => each.runId === id);
  return run === undefined ? undefined : { thread: run.thread };
}

/**
 * What a Hub app's tool may write beyond a task and a to-do (the apps spec, rule 18): a line in the journal and a fact for the person to keep or drop. The source
 * comes from the tool's host and says the app; here a line and a card gain the side chat the work was in, so erasing that chat takes what the work wrote with it.
 */
export function appWritesOf(writers: AppWriters): AppWrites {
  return {
    journal: async (words, source) => {
      const placed = placing(writers, source);
      if (placed === undefined) {
        return "unavailable";
      }
      const written = await writers.journal().writeApp(placed, words);
      return written === "written" ? "done" : written;
    },
    // A fact card rests on the side chat it was proposed in as the journal line does: erasing the chat takes the open card.
    propose: async (fact, from, source) => {
      const placed = placing(writers, source);
      return placed === undefined ? "unavailable" : writers.dreaming().proposeApp(fact, from, placed);
    },
  };
}

/** The source of an app's write with the side chat the work is in, or undefined when the work is not running (nothing is written for it). One place for every write. */
function placing(writers: AppWriters, source: WorkSource): WorkSource | undefined {
  const place = writers.work();
  if (place === undefined) {
    return undefined;
  }
  return place.thread === undefined ? source : { ...source, thread: place.thread };
}
