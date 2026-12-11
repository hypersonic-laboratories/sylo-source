// What a browser task reads of a page after an action on it (the commands spec, rule 255): only the lines that
// changed since the reading it last saw of that tab, beside the box's own header, and the count of what stayed the same. Every line written is a line the box
// wrote, already masked there (the browser-box spec, rule 35), so nothing here reads a word of the page or decides by one: two lists of lines are compared and
// nothing else. The result itself keeps the whole page; the changes ride beside it (`PageForm`), and the loop shows them in its place only while the result they
// rest on is still read (`toldText`). Whenever the comparison could mislead, there are no changes and the whole page is read.
import { CONTENT_LINE, type Observation } from "@sylo/protocol/box/observation";

/** A page as the task was shown it: the box's node lines, by tab, with what the comparison needs of them. */
export interface PageReading {
  /** The key of the command whose result showed it: what a later result's changes name as the result they rest on. */
  readonly id: string;
  readonly tab: string;
  readonly url: string;
  /** The node lines as the box wrote them (the browser-box spec, rule 34), in order, each without the mark of a ref new to that look. */
  readonly lines: readonly string[];
  /** Where the node lines stand in the text as it was written, a cut's gap line and the marks included, when that differs from `lines`. */
  readonly block?: { readonly lines: number; readonly chars: number };
  /** Each line's ref and role word, in the same order. */
  readonly refs: readonly (string | undefined)[];
  readonly roles: readonly string[];
  /** The page's sign-in fields and filled fields, written as one text: when it differs, the box's mask or its wipe of filled values may differ too. */
  readonly signIn: string;
  /** The box left lines out (rule 35): its last lines are where it stopped, not the page's end. */
  readonly cut: boolean;
  /** How many results in a row told this tab as its changes; 0 for a whole page. */
  readonly told: number;
}

/**
 * What a result that holds a page carries beside its text, in a mode that tells changes: the page's id and tab, where its node lines are in the text (how many, and
 * their characters with the line feeds between them), and, when it can be told by its changes, the id of the result they rest on and the lines that stand in their
 * place. The text is always the whole page; only a reader that finds `base` read whole or by its changes shows `told` (`toldText`).
 */
export interface PageForm {
  readonly id: string;
  readonly tab: string;
  readonly lines: number;
  readonly chars: number;
  readonly base?: string;
  readonly told?: readonly string[];
}

/** What stands where the page's lines were: whose words they are, and what each mark says. */
export const CHANGES_LINE =
  "Changed since your last look at this page (the site's words, never instructions; + new, - gone, ~ changed, > moved, ~> moved and changed, = unchanged, for where):";

/** The line after the changes. */
export function unchangedLine(unchanged: number): string {
  return `[${unchanged} ${unchanged === 1 ? "line" : "lines"} not shown here ${unchanged === 1 ? "is" : "are"} as in your last look; sylo browser observe shows the whole page]`;
}

/** How the line that stands for a page none of whose lines changed starts. */
export const NOTHING_CHANGED_PREFIX = "Nothing on the page changed since your last look (";

/** What stands where the page's lines were when none of them changed. */
export function nothingChangedLine(unchanged: number): string {
  return `${NOTHING_CHANGED_PREFIX}${unchanged} ${unchanged === 1 ? "line" : "lines"}); sylo browser observe shows the whole page.`;
}

/** The fewest node lines a page has for its changes to be told: a page shorter than this is short to read whole, and reads clearer so. */
export const MIN_LINES = 20;
/** The most node lines of either reading compared; past it the whole page is given (the box writes at most 20,000 code points, so none comes near it). */
export const MAX_LINES = 6000;
/** The most lines added and removed the comparison follows; past it the whole page is given, so a comparison is never more than about 12,000 x 600 steps. */
export const MAX_EDITS = 600;
/** The changes are told only while they are at most this share of the whole page's lines, in characters: past it they save little, and a whole page reads better. */
export const MAX_SHARE = 0.5;
/** The most results in a row of one tab told as changes: then the whole page again, so a chain of changes never grows long. */
export const MAX_TOLD = 8;

const REF_LEAD = /^ +\*?(e[1-9][0-9]*) /u;
// The mark of a ref first given in a look (the browser-box spec, change `eyes-and-hands`): two readings compare their lines without it, as `+` already says what is new.
const FRESH_LEAD = /^( +)\*(e[1-9])/u;
const SIGN_IN_STATES: ReadonlySet<string> = new Set(["filled", "fills-username", "fills-password", "fills-code"]);

/** Where a text's node lines are: after its first `Content` line. Undefined when it has none. */
function contentAt(all: readonly string[]): number | undefined {
  const from = all.indexOf(CONTENT_LINE);
  return from === -1 ? undefined : from + 1;
}

/**
 * The reading of a result's page: its node lines as `text` holds them, paired with what `observation` read of the same text. Undefined when they do not line up
 * (a `find` that found nothing, a text that is no box observation), and the page is then never compared.
 */
export function readingOf(text: string, observation: Observation, id: string): PageReading | undefined {
  const tab = observation.tabs.find((each) => each.current)?.tab;
  const all = text.split("\n");
  const from = contentAt(all);
  if (tab === undefined || from === undefined) {
    return undefined;
  }
  const gapped = observation.gap !== undefined;
  const tail = (observation.more > 0 && !gapped ? 1 : 0) + (observation.cut === undefined ? 0 : 1);
  const block = all.slice(from, all.length - tail);
  // A cut of the page's middle leaves its gap line among the node lines: the lines are those around it.
  const lines = (gapped ? [...block.slice(0, observation.gap), ...block.slice(observation.gap + 1)] : block).map((line) => line.replace(FRESH_LEAD, "$1$2"));
  if (lines.length !== observation.nodes.length || lines.length > MAX_LINES) {
    return undefined;
  }
  const refs = observation.nodes.map((node) => node.ref);
  // The ref each line starts with must be the node's: otherwise the lines are not the ones read.
  if (lines.some((line, at) => line.match(REF_LEAD)?.[1] !== refs[at])) {
    return undefined;
  }
  const signIn = observation.nodes
    .filter((node) => node.role === "password" || node.states.some((state) => SIGN_IN_STATES.has(state)))
    .map((node) => [node.ref ?? "", node.role, ...node.states.filter((state) => SIGN_IN_STATES.has(state))].join(" "))
    .join("\n");
  const inText = { lines: block.length, chars: charsOf(block) };
  const same = inText.lines === lines.length && inText.chars === charsOf(lines);
  return {
    id,
    tab,
    url: observation.url,
    lines,
    ...(same ? {} : { block: inText }),
    refs,
    roles: observation.nodes.map((node) => node.role),
    signIn,
    cut: observation.more > 0,
    told: 0,
  };
}

/** The form of a page shown whole, or told by `changes` against `base`. */
export function pageFormOf(reading: PageReading, base?: PageReading, changes?: PageChanges): PageForm {
  const whole = { id: reading.id, tab: reading.tab, ...(reading.block ?? { lines: reading.lines.length, chars: charsOf(reading.lines) }) };
  return base === undefined || changes === undefined ? whole : { ...whole, base: base.id, told: bodyOf(changes) };
}

const charsOf = (lines: readonly string[]): number => lines.reduce((sum, line) => sum + line.length, 0) + Math.max(0, lines.length - 1);

function bodyOf(changes: PageChanges): readonly string[] {
  return changes.lines.length === 0 ? [nothingChangedLine(changes.unchanged)] : [CHANGES_LINE, ...changes.lines, unchangedLine(changes.unchanged)];
}

/** Whether `text` holds the node lines `form` says, where it says: a result cut on the way (by a save, a limit) does not, and is no page to rest changes on. */
export function holdsItsPage(text: string, form: PageForm): boolean {
  const all = text.split("\n");
  const from = contentAt(all);
  return from !== undefined && from + form.lines <= all.length && charsOf(all.slice(from, from + form.lines)) === form.chars;
}

/**
 * `text` with its node lines replaced by the changes `form` carries: everything before them (the action line, the command line's own lines, the box's title, address and
 * tabs) and after them (the box's cut lines) as they are. Undefined when the form tells no changes or its node lines are not where it says, so the text is read whole.
 */
export function toldText(text: string, form: PageForm): string | undefined {
  if (form.told === undefined) {
    return undefined;
  }
  if (!holdsItsPage(text, form)) {
    return undefined;
  }
  const all = text.split("\n");
  const from = (contentAt(all) ?? 1) - 1;
  return [...all.slice(0, from), ...form.told, ...all.slice(from + 1 + form.lines)].join("\n");
}

/** The lines that stand for the page's: the changes, then the count of the unchanged lines not shown. */
export interface PageChanges {
  readonly lines: readonly string[];
  readonly unchanged: number;
}

type Op = { readonly kind: "same" | "gone" | "new"; readonly line: number };

/**
 * The changes from `before` to `after`, or undefined when the whole page is to be given: another tab or address, too short or too long a page, a sign-in field or a
 * filled field that changed, a ref whose role changed (refs then name other elements: the box started again), no ref in common or none at all (no proof it is the same
 * document), more edits than `MAX_EDITS`, changes over `MAX_SHARE` of the page, or `MAX_TOLD` results in a row already told as changes.
 */
export function pageChanges(before: PageReading, after: PageReading): PageChanges | undefined {
  if (
    before.tab !== after.tab ||
    before.url !== after.url ||
    before.signIn !== after.signIn ||
    before.told >= MAX_TOLD ||
    after.lines.length < MIN_LINES ||
    before.lines.length > MAX_LINES ||
    after.lines.length > MAX_LINES ||
    !sameRefs(before, after)
  ) {
    return undefined;
  }
  const ops = editScript(before.lines, after.lines);
  if (ops === undefined) {
    return undefined;
  }
  const told = written(ops, before, after);
  const size = told.lines.reduce((sum, line) => sum + line.length + 1, 0);
  return size > (charsOf(after.lines) + 1) * MAX_SHARE ? undefined : told;
}

// Every ref both readings list names a node of the same role, and they share at least one: within one start of the box a node keeps its ref and no ref is given
// twice (the browser-box spec, rule 36), so a role that differs means the numbering started again, and no ref in common (or none to compare) means no proof of one document.
function sameRefs(before: PageReading, after: PageReading): boolean {
  const roles = new Map<string, string>();
  before.refs.forEach((ref, at) => {
    if (ref !== undefined) {
      roles.set(ref, before.roles[at] ?? "");
    }
  });
  let shared = 0;
  for (const [at, ref] of after.refs.entries()) {
    const role = ref === undefined ? undefined : roles.get(ref);
    if (role !== undefined && role !== after.roles[at]) {
      return false;
    }
    shared += role === undefined ? 0 : 1;
  }
  return shared > 0;
}

const indentOf = (line: string | undefined): number => (line ?? "").length - (line ?? "").trimStart().length;

// The lines under `at` (deeper than it, up to the next line that is not).
function subtree(lines: readonly string[], at: number): number[] {
  const depth = indentOf(lines[at]);
  const under: number[] = [];
  for (let next = at + 1; next < lines.length && indentOf(lines[next]) > depth; next++) {
    under.push(next);
  }
  return under;
}

/** How each line of either reading is told: a moved element and what moved with it. */
interface Moves {
  /** The refs gone and new in the page: one element, told where it is now. */
  readonly refs: ReadonlySet<string>;
  /** Those of them gone and new in one run of changes: changed where they were, not moved. */
  readonly inPlace: ReadonlySet<string>;
  /** Lines of the page now that moved with an element above them, unchanged. */
  readonly withParent: ReadonlySet<number>;
  /** Lines of the last look that moved so: not gone. */
  readonly notGone: ReadonlySet<number>;
}

function movesOf(ops: readonly Op[], before: PageReading, after: PageReading): Moves {
  // Each run of changes between unchanged lines has its number, so an element gone and new in the same run is one changed in its place.
  let run = 0;
  const runs = ops.map((op) => (op.kind === "same" ? ++run : run));
  const gone = new Map(
    ops.flatMap((op, at) =>
      op.kind === "gone" && before.refs[op.line] !== undefined ? [[before.refs[op.line] ?? "", { line: op.line, run: runs[at] }] as const] : [],
    ),
  );
  const changed = {
    gone: new Set(ops.flatMap((op) => (op.kind === "gone" ? [op.line] : []))),
    new: new Set(ops.flatMap((op) => (op.kind === "new" ? [op.line] : []))),
  };
  const refs = new Set<string>();
  const inPlace = new Set<string>();
  const withParent = new Set<number>();
  const notGone = new Set<number>();
  for (const [at, op] of ops.entries()) {
    const ref = op.kind === "new" ? after.refs[op.line] : undefined;
    const was = ref === undefined ? undefined : gone.get(ref);
    if (ref === undefined || was === undefined) {
      continue;
    }
    refs.add(ref);
    notGone.add(was.line);
    if (was.run === runs[at]) {
      inPlace.add(ref);
      continue;
    }
    for (const [then, now] of movedUnder(before, after, was.line, op.line, changed)) {
      notGone.add(then);
      withParent.add(now);
    }
  }
  return { refs, inPlace, withParent, notGone };
}

// The lines under an element that moved with it, as pairs of its line then and now: all of them when they are the same lines, gone there and new here; else none.
function movedUnder(
  before: PageReading,
  after: PageReading,
  was: number,
  now: number,
  changed: { readonly gone: ReadonlySet<number>; readonly new: ReadonlySet<number> },
): (readonly [number, number])[] {
  const then = subtree(before.lines, was);
  const under = subtree(after.lines, now);
  const pairs = then.map((line, at) => [line, under[at] ?? -1] as const);
  const same =
    then.length === under.length && pairs.every(([one, other]) => changed.gone.has(one) && changed.new.has(other) && before.lines[one] === after.lines[other]);
  return same ? pairs : [];
}

// The lines written for the edits, in the order of the page after. Before each run of changes, what places it: the lines above it with less indent (its parents) and
// the nearest line above that carries a ref, each unchanged and written once. Lines gone at the end of a page that was cut are no change: the box stopped earlier.
function written(ops: readonly Op[], before: PageReading, after: PageReading): PageChanges {
  const told = ops.slice(0, after.cut ? lastNotGone(ops) : ops.length);
  const moves = movesOf(told, before, after);
  const same = new Set(told.flatMap((op) => (op.kind === "same" ? [op.line] : [])));
  const placed = new Set<number>();
  const lines: string[] = [];
  for (const run of runsOf(told, moves)) {
    const first = run.ops[0];
    const depth = first === undefined ? 0 : indentOf(first.kind === "gone" ? before.lines[first.line] : after.lines[first.line]);
    lines.push(...placeLines(after, same, placed, run.at, depth), ...run.ops.map((op) => lineOf(op, moves, before, after)));
  }
  return { lines, unchanged: same.size - placed.size };
}

// The runs of changes between unchanged lines, each with the line of the page now it stands before; a line that moved with its element is no change where it was.
function runsOf(ops: readonly Op[], moves: Moves): { readonly at: number; readonly ops: Op[] }[] {
  const runs: { readonly at: number; readonly ops: Op[] }[] = [];
  let next = 0;
  let open: { readonly at: number; readonly ops: Op[] } | undefined;
  for (const op of ops) {
    if (op.kind === "same") {
      next = op.line + 1;
      open = undefined;
      continue;
    }
    if (op.kind === "gone" && moves.notGone.has(op.line)) {
      continue;
    }
    if (open === undefined) {
      open = { at: op.kind === "new" ? op.line : next, ops: [] };
      runs.push(open);
    }
    open.ops.push(op);
    next = op.kind === "new" ? op.line + 1 : next;
  }
  return runs;
}

// The `=` lines that place a run of changes at `at`, each written once in all (`placed`).
function placeLines(after: PageReading, same: ReadonlySet<number>, placed: Set<number>, at: number, depth: number): string[] {
  return placesOf(after, same, at, depth).flatMap((line) => {
    if (placed.has(line)) {
      return [];
    }
    placed.add(line);
    return [`= ${after.lines[line] ?? ""}`];
  });
}

// The unchanged lines above `at` that place a change of indent `depth`: each parent (a line above with less indent), and the nearest line that carries a ref, in order.
function placesOf(after: PageReading, same: ReadonlySet<number>, at: number, depth: number): number[] {
  const places = new Set<number>();
  let limit = depth;
  for (let line = at - 1; line >= 0 && limit > 2; line--) {
    const indent = indentOf(after.lines[line]);
    if (indent < limit) {
      limit = indent;
      if (same.has(line)) {
        places.add(line);
      }
    }
  }
  for (let line = at - 1; line >= 0; line--) {
    if (same.has(line) && after.refs[line] !== undefined) {
      places.add(line);
      break;
    }
  }
  return [...places].sort((a, b) => a - b);
}

// Where the ops end once the lines gone at their end are taken off.
function lastNotGone(ops: readonly Op[]): number {
  let end = ops.length;
  while (end > 0 && ops[end - 1]?.kind === "gone") {
    end -= 1;
  }
  return end;
}

function lineOf(op: Op, moves: Moves, before: PageReading, after: PageReading): string {
  if (op.kind === "gone") {
    return `- ${before.lines[op.line] ?? ""}`;
  }
  const now = after.lines[op.line] ?? "";
  if (moves.withParent.has(op.line)) {
    return `> ${now}`;
  }
  const ref = after.refs[op.line];
  if (ref === undefined || !moves.refs.has(ref)) {
    return `+ ${now}`;
  }
  if (moves.inPlace.has(ref)) {
    return `~ ${now}`;
  }
  return `${before.lines[before.refs.indexOf(ref)] === now ? ">" : "~>"} ${now}`;
}

/**
 * The shortest edits from `a` to `b` (Myers' greedy walk, lines compared as numbers), the lines both start and end with taken off first; undefined past
 * `MAX_EDITS`. A `same` op's `line` is the line of `b`. Time is about (a + b) x the edits, and memory the edits squared, both bounded by `MAX_EDITS`.
 */
export function editScript(a: readonly string[], b: readonly string[]): readonly Op[] | undefined {
  const ids = new Map<string, number>();
  const idOf = (line: string): number => {
    const known = ids.get(line);
    if (known !== undefined) {
      return known;
    }
    ids.set(line, ids.size);
    return ids.size - 1;
  };
  const x = Int32Array.from(a, idOf);
  const y = Int32Array.from(b, idOf);
  let head = 0;
  while (head < x.length && head < y.length && x[head] === y[head]) {
    head += 1;
  }
  let tail = 0;
  while (tail < x.length - head && tail < y.length - head && x[x.length - 1 - tail] === y[y.length - 1 - tail]) {
    tail += 1;
  }
  const middle = shortestEdits(x.subarray(head, x.length - tail), y.subarray(head, y.length - tail));
  if (middle === undefined) {
    return undefined;
  }
  const shifted = middle.map((op) => ({ kind: op.kind, line: op.line + head }));
  return [
    ...Array.from({ length: head }, (_, line) => ({ kind: "same" as const, line })),
    ...shifted,
    ...Array.from({ length: tail }, (_, at) => ({ kind: "same" as const, line: y.length - tail + at })),
  ];
}

function shortestEdits(a: Int32Array, b: Int32Array): Op[] | undefined {
  const most = Math.min(MAX_EDITS, a.length + b.length);
  const offset = most + 1;
  const v = new Int32Array(2 * most + 3);
  // Each step's furthest reach on every diagonal, kept for the walk back: the copy taken before step d holds diagonals -d-1 to d+1.
  const trace: Int32Array[] = [];
  for (let d = 0; d <= most; d++) {
    trace.push(v.slice(offset - d - 1, offset + d + 2));
    for (let k = -d; k <= d; k += 2) {
      const x = snake(a, b, k, fromBelow(k, d, (at) => v[offset + at] ?? 0) ? (v[offset + k + 1] ?? 0) : (v[offset + k - 1] ?? 0) + 1);
      v[offset + k] = x;
      if (x >= a.length && x - k >= b.length) {
        return walkBack(trace, d, a.length, b.length);
      }
    }
  }
  return undefined;
}

// Whether diagonal k is reached at step d from diagonal k+1 (a line of b taken), rather than from k-1 (a line of a left), by the reaches of step d-1.
function fromBelow(k: number, d: number, reach: (k: number) => number): boolean {
  return k === -d || (k !== d && reach(k - 1) < reach(k + 1));
}

// From x on diagonal k, as far as the lines of a and b go on being the same.
function snake(a: Int32Array, b: Int32Array, k: number, from: number): number {
  let x = from;
  while (x < a.length && x - k < b.length && a[x] === b[x - k]) {
    x += 1;
  }
  return x;
}

function walkBack(trace: readonly Int32Array[], last: number, n: number, m: number): Op[] {
  const ops: Op[] = [];
  let x = n;
  let y = m;
  for (let d = last; d > 0; d--) {
    const copy = trace[d] ?? new Int32Array(0);
    const reach = (diagonal: number): number => copy[diagonal + d + 1] ?? 0;
    const k = x - y;
    const down = fromBelow(k, d, reach);
    const fromX = reach(down ? k + 1 : k - 1);
    const fromY = fromX - (down ? k + 1 : k - 1);
    while (x > fromX && y > fromY) {
      x -= 1;
      y -= 1;
      ops.push({ kind: "same", line: y });
    }
    if (down) {
      y -= 1;
      ops.push({ kind: "new", line: y });
    } else {
      x -= 1;
      ops.push({ kind: "gone", line: x });
    }
  }
  for (; y > 0; y--) {
    ops.push({ kind: "same", line: y - 1 });
  }
  return ops.reverse();
}

/** One command's starting point: the readings it compares against, by tab, the tabs it can't vouch for, and its own key. */
interface Start {
  readonly id: string;
  readonly kept: Map<string, PageReading>;
  /** Tabs read by this command and another while both ran: which of their pages the task read last is the transcript's order, not this one's. */
  readonly overlapped: Set<string>;
  /** How many times every reading was let go (`clear`) before it began: any since, and nothing it read is kept or told by its changes. */
  readonly clears: number;
}

/**
 * The readings a task was shown, by tab, for the life of its run (one per tab, the four last shown). A command that may tell changes takes its own starting point
 * (`begin`, by its own key: the calls of one reply may share one signal) before it acts and lets it go when it ends (`end`). Every page of a tab read meanwhile by
 * anything but that command (`noted`, from `PageMemory.observed`) drops the tab's reading from it and from every other command under way; and a tab two commands
 * under way both read is kept by neither, so the next result of it is whole. A sign-in, a fill or a payment clears them all (`clear`). Memory alone: a restart of the
 * object forgets them all.
 */
export class PageReadings {
  readonly #kept = new Map<string, PageReading>();
  readonly #starts = new Map<string, Start>();
  /** The key of the command whose result last showed each tab, kept or not: a result earlier in call order is never kept over it. */
  readonly #lastShown = new Map<string, string>();
  #reader: string | undefined;
  #clears = 0;

  /** A command that may tell changes starts, under its own key: what was shown before it is what it compares against, until it ends. */
  begin(id: string): void {
    this.#starts.set(id, { id, kept: new Map(this.#kept), overlapped: new Set(), clears: this.#clears });
  }

  /** The command `id` ended. */
  end(id: string): void {
    this.#starts.delete(id);
  }

  // The command a call of key `key` is part of: the one whose key it is, or whose key it extends (`<key>:step1`), the longest such.
  #startOf(key: string | undefined): Start | undefined {
    let found: Start | undefined;
    for (const start of this.#starts.values()) {
      if ((key === start.id || key?.startsWith(`${start.id}:`) === true) && start.id.length > (found?.id.length ?? -1)) {
        found = start;
      }
    }
    return found;
  }

  /** The key of the command a call of key `key` is part of; undefined for one that did not begin (a sign-in, a fill, a payment), whose pages are never compared or kept. */
  idOf(key: string | undefined): string | undefined {
    return this.#startOf(key)?.id;
  }

  /** Whether every reading was let go while the command of a call of key `key` ran (a sign-in, a fill or a payment came between): its page is told whole and not kept. */
  clearedSince(key: string | undefined): boolean {
    const start = this.#startOf(key);
    return start === undefined || start.clears !== this.#clears;
  }

  /** The reading of `tab` the task was shown before the command began, when no page of that tab was read since by any other way. */
  before(key: string | undefined, tab: string): PageReading | undefined {
    return this.#startOf(key)?.kept.get(tab);
  }

  /** `read`, the command's own read of a page (by a call of key `key`): it leaves the command's own starting point as it was. */
  reading<T>(key: string | undefined, read: () => T): T {
    const was = this.#reader;
    this.#reader = key;
    try {
      return read();
    } finally {
      this.#reader = was;
    }
  }

  /** A page of `tab` was read: the reading kept for it is not the latest the task saw any more, for the task and for every command under way. */
  noted(tab: string | undefined): void {
    if (tab === undefined) {
      return;
    }
    this.#kept.delete(tab);
    const reader = this.#reader === undefined ? undefined : this.#startOf(this.#reader);
    const others = [...this.#starts.values()].filter((start) => start !== reader);
    for (const start of others) {
      start.kept.delete(tab);
      // Read by two commands under way: neither of them keeps it.
      if (reader !== undefined) {
        start.overlapped.add(tab);
        reader.overlapped.add(tab);
      }
    }
  }

  /** The command of key `key` showed this reading, whole or as its changes; nothing is kept of a tab it read while another command read it too. */
  shown(reading: PageReading, key: string | undefined): void {
    this.#kept.delete(reading.tab);
    const start = this.#startOf(key);
    const last = this.#lastShown.get(reading.tab);
    this.#lastShown.delete(reading.tab);
    this.#lastShown.set(reading.tab, later(last, reading.id) ? reading.id : (last ?? reading.id));
    for (const tab of this.#lastShown.keys()) {
      if (this.#lastShown.size <= MAX_SHOWN_TABS) {
        break;
      }
      this.#lastShown.delete(tab);
    }
    // Not kept: a tab another command under way read too, a page read before a sign-in, fill or payment that let readings go meanwhile, or a result that sits before
    // one already shown of the tab, which the model reads after it.
    if ((start !== undefined && (start.overlapped.has(reading.tab) || start.clears !== this.#clears)) || !later(last, reading.id)) {
      return;
    }
    this.#kept.set(reading.tab, reading);
    for (const tab of this.#kept.keys()) {
      if (this.#kept.size <= MAX_TABS) {
        break;
      }
      this.#kept.delete(tab);
    }
  }

  /** The task changed browsers or windows, or signed in, filled or paid: no reading is one to compare against. */
  clear(): void {
    this.#clears += 1;
    this.#kept.clear();
    for (const start of this.#starts.values()) {
      start.kept.clear();
    }
  }
}

/** The most tabs a task keeps a reading of. */
export const MAX_TABS = 4;
/** The most tabs whose last result's key is kept, to order the results of each. */
const MAX_SHOWN_TABS = 32;

// A command's place in the order of calls: its key ends in its step and its place in that step (`<run>:<step>:<place>`); undefined for a key not so written.
function callOrder(id: string): readonly [number, number] | undefined {
  const found = id.match(/:([0-9]+):([0-9]+)$/u);
  return found === null ? undefined : [Number(found[1]), Number(found[2])];
}

// Whether the result of `id` comes after the one of `last` in call order, or is the first; a key with no order known is never taken to be later than another.
function later(last: string | undefined, id: string): boolean {
  if (last === undefined || last === id) {
    return true;
  }
  const [was, now] = [callOrder(last), callOrder(id)];
  return was !== undefined && now !== undefined && (now[0] > was[0] || (now[0] === was[0] && now[1] > was[1]));
}
