/**
 * A page's written article as the pages carry it (./source `WrittenArticle`): read by the one parser your Sylo's store reads articles with
 * (`deriveArticle`, `@sylo/mepedia`), once per article sent, and turned into what the pages themselves hold of it: the lead the globe's
 * panel and card show, the labels on a page's connections, and where its links lead. Pure: the same article and pages always read the same.
 *
 *   const derived = readArticle(read);                       // the store's own reading, memoised on the read
 *   const written = writtenOf(read, idOfAddress);            // with the pages its links name, by address
 *   leadOf(written)                                          // the lead as sentences, each wikilink a link to its page
 *   labelsOf(written)                                        // what a connected page is to this one, where a row says
 *
 * Nothing here says a word of its own: what an article doesn't say is never drawn. A link to a page not drawn here is plain text; a
 * wikilink with no label reads as its address's name part; a connection with no typed row stays unlabelled.
 */

import { formatAddress, type PageAddress } from "@sylo/mepedia/address";
import { type DerivedArticle, deriveArticle } from "@sylo/mepedia/article";
import { RELATES_TO, relation } from "@sylo/mepedia/relations";
import { plainSentence, splitSentences } from "@sylo/mepedia/sentences";
import { subjectKey } from "@sylo/protocol/client/keeping";

import type { Mention, Sentence } from "../types";

import type { ArticleRead, WrittenArticle } from "./source";

/** The person's own page's address, and the key it is found by: one no subject's name can have, as the store's own `pageKey` gives it. */
export const YOU_ADDRESS = "person/you";
export const YOU_KEY = "\u0000you";

/** Which subject a page your Sylo keeps is, as names are compared: what the pages worked out from notes are found by (./derive `key`). */
export function keyOfPage(page: { readonly address: string; readonly title: string }): string {
  return page.address === YOU_ADDRESS ? YOU_KEY : subjectKey(page.title);
}

const derivedOf = new WeakMap<ArticleRead, DerivedArticle>();

/** The article as the store reads it: `deriveArticle`, once for each article sent, never a reading of the app's own. */
export function readArticle(read: ArticleRead): DerivedArticle {
  const known = derivedOf.get(read);
  if (known !== undefined) return known;
  const derived = deriveArticle(read.article);
  derivedOf.set(read, derived);
  return derived;
}

/** A draft of the person's, as the store will read it when it is saved: the same parser, so what it refuses here it refuses there. */
export function readDraft(text: string): DerivedArticle {
  return deriveArticle(text);
}

/** Every page an article names, by address: its rows' links and its prose's wikilinks, each once. */
function addressesOf(derived: DerivedArticle): string[] {
  const out = new Set<string>();
  for (const link of derived.links) out.add(formatAddress(link.target));
  for (const wikilink of derived.wikilinks) out.add(formatAddress(wikilink.target));
  return [...out];
}

/** The article on a page: what your Sylo sent, the store's reading of it, and the drawn pages its links lead to (`idOfAddress`). */
export function writtenOf(read: ArticleRead, idOfAddress: (address: string) => string | undefined): WrittenArticle {
  const derived = readArticle(read);
  const targets = new Map<string, string>();
  for (const address of addressesOf(derived)) {
    const id = idOfAddress(address);
    if (id !== undefined) targets.set(address, id);
  }
  return { read, derived, targets };
}

/** What a wikilink reads as: its label, or else the name part of its address with its hyphens as spaces. */
export function wikilinkWords(target: PageAddress, label: string | undefined): string {
  const said = label?.trim();
  return said !== undefined && said !== "" ? said : target.slug.replaceAll("-", " ");
}

const WIKILINK = /\[\[([^[\]|/\s]+)\/([^[\]|\s]+)(?:\|([^[\]]*))?\]\]/g;

/**
 * The lead as sentences, for what shows a page in brief (the panel's overview, the article box's first line): each sentence as a preview
 * reads it (no footnotes, a wikilink as its words), with the pages it links where they are drawn. The page itself draws the lead whole,
 * with its citations (./written-view).
 */
export function leadOf(written: WrittenArticle): Sentence[] {
  const prose = written.derived.lead
    .split("\n")
    .map((line) => line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").replace(/^#+\s+/, ""))
    .join(" ");
  const out: Sentence[] = [];
  for (const sentence of splitSentences(prose)) {
    // as a preview reads it: no footnotes, a wikilink as its words, and no emphasis marks (the page itself draws the bold)
    const text = plainSentence(sentence.replace(/\*\*([^*\n]+)\*\*/g, "$1"));
    if (text === "") continue;
    const links: Mention[] = [];
    for (const match of sentence.matchAll(WIKILINK)) {
      const address = `${match[1]}/${match[2]}`;
      const page = written.targets.get(address);
      const phrase = wikilinkWords({ type: match[1] as PageAddress["type"], slug: match[2] ?? "" }, match[3]);
      if (page !== undefined && text.includes(phrase)) links.push({ phrase, page });
    }
    out.push(links.length ? { text, links } : { text });
  }
  return out;
}

/**
 * What each connected page is to this one, by its id, where the article's own rows say (`[link works-at]: <org/lumen-works>` labels Lumen
 * Works "Works at"): the relation's label, the first row's for a page named twice. A wikilink, and a row that states no more than
 * `relates-to`, says nothing a connection doesn't already say: no label.
 */
export function labelsOf(written: WrittenArticle): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  for (const link of written.derived.links) {
    if (link.origin !== "row" || link.relation === RELATES_TO) continue;
    const id = written.targets.get(formatAddress(link.target));
    const label = relation(link.relation)?.label;
    if (id !== undefined && label !== undefined && !out.has(id)) out.set(id, label);
  }
  return out;
}
