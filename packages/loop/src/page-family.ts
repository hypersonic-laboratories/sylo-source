// The person's family on their Mepedia, written as code from the facts that state it, never left to a model: who their partner, children, parents
// and siblings are, as rows of their own page's box and typed links to each one's page, and on each of those pages how they stand to the person
// ("Mira's wife") and the link back. A writer may still fill those rows itself (its words stand); what it leaves out is added here, cited by the
// facts that say it. A row the person removed comes back only with a fact that states it, since a row cites one; a page the person edited or
// pinned is never written by a pass at all (`isOurs`).

import { deriveArticle } from "@sylo/mepedia/article";
import { inThirdPerson } from "@sylo/mepedia/person-voice";
import { YOU_PAGE_ADDRESS } from "@sylo/mepedia/seed";
import { citationsIn } from "@sylo/mepedia/sentences";
import { type FamilyBond, relationsTo } from "@sylo/mepedia/voice";
import { mergeMetaRows } from "@sylo/mepedia/write";
import { type Note, type NoteSubject, subjectKey } from "./store.ts";

/** One bond of the family a fact states, as a page carries it: the fact (`ref`), the other end's name and page, the word and the bond. Content: `name`, `word`, `sentence`. */
export interface FamilyTie {
  /** The id of the fact that states it, which every row added for it cites. */
  readonly ref: number;
  /** On the person's own page, the relative's name as the fact files them; on a relative's page, the relative's own. */
  readonly name: string;
  /** The relative's page, where it is made: the person's own page links it. */
  readonly address?: string;
  /** The word the fact uses for the relative ("wife", "daughter", "older brother"), from the person's side. */
  readonly word: string;
  /** The bond, from the person's side: the relative is their partner, child, parent or sibling. */
  readonly bond: FamilyBond;
  /** The relation alone, said to the person ("Ana is your wife."): what the person's page may read of the fact. */
  readonly sentence: string;
}

/** A bond of the family a fact states, before it is placed on a page: the relative's subject key too. */
interface Stated extends FamilyTie {
  readonly key: string;
}

/** The link each bond is written as on the person's own page, and the one read back from the relative's. */
const OWN_LINK: Readonly<Record<FamilyBond, string>> = { partner: "partner-of", child: "parent-of", parent: "child-of", sibling: "sibling-of" };
const THEIR_LINK: Readonly<Record<FamilyBond, string>> = { partner: "partner-of", child: "child-of", parent: "parent-of", sibling: "sibling-of" };
/** The box rows of the person's own page each bond fills, in the order they are drawn; a partner is one page, the others lists. */
const BOX_KEYS: readonly (readonly [FamilyBond, string])[] = [
  ["partner", "partner"],
  ["child", "children"],
  ["parent", "parents"],
  ["sibling", "siblings"],
];
/**
 * The most relatives a list row holds: a row stays a short value. It cites the fact of every one it names (a fact may name several), so forgetting
 * any of those facts cuts the row, and no name it held stays uncited until the page is next written.
 */
const LIST_MOST = 6;
/** The heading of the section the person's own page gets when its writer said nothing of the family the facts state: a section of the page's closed set. */
export const FAMILY_SECTION_TITLE = "Personal life";
/** Sections that already tell of the family: a page that has one gets no second. */
const FAMILY_SECTIONS: ReadonlySet<string> = new Set(["family", "personal life", "family and personal life", "personal life and family"]);

/**
 * Every family bond the notes state, from the facts said to the person (`readAsSaidTo`): each fact that names somebody and gives them a relation
 * of family (`relationsTo`, which reads the fact's typed key and value too), once for each relative it names. A fact of an ended partner states none.
 */
export function familyStated(notes: readonly Note[]): Stated[] {
  const stated: Stated[] = [];
  for (const note of notes) {
    if (note.about === undefined || !note.about.some((subject) => subject.kind === "person")) {
      continue;
    }
    for (const relation of relationsTo(note.text, note.about, note.importance, note.key, note.value)) {
      if (relation.bond !== undefined) {
        stated.push({
          ref: note.id,
          name: relation.name,
          key: subjectKey(relation.name),
          word: relation.word,
          bond: relation.bond,
          sentence: relation.sentence,
        });
      }
    }
  }
  return stated;
}

/**
 * The bonds a page carries, of those `stated`, cited only by facts the page's writer was handed (`refs`), so the gate lets each row stand: on the
 * person's own page every one, each with its relative's page where one is made (`addressOf`); on a relative's page, their own bonds to the person.
 * Empty for any other page.
 */
export function familyOf(
  subject: "you" | NoteSubject,
  refs: ReadonlySet<number>,
  stated: readonly Stated[],
  addressOf: (key: string) => string | undefined,
): FamilyTie[] {
  const held = stated.filter((each) => refs.has(each.ref));
  if (subject === "you") {
    return held.map(({ key: relative, ...tie }) => {
      const address = addressOf(relative);
      return address === undefined ? tie : { ...tie, address };
    });
  }
  if (subject.kind !== "person") {
    return [];
  }
  const key = subjectKey(subject.name);
  return held.filter((each) => each.key === key).map(({ key: _key, ...tie }) => tie);
}

/** `[[address|Name]]` where the relative's page is made, else the name. */
function named(tie: FamilyTie): string {
  return tie.address === undefined ? tie.name : `[[${tie.address}|${tie.name}]]`;
}

function cites(refs: readonly number[]): string {
  return [...new Set(refs)].map((ref) => ` [^n${ref}]`).join("");
}

/** One per relative, the first fact stating each: two facts naming the same daughter make one item. */
function byRelative(ties: readonly FamilyTie[]): FamilyTie[] {
  const seen = new Set<string>();
  return ties.filter((tie) => {
    const key = `${tie.bond}\u0000${subjectKey(tie.name)}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

/** The rows the person's own page is missing: a typed link to each relative's page, and each family row of the box its writer left out. */
function ownRows(ties: readonly FamilyTie[], facts: ReadonlySet<string>, links: ReadonlySet<string>): string[] {
  const rows: string[] = [];
  const relatives = byRelative(ties);
  for (const [bond, key] of BOX_KEYS) {
    const of = relatives.filter((tie) => tie.bond === bond);
    if (of.length === 0 || facts.has(key)) {
      continue;
    }
    const items = bond === "partner" ? of.slice(0, 1) : of.slice(0, LIST_MOST);
    rows.push(`[fact ${key}]: <${items.map(named).join("; ")}${cites(items.map((tie) => tie.ref))}>`);
  }
  for (const tie of relatives) {
    const relation = OWN_LINK[tie.bond];
    if (tie.address !== undefined && !links.has(`${relation}\u0000${tie.address}`)) {
      rows.push(`[link ${relation}]: <${tie.address}${cites([tie.ref])}>`);
    }
  }
  return rows;
}

/** The rows a relative's page is missing: how they stand to the person, as a Relation row ("Mira's wife"), and the link back to the person's page. */
function theirRows(ties: readonly FamilyTie[], facts: ReadonlySet<string>, links: ReadonlySet<string>, person: string | undefined): string[] {
  const [first] = ties;
  if (first === undefined) {
    return [];
  }
  const rows: string[] = [];
  if (!facts.has("subject_connection")) {
    const owner = person?.trim();
    const words = owner === undefined || owner === "" ? first.word.charAt(0).toUpperCase() + first.word.slice(1) : `${owner}'s ${first.word}`;
    rows.push(`[fact subject_connection]: <${words}${cites([first.ref])}>`);
  }
  const relation = THEIR_LINK[first.bond];
  if (!links.has(`${relation}\u0000${YOU_PAGE_ADDRESS}`)) {
    rows.push(`[link ${relation}]: <${YOU_PAGE_ADDRESS}${cites([first.ref])}>`);
  }
  return rows;
}

/**
 * The section the person's own page gets when its prose cites none of the facts that state its family: each bond said by the person's name, as
 * its fact says it ("Ana is Mira's wife."), with the relative linked where their page is made, and cited. None without the person's name, since
 * the bond is kept said to the person and an article never speaks to its reader.
 */
function familySentences(ties: readonly FamilyTie[], person: string | undefined): string | undefined {
  const owner = person?.trim();
  if (owner === undefined || owner === "" || ties.length === 0) {
    return undefined;
  }
  const order: readonly FamilyBond[] = ["partner", "child", "parent", "sibling"];
  const sentences = byRelative(ties)
    .toSorted((one, other) => order.indexOf(one.bond) - order.indexOf(other.bond))
    .map((tie) => {
      const said = inThirdPerson(tie.sentence, owner);
      const linked = tie.address === undefined ? said : said.replace(tie.name, named(tie));
      return `${linked}[^n${tie.ref}]`;
    });
  return sentences.join(" ");
}

/**
 * The article with the family its page carries (`ElectedPage.family`) written in where its writer left it out: on the person's own page the box's
 * partner, children, parents and siblings, a typed link to each relative's page, and a Family section when no sentence cites a fact of the family;
 * on a relative's page how they stand to the person and the link back. Whatever the writer wrote of these stands. The article as it was when it
 * carries no family, or when anything added would not read.
 */
export function withFamily(
  article: string,
  page: { readonly subject: "you" | NoteSubject; readonly family?: readonly FamilyTie[]; readonly names: { readonly person?: string | undefined } },
): string {
  const ties = page.family ?? [];
  if (ties.length === 0) {
    return article;
  }
  const derived = deriveArticle(article);
  if (!derived.ok) {
    return article;
  }
  const facts = new Set(derived.facts.map((fact) => fact.predicate));
  const links = new Set(derived.links.filter((link) => link.origin === "row").map((link) => `${link.relation}\u0000${link.target.type}/${link.target.slug}`));
  const own = page.subject === "you";
  const rows = own ? ownRows(ties, facts, links) : theirRows(ties, facts, links, page.names.person);
  let written = article;
  if (rows.length > 0) {
    const merged = mergeMetaRows(written, rows.join("\n"));
    if (!merged.ok) {
      return article;
    }
    written = merged.article;
  }
  return own ? withFamilySection(written, derived, ties, page.names.person) : written;
}

/**
 * The person's own article with the family said (`familySentences`), when its prose cites no fact of the family: at the end of its Personal life section where it
 * has one (the page's sections are a closed set, so no other heading is added), else as that section at its end.
 */
function withFamilySection(
  article: string,
  derived: { readonly lead: string; readonly sections: readonly { readonly title: string; readonly text: string }[] },
  ties: readonly FamilyTie[],
  person: string | undefined,
): string {
  const refs = new Set(ties.map((tie) => `n${tie.ref}`));
  const prose = [derived.lead, ...derived.sections.map((each) => each.text)].join("\n");
  const sentences = citationsIn(prose).some((ref) => refs.has(ref)) ? undefined : familySentences(ties, person);
  if (sentences === undefined) {
    return article;
  }
  const lines = article.trimEnd().split("\n");
  const heading = lines.findIndex(
    (line) =>
      FAMILY_SECTIONS.has(
        line
          .replace(/^\s{0,3}#{1,6}\s+/u, "")
          .trim()
          .toLowerCase(),
      ) && /^\s{0,3}#{1,6}\s/u.test(line),
  );
  if (heading < 0) {
    const added = `${article.trimEnd()}\n\n## ${FAMILY_SECTION_TITLE}\n\n${sentences}\n`;
    return deriveArticle(added).ok ? added : article;
  }
  const next = lines.findIndex((line, at) => at > heading && /^\s{0,3}#{1,6}\s/u.test(line));
  const end = next < 0 ? lines.length : next;
  const merged = [...lines.slice(0, end), ...(lines[end - 1]?.trim() === "" ? [] : [""]), sentences, ...(next < 0 ? [] : [""]), ...lines.slice(end)].join("\n");
  const added = `${merged.trimEnd()}\n`;
  return deriveArticle(added).ok ? added : article;
}
