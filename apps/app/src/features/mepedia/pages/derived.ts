/**
 * Pages worked out from notes (./derive), as a `PagesSource` with no part beyond them: a page has its name, its kind, its place, the
 * notes that name it and the pages a note names it with. No lead, no infobox, no picture, no role, no word for a connection, no
 * source for a line, no history, no hidden lines, no relevance figure, no open loops, nothing to talk from and no export. It only
 * reads: what can be done to a note is the list's.
 *
 * This is what a build with a backend's pages will be, once its notes say who they are about. Until then no build stands on it: its
 * tests do, and the sample-data build's dev states (../noted/use-noted, ./dev-worlds).
 *
 * You are a page too, always: the notes that name no subject are yours, and you sit at the front of the globe whether or not there
 * are any. A page is connected to you where a fact of yours names it or its own box says how it stands to you (./links).
 *
 * The pages are worked out again when the notes change and not as time passes: every page's score falls at the same rate, so the
 * clock alone never moves one (./derive).
 *
 * A page's id is `idOf` of its compared name: the unkeyed `pageId` for the dev worlds, and for a build with a backend ids keyed with
 * the device's own key (./derive `keyedPageIds`), so a route that reaches a report can't be matched against a list of names.
 */
import { slugify } from "@sylo/mepedia/address";
import { asSecondPerson, type NameExpressions, personNames, readAsSaidTo } from "@sylo/mepedia/person-voice";
import { SYLO_SUBJECT } from "@sylo/mepedia/seed";
import { ownedOrgs } from "@sylo/mepedia/touch";
import { personTie } from "@sylo/mepedia/voice";

import { YOU } from "../types";
import { factWords, noteCount, SYLO_LABEL } from "../words";

import { type AboutNote, derivePages, pageId, previewOf, writtenAt } from "./derive";
import { connectArticles, connectYou, isMain, tiesPageToYou } from "./links";
import { type ArticleRead, NO_PARTS, type PageEntry, type PageLine, type PagesSource, type PagesState } from "./source";
import { hadPage, makesPage, type Subject } from "./worthy";
import { labelsOf, leadOf, writtenOf, YOU_KEY } from "./written";

/** The articles kept for subjects, as the pages worked out from notes read them (./noted `PageArticles`). */
export type WrittenFor = {
  written(key: string): ArticleRead | undefined;
  keyOf(address: string): string | undefined;
  weight?(key: string): { importance: number; by?: "you" } | undefined;
  /** Whether the list of pages has been read in full (./noted `PageArticles`): a page absent from it is then absent, and before then it may exist unread. */
  complete?(): boolean;
  /** Whether the person has a stake in the page kept for the subject `key` names (./noted `PageArticles`); none where no page is kept. */
  kept?(key: string): { readonly theirs: boolean } | undefined;
  /** The id your Sylo gave the page for the subject `key` names, where it keeps one. */
  pageId?(key: string): string | undefined;
};

/**
 * Whether a page already kept for a subject is drawn though its notes make no new page: the person has a stake in it, its notes still make one by
 * the rule it was made under (`hadPage`, what the edge's pass retires by), or the source cannot tell. A page that exists is never lost to the
 * stricter rule for a new one: with no source of pages, or before it has read them all, a page may exist that is not known yet, and the subject is
 * judged as it always was.
 */
function keepsPage(articles: WrittenFor | undefined, subject: Subject & { readonly key: string }, person?: string): boolean {
  if (articles === undefined) return hadPage(subject, person);
  // before the list has been read in full a page may exist that is not known yet
  const unread = articles.complete?.() === false;
  if (articles.kept === undefined) return articles.written(subject.key) !== undefined || (unread && hadPage(subject, person));
  const kept = articles.kept(subject.key);
  return kept?.theirs === true || ((unread || kept !== undefined) && hadPage(subject, person));
}

/** The notes the pages are made from: a list that says when it changed. */
export interface AboutNotes {
  subscribe(listener: () => void): () => void;
  /** The notes held. The same list until one changes. */
  getNotes(): readonly AboutNote[];
}

/** Articles that couldn't be read, already told, so working the pages out again tells nothing twice. */
const told = new WeakSet<ArticleRead>();

const lineOf = (note: AboutNote): PageLine => ({
  id: note.id,
  text: note.text,
  at: writtenAt(note),
  ...(note.sensitive === true ? { sensitive: true } : {}),
});

/**
 * The pages `notes` make at `now`, you first, then closest first. `articles`: the articles kept for subjects, where the source has them
 * (./noted `PageArticles`): a page whose subject has one carries it (./written), with its lead in brief (its first sentence the page's
 * preview, what the globe's card says), when it was written and the labels its rows give the page's connections; none here.
 */
export function derivedEntries(
  notes: readonly AboutNote[],
  now: number,
  idOf: (key: string) => string = pageId,
  articles?: WrittenFor,
  unreadable?: (error: unknown) => void,
  person?: string,
): PageEntry[] {
  // a subject is a page once its notes make one (./worthy), or when the page your Sylo kept for it is the person's too or has no word of theirs
  // to lose: what the edge's pass keeps (it retires a page your Sylo wrote that its notes no longer make, unless the person has a stake in it)
  const owned = ownedOrgs(readAsSaidTo(notes, person));
  const { pages, you } = derivePages(notes, now, idOf, (subject) => makesPage(subject, owned, person) || keepsPage(articles, subject, person), person);
  const newest = you[0];
  // the drawn pages by their subject's compared name, for where an article's links lead
  const ids = new Map(pages.map((page) => [page.key, page.id]));
  ids.set(YOU_KEY, YOU);
  // a page your Sylo keeps no article for has the address its kind and name fold to (rule 186), as an article written later will name it
  const folded = new Map(pages.map((page) => [`${page.kind}/${slugify(page.name)}`, page.id]));
  const idOfAddress = (address: string): string | undefined => {
    const key = articles?.keyOf(address);
    return key === undefined ? folded.get(address) : ids.get(key);
  };
  /** A page with the article its subject has, where it has one. */
  const withArticle = (entry: PageEntry, key: string): PageEntry => {
    const weight = articles?.weight?.(key);
    const serverId = articles?.pageId?.(key);
    const identified: PageEntry = serverId === undefined ? entry : { ...entry, serverId };
    const weighed: PageEntry =
      weight === undefined ? identified : { ...identified, importance: weight.importance, ...(weight.by === undefined ? {} : { importanceBy: weight.by }) };
    const read = articles?.written(key);
    if (read === undefined) return weighed;
    let article: ReturnType<typeof writtenOf>;
    let labels: ReturnType<typeof labelsOf>;
    let lead: ReturnType<typeof leadOf>;
    try {
      article = writtenOf(read, idOfAddress);
      labels = labelsOf(article);
      lead = leadOf(article).map((sentence) => ({ ...sentence, text: factWords(sentence.text, now) }));
    } catch (error) {
      // an article this device can't read draws its page from the notes alone, never the tab's error screen; told once for each read
      if (!told.has(read)) {
        told.add(read);
        unreadable?.(error);
      }
      return weighed;
    }
    return {
      ...weighed,
      links: labels.size === 0 ? entry.links : entry.links.map((link) => ({ to: link.to, ...(labels.has(link.to) ? { label: labels.get(link.to) } : {}) })),
      ...(lead.length ? { lead } : {}),
      // what a card and a row say of the page: the article's first sentence, where it has one, over its newest note
      ...(lead[0] === undefined ? {} : { preview: factWords(lead[0].text, now) }),
      updatedAt: read.at,
      article,
    };
  };
  const syloSecond = (count: number) => `${SYLO_LABEL} · ${noteCount(count)}`;
  const yours: PageEntry = {
    id: YOU,
    kind: "person",
    name: "You",
    ring: 1,
    lines: you.map(lineOf),
    links: [],
    at: newest === undefined ? 0 : writtenAt(newest),
    second: noteCount(you.length),
    preview: factWords(previewOf(you), now),
  };
  // the pages a fact that is the person's, or that speaks to them ("You work at Lumen with Ana"), names are linked to you (./links)
  // a fact of the person's ties them to what its tie names ("Jamie is your sister" of "Jamie is your sister, works in Lisbon"), not to the rest
  // a fact said of them by name is read as if said to them, here and below
  const names = personNames([person]);
  const patterns: NameExpressions = new Map();
  const ties = new Map(
    you.map((note) => [
      note.id,
      personTie(
        asSecondPerson(note.text, names, note.about ?? [], patterns),
        note.about ?? [],
        note.importance === undefined ? undefined : note.importance / 100,
      ) ?? note.text,
    ]),
  );
  // a page's line as said to you where it says you by name, for what the page is to you (../connections); the line itself as it was kept
  const toldLine = (note: AboutNote, page: { readonly name: string }): PageLine => {
    const line = { ...lineOf(note), ...(note.relation !== undefined && isMain(note, page) ? { relation: note.relation } : {}) };
    const toYou = asSecondPerson(note.text, names, note.about ?? [], patterns);
    return toYou === note.text ? line : { ...line, toYou };
  };
  const ofPerson = new Set(
    pages.filter((page) => page.notes.some((note) => namesWhole(ties.get(note.id), page.name) || tiesPageToYou(note, page))).map((page) => page.id),
  );
  const entries = [
    withArticle(yours, YOU_KEY),
    ...pages.map(
      (page): PageEntry =>
        withArticle(
          {
            id: page.id,
            kind: page.kind,
            // a subject named for a date ("14 June") is drawn month first; matching and the own-page check read the kept name
            name: factWords(page.name, now),
            ring: page.ring,
            ...(page.indexOnly ? { indexOnly: true } : {}),
            ...(page.kind === SYLO_SUBJECT.kind && page.name === SYLO_SUBJECT.name ? { own: "sylo" as const } : {}),
            lines: page.notes.map((note) => toldLine(note, page)),
            links: page.links.map((to) => ({ to })),
            at: page.at,
            second: page.kind === SYLO_SUBJECT.kind && page.name === SYLO_SUBJECT.name ? syloSecond(page.notes.length) : page.second,
            preview: factWords(page.newest, now),
          },
          page.key,
        ),
    ),
  ];
  return connectArticles(connectYou(entries, ofPerson), idOfAddress);
}

export class DerivedPages implements PagesSource {
  readonly has = NO_PARTS;
  readonly noun = "fact" as const;
  readonly samples = false;
  readonly #notes: AboutNotes;
  readonly #now: () => number;
  readonly #idOf: (key: string) => string;
  /** The name the person gave, which their notes say them by. */
  readonly #person: string | undefined;
  #from: readonly AboutNote[] | undefined;
  #state: PagesState | undefined;

  constructor(notes: AboutNotes, now: () => number, idOf: (key: string) => string = pageId, person?: string) {
    this.#person = person;
    this.#idOf = idOf;
    this.#notes = notes;
    this.#now = now;
  }

  readonly subscribe = (listener: () => void): (() => void) => this.#notes.subscribe(listener);

  readonly getState = (): PagesState => {
    const notes = this.#notes.getNotes();
    if (this.#state === undefined || notes !== this.#from) {
      this.#from = notes;
      this.#state = { pages: derivedEntries(notes, this.#now(), this.#idOf, undefined, undefined, this.#person), loading: false };
    }
    return this.#state;
  };
}

/** Whether `text` names `name` as a whole word: "Ana" is not named by "Banana". */
function namesWhole(text: string | undefined, name: string): boolean {
  const escaped = name.trim().replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return text !== undefined && escaped !== "" && new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "iu").test(text);
}
