// When a page that was written is written again. A page is dirty whenever its basis moves (`basisOf`): one new fact on a 250-fact page wrote the whole page
// again, five calls, for a sentence. This is the other half of that rule, pure: of a page whose basis moved, does what the page would say now differ from
// what it says in a way that matters? If not, the page is settled for this pass and its mark is left alone, so the new facts keep adding up (the growth bar,
// the staleness cap) and the page is written when they do. Rule 1 of the design (no page yet, no mark `rest`, the non-note part of the basis moved) is the
// desk's: it holds the marks. Everything here reads the page, the notes and the clock, and writes nothing.
import { citedNotes } from "./page-gate.ts";
import type { Note, Page } from "./store.ts";

/** A page is written again once the facts since its last write number this share of the facts it cites (at least one). */
export const PAGE_GROWTH = 0.25;
/** However few the new facts, a page is written again once the oldest of them is this old: no fact waits off its page for good. */
export const PAGE_STALE_MS = 7 * 24 * 60 * 60_000;

/**
 * A note as the rule reads it. `combined` is a fact a merge wrote to hold two others (it carries no news of its own); `merged` is why an archived fact left:
 * `same` and `into` mean its content is held by a kept fact, `newer` means a later fact outdates it.
 */
export type ChangeNote = Pick<Note, "id" | "at" | "changed" | "faded" | "sensitive"> & {
  readonly merged?: string | undefined;
  readonly combined?: true | undefined;
};

export interface MaterialInput {
  /** The page as written: its article (the facts it cites) and when the pass wrote it (a correction's cut moves the page's own time, so the pass keeps its own). */
  readonly page: Pick<Page, "article" | "at">;
  /** The notes a write would be handed now, as the election read them. */
  readonly notes: readonly ChangeNote[];
  /** Any fact the store holds, archived or not; undefined for one removed. */
  readonly note: (id: number) => ChangeNote | undefined;
  readonly now: number;
  /**
   * The ids of every fact the page's subject has now, before the writer's budget ranked them (not only the `notes` it would be handed): a fact the page cites
   * that is in none of them was left out, kept apart, re-weighed or re-filed since, and the page no longer says it.
   */
  readonly group: ReadonlySet<number>;
  /**
   * How many links the page would carry differently since it was written (pages its subject's facts name that now exist, or no longer do): each counts as one
   * new fact toward the growth bar and, with no fact to show for it, waits at most `PAGE_STALE_MS`. A link is one more thing the page can say, not a reason to
   * write all of it again; a page whose id, names or writer moved is another matter (the desk's rule 1, always material).
   */
  readonly linked?: number;
  /**
   * The highest note id the page was written from. A fact kept after it is news, whatever its clock says: a fact kept while the page was being written has an
   * earlier time than the write and is still not on the page. Absent (a page from before it was kept), news is a fact kept after the page was written.
   */
  readonly since?: number;
}

/** Whether an archived fact left with its content kept elsewhere: the page still says everything it said. */
function heldElsewhere(note: ChangeNote): boolean {
  return note.faded === true && (note.merged === "same" || note.merged === "into");
}

/**
 * Whether the page would say something materially different now (design D4, rules 2 to 5):
 * 2. a fact it cites is gone, archived, or marked sensitive, unless it was folded into one that is kept (`same`, `into`), or is no longer one of the subject's
 *    facts (`group`: left out, kept apart, re-weighed, re-filed): a page never states what was forgotten, outdated (`newer`), hidden or left out for longer than a night;
 * 3. a fact it cites, or would be written from, has other words than when the page was written (a correction may have cut its sentence);
 * 4. the new facts since the page was written (and the links it would carry differently, `linked`) number `PAGE_GROWTH` of the facts it cites (at least one);
 * 5. the oldest of them is `PAGE_STALE_MS` old.
 */
export function isMaterial({ page, notes, note, now, group, linked = 0, since }: MaterialInput): boolean {
  const cited = citedNotes(page.article);
  if ([...cited].some((id) => citedChanged(note(id), page.at, group.has(id)))) {
    return true;
  }
  // a fact the page would be written from, cited or not, reworded since: a correction may have cut its sentence from the page (`forgetNotes`), and the page is
  // written again to say it as it is now
  if (notes.some((each) => each.faded !== true && reworded(each, page.at))) {
    return true;
  }
  const isNew = (each: ChangeNote): boolean => (since === undefined ? each.at > page.at : each.id > since);
  const fresh = notes.filter((each) => isNew(each) && each.faded !== true && each.combined !== true && !cited.has(each.id));
  const news = fresh.length + linked;
  if (news === 0) {
    return false;
  }
  if (news >= Math.max(1, Math.ceil(PAGE_GROWTH * cited.size))) {
    return true;
  }
  // the oldest of the news: a fact's own time; a link has none, so it counts from the write
  const oldest = Math.min(...fresh.map((each) => each.at), ...(linked > 0 ? [page.at] : []));
  return now - oldest >= PAGE_STALE_MS;
}

function reworded(note: ChangeNote, at: number): boolean {
  return note.changed !== undefined && note.changed >= at;
}

/** Rules 2 and 3 for one fact the page cites: gone, hidden, archived without being kept elsewhere, no longer the subject's (`inGroup`), or reworded since. */
function citedChanged(found: ChangeNote | undefined, at: number, inGroup: boolean): boolean {
  if (found === undefined || found.sensitive === true) {
    return true;
  }
  if (found.faded === true) {
    return !heldElsewhere(found);
  }
  return !inGroup || reworded(found, at);
}
