/**
 * Where the Import card ("Bring in your facts") stands, from what the chat already holds when the card first draws: pure, so every turn is tested.
 *
 *   const seen = pasteSeen(items, cardMessageId);                                  // what the thread says of the paste after the card
 *   const now = factsStage({ marker, seen, reading, takesSources });              // what the live inputs say
 *   const shown = forward(latched, now);                                          // never back from what this card showed before
 *
 * - `before`: no paste yet (the app choice, Copy prompt, Open).
 * - `importing`: a paste was sent and its import is going. The marker says `imported` the moment your Sylo takes the paste, well before the import
 *   has read and filed anything, so the marker alone never makes the card done.
 * - `done`: the import ended: your Sylo's end message of it (the message that names its source) is in the thread. From a Sylo that says no import
 *   status (and so names no end message), the reading's end. On a connection that takes no paste as a source the import lands at once, so there the
 *   marker's `imported` is the end.
 * - `failed`: the import's reading failed, as your Sylo says it.
 * - `skipped`: Not now went through.
 *
 * The thread is the person's own record and is there as the card first draws (a return to the app, a cold start), when the marker and the source's
 * reading have not come back yet: so the card draws its stage from the thread, and the live inputs only move it on. `forward` keeps what the card
 * showed last (./facts-latch), so a stage once shown is never taken back by an input that has not arrived again.
 */
import type { OnboardingFrame } from "@sylo/protocol/client/frames";

export type FactsStage = "before" | "importing" | "done" | "failed" | "skipped";

/** What the thread holds after the card: the latest paste sent as a source, whether its import's end message is there, and a paste on its way. */
export type PasteSeen = {
  /** The import source of the latest paste after the card, by the id your Sylo gave it. */
  readonly source: string | undefined;
  /** Your Sylo's end message of that import is in the thread. */
  readonly ended: boolean;
  /** A paste is on its way to your Sylo (not yet a source, not turned away). */
  readonly sending: boolean;
};

export const NOTHING_SEEN: PasteSeen = { source: undefined, ended: false, sending: false };

/** The rows this reads: the person's paste rows and your Sylo's end message of an import. */
export type PasteRow =
  | { readonly kind: "user"; readonly id: string; readonly importSource?: string; readonly importing?: { readonly phase: "sending" | "refused" } }
  | { readonly kind: "assistant"; readonly id: string; readonly serverId?: string; readonly importSource?: string };

/** What the thread says of the paste after the card's message (`cardId`, a row's `serverId ?? id`); the whole thread when the card's row is not in it. */
export function pasteSeen(items: readonly PasteRow[], cardId: string | undefined): PasteSeen {
  const at = cardId === undefined ? -1 : items.findIndex((row) => row.kind === "assistant" && (row.serverId ?? row.id) === cardId);
  let source: string | undefined;
  let sending = false;
  for (let i = at + 1; i < items.length; i++) {
    const row = items[i] as PasteRow;
    if (row.kind !== "user") continue;
    if (row.importSource !== undefined) source = row.importSource;
    else if (row.importing?.phase === "sending") sending = true;
  }
  if (source === undefined) return { source, ended: false, sending };
  const ended = items.some((row, i) => i > at && row.kind === "assistant" && row.importSource === source);
  return { source, ended, sending };
}

/** How the source's reading stands, as your Sylo last said it (../paste/import-readings), when it has. */
export type ReadingSeen = {
  readonly state: "reading" | "done" | "stopped";
  readonly cut?: string;
  readonly phase?: string;
  /** The facts it kept, when your Sylo has counted them. */
  readonly facts?: number;
};

export function readingFailed(reading: ReadingSeen | undefined): boolean {
  if (reading === undefined) return false;
  return reading.phase === "failed" || (reading.state === "stopped" && reading.cut === "failed");
}

/** The stage the live inputs say, the thread first: none of them is ever enough on its own to say done. */
export function factsStage(input: {
  marker: OnboardingFrame | undefined;
  seen: PasteSeen;
  reading?: ReadingSeen | undefined;
  /** The connection takes a paste as a source (an import that runs as a task); false where an import lands at once. */
  takesSources: boolean;
}): FactsStage {
  const { marker, seen } = input;
  if (marker?.import === "skipped" && seen.source === undefined) return "skipped";
  if (seen.source !== undefined) {
    if (readingFailed(input.reading)) return "failed";
    if (seen.ended) return "done";
    // a Sylo that says no import status names no end message either: there the reading's end, with no status beside it, is the end
    return input.reading?.state === "done" && input.reading.phase === undefined ? "done" : "importing";
  }
  if (seen.sending) return "importing";
  if (marker?.import === "imported") return input.takesSources ? "importing" : "done";
  return "before";
}

/** What the card showed last, kept on this device (./facts-latch): its stage, the source it was for, and the facts counted. */
export type FactsShown = { readonly stage: FactsStage; readonly source?: string; readonly brought?: number };

const RANK: Record<FactsStage, number> = { before: 0, importing: 1, done: 2, failed: 2, skipped: 2 };

/**
 * The stage to draw: `now`, unless the card already showed one further on for the same paste. A newer paste (another source) is a new try and
 * starts from what it says; an end once shown (done, failed, skipped) stays, except that what came of the end may be told more exactly.
 */
export function forward(shown: FactsShown | undefined, now: FactsShown): FactsShown {
  if (shown === undefined) return now;
  if (now.source !== undefined && now.source !== shown.source) return now;
  if (RANK[now.stage] > RANK[shown.stage]) return { ...now, source: now.source ?? shown.source };
  if (RANK[now.stage] < RANK[shown.stage]) return shown;
  // the same rank: a failure told late beats the done drawn before it; a count told late fills in
  const stage = shown.stage === "done" && now.stage === "failed" ? "failed" : shown.stage;
  const brought = now.brought ?? shown.brought;
  const source = shown.source ?? now.source;
  return { stage, ...(source === undefined ? {} : { source }), ...(brought === undefined ? {} : { brought }) };
}

export function sameShown(a: FactsShown | undefined, b: FactsShown): boolean {
  return a !== undefined && a.stage === b.stage && a.source === b.source && a.brought === b.brought;
}
