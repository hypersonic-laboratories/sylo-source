/**
 * What the one search shows (opened from Chat's magnifier and from the sidebar's field): the kinds of thing it looks through, the pills that
 * filter between them, and how the answers of each are laid out. Apart from the screen, so each is tested without one.
 *
 * The ideas are Omni search's on Sylo 3: "All" is every kind with a few of each (the kind's own pill shows all of them), each kind answers on its
 * own (one that is slow or fails never holds back the rest), and a pill appears only for a kind this build has data for. What differs is
 * that the kinds are Sylo 4's own: conversations, messages (your Sylo's search, rules 509 to 517), Mepedia's pages and facts, tasks.
 *
 *   filtersFor({ conversations: true, messages: true, mepedia: true, tasks: false })   // [All, Conversations, Messages, Mepedia]
 *   layout("all", answers)                                                            // sections of rows, each at most 5
 */

import { t } from "@lingui/core/macro";
import { fold } from "./fold";

/** The kinds of thing the search looks through, in the order their sections are drawn. */
export const KINDS = ["conversations", "messages", "mepedia", "tasks"] as const;
export type Kind = (typeof KINDS)[number];

export const ALL = "all";
export type Filter = typeof ALL | Kind;

export const KIND_LABEL: Readonly<Record<Kind, string>> = {
  get conversations() {
    return t`Conversations`;
  },
  get messages() {
    return t`Messages`;
  },
  get mepedia() {
    return t`Mepedia`;
  },
  get tasks() {
    return t`Tasks`;
  },
};

/** How many of one kind "All" shows; its own pill shows every one. */
export const ALL_PER_KIND = 5;
/** How long the field rests before what is typed is searched. */
export const DEBOUNCE_MS = 200;
/** The longest query asked, in code points (the same bound as the conversation search's, rule 509). */
export const MAX_QUERY = 200;

export type Has = Readonly<Record<Kind, boolean>>;
export type FilterPill = { readonly id: Filter; readonly label: string };

/**
 * The kinds this build can search. Messages need your Sylo's search, or the app being offline: your Sylo can't say whether it takes search
 * then, and the kind stays to say "You’re offline." where a missing kind would leave the list blank. Mepedia and Tasks need their tab.
 */
export function kindsFor({ canSearch, offline, tabs }: { readonly canSearch: boolean; readonly offline: boolean; readonly tabs: readonly string[] }): Has {
  return { conversations: true, messages: canSearch || offline, mepedia: tabs.includes("mepedia"), tasks: tabs.includes("things") };
}

/** "All", then one pill for each kind this build can search. With a single kind there is nothing to choose between: no pills. */
export function filtersFor(has: Has): FilterPill[] {
  const kinds = KINDS.filter((kind) => has[kind]);
  if (kinds.length < 2) return [];
  return [{ id: ALL, label: t`All` }, ...kinds.map((kind) => ({ id: kind, label: KIND_LABEL[kind] }))];
}

/** The filter to use: the chosen one while its pill is still there, else All. */
export function activeFilter(chosen: Filter, pills: readonly FilterPill[]): Filter {
  return pills.some((pill) => pill.id === chosen) ? chosen : ALL;
}

/** The query a field's words make: white space off both ends, cut to MAX_QUERY code points; null when nothing is left to look for. */
export function queryOf(field: string): string | null {
  const words = Array.from(field.trim()).slice(0, MAX_QUERY).join("").trim();
  return words === "" ? null : words;
}

/** The folded words of a query: lower case, accents off, no empties. */
export function wordsOf(query: string): string[] {
  return fold(query).split(/\s+/).filter(Boolean);
}

/** A stretch of a text: plain, or a word the search found. */
export type Run = { readonly text: string; readonly marked: boolean };

/**
 * `text` cut at the places the query's words are found, for bold. Matching is on the folded text ("cafe" finds "Café"); where folding changes
 * the text's length (some scripts) nothing is marked rather than the wrong letters.
 */
export function markRuns(text: string, query: string): Run[] {
  const flat = fold(text);
  if (flat.length !== text.length) return [{ text, marked: false }];
  const spans: [number, number][] = [];
  for (const word of wordsOf(query)) {
    for (let from = flat.indexOf(word); from >= 0; from = flat.indexOf(word, from + word.length)) spans.push([from, from + word.length]);
  }
  spans.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: [number, number][] = [];
  for (const span of spans) {
    const last = merged[merged.length - 1];
    if (last && span[0] <= last[1]) last[1] = Math.max(last[1], span[1]);
    else merged.push([span[0], span[1]]);
  }
  const runs: Run[] = [];
  let at = 0;
  for (const [start, end] of merged) {
    if (start > at) runs.push({ text: text.slice(at, start), marked: false });
    runs.push({ text: text.slice(start, end), marked: true });
    at = end;
  }
  if (at < text.length) runs.push({ text: text.slice(at), marked: false });
  return runs.length === 0 ? [{ text, marked: false }] : runs;
}

/** How many code points of a text a row can be counted on to show: two lines of a phone's width, with room to spare. */
export const ROW_REACH = 44;
/** How many code points before the first word found a windowed text starts. */
export const ROW_LEAD = 14;
/** How far the window's start moves on to fall at a word rather than inside one. */
const ROW_SNAP = 8;

/**
 * The runs of a text cut for a row of two lines: when the first word found sits beyond what the row shows (ROW_REACH), the text starts a little
 * before it, at a word, behind an ellipsis, so the bold is always on screen. Runs whose first word shows already come back as they are.
 */
export function windowRuns(runs: readonly Run[]): readonly Run[] {
  const first = runs.findIndex((run) => run.marked);
  if (first < 0) return runs;
  const chars = Array.from(runs.map((run) => run.text).join(""));
  const at = Array.from(
    runs
      .slice(0, first)
      .map((run) => run.text)
      .join(""),
  ).length;
  if (at + Array.from(runs[first]?.text ?? "").length <= ROW_REACH) return runs;
  let start = Math.max(0, at - ROW_LEAD);
  for (let from = start; from < Math.min(at, start + ROW_SNAP); from++) {
    if (chars[from - 1] === " ") {
      start = from;
      break;
    }
  }
  const out: Run[] = [];
  let pos = 0;
  for (const run of runs) {
    const own = Array.from(run.text);
    const cut = Math.max(0, start - pos);
    pos += own.length;
    if (cut >= own.length) continue;
    out.push({ text: own.slice(cut).join(""), marked: run.marked });
  }
  const head = out[0];
  if (head === undefined) return runs;
  return head.marked ? [{ text: "…", marked: false }, ...out] : [{ text: `…${head.text}`, marked: false }, ...out.slice(1)];
}

/** One kind's answer, as the screen holds it: before it came, as it came, or why it could not. */
export type Answer<Row> =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly rows: readonly Row[]; readonly more?: boolean }
  | { readonly status: "failed"; readonly why: "offline" | "later" | "unsupported" };

export type Section<Row> = {
  readonly kind: Kind;
  readonly label: string;
  readonly answer: Answer<Row>;
  /** Rows beyond what "All" shows (or that your Sylo's search could still look further back for): the section offers its own pill. */
  readonly hidden: number;
  readonly rows: readonly Row[];
};

/**
 * The sections to draw for a filter: under "All" every kind this build has, each its first ALL_PER_KIND rows; under a kind, that kind alone with
 * every row. A kind with nothing to show and nothing to say (it answered empty) is left out of "All" and says "No results" alone.
 */
export function layout<Row>(filter: Filter, has: Has, answers: Readonly<Record<Kind, Answer<Row>>>): Section<Row>[] {
  const kinds = KINDS.filter((kind) => has[kind] && (filter === ALL || filter === kind));
  const sections = kinds.map((kind): Section<Row> => {
    const answer = answers[kind];
    const all = answer.status === "ready" ? answer.rows : [];
    const rows = filter === ALL ? all.slice(0, ALL_PER_KIND) : all;
    return { kind, label: KIND_LABEL[kind], answer, rows, hidden: filter === ALL ? all.length - rows.length : 0 };
  });
  return filter === ALL ? sections.filter((section) => section.answer.status !== "ready" || section.rows.length > 0 || section.answer.more === true) : sections;
}

/** Whether every section has answered (ready or failed): the spinner is over and an empty result may be said. */
export function settled<Row>(sections: readonly Section<Row>[]): boolean {
  return sections.every((section) => section.answer.status !== "loading");
}

/**
 * Whether the search has nothing to show anywhere: all answered, none with rows, none failed. No sections at all is nothing too: under "All" a
 * kind that found nothing is left out, so when every one did there is none left to draw.
 */
export function nothingFound<Row>(sections: readonly Section<Row>[]): boolean {
  return sections.every((section) => section.answer.status === "ready" && section.rows.length === 0);
}

export const WORDS = {
  get placeholder() {
    return t`Search`;
  },
  get field() {
    return t`Search everything`;
  },
  get clear() {
    return t`Clear`;
  },
  get close() {
    return t`Close search`;
  },
  get cancel() {
    return t`Cancel`;
  },
  get recents() {
    return t`Recent`;
  },
  empty: (query: string) => t`Nothing matches “${query}”.`,
  get offline() {
    return t`You’re offline.`;
  },
  get later() {
    return t`Try again in a moment.`;
  },
  get unsupported() {
    return t`Message search isn’t available yet.`;
  },
  get retry() {
    return t`Try again`;
  },
  get moreMessages() {
    return t`Search older messages`;
  },
  seeAll: (n: number) => t`See all ${n}`,
  seeAllKind: (kind: string) => t`See all ${kind}`,
  get intro() {
    return t`Search your conversations, messages, Mepedia and tasks.`;
  },
} as const;

/** What the close button is called: the word it shows on a phone (Cancel), so Voice Control finds it by that word; "Close search" for a desktop's bare X. */
export function closeLabel(wide: boolean): string {
  return wide ? WORDS.close : WORDS.cancel;
}

/** The empty state's picture (pt), the space round and between its parts, and the space over it where there is room. */
export const STATE_ART = 120;
export const STATE_GAP = 16;
const STATE_TOP = 48;

/**
 * How the empty state is laid out in the `room` left for it, over the keyboard on a phone: as drawn while that fits, then without the picture, then
 * close under the pills, so the words are what stays in view. Not measured yet, it is as drawn.
 */
export function stateRoom(room: number | undefined, words: number | undefined, art: boolean): { readonly art: boolean; readonly top: number } {
  if (room === undefined || words === undefined) return { art, top: STATE_TOP };
  const picture = art && STATE_TOP + STATE_ART + STATE_GAP + words + STATE_GAP <= room;
  return { art: picture, top: picture || STATE_TOP + words + STATE_GAP <= room ? STATE_TOP : STATE_GAP };
}
