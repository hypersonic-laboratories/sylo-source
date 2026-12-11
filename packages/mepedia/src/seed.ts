// The pages every person starts with: their own, their Sylo's, and the reference page (what Sylo is, the pod a section of it: `seed-guide.ts`).
//
// The person's page is the subject `you` (address `person/you`); your Sylo's page is the subject `Your Sylo` (a concept, so
// `concept/your-sylo`) under a label that never changes. Both are found by that address, never by a name, and what a reader shows as the
// page's title ("Jack", "Max") is worked out when it is drawn, from the profile (`pageTitleFor`). The notes they start from keep no name
// (they say "you" and "your Sylo", as every note does), but the two articles are written as an encyclopedia writes: in the third person, a lead
// that says what the subject is, the person and their Sylo by name. A rename is therefore a new article, which the edge writes again while the
// page is still the seed's own (`apps/edge/src/mepedia-seed.ts`).

import { formatAddress, slugify } from "./address.ts";
import { composeArticle } from "./article.ts";
import { formatDate } from "./infobox.ts";
import { escapeLiterals, expandNames, isPlainSyloName, SYLO_TOKEN, USER_TOKEN } from "./names.ts";
import { inThirdPerson } from "./person-voice.ts";
import { LEGACY_PRODUCT_GUIDE, SYLO_GUIDE } from "./seed-guide.ts";

/** The label under which notes name your Sylo: never its given name, so that the given name can change. */
export const SYLO_SUBJECT = { name: "Your Sylo", kind: "concept" } as const;
/** Your Sylo's page, by address. */
export const SYLO_PAGE_ADDRESS = formatAddress({ type: SYLO_SUBJECT.kind, slug: slugify(SYLO_SUBJECT.name) });
/** The person's own page, by address (the store's `YOU_PAGE_ADDRESS`). */
export const YOU_PAGE_ADDRESS = "person/you";
/** The page that says what a Sylo is: every Sylo's page links to it. */
export const SYLO_GUIDE_ADDRESS = SYLO_GUIDE.address;
/** How much the seed's own notes matter, in hundredths: the person and their Sylo are the top of everything Mepedia knows. */
export const SEED_NOTE_IMPORTANCE = 1;
/** How much the person's own page and their Sylo's matter, a whole percent, whatever the notes they cite say: the most, as it is for the wire's scale. */
export const OWN_PAGE_IMPORTANCE = 100;
/** Where the seed's own notes (the person's and their Sylo's) say they were learned: not a chat, but the setting up. */
export const SEED_SOURCE = { kind: "document", key: "sylo-setup", title: "Setting up your Sylo" } as const;
/**
 * The names the articles are written with: the person's (when they have given one) and their Sylo's. With `tokens`, each name given stands as its
 * token (`{user}`, `{sylo}`; `@sylo/mepedia/names`) where the template puts it: the same article, the same words around them, which the store keeps in
 * place of the names so that a rename changes the page. The tokens come from the template alone, never from looking for a name in words.
 */
export interface SeedNames {
  readonly person?: string | undefined;
  readonly sylo?: string | undefined;
  readonly tokens?: boolean | undefined;
}

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** `2026-10-20` as "Oct 20, 2026", the one way Mepedia writes a day (`formatDate`); undefined for anything that isn't a day of the calendar. */
export function dayWords(day: string): string | undefined {
  const [y, m, d] = day.split("-");
  if (!DAY.test(day) || y === undefined || m === undefined || d === undefined) {
    return undefined;
  }
  const [year, month, date] = [Number(y), Number(m), Number(d)];
  if (month < 1 || month > 12 || date < 1 || date > new Date(Date.UTC(year, month, 0)).getUTCDate()) {
    return undefined;
  }
  return formatDate({ year, month, day: date });
}

/**
 * The notes the two pages start from. The dated ones are there only when the day the person started is known: a person who began before the
 * account kept that day is told nothing about it, never a day that is only today.
 */
export interface SeedNotes {
  /** About no one: the person's own. */
  readonly you: { readonly started?: string; readonly role: string };
  /** About `SYLO_SUBJECT`. */
  readonly sylo: { readonly hatched?: string; readonly role: string; readonly named: string };
}

/** The ids the notes of `SeedNotes` were kept under; a dated note has one only when it was made. */
export interface SeedIds {
  /** `named` is your Sylo's note that the person named it and chose its look: the person's page says it too, once that note is kept. */
  readonly you: { readonly started?: number; readonly role: number; readonly named?: number };
  readonly sylo: { readonly hatched?: number; readonly role: number; readonly named: number };
}

/** The person's own starter notes as the store keeps them: the person and their Sylo as tokens, so a rename reaches them. Code writes these, never a model. */
export function seedYouTokens(day: string | undefined): SeedNotes["you"] | undefined {
  const long = day === undefined ? undefined : dayWords(day);
  if (day !== undefined && long === undefined) {
    return undefined;
  }
  return {
    ...(long === undefined ? {} : { started: `${USER_TOKEN} started using ${SYLO_TOKEN} on ${escapeLiterals(long)}.` }),
    role: `${USER_TOKEN} is the main user of ${SYLO_TOKEN}.`,
  };
}

/**
 * The words of the seed notes for the person's day `day` (`YYYY-MM-DD`), none dated for no day, or undefined for a day that isn't one. Said of
 * the person by `person`, their name, and in lab (`lab`) their own notes are the tokens of `seedYouTokens` read with `person` and `sylo`, as every lab fact is; the Sylo's own notes are said of the person
 * by name (`inThirdPerson`), to them ("you") while they have given none.
 */
export function seedNotes(day: string | undefined, person?: string, sylo?: string, lab = false): SeedNotes | undefined {
  const long = day === undefined ? undefined : dayWords(day);
  if (day !== undefined && long === undefined) {
    return undefined;
  }
  const name = plainName(person, "");
  const said = (text: string) => inThirdPerson(text, name);
  return {
    you: lab
      ? (Object.fromEntries(Object.entries(seedYouTokens(day) ?? {}).map(([key, text]) => [key, expandNames(text, { person, sylo })])) as SeedNotes["you"])
      : {
          ...(long === undefined ? {} : { started: said(`You started your Sylo on ${long}.`) }),
          role: said("You are the main user of your Sylo, and the subject of this Mepedia."),
        },
    sylo: {
      ...(long === undefined ? {} : { hatched: said(`Your Sylo hatched on ${long}.`) }),
      role:
        name === ""
          ? "Your primary Sylo is the one you text to take care of life admin for you."
          : `${name}'s primary Sylo is the one ${name} texts to take care of life admin.`,
      named: said("You named your Sylo and chose how it looks."),
    },
  };
}

const cite = (id: number) => `[^n${id}]`;

/** A name as the prose carries it: one line, no markup an article would read as a link or a footnote; the fallback for none. */
function plainName(name: string | undefined, fallback: string): string {
  const clean = (name ?? "")
    .replace(/[\p{Cc}[\]^|*_`<>!?]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return clean === "" ? fallback : clean;
}

/** Whether a Sylo goes by the word "Sylo" itself (or by none), which its article then does not repeat as the kind of thing it is. */
function isPlainSylo(name: string): boolean {
  return /^(?:(?:the|their|this|your|my)\s+)?sylo$/iu.test(name);
}

/** How an article names the person: by name, else "the main user" (never "you", which an encyclopedia does not write); and as a sentence's first words. */
function personWords(names: SeedNames): { readonly named: boolean; readonly inside: string; readonly start: string } {
  const name = plainName(names.person, "");
  if (name === "") {
    return { named: false, inside: "the main user", start: "The owner" };
  }
  const said = names.tokens === true ? USER_TOKEN : name;
  return { named: true, inside: said, start: said };
}

/** The words that stand for the Sylo's name in the prose: the name, or its token. `name` is the name as plain words, for the choices that follow the name itself. */
function syloWords(names: SeedNames, fallback: string): { readonly name: string; readonly said: string } {
  const name = plainName(names.sylo, fallback);
  return { name, said: names.tokens === true && plainName(names.sylo, "") !== "" ? SYLO_TOKEN : name };
}

/** A day in words as a template carries it: not a name, so no part of it may read as a token. */
function whenWords(long: string | undefined, names: SeedNames): string {
  return names.tokens === true ? escapeLiterals(long ?? "") : (long ?? "");
}

/**
 * The person's article: facts first, then a lead that says who they are to this Sylo, each sentence citing the note it says. `ids` are the notes
 * `seedNotes().you` kept; `names` the person's name and their Sylo's, which an article uses in the third person, as every article does.
 */
export function youArticle(day: string | undefined, ids: SeedIds["you"], names: SeedNames = {}): string | undefined {
  const long = day === undefined ? undefined : dayWords(day);
  if (day !== undefined && long === undefined) {
    return undefined;
  }
  const dated = day !== undefined && ids.started !== undefined;
  const person = personWords(names);
  const { name, said: sylo } = syloWords(names, "their Sylo");
  const when = whenWords(long, names);
  // a Sylo that goes by "Sylo" is not described as "Sylo, a Sylo"
  const kind = isPlainSylo(name) ? "" : `, a [[${SYLO_GUIDE_ADDRESS}|Sylo]],`;
  return composeArticle(
    dated ? [`[fact member_since]: <${day} ${cite(ids.started)}>`] : [],
    `${person.start} is the main user of [[${SYLO_PAGE_ADDRESS}|${sylo}]]${kind} and the main subject of this Mepedia.${cite(ids.role)}${
      dated ? ` ${person.start} started using Sylo on ${when}.${cite(ids.started)}` : ""
    }${ids.named === undefined ? "" : ` ${person.start} ${isPlainSylo(name) ? "chose how their Sylo looks" : `named ${sylo} and chose how ${sylo} looks`}.${cite(ids.named)}`}`,
  );
}

/**
 * Your Sylo's article as the first revision of the seed wrote it, for an account whose role note still says "the first Sylo created" (the guide has not moved,
 * `GUIDE_MIGRATE`): it says what that note says, so the page keeps following a name until the move, and is the very text the account's page already holds.
 */
export function legacySyloArticle(day: string | undefined, ids: SeedIds["sylo"], names: SeedNames = {}): string | undefined {
  const long = day === undefined ? undefined : dayWords(day);
  if (day !== undefined && long === undefined) {
    return undefined;
  }
  const dated = day !== undefined && ids.hatched !== undefined;
  const { name, said: sylo } = syloWords(names, "This Sylo");
  const person = personWords(names);
  const when = whenWords(long, names);
  const named = isPlainSylo(name)
    ? `${dated ? `${sylo} hatched on ${when}, and ${person.inside}` : person.start} chose how it looks.`
    : `${dated ? `${sylo} hatched on ${when}, and ${person.inside}` : person.start} named ${sylo} and chose how ${sylo} looks.`;
  return composeArticle(
    [`[fact subject_connection]: <Works for ${person.inside} ${cite(ids.role)}>`, ...(dated ? [`[fact since]: <${day} ${cite(ids.hatched)}>`] : [])],
    `${
      isPlainSylo(name)
        ? `${sylo} is ${person.inside}'s first [[${LEGACY_PRODUCT_GUIDE.address}|Sylo]].`
        : `${sylo} is the first [[${LEGACY_PRODUCT_GUIDE.address}|Sylo]] ${person.inside} created.`
    }${cite(ids.role)} ${person.start} texts ${sylo} to take care of life admin.${cite(ids.role)} ${named}${cite(ids.named)}`,
  );
}

/**
 * Your Sylo's article, as the person's: `ids` are the notes `seedNotes().sylo` kept. It opens as an encyclopedia does, with what the subject is and
 * whose: "Max is Jack's primary Sylo", linking the person's page and the page that says what Sylo is.
 */
export function syloArticle(day: string | undefined, ids: SeedIds["sylo"], names: SeedNames = {}): string | undefined {
  const long = day === undefined ? undefined : dayWords(day);
  if (day !== undefined && long === undefined) {
    return undefined;
  }
  const dated = day !== undefined && ids.hatched !== undefined;
  const { name, said: sylo } = syloWords(names, "This Sylo");
  const person = personWords(names);
  const when = whenWords(long, names);
  const owner = `[[${YOU_PAGE_ADDRESS}|${person.inside}]]`;
  // a Sylo that goes by "Sylo" is not said to be named "Sylo": the person chose how it looks
  const named = isPlainSylo(name)
    ? `${dated ? `${sylo} hatched on ${when}, and ${person.inside}` : person.start} chose how it looks.`
    : `${dated ? `${sylo} hatched on ${when}, and ${person.inside}` : person.start} named ${sylo} and chose how ${sylo} looks.`;
  return composeArticle(
    [`[fact subject_connection]: <Works for ${person.inside} ${cite(ids.role)}>`, ...(dated ? [`[fact since]: <${day} ${cite(ids.hatched)}>`] : [])],
    `${sylo} is ${owner}'s primary [[${SYLO_GUIDE_ADDRESS}|Sylo]].${cite(ids.role)} ${person.start} texts ${sylo} to take care of life admin.${cite(ids.role)} ${named}${cite(ids.named)}`,
  );
}

/** What a page is titled where it is drawn: the person's name for theirs, your Sylo's for its own (never the bare word `Sylo`), else the title kept. */
export function pageTitleFor(page: { readonly address: string; readonly title: string }, names: { readonly person?: string; readonly sylo?: string }): string {
  if (page.address === YOU_PAGE_ADDRESS) {
    return names.person?.trim() || page.title;
  }
  if (page.address === SYLO_PAGE_ADDRESS) {
    // a Sylo that goes by the word "Sylo" keeps its page's own title: the page that says what Sylo is is the one titled `Sylo`
    return isPlainSyloName(names.sylo) ? page.title : (names.sylo?.trim() ?? page.title);
  }
  return page.title;
}

/** Words as drawn on your Sylo's page: where they speak of "Your Sylo" by its label, its given name stands (the label stays when it has none). */
export function withSyloName(words: string, sylo: string | undefined): string {
  const name = sylo?.trim();
  return name === undefined || name === "" ? words : words.replaceAll(SYLO_SUBJECT.name, () => name);
}
