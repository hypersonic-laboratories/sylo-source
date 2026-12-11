/**
 * What the notes sheet shows (./NotesSheet: All notes, over the globe), worked out from the list's own view (./view `notedView`): the
 * owner's "way more minimal and a cleaner surface". A short title, a search field only where the list offers one, the notes as one
 * flat list (no section titles, no counts, no filters, no lede), and where there is nothing to list, one short line.
 *
 *   const sheet = notesSheetView(notedView(state, { name, now, query, can }), state.status, name, query);
 *   sheet.rows      // every note shown, newest first, as the list's rows (its text, its subjects, its receipt when opened)
 *   sheet.line      // nothing to list: one short line ("No notes yet."), with `again` where reading again can help
 *   sheet.behind    // over notes already shown: a few words where they may be out of date
 *   sheet.nothing   // a search that found nothing: "No notes match."
 *
 * Plain functions, so every state's words are read here and checked without a screen (sheet-view.test.ts).
 */

import { t } from "@lingui/core/macro";
import { i18n } from "@/i18n";
import type { NotedState, NotedStatus } from "./source";
import { atStart, type NotedRowView, type NotedView, notedView } from "./view";

export type NotesSheetView = {
  /** The first read is on its way: a few quiet bones, never an empty list. */
  loading: boolean;
  loadingLabel: string;
  /** Nothing to list: why, in one short line. With it there are no rows. */
  line?: string;
  /** A way to read again, by this name: where nothing came and asking again can help, or the notes shown couldn't be refreshed. */
  again?: { label: string; busy: boolean };
  /** Over notes already shown: they may be out of date, in a few words. */
  behind?: string;
  search?: { placeholder: string; hint: string };
  /** A search that found nothing. */
  nothing?: string;
  rows: NotedRowView[];
  /** Faded facts exist (or are being looked at): the way to see them, and the way back. */
  faded?: { label: string; showing: boolean; hint: string };
  /** Older notes to load. */
  more?: { label: string; loading: boolean; busy: boolean };
  /** Whether a note can be corrected or forgotten right now; where not, `cant` is why, in a few words. */
  canChange: boolean;
  cant?: string;
};

export const sheetTitle = (): string => t`Facts`;

/** The one line where there is nothing to list, by why. */
function shortLine(view: NotedView, name: string): string | undefined {
  const notice = view.notice;
  if (notice === undefined) return undefined;
  switch (notice.kind) {
    case "empty":
      return t`No facts yet.`;
    case "unavailable":
      return t`Facts aren’t available here yet.`;
    case "unreachable":
      return t`Couldn’t load your facts.`;
    case "offline":
      return t`You’re offline. Your facts show here once you’re back.`;
    case "locked":
      return t`${{ atStart: atStart(name) }} is sealed. Your facts show here once it opens.`;
    case "busy":
      return t`${{ atStart: atStart(name) }} is busy. Try again in a moment.`;
  }
}

/** Over notes already shown, why they may be out of date, by the read's status. */
function behindWords(status: NotedStatus, name: string): string | undefined {
  switch (status) {
    case "offline":
      return t`You’re offline. These are your facts from before.`;
    case "locked":
      return t`${{ atStart: atStart(name) }} is sealed. These are your facts from before.`;
    case "unreachable":
    case "busy":
      return t`Couldn’t refresh. These are your facts from before.`;
    default:
      return undefined;
  }
}

export function notesSheetView(view: NotedView, status: NotedStatus, name: string, query: string): NotesSheetView {
  const base = { loading: view.loading, loadingLabel: view.loadingLabel, canChange: view.canChange, ...(view.cant === undefined ? {} : { cant: view.cant }) };
  if (view.loading) return { ...base, rows: [] };
  const line = shortLine(view, name);
  if (line !== undefined) {
    const again = view.notice?.again;
    return { ...base, line, rows: [], ...(again === undefined ? {} : { again: { label: again, busy: false } }) };
  }
  const rows = view.sections.flatMap((section) => section.rows);
  const behind = behindWords(status, name);
  const asked = query.trim() !== "";
  return {
    ...base,
    rows,
    ...(behind === undefined ? {} : { behind }),
    ...(view.again && !view.again.reading ? { again: { label: view.again.label, busy: view.again.busy } } : {}),
    ...(view.search ? { search: { placeholder: t`Search`, hint: view.search.hint } } : {}),
    ...(asked && rows.length === 0 ? { nothing: t`No facts match.` } : {}),
    ...(view.more ? { more: view.more } : {}),
    ...(view.faded === undefined
      ? {}
      : {
          faded: {
            label: view.faded.showing ? t`Back to your facts` : t`Faded (${{ count: view.faded.count }})`,
            showing: view.faded.showing,
            hint: view.faded.showing ? t`Goes back to the facts that count` : t`Shows the facts that have faded, which each can be brought back`,
          },
        }),
  };
}

/** What the sheet is drawn with: its own options for the list's view (./view `notedView`). */
export type SheetOptions = { name: string; now: number; query: string; can: boolean; faded: boolean };

/**
 * The list's view and the sheet's words, worked out again only when something they read changes: the lines (one list, the same object
 * while no line changed), what is said of them (the status, whether older ones are left, the total), and the sheet's own options. The
 * notes' store publishes a new state for an op's progress or a put-back too, which the sheet reads none of: its 2,000 rows are not
 * worked out again for those.
 */
export function newSheetMemo(): (state: NotedState, options: SheetOptions) => { view: NotedView; sheet: NotesSheetView } {
  let last: { key: readonly unknown[]; made: { view: NotedView; sheet: NotesSheetView } } | undefined;
  return (state, options) => {
    const { name, now, query, can, faded } = options;
    const key = [i18n.locale, state.lines, state.status, state.more, state.total, name, now, query, can, faded];
    if (last !== undefined && key.every((part, at) => Object.is(part, last?.key[at]))) return last.made;
    const read: NotedState = { status: state.status, lines: state.lines, more: state.more, ...(state.total === undefined ? {} : { total: state.total }) };
    const view = notedView(read, { name, now, query, can, ...(faded ? { filter: { by: null, topic: null, faded: true as const } } : {}) });
    const made = { view, sheet: notesSheetView(view, state.status, name, query) };
    last = { key, made };
    return made;
  };
}
