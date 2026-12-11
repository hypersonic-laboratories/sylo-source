/**
 * The two pages that are yours, named as you and your Sylo are named now. Their pages hold no name (`@sylo/mepedia/seed` says why): the
 * person's is the page of `you`, and your Sylo's the page of the subject `Your Sylo`. Each is drawn under the name the profile holds, so a
 * renamed person or Sylo changes every title, row, link and card at once, with nothing on the pod to rewrite.
 *
 *   const names = useOwnNames();              // (./use-own-names) { person: "Jack", sylo: "Max" }; "" for one not given
 *   namedPages(pages, names)                  // the pages, the two of them under those names (the same list while the names stand)
 *   withOwnNames(words, page, names)          // a page's words where it speaks of "Your Sylo" by its label
 */
import { t } from "@lingui/core/macro";
import { fieldOf, formatValue } from "@sylo/mepedia/infobox";
import { isPlainSyloName } from "@sylo/mepedia/names";
import { SYLO_SUBJECT, withSyloName } from "@sylo/mepedia/seed";
import { LEGACY_PRODUCT_GUIDE, SYLO_GUIDE } from "@sylo/mepedia/seed-guide";
import { i18n } from "@/i18n";
import { dayWords } from "../things/time";
import { familyRows, type RelatedGroups } from "./family-box";
import type { PageEntry } from "./pages/source";
import type { WrittenBlock, WrittenBoxRow, WrittenRef, WrittenRun, WrittenView } from "./pages/written-view";
import { YOU } from "./types";
import { noteCount, SYLO_KIND, SYLO_LABEL, syloKindWord } from "./words";

export type OwnNames = { readonly person: string; readonly sylo: string };

/** What the person's own page draws from their Personal Info instead of from a fact: their birthday, as the details keep it (`YYYY-MM-DD` or `--MM-DD`). */
export type OwnDetails = {
  readonly birthday?: string | undefined;
  /** The page's connections (pages/view `linkedGroups`): a person's box names their family and household from them (./family-box). */
  readonly related?: RelatedGroups | undefined;
};

/** The person's page before they've said their name. */
export const youWord = () => t`You`;

/** Whether a page is your Sylo's own: the subject its seed notes name. */
export function isSyloPage(page: Pick<PageEntry, "kind" | "name" | "own">): boolean {
  return page.own === "sylo" || (page.kind === SYLO_SUBJECT.kind && page.name === SYLO_SUBJECT.name);
}

/** The page an earlier Mepedia made for what a Sylo is, under the bare name a person's own Sylo is drawn under: it is drawn under its title now. */
function isLegacyGuide(page: Pick<PageEntry, "kind" | "name" | "own">): boolean {
  return page.own === undefined && page.kind === LEGACY_PRODUCT_GUIDE.kind && page.name === LEGACY_PRODUCT_GUIDE.name;
}

// the language is part of the key: the person's page is named "You" in it
const named = new WeakMap<readonly PageEntry[], { names: OwnNames; locale: string; pages: readonly PageEntry[] }>();

/** `pages` with the person's page and your Sylo's under their given names. The same list for the same list and names. */
export function namedPages(pages: readonly PageEntry[], names: OwnNames): readonly PageEntry[] {
  const known = named.get(pages);
  if (known?.names.person === names.person && known.names.sylo === names.sylo && known.locale === i18n.locale) return known.pages;
  let changed = false;
  const out = pages.map((page): PageEntry => {
    const name =
      page.id === YOU
        ? names.person || youWord()
        : isSyloPage(page) && names.sylo !== "" && !isPlainSyloName(names.sylo)
          ? names.sylo
          : isLegacyGuide(page)
            ? SYLO_GUIDE.subject.name
            : page.name;
    if (name === page.name && (page.own !== undefined || !isSyloPage(page))) return page;
    changed = true;
    if (!isSyloPage(page)) return { ...page, name };
    // its facts speak of "Your Sylo" by the label they're kept under: as drawn, by its name
    const lines = names.sylo === "" ? page.lines : page.lines.map((line) => ({ ...line, text: withSyloName(line.text, names.sylo) }));
    // it is listed among the people, as the one who works for you; its second line says what it is (its kind, "Sylo"), as other rows say theirs,
    // since the name is already the row's title and more Sylos may follow
    const kept = [SYLO_KIND, SYLO_LABEL].find((word) => page.second.startsWith(word));
    const second = kept === undefined ? page.second : `${syloKindWord(name)}${page.second.slice(kept.length)}`;
    // (and its article's lead, which the desktop's overview in brief quotes)
    const lead =
      names.sylo === "" || page.lead === undefined ? page.lead : page.lead.map((sentence) => ({ ...sentence, text: withSyloName(sentence.text, names.sylo) }));
    return {
      ...page,
      kind: "person" as const,
      name,
      lines,
      second,
      preview: withSyloName(page.preview, names.sylo),
      ...(lead === undefined ? {} : { lead }),
      own: "sylo" as const,
    };
  });
  const result = changed ? out : pages;
  named.set(pages, { names, locale: i18n.locale, pages: result });
  return result;
}

/** A page's words as drawn: on your Sylo's page, its label reads as its name. */
export function withOwnNames(words: string, page: Pick<PageEntry, "kind" | "name" | "own">, names: OwnNames): string {
  return isSyloPage(page) ? withSyloName(words, names.sylo) : words;
}

const mapRuns = (runs: WrittenRun[], words: (text: string) => string): WrittenRun[] => runs.map((run) => ({ ...run, text: words(run.text) }));
const mapBlock = (block: WrittenBlock, words: (text: string) => string): WrittenBlock =>
  block.kind === "code" ? block : { ...block, runs: mapRuns(block.runs, words) };
const mapRef = (ref: WrittenRef, words: (text: string) => string): WrittenRef => ({
  ...ref,
  words: words(ref.words),
  pieces: ref.pieces.map(words),
  label: words(ref.label),
  ...(ref.detail === undefined ? {} : { detail: words(ref.detail) }),
  ...(ref.hint === undefined ? {} : { hint: words(ref.hint) }),
});
const mapRow = (row: WrittenBoxRow, words: (text: string) => string): WrittenBoxRow => ({ ...row, runs: mapRuns(row.runs, words), said: words(row.said) });

/** A written article as drawn: on your Sylo's page, "Your Sylo" in its words is its given name. Any other page's is as it is. */
export function ownedView(view: WrittenView | undefined, page: Pick<PageEntry, "kind" | "name" | "own">, names: OwnNames): WrittenView | undefined {
  if (view === undefined || !isSyloPage(page) || names.sylo === "") return view;
  const words = (text: string) => withSyloName(text, names.sylo);
  return {
    ...view,
    lead: view.lead.map((block) => mapBlock(block, words)),
    sections: view.sections.map((section) => ({ ...section, blocks: section.blocks.map((block) => mapBlock(block, words)) })),
    ...(view.box === undefined
      ? {}
      : { box: { ...view.box, rows: view.box.rows.map((row) => mapRow(row, words)), hidden: view.box.hidden.map((row) => mapRow(row, words)) } }),
    // the references quote the notes the article cites, and those say "Your Sylo" by its label as well
    ...(view.refs === undefined
      ? {}
      : {
          refs: {
            ...view.refs,
            rows: view.refs.rows.map((ref) => mapRef(ref, words)),
            groups: view.refs.groups.map((group) => ({ ...group, rows: group.rows.map((ref) => mapRef(ref, words)) })),
          },
        }),
  };
}

const plainRow = (key: string, label: string, text: string): WrittenBoxRow => ({
  key,
  label,
  runs: [{ text }],
  cites: [],
  callout: false,
  said: `${label}. ${text}`,
});

/**
 * A page's box, whatever it holds of its own: the rows its article states and, where it states none, what is known of the page, so no page has
 * an empty box. The person's page and your Sylo's keep a Name row (worked out as drawn, so a rename shows at once) only when the heading above
 * the box is not already that name.
 */
export function boxOf(
  page: PageEntry,
  view: WrittenView | undefined,
  names: OwnNames,
  now: number,
  heading: string,
  details: OwnDetails = {},
): NonNullable<WrittenView["box"]> {
  const own = ownedView(view, page, names)?.box ?? { title: t`At a glance`, rows: [], hidden: [] };
  const given = page.id === YOU ? names.person : isSyloPage(page) ? names.sylo : "";
  const name = given === heading ? "" : given;
  // the article is third person, so the person's "With your Sylo since" is said of them by name
  const since = (row: WrittenBoxRow): WrittenBoxRow => {
    if (page.id !== YOU || names.person === "" || row.key !== "member_since") return row;
    const person = names.person;
    const label = t`${person}’s Sylo since`;
    return { ...row, label, said: row.said.replace(row.label, label) };
  };
  // the person's birthday lives in Personal Info alone (rule 832): their page draws it from there, unless an article states one
  const birthday =
    page.id === YOU && details.birthday !== undefined && !own.rows.some((row) => row.key === "birthday")
      ? [plainRow("birthday", t`Birthday`, formatValue(fieldOf("you", "birthday"), details.birthday, now))]
      : [];
  // a person's family and household, each a link to their page, where the article doesn't state them
  const stated = new Set([...own.rows, ...own.hidden].map((row) => row.key));
  const called = (other: PageEntry) => (other.id === YOU ? names.person || youWord() : isSyloPage(other) && names.sylo !== "" ? names.sylo : other.name);
  const family = details.related === undefined ? [] : familyRows(page, details.related, called, (key) => stated.has(key));
  const rows = [...(name === "" ? [] : [plainRow("name", t`Name`, name)]), ...birthday, ...own.rows.map(since), ...family];
  const facts = page.lines.length;
  if (rows.length === 0) {
    if (facts > 0) rows.push(plainRow("facts", t`Facts`, noteCount(facts)));
    if (page.at > 0) rows.push(plainRow("noted", t`Last noted`, dayWords(page.at, now)));
  } else if (page.id === YOU && facts > 0 && !stated.has("facts")) {
    // the person's own page always says how much it holds, however few rows its article states
    rows.push(plainRow("facts", t`Facts`, noteCount(facts)));
  }
  return { ...own, rows };
}
