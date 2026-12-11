/**
 * What the tab's front says first (New): how much Mepedia holds and how fast it grows, a page worth opening today, the newest facts and the
 * newest changes to pages. Worked out here from the facts and pages the app already holds, and again only when they change (`digestOf`),
 * so a visit to the tab costs a lookup, not a pass over every fact.
 *
 *   214 facts · 38 pages · 6 sources
 *   ▁▂▂▃▅▆█  +23 this week                     the recent days' facts learned, a bar a day, the last bar today
 *   Featured · a page that grew this week, a different one each visit (never yours, never one of sensitive facts only)
 *   Just learned · the newest facts, each with where it was learned
 *   New and updated · the newest pages and changes
 *
 * Pure: the same facts and pages at the same time always read the same.
 */
import { plural, t } from "@lingui/core/macro";
import { DAY, startOfDay } from "../../things/time";
import { isGuide } from "../guides";
import { sensitiveFact } from "../noted/hidden-words";
import type { NotedLine } from "../noted/source";
import { factTime } from "../noted/view";
import type { PageEntry, PagesHas } from "../pages/source";
import { isSensitive } from "../pages/view";
import type { Source } from "../types";
import { YOU } from "../types";
import { factWords } from "../words";

/** How many days of facts learned the digest holds, a bar each (oldest first, today last): a screen draws the last few that fit. */
export const DAYS_HELD = 30;
const WEEK = 7 * DAY;
/** How many facts and page changes the front lists. */
export const FACTS_SHOWN = 6;
export const CHANGES_SHOWN = 5;

/** One fact, as the front reads it, from whichever source holds it. */
export type FrontFact = {
  /** Unique among facts, stable while the fact is. */
  key: string;
  /** Its name on its page, which the page opens at. */
  lineId: string;
  text: string;
  /** When it was learned (ms). */
  at: number;
  /** Hidden until shown: never counted by its words, never drawn by them. */
  sensitive: boolean;
  /** The page it is on (the first, when it names several); none for a fact on no page. */
  page?: PageEntry;
  /** Where it was learned: the sample pages' source, or the id of a source your Sylo lists (resolved where it is drawn). */
  source?: Source;
  sourceId?: string;
  /** For a fact brought in: the app it came from. */
  from?: string;
  /** The local day (YYYY-MM-DD) it was said, when the fact has one (capability `fact_day`): its row tells it in place of the day it was kept, and `frontTime` places it by it. */
  said?: string;
  /** Read, not yet written onto its page: it goes on in the next update (tab/pipeline). */
  waiting?: true;
};

/** The moment a fact belongs to in every list and count by time: the day it was said when that is not the day it was kept (../noted/view `factTime`), else when it was learned. */
export const frontTime = (fact: Pick<FrontFact, "at" | "said">): number => factTime({ day: fact.said, at: fact.at });

export type FeaturedPage = { page: PageEntry; words: string; grew: number };
export type PageChange = { key: string; page: PageEntry; words: string; at: number };

export type NewView = {
  facts: number;
  pages: number;
  /** The pages beside yours: none, and no fact, is a first screen with nothing to show. */
  others: number;
  /** Facts learned per calendar day, oldest first; the last is today. */
  days: readonly number[];
  thisWeek: number;
  featured?: FeaturedPage;
  /** The newest facts, newest first. */
  recent: readonly FrontFact[];
  changes: readonly PageChange[];
};

/** Facts counted once whatever pages they sit on. */
function uniqueFacts(facts: readonly FrontFact[]): FrontFact[] {
  const seen = new Set<string>();
  const out: FrontFact[] = [];
  for (const fact of facts) {
    if (seen.has(fact.key)) continue;
    seen.add(fact.key);
    out.push(fact);
  }
  return out;
}

/**
 * The week a moment falls in, counted back from now: 0 is the last seven days. A moment a little after now is this week's: the screen's now
 * moves once a minute and the edge stamps a fact by its own clock, so a fact your Sylo writes during a turn is often ahead of it, and the
 * digest, worked out again only when the facts change, would otherwise leave it out of "this week" for the rest of the day.
 */
function weekOf(at: number, now: number): number {
  return Math.floor(Math.max(0, now - at) / WEEK);
}

/** How many calendar days before today a moment falls: 0 is today. A moment a little after now is today's, for the reason `weekOf` gives. */
export function dayAge(at: number, now: number): number {
  return Math.max(0, Math.round((startOfDay(now) - startOfDay(at)) / DAY));
}

/** "3 facts" with a no-break space after the number, so a wrapping line never strands it from its word. */
function together(words: string): string {
  return words.replace(" ", "\u00A0");
}

function changeWords(page: PageEntry, own: readonly FrontFact[], now: number): string {
  const lately = own.filter((fact) => fact.at > now - WEEK);
  if (own.length > 0 && lately.length === own.length) return t`New`;
  if (lately.length > 0) return together(plural(lately.length, { one: "# new fact", other: "# new facts" }));
  return t`Updated`;
}

/** How many pages Featured turns through: the few that grew most, then the rest in the pages' order, so a visit seldom meets the last one again. */
const FEATURED_POOL = 5;

/**
 * The page worth opening: one of the few that grew most this week, a different one on each visit (and each day); else any, by the pages' order.
 * Never the person's own page, and never a reference article (what a Sylo is, what a pod is): those come with every account, so they would
 * be the pick of every new one, and say nothing about the person's own life.
 */
function featuredOf(
  pages: readonly PageEntry[],
  byPage: ReadonlyMap<string, FrontFact[]>,
  now: number,
  visit: number,
  keep?: string,
): FeaturedPage | undefined {
  const day = Math.floor(startOfDay(now) / DAY);
  const candidates = pages
    .filter((page) => page.id !== YOU && !isGuide(page))
    .map((page) => {
      const own = (byPage.get(page.id) ?? []).filter((fact) => !fact.sensitive);
      // a fact belongs to the day it was said (`factTime`), so a history brought in today does not make its pages "grown this week"
      return { page, own, grew: own.filter((fact) => frontTime(fact) > now - WEEK).length };
    })
    .filter((each) => each.own.length > 0 && each.page.preview !== "");
  if (candidates.length === 0) return undefined;
  const grown = candidates.filter((each) => each.grew > 0).sort((a, b) => b.grew - a.grew || a.page.name.localeCompare(b.page.name));
  const rest = candidates.filter((each) => each.grew === 0).sort((a, b) => a.page.ring - b.page.ring || a.page.name.localeCompare(b.page.name));
  const pool = [...grown, ...rest].slice(0, FEATURED_POOL);
  // the page this visit already featured stays, whatever arrived since and re-ranked the pool, unless it can no longer be featured
  const pick = candidates.find((each) => each.page.id === keep) ?? pool[(day + visit) % pool.length];
  const newest = pick.own.reduce((a, b) => (frontTime(b) > frontTime(a) ? b : a));
  return { page: pick.page, words: pick.page.preview !== "" ? pick.page.preview : newest.text, grew: pick.grew };
}

/** The page worth opening among these facts (see `featuredOf`), for a screen that does not build the whole digest. */
export function featuredIn(pages: readonly PageEntry[], facts: readonly FrontFact[], now: number, visit: number, keep?: string): FeaturedPage | undefined {
  const byPage = new Map<string, FrontFact[]>();
  for (const fact of uniqueFacts(facts)) {
    if (fact.page === undefined) continue;
    const own = byPage.get(fact.page.id);
    if (own) own.push(fact);
    else byPage.set(fact.page.id, [fact]);
  }
  return featuredOf(pages, byPage, now, visit, keep);
}

/**
 * The facts your Sylo learned: without the reference article's (what Sylo is), which comes with every account, so a new person is never told
 * it learned a dozen things about them that are about Sylo. Every count and list of what was learned reads through this.
 */
export function learned<T extends { readonly page?: PageEntry | undefined }>(facts: readonly T[]): T[] {
  return facts.filter((fact) => fact.page === undefined || !isGuide(fact.page));
}

/** `keep`: the page Featured already showed in this visit, shown again while it can be (see `digestOf`). */
export function newView(pages: readonly PageEntry[], allFacts: readonly FrontFact[], now: number, visit = 0, keep?: string): NewView {
  const facts = learned(uniqueFacts(allFacts));
  const days = new Array<number>(DAYS_HELD).fill(0);
  let thisWeek = 0;
  for (const fact of facts) {
    const age = dayAge(frontTime(fact), now);
    if (age < DAYS_HELD) days[DAYS_HELD - 1 - age] += 1;
    if (weekOf(frontTime(fact), now) === 0) thisWeek += 1;
  }
  const byPage = new Map<string, FrontFact[]>();
  for (const fact of facts) {
    if (fact.page === undefined) continue;
    const own = byPage.get(fact.page.id);
    if (own) own.push(fact);
    else byPage.set(fact.page.id, [fact]);
  }
  const changes = pages
    .filter((page) => page.id !== YOU)
    .map((page) => {
      const own = byPage.get(page.id) ?? [];
      const at = own.reduce((newest, fact) => Math.max(newest, fact.at), page.at);
      return { key: `${page.id}:${at}`, page, words: changeWords(page, own, now), at };
    })
    .sort((a, b) => b.at - a.at)
    .slice(0, CHANGES_SHOWN);
  return {
    facts: facts.length,
    // every page there is, yours too: the Pages tab lists it, so the count agrees with the list
    pages: pages.length,
    others: pages.filter((page) => page.id !== YOU).length,
    days,
    thisWeek,
    featured: featuredOf(pages, byPage, now, visit, keep),
    recent: [...facts].sort((a, b) => frontTime(b) - frontTime(a) || b.at - a.at).slice(0, FACTS_SHOWN),
    changes,
  };
}

/**
 * What a fact in Just learned shows: its words, whose it is, and the page whose disc stands beside it. A sensitive fact is hidden until shown
 * (rule 371), and so is what it is about: the list of facts draws it with no topic and no subjects, and here it has no page's name and no
 * disc either, or "A sensitive fact · Dr. Lee" would say on the tab's first screen what the fact keeps hidden.
 */
export function factFace(fact: FrontFact, now: number, revealed = false): { words: string; who: string | undefined; page: PageEntry | undefined } {
  if (fact.sensitive && !revealed) return { words: sensitiveFact(), who: undefined, page: undefined };
  return { words: factWords(fact.text, now), who: fact.page === undefined ? t`You` : fact.page.name, page: fact.page };
}

/** What a press on a fact in Just learned does: its sheet over the front, or (a source with no list of notes) its page at the line. */
export type FactPress = { kind: "sheet"; ids: readonly string[] } | { kind: "page"; href: string };

/**
 * A fact the list of notes holds opens its own sheet where the person is, and nothing navigates: the front stays under it, and closing it
 * is the way back. Only a source with no list of notes (the sample pages) has the page at the line to offer instead.
 */
export function factPress(fact: FrontFact, held: ReadonlySet<string> | undefined): FactPress | undefined {
  if (held?.has(fact.lineId)) return { kind: "sheet", ids: [fact.lineId] };
  if (held === undefined && fact.page !== undefined) return { kind: "page", href: `/mepedia/${fact.page.id}?open=${fact.lineId}` };
  return undefined;
}

/** Nothing to show: no fact and no page beside yours. */
export function isEmpty(view: NewView): boolean {
  return view.facts === 0 && view.others === 0;
}

/** "214 facts · 38 pages · 6 sources": a count of none is left out, so a first week reads "5 facts" and not "5 facts · 0 pages". */
export function countsWords(view: NewView, sources: number | undefined): string {
  const parts = [together(plural(view.facts, { one: "# fact", other: "# facts" }))];
  if (view.pages > 0) parts.push(together(plural(view.pages, { one: "# page", other: "# pages" })));
  if (sources !== undefined && sources > 0) parts.push(together(plural(sources, { one: "# source", other: "# sources" })));
  return parts.join(" · ");
}

/** "+23 this week", or the calm word when nothing new came. */
export function growthWords(view: NewView): string {
  const { thisWeek } = view;
  return thisWeek === 0 ? t`Nothing new this week` : t`+${thisWeek} this week`;
}

/** Bar heights, 0 to 1, as the square root of each day's share of the busiest day: one big day (the guide's) leaves the others readable. */
export function barHeights(days: readonly number[]): number[] {
  const top = Math.max(1, ...days);
  return days.map((count) => Math.sqrt(count / top));
}

/** The most days the chart draws on a phone, and on a wide window: whole days, the last one today. */
export const BARS_PHONE = 14;
export const BARS_WIDE = 30;

/** The days a chart shows: the last `count` of the days the digest holds. */
export function barDays(view: Pick<NewView, "days">, count: number): readonly number[] {
  return view.days.slice(-Math.min(count, view.days.length));
}

// ───────────────────────────────────────────── the facts, from whichever source holds them

/** The facts the sample pages hold, read off their lines (a source whose lines say where they were learned). */
export function factsOfPages(pages: readonly PageEntry[], has: PagesHas): FrontFact[] {
  const out: FrontFact[] = [];
  for (const page of pages) {
    for (const line of page.lines) {
      out.push({
        key: `${page.id}/${line.id}`,
        lineId: line.id,
        text: line.text,
        at: line.source?.at ?? line.at,
        sensitive: isSensitive(line, has),
        page,
        ...(line.source === undefined ? {} : { source: line.source }),
      });
    }
  }
  return out;
}

/**
 * The facts your Sylo keeps, read off its list of notes: the list knows which are sensitive and where each was learned, which the pages
 * drawn over it do not carry. A faded fact is not new to anyone.
 */
export function factsOfNotes(lines: readonly NotedLine[], pages: readonly PageEntry[]): FrontFact[] {
  const on = new Map<string, PageEntry>();
  for (const page of pages) for (const line of page.lines) if (!on.has(line.id)) on.set(line.id, page);
  const out: FrontFact[] = [];
  for (const line of lines) {
    if (line.faded === true) continue;
    const page = on.get(line.id);
    out.push({
      key: line.id,
      lineId: line.id,
      text: line.text,
      at: line.changed ?? line.at,
      sensitive: line.sensitive === true,
      ...(page === undefined ? {} : { page }),
      ...(line.sources?.[0] === undefined ? {} : { sourceId: line.sources[0].source }),
      ...(line.from === undefined ? {} : { from: line.from }),
      ...(line.day !== undefined ? { said: line.day } : {}),
      ...(line.waiting === true ? { waiting: true as const } : {}),
    });
  }
  return out;
}

// ───────────────────────────────────────────── held across visits

type Held = { lines: readonly NotedLine[] | undefined; has: PagesHas; day: number; visit: number; view: NewView };
const held = new WeakMap<readonly PageEntry[], Held>();
/** The page Featured showed in the visit it names: the one pick of that visit. */
let pinned: { visit: number; page: string } | undefined;

/**
 * The digest of these pages (and the notes they are made of, where there are any): the same object back while neither changed, the day is
 * the same and it is the same visit, so leaving the tab and coming back works nothing out again. The pages and notes the stores hand out are the same arrays until a
 * note or a page changes.
 */
export function digestOf(input: { pages: readonly PageEntry[]; has: PagesHas; lines: readonly NotedLine[] | undefined; now: number; visit?: number }): NewView {
  const { pages, has, lines, now, visit = 0 } = input;
  const day = Math.floor(startOfDay(now) / DAY);
  const known = held.get(pages);
  if (known && known.lines === lines && known.has === has && known.day === day && known.visit === visit) return known.view;
  const view = newView(
    pages,
    lines === undefined ? factsOfPages(pages, has) : factsOfNotes(lines, pages),
    now,
    visit,
    pinned?.visit === visit ? pinned.page : undefined,
  );
  // Featured is picked once a visit: pages and facts that arrive late (or a day that turns) re-rank the pool, but never move the card under the person
  if (view.featured !== undefined) pinned = { visit, page: view.featured.page.id };
  held.set(pages, { lines, has, day, visit, view });
  return view;
}
