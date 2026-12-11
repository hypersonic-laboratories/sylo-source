/**
 * The links a page has beyond the notes that name two subjects at once (./derive): the ones its own article and the person's life add.
 *
 *   connectYou(entries, ofPerson)   // the person's page, and each page that is the person's, now link each other
 *
 * Connections come from the facts and the box, never from a typed relation per fact: a page is connected to the person where a fact that is
 * the person's names it ("Hollowmere Laboratories is your company") or where its own box says how it stands to them (the Relation row, "Your
 * sister"). Until now the person's page had no links at all, so it listed no connections and the globe drew no line out from you.
 *
 * A page is connected, too, to each page its own article links or names in a row of its box (Partner, Works at, Based in): where the notes
 * that name them never name both, the article still says they belong together (`connectArticles`).
 *
 * A person is linked to a person only where a fact or the article states a relationship (../relationship): naming one beside another is a mention, and a
 * page of a public figure the person likes is no connection of theirs.
 *
 * Pure: the same entries always link the same way.
 */
import { formatAddress } from "@sylo/mepedia/address";

import { ROW_GROUP } from "../connections";
import type { Relation } from "../relationship";
import { YOU } from "../types";

import type { PageEntry, PageLink } from "./source";

/**
 * Whether a note ties the page it is on to the person: the note carries a relation the writer stated, and its main subject (the first it is about) is the page.
 * A pronoun, a possessive or a kind of page is no tie: nothing is read out of the words of the note.
 */
export function tiesPageToYou(
  note: { readonly relation?: Relation; readonly about?: readonly { readonly name: string }[] },
  page: { readonly name: string },
): boolean {
  return note.relation !== undefined && isMain(note, page);
}

/** What the note's relation is of: its first subject, or the page when the note names none. */
export function isMain(note: { readonly about?: readonly { readonly name: string }[] }, page: { readonly name: string }): boolean {
  const first = note.about?.[0];
  return first === undefined || first.name.trim().toLowerCase() === page.name.trim().toLowerCase();
}

/**
 * Whether the page's own box says how it stands to the person: a Relation row (the article's `subject_connection`, drawn as the callout).
 * One that holds a link to another page (its value names that page) says how it stands to that page: the person has no part in it.
 */
export function statesRelation(page: PageEntry): boolean {
  const row = page.article?.derived.infobox.find((each) => each.callout === true && each.value.trim() !== "");
  return row !== undefined && !row.value.includes("[[");
}

/** `links` with `to` added once, where it is not there. */
function linking(links: readonly PageLink[], to: string): readonly PageLink[] {
  return links.some((link) => link.to === to) ? links : [...links, { to }];
}

/**
 * The entries with the person's page linked to each page that is theirs, and each of those to it: a page a fact of the person's names
 * (`ofPerson`, the ids) or whose box states a Relation to them. Another page is left as it is, and so is a page that is the person's own.
 */
export function connectYou(entries: readonly PageEntry[], ofPerson: ReadonlySet<string>): PageEntry[] {
  const theirs = new Set(entries.filter((entry) => entry.id !== YOU && (ofPerson.has(entry.id) || statesRelation(entry))).map((entry) => entry.id));
  if (theirs.size === 0) return [...entries];
  return entries.map((entry) => {
    if (entry.id === YOU) return { ...entry, links: [...theirs].reduce(linking, entry.links) };
    return theirs.has(entry.id) ? { ...entry, links: linking(entry.links, YOU) } : entry;
  });
}

const WIKILINK = /\[\[([^[\]|/\s]+)\/([^[\]|\s]+)(?:\|([^[\]]*))?\]\]/g;

/**
 * The people an article states a relationship to: those a typed row or a box row (Partner) names, and every person when the page's own relation to the
 * person is stated as a field. A person only named in a sentence is none of them, whatever the sentence says.
 */
function relatedPeople(entry: PageEntry, article: NonNullable<PageEntry["article"]>): ReadonlySet<string> {
  const said = new Set<string>();
  for (const link of article.derived.links) {
    if (link.origin === "row" && link.relation !== "relates-to") said.add(formatAddress(link.target));
  }
  for (const row of article.derived.infobox) {
    if (ROW_GROUP[row.predicate] === undefined) continue;
    for (const match of row.value.matchAll(WIKILINK)) said.add(`${match[1]}/${match[2]}`);
  }
  const everyone = entry.relation !== undefined || entry.lines.some((line) => line.relation !== undefined);
  if (everyone) {
    for (const address of article.targets.keys()) said.add(address);
  }
  return said;
}

/**
 * The pages an article ties its page to: those its rows and prose link, and those a row that holds a page (`partner`, `workplace`, `based_in`) names, linked
 * or in plain words. Where the page is a person's, a person it links counts only where the article states a relationship to them (`relatedPeople`).
 */
function namedIn(entry: PageEntry, idOfAddress: (address: string) => string | undefined, byName: ReadonlyMap<string, string>): Set<string> {
  const named = new Set<string>();
  const article = entry.article;
  if (article === undefined) return named;
  const people = entry.kind === "person" || entry.id === YOU;
  const related = people ? relatedPeople(entry, article) : undefined;
  const allowed = (address: string) => related === undefined || !address.startsWith("person/") || related.has(address);
  for (const [address, id] of article.targets) if (allowed(address)) named.add(id);
  for (const row of article.derived.infobox) {
    for (const match of row.value.matchAll(WIKILINK)) {
      const address = `${match[1]}/${match[2]}`;
      const id = allowed(address) ? idOfAddress(address) : undefined;
      if (id !== undefined) named.add(id);
    }
    if (ROW_GROUP[row.predicate] === undefined || row.value.includes("[[")) continue;
    for (const part of row.value.replace(/\[\^?[^\]]*\]/g, "").split(/,|;|\band\b/)) {
      const id = byName.get(part.trim().toLowerCase());
      if (id !== undefined) named.add(id);
    }
  }
  named.delete(entry.id);
  return named;
}

/**
 * The entries with each page linked, both ways, to the pages its own article names in its box or links in its prose (`idOfAddress` is where
 * an article's address leads). A page named by a name that two pages share is not guessed at.
 */
export function connectArticles(entries: readonly PageEntry[], idOfAddress: (address: string) => string | undefined): PageEntry[] {
  const byName = new Map<string, string>();
  const twice = new Set<string>();
  for (const entry of entries) {
    if (entry.id === YOU) continue;
    const name = entry.name.trim().toLowerCase();
    if (byName.has(name)) twice.add(name);
    byName.set(name, entry.id);
  }
  for (const name of twice) byName.delete(name);
  const ids = new Set(entries.map((entry) => entry.id));
  const added = new Map<string, Set<string>>();
  const add = (from: string, to: string) => {
    const found = added.get(from) ?? new Set<string>();
    found.add(to);
    added.set(from, found);
  };
  for (const entry of entries) {
    for (const id of namedIn(entry, idOfAddress, byName)) {
      if (!ids.has(id)) continue;
      add(entry.id, id);
      add(id, entry.id);
    }
  }
  return entries.map((entry) => {
    const more = added.get(entry.id);
    return more === undefined ? entry : { ...entry, links: [...more].reduce(linking, entry.links) };
  });
}
