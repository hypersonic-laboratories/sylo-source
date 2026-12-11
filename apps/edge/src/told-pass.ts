// The told pass (`docs/architecture/told.md`): what your Sylo, or the assistant the person used before, told them, read from a batch of replies by one more call
// of the background model, and kept as told notes (`Note.told`). Shared by the deep import's reading (`history-replay.ts`, the other assistant's answers) and the
// night pass (`sweep-desk.ts`, your Sylo's own replies). Lab only: a host that does not keep work never asks.
import type { SourceOrigin } from "@sylo/loop/sources";
import { type Note, type NoteOrigin, NoteRefused, type NoteStore, NotesFull } from "@sylo/loop/store";
import { readTold, sameTold, type ToldItem, type ToldReply, toldRequest } from "@sylo/loop/told";
import { leftOutBy } from "@sylo/protocol/client/keeping";
import type { StepCaller } from "./sweep-step.ts";

/** The most calls one batch's replies take: a batch whose replies pass the room of three calls leaves the rest unread rather than spend more. */
export const TOLD_CALLS_A_BATCH = 3;
/** What an import's allowance adds for each fresh line that carries an answer: the told pass's own reading of it (`history-replay.ts`, `begin`). */
export const TOLD_USD_PER_ANSWER = 0.0003;
/** And the calls: one more a unit of lines, as each batch of a unit may make one told call. */
export const TOLD_CALLS_A_UNIT = 3;

/**
 * The items the replies give, in their order: a call for as many replies as one holds, again for the rest, at most `TOLD_CALLS_A_BATCH` calls. A call that answers
 * badly gives nothing and the next goes on; "aborted" when a call was cut off for a turn or other work (nothing is then written, and the batch's own reading
 * decides what happens next). Asks nothing once `may` says no.
 */
export async function askTold(call: StepCaller, may: () => boolean, replies: readonly ToldReply[]): Promise<ToldItem[] | "aborted"> {
  const items: ToldItem[] = [];
  let left = replies;
  for (let calls = 0; calls < TOLD_CALLS_A_BATCH && left.length > 0 && may(); calls += 1) {
    const request = toldRequest(left);
    if (request === undefined) {
      break;
    }
    const made = await call(request);
    if (made.aborted) {
      return "aborted";
    }
    const asked = new Set(request.included);
    // A call that failed gives nothing, and the next goes on with the replies after it.
    items.push(
      ...readTold(
        made.text ?? "",
        left.filter((reply) => asked.has(reply.n)),
      ),
    );
    left = left.filter((reply) => !asked.has(reply.n));
  }
  return items;
}

/** Where a told note comes from, as the writer knows it for the reply it rests on. */
export interface ToldOrigin {
  readonly sourceOrigin: SourceOrigin;
  /** The local day the reply was said, `YYYY-MM-DD`. */
  readonly day?: string;
  /** Whether outside words were in view of what wrote the reply: always for an import's, and for a reply of your Sylo's after a page or a mail. */
  readonly outside: boolean;
}

/** What the writer adds to every told note it keeps: who wrote the words and, for an import's, its source word. */
export interface ToldWriter {
  readonly by: Note["by"];
  readonly from?: string;
  readonly now: number;
  /** The topics the person leaves out (`KeepingSetting.leaveOut`): a told note that names one is not written, as no fact naming one is. */
  readonly leaveOut: readonly string[];
}

/** What a told note is kept with: its kind, who wrote it, where it came from and the reply's words it rests on. */
function toldNoteOrigin(item: ToldItem, origin: ToldOrigin, writer: ToldWriter): NoteOrigin {
  return {
    outside: origin.outside,
    by: writer.by,
    ...(writer.from === undefined ? {} : { from: writer.from }),
    told: item.kind,
    ...(origin.day === undefined ? {} : { day: origin.day }),
    sourceOrigin: origin.sourceOrigin,
    quote: item.quote,
  };
}

/**
 * The told notes for `items`, written through `notes` in the caller's step: a note already kept with the same words (told, not archived) is not kept again, nor
 * one the store refuses; a full store stops the rest. `told` is what is kept now (`list` with `withTold`, told ones). The count kept.
 */
export async function writeTold(
  notes: { readonly addTold: NoteStore["add"] },
  told: readonly Note[],
  items: readonly ToldItem[],
  originOf: (n: number) => ToldOrigin | undefined,
  writer: ToldWriter,
): Promise<number> {
  const kept: string[] = told.filter((note) => note.told !== undefined && note.faded !== true).map((note) => note.text);
  let added = 0;
  for (const item of items) {
    const origin = originOf(item.n);
    if (origin === undefined || leftOutBy(writer.leaveOut, [item.text]) || kept.some((text) => sameTold(text, item.text))) {
      continue;
    }
    try {
      // The step's told add (`ToldAdd`): no device frame, no Journal entry, no one-thing check against the person's facts.
      await notes.addTold(item.text, writer.now, toldNoteOrigin(item, origin, writer));
      kept.push(item.text);
      added += 1;
    } catch (error) {
      if (error instanceof NotesFull) {
        break;
      }
      if (!(error instanceof NoteRefused)) {
        throw error;
      }
    }
  }
  return added;
}
