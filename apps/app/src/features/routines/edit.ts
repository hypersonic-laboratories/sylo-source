// What a routine's page keeps while the person changes its words: its title and what it does, as plain data. Nothing here reads a screen or a store, so each
// step is tested without the app. The page saves with Done: the words alone, sent as they are and signing nothing (client protocol, rule 992). When a routine runs
// is not changed here: the person says so in Chat, and your Sylo proposes the change as a card they sign. Pause and Delete are their own acts.
import type { RoutineDetail } from "./model";

export interface EditDraft {
  readonly title: string;
  readonly instructions: string;
}

/** What the page starts from: the routine as your Sylo lists it. */
export function draftOf(detail: Pick<RoutineDetail, "title" | "instructions">): EditDraft {
  return { title: detail.title === "A routine" ? "" : detail.title, instructions: detail.instructions ?? "" };
}

/** What an edit page started from: the draft the routine gave and the root it was under. Changes are measured against it, never against the live list. */
export interface EditStart {
  readonly base: EditDraft;
  readonly root: string;
}

/**
 * What a page does when the routine it edits is under another root than it started from (changed from another device, or by a signed card): follow it at once while the
 * person has touched nothing, or after your Sylo refused their change as stale (`reload`); otherwise keep their draft, which Done then sends against the root the page
 * started from. Undefined: stay as it is.
 */
export function followed(
  start: EditStart,
  draft: EditDraft,
  detail: Pick<RoutineDetail, "title" | "instructions" | "root">,
  reload: boolean,
): EditStart | undefined {
  const moved = detail.root !== start.root && detail.instructions !== undefined;
  return moved && (reload || !isChanged(draft, start.base)) ? { base: draftOf(detail), root: detail.root } : undefined;
}

/** Whether the draft differs from what the routine has, and so whether Done has anything to send. */
export function isChanged(draft: EditDraft, base: EditDraft): boolean {
  return draft.title.trim() !== base.title.trim() || draft.instructions.trim() !== base.instructions.trim();
}

/** Whether Done can send it: a title and words. A routine with neither says nothing of what it is for. */
export function canSave(draft: EditDraft): boolean {
  return draft.title.trim() !== "" && draft.instructions.trim() !== "";
}

/** What changed, for the frame: only the members that differ. */
export function wordsChanged(draft: EditDraft, base: EditDraft): { readonly title?: string; readonly instructions?: string } {
  return {
    ...(draft.title.trim() === base.title.trim() ? {} : { title: draft.title.trim() }),
    ...(draft.instructions.trim() === base.instructions.trim() ? {} : { instructions: draft.instructions.trim() }),
  };
}
