/**
 * What an import shows of itself while it goes, and after: the one bar over Mepedia, and the Import in progress view, read the same `ImportLive`. The words
 * and the numbers of how it stands are the server's (`ListedSource.status`, ./status-view); this adds only what the device holds: the facts as they are kept
 * (each chunk's `note` frames, client protocol rule 458), the pages worked out from them (../pages/derive), how far the reading has got (the run's percent,
 * or a history's day) and the sending of the parts. It counts nothing of the import: its counts are the status's, and with no status it shows the neutral
 * state. Pure.
 *
 *   liveView({ imports, readings, percent, lines, pages, now, dismissed })   // ImportLive, or undefined when nothing is on its way or to show
 *
 * - Sending: the parts your Sylo holds of the parts there are. Reading: the chunks read of the chunks there are (an estimate from the run's percent until
 *   the source says them).
 * - A sensitive fact is a row that says so and never its words (rule 371).
 */
import { t } from "@lingui/core/macro";

import type { LocalImport } from "../../chat/paste/import-desk";
import { fromOrigin, type Reading } from "../../chat/paste/import-words";
import type { ImportFrom } from "../assistants";
import { alreadyThere, factsMadeBy } from "../noted/made-by";
import type { NotedLine } from "../noted/source";
import { factTime, saidOn } from "../noted/view";
import type { PageEntry } from "../pages/source";
import type { Kind } from "../types";
import { historyStep, monthShort } from "./history-view";
import { readFraction } from "./run-progress";
import { forgetting, incoming, isRepeat, neutralGoing, neutralTitle, type StatusView, statusView } from "./status-view";

/** A fact of this import, for the timeline: when it landed, and the kind of page it sits on (private for a sensitive one; none while no page holds it yet). */
export type Moment = { readonly at: number; readonly kind?: Kind | "private" };

export type LivePhase = "sending" | "reading" | "writing" | "paused" | "done" | "cut" | "stopped" | "failed" | "forgotten" | "forgetting";

export type LiveFact = {
  readonly id: string;
  readonly text: string;
  readonly at: number;
  readonly sensitive: boolean;
  /** The pages it is on, by name. */
  readonly pages: readonly string[];
  /** The day it was said ("Said Jul 14, 2024"), when that is not the day it was brought in. */
  readonly said?: string;
  /** What it is about: the kind of the first page it is on (private for a sensitive one; none while no page holds it yet). */
  readonly kind?: Kind | "private";
};

export type LivePage = {
  readonly id: string;
  readonly name: string;
  readonly kind: Kind;
  /** When the import last added to it (ms). */
  readonly at: number;
  /** Facts of this import on it. */
  readonly facts: number;
  /** Every fact it has is from this import: the import made the page. */
  readonly fresh: boolean;
  /** Its article is written (it has been given an id by your Sylo). */
  readonly written: boolean;
};

export type ImportLive = {
  /** Which import: a new one is a new bar. */
  readonly key: string;
  readonly source?: string;
  readonly from?: ImportFrom;
  readonly phase: LivePhase;
  /** How the server says the import stands (./status-view): its title, line, quiet line, counts and span. The neutral state where it has said nothing. */
  readonly status: StatusView;
  /** The bar's second line: how far it has got, as the server says it (the device's own where it is only sending or writing pages). */
  readonly line: string;
  /** 0 to 1, or undefined where there is nothing to count yet. */
  readonly fraction?: number;
  /** Sylo is still working on it: Stop is offered, and the bar is not dismissable. */
  readonly going: boolean;
  readonly chunks: number;
  readonly chunksDone: number;
  /** Every fact the import made, newest first (a screen draws them `ROWS` at a time). */
  readonly factRows: readonly LiveFact[];
  /** The facts it only said again: held facts that cite it, but not first. Newest first. */
  readonly knownRows: readonly LiveFact[];
  readonly pageRows: readonly LivePage[];
  /** Nothing is left of this import to list: a history brought in whole before has ended (nothing was read again), or the import was forgotten. No facts, pages or graph to show. */
  readonly repeat?: true;
  /** What the import is called right now: the server's title for it, whatever its phase. */
  readonly title?: string;
  /** A quiet line under the view's own: the messages brought in before ("6 you brought in on Nov 7"), as the server says it. */
  readonly quiet?: string;
  /** It is a person's whole history from an app (a deep import), not a paste. */
  readonly full?: true;
  /** A deep import reading day by day: the ends of the months its bar runs across, while it is across them. */
  readonly months?: { readonly from: string; readonly to: string };
  /** A deep import stopped for want of its allowance with messages left: "Carry on" gives it a fresh one and it reads on from where it stopped. Only the server's `carryOn`. */
  readonly carryOn?: true;
  /** Facts kept out of sight because they are sensitive (counted in `facts`, named nowhere). */
  readonly hidden: number;
  /** Every fact of this import, oldest first: what the timeline and the breakdown are drawn from (the lists above are capped; this is not). */
  readonly moments: readonly Moment[];
  /** When each page this import made was born (its first fact of this import): the graph grows by it. Pages not here were already there. */
  readonly born: ReadonlyMap<string, number>;
};

/** The rows of each list a screen draws at a time: a long import is browsed `ROWS` more at a time, and the totals say the rest. */
export const ROWS = 60;
export type LiveInput = {
  readonly imports: readonly LocalImport[];
  readonly reading: (source: string) => Reading | undefined;
  /** The sources being read now, whether or not this session started them (a reading goes on when the app was closed). */
  readonly active?: readonly (readonly [string, Reading])[];
  /** Sources seen reading that this session did not start, kept so that the bar goes on to say how they ended instead of vanishing (a receipt, as for a made one). */
  readonly adopted?: readonly string[];
  /** For each import sending, the sources already reading when this device first saw it sending: none of those is its, so only a reading begun since can stand in for its "Sending…". */
  readonly before?: ReadonlyMap<string, ReadonlySet<string>>;
  /** The percent of the source's import run now going, or undefined (./run-progress `runOf`). */
  readonly percent: (source: string) => number | undefined;
  /** The facts held on this device, or undefined before they have been read: a finished import then has no count to give. */
  readonly lines: readonly NotedLine[] | undefined;
  readonly pages: readonly PageEntry[];
  readonly now: number;
  /** Imports the person let go of: a finished one is shown once. */
  readonly dismissed: ReadonlySet<string>;
  /** Only this source: the import's own record, whether it is going or long done (never let go of, never another import's). */
  readonly only?: string;
  /** For `only`: a source the list holds that is an import with no extraction (it was never read here, or its reading was let go): its record, finished. */
  readonly settled?: (source: string) => boolean;
  /** The app a source came from, for one this session did not start (the sources list knows it). */
  readonly fromOf?: (source: string) => ImportFrom | undefined;
  /** The source being forgotten right now (the hold fired, the answer not yet in): its record says so and nothing else, since the frames of the op in flight (facts going, the source's state) are no state of the import. */
  readonly forgetting?: string | undefined;
};

const clamp = (n: number): number => Math.max(0, Math.min(1, n));

export function liveView(input: LiveInput): ImportLive | undefined {
  const { imports, dismissed } = input;
  if (input.only !== undefined) {
    const mine = imports.find((each) => each.source === input.only);
    const known =
      input.reading(input.only) ??
      (mine !== undefined && input.now - mine.at < JUST_MADE_MS ? JUST_MADE : undefined) ??
      (input.settled?.(input.only) === true ? SETTLED : undefined);
    return known === undefined ? undefined : viewOf(input, mine, input.only, known);
  }
  const sending = imports.findLast((each) => each.status === "sending");
  if (sending !== undefined) {
    // Your Sylo makes the source and tells it before it answers the last part, so a reading begun since the send is this import's: the view names its months now,
    // not "Sending…" until the answer comes (an overlap import's came with the end of the reading)
    const owned = new Set(imports.flatMap((each) => (each.source === undefined ? [] : [each.source])));
    // a reading going before the send began (another device's, or one from before this session) is not this import's: no knowledge of what was going before, no adopting
    const before = input.before?.get(sending.importId);
    const begun =
      before === undefined ? undefined : input.active?.findLast(([source, each]) => each.state === "reading" && !owned.has(source) && !before.has(source));
    if (begun !== undefined) return viewOf(input, undefined, begun[0], begun[1]);
    const from = fromOrigin(sending.from);
    return {
      key: sending.importId,
      phase: "sending",
      line: sending.parts > 1 ? sendingParts(Math.min(sending.received, sending.parts), sending.parts) : t`Sending…`,
      ...(sending.parts > 1 ? { fraction: clamp(sending.received / sending.parts) } : {}),
      ...(from === undefined ? {} : { from }),
      status: statusView(undefined),
      going: false,
      ...EMPTY,
    };
  }
  // the import still reading (the newest of them), else the newest that was made and is finished and not yet let go of
  let finished: { mine: LocalImport; source: string; reading: Reading } | undefined;
  for (let i = imports.length - 1; i >= 0; i -= 1) {
    const mine = imports[i];
    if (mine === undefined || mine.status !== "made" || mine.source === undefined) continue;
    // an import just made, before your Sylo has said anything of its reading: it is reading (the view is already open on it, and says so, not that nothing is going on)
    const reading = input.reading(mine.source) ?? (input.now - mine.at < JUST_MADE_MS ? JUST_MADE : undefined);
    if (reading === undefined) continue;
    if (reading.state === "reading") return viewOf(input, mine, mine.source, reading);
    if (finished === undefined && !dismissed.has(mine.source)) finished = { mine, source: mine.source, reading };
  }
  // one seen going that this session did not start (or started before it began, or on another device): still going, and still worth a bar
  const adopted = input.adopted ?? [];
  for (const source of adopted) {
    const reading = input.reading(source);
    if (reading?.state === "reading") return viewOf(input, undefined, source, reading);
  }
  const going = input.active?.findLast(([, each]) => each.state === "reading");
  if (going !== undefined) return viewOf(input, undefined, going[0], going[1]);
  // nothing is reading: the newest import this session made that is finished and not yet let go of, else one adopted
  if (finished !== undefined) return viewOf(input, finished.mine, finished.source, finished.reading);
  for (const source of adopted) {
    const reading = input.reading(source);
    if (reading === undefined || dismissed.has(source)) continue;
    return viewOf(input, undefined, source, reading);
  }
  return undefined;
}

/** How long after it was made an import is taken to be reading before its source has said anything: a source says so within moments, and one that never does is let go. */
export const JUST_MADE_MS = 3 * 60_000;
const JUST_MADE: Reading = { state: "reading", chunks: 0, done: 0 };
/** An import the list holds with no extraction: nothing is reading it, and its facts are what the device holds. */
const SETTLED: Reading = { state: "done", chunks: 0, done: 0 };

const EMPTY = {
  chunks: 0,
  chunksDone: 0,
  factRows: [],
  knownRows: [],
  pageRows: [],
  hidden: 0,
  moments: [],
  born: new Map<string, number>(),
} as const;

function viewOf(input: LiveInput, mine: LocalImport | undefined, source: string, reading: Reading): ImportLive {
  const from = mine === undefined ? input.fromOf?.(source) : fromOrigin(mine.from);
  // A forget in flight is a state of its own, from the hold's fire to the op's answer: no counts, no status words, whatever the frames it sends say meanwhile
  if (input.forgetting === source) {
    return {
      key: source,
      source,
      ...(from === undefined ? {} : { from }),
      phase: "forgetting",
      status: statusView({ phase: "forgetting", title: forgetting(), line: forgetting(), quiet: true }),
      title: forgetting(),
      line: forgetting(),
      going: false,
      ...EMPTY,
    };
  }
  // newest first by the day each was said, else the day it was kept: a history's facts were all kept on the day it came in
  const newest = (a: NotedLine, b: NotedLine) => factTime(b) - factTime(a) || b.at - a.at;
  const made = factsMadeBy(input.lines ?? [], source).sort(newest);
  // the facts it said again: kept already, so another source is their first, and this one a later citation
  const again = alreadyThere(input.lines ?? [], source).sort(newest);
  const ids = new Set(made.map((line) => line.id));
  const touched = pagesTouched(input.pages, ids);
  const names = namesByLine(touched, ids);
  const { moments, born, kindOf } = momentsOf(made, touched, ids);
  const rowOf = (line: NotedLine): LiveFact => {
    const kind = line.sensitive === true ? "private" : kindOf.get(line.id);
    const said = saidOn(line, input.now);
    return {
      id: line.id,
      text: line.sensitive === true ? "" : line.text,
      at: line.at,
      ...(said === undefined ? {} : { said }),
      sensitive: line.sensitive === true,
      // a sensitive fact names no page, as it says no words
      pages: line.sensitive === true ? [] : (names.get(line.id) ?? []),
      ...(kind === undefined ? {} : { kind }),
    };
  };
  const rows = made.map(rowOf);
  const knownRows = again.map(rowOf);
  const pageRows = touched
    .map((page): LivePage => {
      const own = page.lines.filter((each) => ids.has(each.id));
      return {
        id: page.id,
        name: page.name,
        kind: page.kind,
        at: own.reduce((latest, each) => Math.max(latest, each.at), 0),
        facts: own.length,
        fresh: own.length === page.lines.length,
        written: page.serverId !== undefined,
      };
    })
    .sort((a, b) => b.at - a.at);
  // how it stands and what it is called: the server's status, once, for every screen; none yet is the neutral state
  const status = statusView(reading.status, reading.cut);
  const forgotten = status.phase === "forgotten" || reading.sourceState === "forgotten";
  const repeat = forgotten || isRepeat(status);
  const base = {
    key: source,
    source,
    ...(from === undefined ? {} : { from }),
    status,
    ...(status.title === undefined ? {} : { title: status.title }),
    // a history reads by the day, whichever device began it: it is "your ChatGPT history" on every screen
    ...(mine?.full === true || reading.history !== undefined ? { full: true as const } : {}),
    hidden: made.reduce((n, line) => (line.sensitive === true ? n + 1 : n), 0),
    moments,
    born,
    chunks: reading.chunks,
    ...(repeat ? { repeat: true as const } : {}),
    ...(status.detail === undefined ? {} : { quiet: status.detail }),
    factRows: rows,
    knownRows,
    pageRows,
  };
  const step = reading.history === undefined ? undefined : historyStep(reading.history);
  if (status.phase === "forgetting") {
    return { ...base, phase: "forgetting", line: status.line ?? forgetting(), going: false, chunksDone: reading.done };
  }
  if (reading.state === "reading" || status.going) {
    // a history reads by the day, and says the month it has reached: its own fraction, not the run's percent
    const line = status.line ?? neutralGoing();
    if (step !== undefined) {
      return {
        ...base,
        phase: step.kind === "paused" ? "paused" : step.kind === "reading" ? "reading" : "writing",
        line,
        ...(step.fraction === undefined ? {} : { fraction: step.fraction }),
        ...(step.months === undefined ? {} : { months: step.months }),
        going: true,
        chunksDone: reading.chunks > 1 ? Math.min(reading.done, reading.chunks) : 0,
      };
    }
    const fraction = readFraction(input.percent(source));
    const known = reading.chunks > 1;
    const chunksDone = known ? Math.min(reading.chunks, Math.max(reading.done, Math.round((fraction ?? 0) * reading.chunks))) : 0;
    return {
      ...base,
      phase: status.phase === "paused" ? "paused" : "reading",
      line,
      ...(known ? { fraction: fraction ?? clamp(reading.done / reading.chunks) } : {}),
      going: true,
      chunksDone,
    };
  }
  const chunksDone = reading.done;
  if (forgotten) {
    // the record under the view says it again with the day; the view says the state line under its title, as the chat card does
    return { ...base, phase: "forgotten", line: status.line ?? "", fraction: 1, going: false, chunksDone };
  }
  // how it ended: a stop with messages left is "cut" (Carry on), a stop by the person "stopped", a read that got nowhere "failed"; the rest is done
  const phase: LivePhase =
    status.phase === "stopped"
      ? status.carryOn
        ? "cut"
        : "stopped"
      : status.phase === "failed"
        ? "failed"
        : reading.state === "stopped" && !status.known
          ? "stopped"
          : "done";
  return {
    ...base,
    phase,
    line: status.line ?? "",
    ...(status.carryOn ? { carryOn: true as const } : {}),
    ...(status.carryOn && reading.history !== undefined ? { months: { from: monthShort(reading.history.from), to: monthShort(reading.history.to) } } : {}),
    fraction: reading.history !== undefined && status.carryOn ? monthsOf(reading.history) : 1,
    going: false,
    chunksDone,
  };
}

const monthsOf = (history: NonNullable<Reading["history"]>): number => historyStep({ ...history, phase: "reading" }).fraction ?? 1;

/**
 * Every fact of the import as a moment, oldest first, with the kind of the page it is on, and the birth of each page the import made. A fact on several
 * pages counts once, on the first; one on none yet has no kind.
 */
function momentsOf(
  made: readonly NotedLine[],
  touched: readonly PageEntry[],
  ids: ReadonlySet<string>,
): { moments: Moment[]; born: Map<string, number>; kindOf: Map<string, Kind> } {
  const kindOf = new Map<string, Kind>();
  const born = new Map<string, number>();
  const at = new Map(made.map((line) => [line.id, line.at]));
  for (const page of touched) {
    let first = Number.POSITIVE_INFINITY;
    let own = 0;
    for (const line of page.lines) {
      if (!ids.has(line.id)) continue;
      own += 1;
      first = Math.min(first, at.get(line.id) ?? first);
      if (!kindOf.has(line.id)) kindOf.set(line.id, page.kind);
    }
    if (own === page.lines.length && Number.isFinite(first)) born.set(page.id, first);
  }
  const moments = made
    .map((line): Moment => {
      const kind = line.sensitive === true ? "private" : kindOf.get(line.id);
      return kind === undefined ? { at: line.at } : { at: line.at, kind };
    })
    .sort((a, b) => a.at - b.at);
  return { moments, born, kindOf };
}

/** The pages that have a fact of this import. */
function pagesTouched(pages: readonly PageEntry[], ids: ReadonlySet<string>): PageEntry[] {
  if (ids.size === 0) return [];
  return pages.filter((page) => page.lines.some((line) => ids.has(line.id)));
}

function namesByLine(pages: readonly PageEntry[], ids: ReadonlySet<string>): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const page of pages) {
    for (const line of page.lines) {
      if (!ids.has(line.id)) continue;
      const list = out.get(line.id);
      if (list === undefined) out.set(line.id, [page.name]);
      else list.push(page.name);
    }
  }
  return out;
}

/** The bar's words for a screen reader. */
export const barLabel = (view: ImportLive): string => {
  const title = titleOf(view);
  const { line } = view;
  return t`${title}. ${line}`;
};

/** "Sending 2 of 5 parts": whole, so each language says it its own way. */
function sendingParts(received: number, parts: number): string {
  return t`Sending ${received} of ${parts} parts`;
}

/**
 * The view's title: the server's, whatever the phase. Before it has said (sending the parts, an import just made, a server without `import_status`) the device's
 * own: "Importing memories" while it goes, and the import's kind once it is over.
 */
export function titleOf(view: Pick<ImportLive, "phase" | "title" | "going">): string {
  if (view.title !== undefined) return view.title;
  return view.going || view.phase === "sending" || view.phase === "writing" ? incoming() : neutralTitle();
}
