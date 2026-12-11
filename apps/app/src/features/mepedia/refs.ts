/**
 * Sources as citations, Wikipedia's way: every source on a page gets a number in the order you meet
 * it (the lead first, then the infobox, then the rest of the lines, then the picture), and one source
 * that gave several lines (one message that named a person and a date) keeps one number.
 *
 *   const { refs, numberOf } = references(page)    // refs[0].n === 1; numberOf('airport') === 2
 *   sourceHref(fact.source)
 *
 * A source opens the thing itself (the founder's rule): a check or an errand opens its thing in
 * Things; your words open the chat thread they're from; a calendar item and your own edits open
 * their source page (/mepedia/<page>/<line>), which shows the thing and everything Sylo kept from it.
 */
import { t } from "@lingui/core/macro";
import type { Href } from "expo-router";

import type { PageEntry, PageLine } from "./pages/source";
import type { Source } from "./types";

export type Ref = {
  /** The citation's number on this page (1-based). */
  n: number;
  source: Source;
  /** The lines (fact ids, or "photo") that cite it. */
  lines: string[];
};

/** The id a picture's source goes by, among a page's lines. */
export const PHOTO_LINE = "photo";

/** The item an imported line names: lines brought in from another assistant (Import memories). */
export const IMPORTED = "Imported memories";

/**
 * A line you brought in from another assistant: an `app` source like your calendar, but nothing to
 * open (the phone never connects to ChatGPT), so it shows as an import, never as a calendar item.
 */
export function isImport(s: Source): boolean {
  return s.kind === "app" && s.item === IMPORTED;
}

/** One identity per source: a message, a check, a calendar item, an edit. */
export function sourceKey(s: Source): string {
  switch (s.kind) {
    case "chat":
      return `chat|${s.at}|${s.quote}`;
    case "errand":
      return `errand|${s.at}|${s.task}|${s.site ?? ""}`;
    case "app":
      return `app|${s.app}|${s.item}`;
    case "you":
      return `you|${s.at}`;
  }
}

/**
 * The page's sources, numbered. `visible` leaves out lines you can't see (a hidden sensitive line):
 * their sources take no number and stay off the list, since a quote can carry the very thing hidden
 * ("Put it back on the Visa ending 4242"). Showing the line numbers it in. A line that says nothing of where
 * it was learned takes no number either.
 */
export function references(
  page: Pick<PageEntry, "lines" | "lead" | "photo">,
  visible: (line: string) => boolean = () => true,
): { refs: Ref[]; numberOf: (line: string) => number | undefined } {
  const byLine = new Map(page.lines.map((f) => [f.id, f]));
  const order: string[] = [];
  const seen = new Set<string>();
  const visit = (line: string) => {
    if (seen.has(line) || !visible(line)) return;
    if (line !== PHOTO_LINE && byLine.get(line)?.source === undefined) return;
    seen.add(line);
    order.push(line);
  };
  for (const sentence of page.lead ?? []) for (const c of sentence.cites ?? []) visit(c);
  for (const f of page.lines) if (f.box) visit(f.id);
  for (const f of page.lines) visit(f.id);
  if (page.photo) visit(PHOTO_LINE);

  const refs: Ref[] = [];
  const byKey = new Map<string, Ref>();
  const byLineRef = new Map<string, Ref>();
  for (const line of order) {
    const source = (line === PHOTO_LINE ? page.photo!.source : byLine.get(line)!.source) as Source;
    const key = sourceKey(source);
    let ref = byKey.get(key);
    if (!ref) {
      ref = { n: refs.length + 1, source, lines: [] };
      refs.push(ref);
      byKey.set(key, ref);
    }
    ref.lines.push(line);
    byLineRef.set(line, ref);
  }
  return { refs, numberOf: (line) => byLineRef.get(line)?.n };
}

/** Where a source opens: its thing in Things when it has one; nowhere otherwise (a source of the real list opens from Sources). */
export function sourceHref(s: Source): Href | undefined {
  return s.kind === "errand" && s.thingId ? (`/things/${s.thingId}` as Href) : undefined;
}

/** A line's source, by id ("photo" is the picture's). */
export function lineSource(page: Pick<PageEntry, "lines" | "photo">, line: string): Source | undefined {
  if (line === PHOTO_LINE) return page.photo?.source;
  return page.lines.find((f) => f.id === line)?.source;
}

/** Everything Sylo kept from one source, across every page: "what I kept from this". */
export function keptFrom(pages: readonly PageEntry[], s: Source): { page: PageEntry; fact?: PageLine; photo?: boolean }[] {
  const key = sourceKey(s);
  const out: { page: PageEntry; fact?: PageLine; photo?: boolean }[] = [];
  for (const page of pages) {
    for (const fact of page.lines) if (fact.source !== undefined && sourceKey(fact.source) === key) out.push({ page, fact });
    if (page.photo && sourceKey(page.photo.source) === key) out.push({ page, photo: true });
  }
  return out;
}

/** A page's history, newest first: each line as it was learned, and your corrections. */
export type Change = { at: number; who: "sylo" | "you"; text: string; line: string };
export function history(page: Pick<PageEntry, "lines" | "photo" | "leadBy">, visible: (line: string) => boolean = () => true): Change[] {
  const out: Change[] = page.lines
    .flatMap((f) => (f.source === undefined ? [] : [{ ...f, source: f.source }]))
    .map((f) => {
      const who = f.source.kind === "you" ? ("you" as const) : ("sylo" as const);
      // a hidden line's history says only that it exists
      if (!visible(f.id)) return { at: f.source.at, who, text: t`Added a sensitive line`, line: f.id };
      const was = f.source.kind === "you" ? f.source.was : undefined;
      const said = f.text;
      if (was) return { at: f.source.at, who, text: t`Corrected “${was}” to “${said}”`, line: f.id };
      return { at: f.source.at, who, text: t`Added “${said}”`, line: f.id };
    });
  if (page.photo) out.push({ at: page.photo.source.at, who: "sylo", text: t`Added the picture`, line: PHOTO_LINE });
  if (page.leadBy) out.push({ at: page.leadBy.at, who: "you", text: t`Rewrote the overview`, line: OVERVIEW_LINE });
  return out.sort((a, b) => b.at - a.at);
}

/** The id the overview (the lead) goes by in a page's history. */
export const OVERVIEW_LINE = "overview";

/**
 * The page as it read at `at` (History → a change): the lines it had then (a line corrected since
 * shows what it said before), its picture if it had one, and its lead (Sylo's, if you rewrote it
 * since). Everything here is derived from what the page keeps; nothing is made up for the past.
 */
export function pageAsOf(
  page: Pick<PageEntry, "lines" | "photo" | "lead" | "leadBy">,
  at: number,
): { facts: (PageLine & { source: Source })[]; photo: boolean; lead: string } {
  const facts: (PageLine & { source: Source })[] = [];
  for (const line of page.lines) {
    if (line.source === undefined) continue;
    const f = { ...line, source: line.source };
    if (f.source.kind === "you" && f.source.was && f.source.at > at) {
      // corrected after `at`: then, it still said what Sylo had kept
      facts.push({ ...f, text: f.source.was });
    } else if (f.source.at <= at) facts.push(f);
  }
  const lead = page.leadBy && page.leadBy.at > at ? page.leadBy.was : (page.lead ?? []).map((s) => s.text).join(" ");
  return { facts, photo: !!page.photo && page.photo.source.at <= at, lead };
}
