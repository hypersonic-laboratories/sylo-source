/**
 * The rows of the list under the graph, as one flat list (a virtualised list draws only the ones on screen, so five thousand facts are
 * a few hundred views). Pure: the same scope, list and filter always make the same rows.
 *
 * Facts: the facts waiting for the next update come first under ONE header ("Waiting for tonight's update · 48"), each row a plain fact with its
 * subject and none of its own "waiting" tag; then the rest, newest first, a fact on a page linking to it and a fact on none saying it is kept.
 * Pages: every page the period touched, new ones first, with a page's waiting facts under its "N new facts" badge. Sources: the ones the facts rest on.
 *
 * A long list is never drawn whole unasked (an import can bring a thousand facts in one go):
 *
 *   the box     the first WAITING_FIRST waiting facts, then "Show all 48" in the box's foot (and "Show fewer" once open)
 *   the list    the first FIRST rows, then a foot: "20 of 1,000" with Show more (MORE at a time) and Show all
 *   search      a question searches everything Mepedia holds, whatever period is picked, and says so ("12 facts · all time"); a sensitive fact
 *               is never found by its words (rule 371)
 */

import { plural, t } from "@lingui/core/macro";
import { type Group, groupOf } from "../groups";
import { isOwnPage, onlyOwnPages } from "../growth/aggregate";
import type { PageEntry } from "../pages/source";
import type { TabData } from "./data";
import type { TabFact } from "./pipeline";
import type { Scope } from "./scope";
import type { List } from "./use-tab";

/** Where a waiting fact sits in the box the group is drawn as (the header is its top). */
export type BoxPart = "middle" | "last";

/** Rows of a list drawn before its foot offers more. */
export const FIRST = 20;
/** Rows a press on Show more adds. */
export const MORE = 40;
/** A list this close to its cut is drawn whole: a foot for a handful of rows is not worth its line. */
const SLACK = 5;
/** Waiting facts the box shows before its foot. */
export const WAITING_FIRST = 3;
/** Facts in all from which the lists can be searched (a handful is read at a glance). */
export const SEARCH_FROM = 8;

/** How much of a list is drawn: its rows up to `limit`, and whether the waiting box is open. */
export type ListWindow = { limit: number; waitingOpen: boolean };
export const FIRST_WINDOW: ListWindow = { limit: FIRST, waitingOpen: false };
/** No window: every row, and a box with no foot (what the rows are before any of this is asked for). */
const WHOLE: ListWindow = { limit: Number.POSITIVE_INFINITY, waitingOpen: true };

/** The window after Show more, or after Show all. */
export const widened = (win: ListWindow, all: boolean): ListWindow => ({ ...win, limit: all ? Number.POSITIVE_INFINITY : win.limit + MORE });

export type Row =
  | { k: "group"; id: "waiting"; count: number }
  /** The box's foot: the waiting facts it holds back, or the way to fold them again. */
  | { k: "fold"; id: "waiting"; count: number; open: boolean }
  /** `first`: the first of the plain facts, which has no rule over it (the box, a search's line or the list's head is what stands there). */
  | { k: "fact"; f: TabFact; box?: BoxPart; first?: true }
  /** `found`: a search's row, which says how many facts the page has in all (not what the period gave it). */
  | { k: "page"; id: string; page: PageEntry; n: number; fresh: boolean; unwritten: boolean; waiting: readonly TabFact[]; found?: true }
  /** What a search found, and where it looked. */
  | { k: "found"; id: string; text: string }
  /** A cut list's foot: how much of it is drawn. */
  | { k: "more"; id: List; shown: number; total: number }
  | { k: "source"; id: string; emoji: string; title: string; pieces: string[]; label: string; quote?: string; onPress?: () => void }
  | { k: "empty"; id: string; text: string };

/**
 * The waiting facts of each page, newest first, across all time (a page's badge counts what it has not written yet, whenever it was read).
 * A sensitive fact is left out: its words are hidden until shown (rule 371) and it has no page here, as everywhere else on the tab.
 */
export function waitingByPage(facts: readonly TabFact[]): ReadonlyMap<string, readonly TabFact[]> {
  const by = new Map<string, TabFact[]>();
  for (const f of facts) {
    if (f.state !== "waiting" || f.page === undefined || f.sensitive) continue;
    const own = by.get(f.page.id);
    if (own) own.push(f);
    else by.set(f.page.id, [f]);
  }
  for (const own of by.values()) own.sort((a, b) => b.at - a.at);
  return by;
}

/** How many of `total` rows a window draws: up to its limit, or all of them when the cut would leave only a few. */
export function cutAt(total: number, limit: number): number {
  return total <= limit + SLACK ? total : limit;
}

/** A list cut to its window, with the foot that offers the rest. */
function cut<T extends Row>(rows: readonly T[], win: ListWindow, id: List): Row[] {
  const shown = cutAt(rows.length, win.limit);
  return shown === rows.length ? [...rows] : [...rows.slice(0, shown), { k: "more", id, shown, total: rows.length }];
}

export function factRows(facts: readonly TabFact[], win: ListWindow = WHOLE): Row[] {
  const waiting = facts.filter((f) => f.state === "waiting");
  const rest = facts.filter((f) => f.state !== "waiting");
  const rows: Row[] = [];
  if (waiting.length > 0) {
    rows.push({ k: "group", id: "waiting", count: waiting.length });
    // one fact held back is not worth a foot: the box folds only where it saves room
    const folds = win !== WHOLE && waiting.length > WAITING_FIRST + 1;
    const shown = folds && !win.waitingOpen ? waiting.slice(0, WAITING_FIRST) : waiting;
    shown.forEach((f, i) => rows.push({ k: "fact", f, box: !folds && i === shown.length - 1 ? "last" : "middle" }));
    if (folds) rows.push({ k: "fold", id: "waiting", count: waiting.length, open: win.waitingOpen });
  }
  rows.push(
    ...cut(
      rest.map((f, i) => (i === 0 ? { k: "fact" as const, f, first: true as const } : { k: "fact" as const, f })),
      win,
      "facts",
    ),
  );
  return rows;
}

/** A question as it is matched: trimmed, ignoring case. */
export const needleOf = (query: string): string => query.trim().toLowerCase();

/** The facts whose words, or whose page's name, hold the question. A sensitive fact is hidden until shown, so a search never finds it (rule 371). */
export function searchFacts(facts: readonly TabFact[], needle: string): readonly TabFact[] {
  return facts.filter((f) => !f.sensitive && (f.text.toLowerCase().includes(needle) || (f.page?.name.toLowerCase().includes(needle) ?? false)));
}

/** Of `pages` (the ones that count), those whose name holds the question (never your own page, which no list of the tab holds). */
export function searchPages(pages: readonly PageEntry[], needle: string): readonly PageEntry[] {
  return pages.filter((page) => !isOwnPage(page) && page.name.toLowerCase().includes(needle));
}

export type RowsInput = {
  list: List;
  scope: Scope;
  data: TabData;
  /** The Pages list's kind filter. */
  group: Group | null;
  /** Whether a picked bar (not the whole period) is what the lists show. */
  barred: boolean;
  waitingPages: ReadonlyMap<string, readonly TabFact[]>;
  /** How much of the list is drawn. Left out: all of it. */
  win?: ListWindow;
  /** The pages the count over the lists counts (the growth index's own). Left out: the empty Pages list does not look at them. */
  counted?: readonly PageEntry[];
  /** A question, and everything Mepedia holds to look for it in: with both, the list is what was found. */
  query?: string;
  everything?: Everything;
};

/**
 * Everything a question is looked for in: the scope of all time, and the pages that count (the growth index's own, ../pages/counted: a page whose
 * every line is a sensitive fact is named by nothing that counts or draws pages, so a search never names it either).
 */
export type Everything = { scope: Scope; pages: readonly PageEntry[] };

export function rowsOf(input: RowsInput): Row[] {
  const { list, scope, data, group, barred, waitingPages, win = WHOLE } = input;
  const needle = needleOf(input.query ?? "");
  if (needle !== "" && input.everything !== undefined) return foundRows({ ...input, win }, needle, input.everything);
  const where = barred ? t`in this bar` : t`in this period`;
  if (list === "facts") {
    if (scope.facts.length === 0) return [{ k: "empty", id: "facts", text: t`No new facts ${where}.` }];
    return factRows(scope.facts, win);
  }
  if (list === "pages") {
    const mine = scope.touched.filter((t) => group === null || groupOf(t.page) === group);
    // the count above counts your own pages, which this list never names: where they are all there is, "none started or changed" would read against it
    if (mine.length === 0 && group === null && onlyOwnPages(input.counted ?? [])) return [{ k: "empty", id: "pages", text: t`No pages beside your own yet.` }];
    if (mine.length === 0) return [{ k: "empty", id: "pages", text: t`No pages started or changed ${where}.` }];
    return cut(
      mine.map((t) => ({
        k: "page" as const,
        id: t.page.id,
        page: t.page,
        n: t.n,
        fresh: t.fresh,
        unwritten: data.unwritten.has(t.page.id),
        waiting: waitingPages.get(t.page.id) ?? [],
      })),
      win,
      "pages",
    );
  }
  const rows = sourceRows(scope, data);
  return rows.length > 0 ? cut(rows, win, "sources") : [{ k: "empty", id: "sources", text: t`No sources ${where}.` }];
}

type SourceRow = Extract<Row, { k: "source" }>;

function sourceRows(scope: Scope, data: TabData): SourceRow[] {
  return scope.sources.flatMap(({ id, n, last }) => {
    const row = data.sourceRow(id, n, last);
    return row === undefined ? [] : [{ k: "source" as const, ...row }];
  });
}

/** What a search found in everything Mepedia holds: a line saying how much and where it looked, then the rows, cut as any list is. */
function foundRows({ list, data, group, waitingPages, win, query = "" }: RowsInput & { win: ListWindow }, needle: string, everything: Everything): Row[] {
  const { scope, pages } = everything;
  const asked = query.trim();
  if (list === "facts") {
    const found = searchFacts(scope.facts, needle);
    if (found.length === 0) return [{ k: "empty", id: "facts", text: t`No facts match “${asked}”.` }];
    const words = plural(found.length, { one: "# fact · all time", other: "# facts · all time" });
    return [{ k: "found", id: "facts", text: words }, ...factRows(found, win)];
  }
  if (list === "pages") {
    const counts = new Map(scope.touched.map((t) => [t.page.id, t.n]));
    const found = searchPages(pages, needle)
      .filter((page) => group === null || groupOf(page) === group)
      .map((page) => ({ page, n: counts.get(page.id) ?? 0 }))
      .sort((a, b) => b.n - a.n || a.page.name.localeCompare(b.page.name));
    if (found.length === 0) return [{ k: "empty", id: "pages", text: t`No pages match “${asked}”.` }];
    const words = plural(found.length, { one: "# page · all time", other: "# pages · all time" });
    return [
      { k: "found", id: "pages", text: words },
      ...cut(
        found.map(({ page, n }) => ({
          k: "page" as const,
          id: page.id,
          page,
          n,
          fresh: false,
          unwritten: data.unwritten.has(page.id),
          waiting: waitingPages.get(page.id) ?? [],
          found: true as const,
        })),
        win,
        "pages",
      ),
    ];
  }
  const found = sourceRows(scope, data).filter((row) => [row.title, row.quote ?? "", ...row.pieces].some((words) => words.toLowerCase().includes(needle)));
  if (found.length === 0) return [{ k: "empty", id: "sources", text: t`No sources match “${asked}”.` }];
  const words = plural(found.length, { one: "# source · all time", other: "# sources · all time" });
  return [{ k: "found", id: "sources", text: words }, ...cut(found, win, "sources")];
}

export function rowKey(row: Row): string {
  return row.k === "fact" ? row.f.key : `${row.k}:${row.id}`;
}

export const rowType = (row: Row): string => (row.k === "fact" ? (row.box ? "boxed" : "fact") : row.k);
