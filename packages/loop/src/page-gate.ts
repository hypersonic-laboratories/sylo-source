// The one gate every change of a page goes through, whichever store keeps it: both stores call these functions inside the transaction that
// writes, with what they read in that transaction, and keep exactly what they answer. Nothing else writes a page, except the forget cascade
// at the end of this file, which only takes away.
//
// What a write must be (the rules, each with its refusal code):
//
// - Text: the article is text (no control character but a line break or a tab, no half of a surrogate pair), not empty, at most
//   `ARTICLE_MAX_BYTES` UTF-8 bytes (`article_not_text`, `article_empty`, `article_too_large`), and it parses (`article_unparsed`, with the
//   line). It is kept canonical, as `deriveArticle` writes it.
// - Citations: every `[^ref]` is spelled exactly so, and `ref` is `n<id>`, a note of this store by its id, or `t<seq>`, a message of the
//   person's in the main thread by its seq (`citation_malformed`). Spellings the grammar doesn't read as citations but the forget cascade
//   cuts as one (`[ ^n4 ]`, `[^N4]`) are refused, so what the gate checks is what forgetting cuts. Each resolves, in the same transaction,
//   to a note kept now or such a message (`citation_unknown`). A note the write newly cites on this page names the page's subject, compared
//   by `subjectKey` (or by a shorter name of it, a whole-word prefix: "Desmond" for "Desmond Aliyev"); on the person's own page, it names no subject, or the person wrote it, or its words state something of the person (it opens "You" or "Your", or says a thing is theirs: `ofPerson`; `citation_foreign` otherwise). A citation the page had
//   before was checked when it came, so a later edit of that note's subjects doesn't lock the page.
//   A sensitive note is never newly cited by anyone but the person's own edit (`citation_foreign`): a sensitive fact is never in prose. A write
//   that names the notes it was written from (`PageWriter.writtenFrom`, a pass's) is refused when one is gone, sensitive now or worded otherwise
//   than its writer read it (`citation_unknown`, with the ref): a correction made while the article was written is never undone.
// - What your Sylo or an import adds (rows and blocks of prose not in the article before): each cites a source (`uncited`), since an uncited
//   sentence leans on nothing and no forgetting would ever cut it, and a heading it adds stands over something cited; and on a person's or a
//   pet's page, none states something personal of somebody else (`foreign_subject`). Out of the person's own turn, what is added cites no
//   message (`citation_foreign`, with the `t` ref): a message carries no subject to check. The person's own words are theirs to write.
// - The person's setting for what your Sylo keeps: with remembering off your Sylo writes no page (`remember_off`); words your Sylo or an
//   import adds that match a left-out topic are refused (`left_out`), the title of a page they make among them; a setting that can't be
//   read refuses both (`keeping_unavailable`). The person's own words are kept whatever they say, as their notes are.
// - Web sources (`[web w<n>]` rows, cited `[^w<n>]`): only on a page of a kind anyone may look up (`WEB_SOURCE_KINDS`), only by blocks of
//   prose in its `## About` section that cite nothing else, and only beside something of the person's own (a note or a message cited) unless
//   the person writes it (`citation_malformed`, with the line); every `[^w<n>]` names a source of the article. What your Sylo or an import
//   adds that cites a web source, or a source it adds, is one it read for this very write (`PageWriter.web`, by address), and only in the
//   person's own turn or the About pass's write of the page it was elected for (`PageWriter.aboutAsked`, an asked page or a public one; no other pass or import cites the web): else `uncited`, with the line, since a source it never read supports nothing. Codes and lines only: the wire carries no `w` ref.
// - Pins: a write of the person's, or of your Sylo's in their own live turn, pins each claim it changes (a fact, a link, the lead or a `##`
//   section, set, changed or taken away), at most `MAX_PAGE_PINS` (`too_many_pins`). Any other write is held to them: a pinned fact or link
//   keeps what the article said, a claim the person took away stays away, and a pinned section keeps its words, though more may be written
//   after them. Each place held is counted on the page and handed back once (`PageConflict`); nothing of what was proposed is kept.

import { formatAddress, parseAddress, slugify } from "@sylo/mepedia/address";
import {
  ABOUT_SECTION_TITLE,
  composeArticle,
  deriveArticle,
  type Fact,
  type Link,
  parseArticle,
  rowsOf,
  WEB_SOURCE_KINDS,
  type WebSource,
  wikilinksIn,
} from "@sylo/mepedia/article";
import { isListKind } from "@sylo/mepedia/fact-keys";
import { ARTICLE_MAX_BYTES, articleSize, SLUG_MAX_LENGTH } from "@sylo/mepedia/limits";
import { OWN_PAGE_IMPORTANCE, SYLO_PAGE_ADDRESS } from "@sylo/mepedia/seed";
import { citationsIn, splitSentences, withoutCitations } from "@sylo/mepedia/sentences";
import { forgetCitation } from "@sylo/mepedia/write";
import { leftOutBy } from "@sylo/protocol/client/keeping";
import { checkLocked } from "./page-lock.ts";
import {
  type KeepingRead,
  MAX_PAGE_PINS,
  MAX_PAGES,
  type Note,
  type NoteAuthor,
  type NoteSubject,
  noteAuthors,
  type Page,
  type PageConflict,
  PageRefused,
  type PageRemoval,
  type PageSubject,
  type PageTarget,
  type PageWrite,
  type PageWriter,
  readAbout,
  type SubjectInUse,
  subjectKey,
  YOU_PAGE_ADDRESS,
  YOU_PAGE_TITLE,
} from "./store.ts";

/** What a citation names: a note by its id, or one of the person's messages by its seq. */
const REF = /^([nt])([1-9][0-9]{0,14})$/;
/** A citation of one of the article's own web sources. */
const WEB_REF = /^w[1-9][0-9]{0,2}$/;
/** A citation as the forget cascade finds one, spelled loosely or not (`forget.ts` in `@sylo/mepedia`). */
const LOOSE_CITATION = /\[\s*\^\s*([^[\]\s]+)\s*\]/g;
/** What an article never holds: a control character but a line break or a tab. */
const NOT_TEXT = new RegExp(
  `[${[
    [0x00, 0x08],
    [0x0b, 0x1f],
    [0x7f, 0x9f],
  ]
    .map(([from, to]) => `\\u{${(from ?? 0).toString(16)}}-\\u{${(to ?? 0).toString(16)}}`)
    .join("")}]`,
  "u",
);
/** The longest pin key kept, in code points: a longer section title is pinned by its first ones. */
const PIN_KEY_MAX = 160;

/**
 * What the gate reads of a kept note: who wrote it, who it is about, when its words last changed, whether it is sensitive, what it weighs, and
 * whether its words state something of the person themselves: all of them (`ofPerson`, `isWhollyOfPerson`: "Your company is Lumen"), which
 * any writer of the person's own page may cite whoever else the note names, or a part (`tiedToPerson`, `isOfPerson`: "Your company is Lumen.
 * Tom, who works there, is in hospital."), which only the article pass that read that part alone may cite there. Never the words.
 */
export type GateNote = Pick<Note, "by" | "about" | "changed" | "sensitive" | "importance" | "faded" | "outside"> & {
  readonly ofPerson?: true;
  readonly tiedToPerson?: true;
};

/** What a store reads for the gate, in the transaction that writes. */
export interface PageRoom {
  /**
   * Every page kept now by its id, address and title: what finding a subject's page and a free address needs. A store may answer from what it
   * holds of each page while that stands for the page as kept, so a write to a subject's page opens no other page.
   */
  readonly identities: () => readonly Pick<Page, "id" | "address" | "title">[];
  /** One page kept now, opened; undefined for none. */
  readonly page: (id: string) => Page | undefined;
  /** How many pages are kept, with nothing opened. */
  readonly count: () => number;
  /** The subjects the kept notes name, by `subjectKey`: one spelling and kind each. */
  readonly named: () => ReadonlyMap<string, SubjectInUse>;
  /**
   * A note kept now, by its id: who wrote it, who it is about, when its words last changed, and whether it is sensitive; undefined for one
   * removed or never kept.
   */
  readonly note: (id: number) => GateNote | undefined;
  /** Whether `seq` is a message of the person's in the main thread. */
  readonly message: (seq: number) => boolean;
  /** The person's setting for what your Sylo keeps, as it is now. */
  readonly keeping: () => KeepingRead;
  /** A new page's id. */
  readonly newId: () => string;
}

/** What a store does after a write: keep `page` (made new, or written over the one before), or nothing, or answer `changed` or `gone`. */
export type PagePlan =
  | { readonly outcome: "write"; readonly page: Page; readonly made: boolean; readonly answer: PageWrite & { readonly outcome: "done" } }
  | { readonly outcome: "answer"; readonly answer: PageWrite };

/** What a store does for a removal: remove `page`, or answer. */
export type PageRemovalPlan = { readonly outcome: "remove"; readonly page: Page } | { readonly outcome: "answer"; readonly answer: PageRemoval };

/** Whether the writer's word is the person's: their own, or your Sylo's in their own live turn. */
function isTheirs(writer: { readonly by: NoteAuthor; readonly ownersTurn: boolean }): boolean {
  return writer.by === "you" || (writer.by === "sylo" && writer.ownersTurn);
}

function checkedWriter(writer: PageWriter): GateWriter {
  const by = noteAuthors.find((each) => each === writer.by);
  if (by === undefined) {
    throw new PageRefused("bad_author");
  }
  const web = Array.isArray(writer.web) ? writer.web.filter((url): url is string => typeof url === "string") : undefined;
  const names = Array.isArray(writer.names)
    ? writer.names.filter((name): name is string => typeof name === "string" && name.trim() !== "" && name.length <= YOU_NAME_MAX).slice(0, YOU_NAMES_MAX)
    : undefined;
  const writtenFrom = Array.isArray(writer.writtenFrom) ? writer.writtenFrom.filter(isNoteAsRead) : undefined;
  return {
    by,
    ownersTurn: by === "sylo" && writer.ownersTurn === true,
    ...(by === "sylo" && typeof writer.aboutAsked === "string" ? { aboutAsked: writer.aboutAsked } : {}),
    ...(web === undefined ? {} : { web }),
    ...(names === undefined ? {} : { names }),
    ...(writtenFrom === undefined ? {} : { writtenFrom }),
  };
}

function isNoteAsRead(value: unknown): value is { readonly id: number; readonly changed?: number } {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const { id, changed } = value as { id?: unknown; changed?: unknown };
  return Number.isSafeInteger(id) && (changed === undefined || Number.isSafeInteger(changed));
}

/**
 * Refuses a write made from notes that moved since its writer read them: one gone, one sensitive now, or one whose words changed (a correction
 * made while a pass's call went). `citation_unknown` with its ref, as for a note no longer kept: the words the writer read are not.
 */
function checkWrittenFrom(writer: GateWriter, note: PageRoom["note"]): void {
  for (const read of writer.writtenFrom ?? []) {
    const now = note(read.id);
    if (now === undefined || now.sensitive === true || now.changed !== read.changed) {
      throw new PageRefused("citation_unknown", { ref: `n${read.id}` });
    }
  }
}

/** A writer as the gate holds it: who, whether it is the person's own turn, and the web addresses read for this write, if any. */
export interface GateWriter {
  readonly by: NoteAuthor;
  readonly ownersTurn: boolean;
  /** The address of the page whose About the person asked for, written by your Sylo out of their turn. */
  readonly aboutAsked?: string;
  readonly web?: readonly string[];
  /** What the person is called: the words that name the subject on their own page, besides "you" and "I". */
  readonly names?: readonly string[];
  /** The notes the article was written from, with when their words last changed as read (`PageWriter.writtenFrom`). */
  readonly writtenFrom?: readonly { readonly id: number; readonly changed?: number }[];
}

/** A subject as a store takes one: the person, or one subject a note could name, checked as a note's are. */
function checkedSubject(subject: PageSubject): PageSubject {
  if (subject === "you") {
    return subject;
  }
  // Read as a note's subject is: exactly what `checkedAbout` keeps, or nothing.
  const [checked] = readAbout([subject]) ?? [];
  if (checked === undefined) {
    throw new PageRefused("subject_malformed");
  }
  return checked;
}

/** Whether a page is the person's own. */
export function isYouPage(page: Pick<Page, "address">): boolean {
  return page.address === YOU_PAGE_ADDRESS;
}

/** Which subject a page is, as `subjectKey` tells subjects apart; the person's page has a key no subject's name can have. */
export function pageKey(page: Pick<Page, "address" | "title">): string {
  return isYouPage(page) ? "\u0000you" : subjectKey(page.title);
}

/** Who a page is about: the person, or the subject its title and address type say. */
export function pageSubject(page: Pick<Page, "address" | "title">): PageSubject {
  const address = parseAddress(page.address);
  return isYouPage(page) || address === undefined ? "you" : { name: page.title, kind: address.type };
}

/**
 * The address a new page of `kind` for `name` takes: `kind/slug`, or when another page holds it (or it is the person's own), the slug with
 * the lowest of `-2`, `-3` and on that none holds, cut so the whole slug stays within `SLUG_MAX_LENGTH`. So the first page for a slug keeps
 * it, and a second subject whose name folds the same (`José` and `Jose`) gets `-2`: the same answer for the same pages, every time.
 */
export function addressFor(kind: string, name: string, taken: ReadonlySet<string>): string {
  const base = slugify(name);
  for (let suffix = 1; ; suffix++) {
    const tail = suffix === 1 ? "" : `-${suffix}`;
    const slug = suffix === 1 ? base : `${base.slice(0, SLUG_MAX_LENGTH - tail.length).replace(/-+$/, "")}${tail}`;
    const address = `${kind}/${slug}`;
    if (address !== YOU_PAGE_ADDRESS && !taken.has(address)) {
      return address;
    }
  }
}

/**
 * What a subject's spelling and kind are as the kept notes name it: a page is made only for a subject a kept note names, or for the
 * person. The person's page is `person/you`, titled `You`.
 */
function newPageIdentity(subject: PageSubject, named: ReadonlyMap<string, SubjectInUse>, taken: ReadonlySet<string>): Pick<Page, "address" | "title"> {
  if (subject === "you") {
    return { address: YOU_PAGE_ADDRESS, title: YOU_PAGE_TITLE };
  }
  const held = named.get(subjectKey(subject.name));
  if (held === undefined) {
    throw new PageRefused("subject_unknown");
  }
  return { address: addressFor(held.kind, held.name, taken), title: held.name };
}

/**
 * Plans a write: finds the page `target` names, checks the version, runs the gate, and answers what to keep. Throws `PageRefused`.
 */
/** The page a write is for, as it is, or what a new one's address and title are; or the answer when there is nothing to write. */
function targetOf(
  room: PageRoom,
  target: PageTarget,
  expectedVersion: number,
): { readonly current: Page | undefined; readonly identity: Pick<Page, "address" | "title"> } | PageWrite {
  let current: Page | undefined;
  if ("id" in target) {
    current = room.page(target.id);
  } else {
    const subject = checkedSubject(target.subject);
    const identities = room.identities();
    const key = subject === "you" ? "\u0000you" : subjectKey(subject.name);
    const found = identities.find((each) => pageKey(each) === key);
    current = found === undefined ? undefined : room.page(found.id);
    if (current === undefined && expectedVersion === 0) {
      return { current, identity: newPageIdentity(subject, room.named(), new Set(identities.map((each) => each.address))) };
    }
  }
  if (current === undefined) {
    return { outcome: "gone" };
  }
  return current.version === expectedVersion ? { current, identity: current } : { outcome: "changed", page: current };
}

export function planPageWrite(room: PageRoom, target: PageTarget, article: string, expectedVersion: number, writer: PageWriter, at: number): PagePlan {
  const who = checkedWriter(writer);
  const found = targetOf(room, target, expectedVersion);
  if ("outcome" in found) {
    return { outcome: "answer", answer: found };
  }
  const { current, identity } = found;
  checkWrittenFrom(who, room.note);
  checkLocked(identity.address, current, article, writer);
  const gated = gatePageWrite({
    article,
    writer: who,
    page: identity,
    current,
    note: room.note,
    message: room.message,
    keeping: room.keeping(),
  });
  // The same words and pins, and nothing held: nothing to keep. A write held to a pin is kept all the same, so the count holds it.
  if (current !== undefined && gated.article === current.article && samePins(gated.pins, current.pins) && gated.held.length === 0) {
    return { outcome: "answer", answer: { outcome: "done", page: current, held: gated.held, long: gated.long } };
  }
  if (current === undefined && room.count() >= MAX_PAGES) {
    throw new PageRefused("pages_full");
  }
  const written: Page = {
    id: current?.id ?? room.newId(),
    address: identity.address,
    title: identity.title,
    article: gated.article,
    version: (current?.version ?? 0) + 1,
    by: who.by,
    at,
    pins: gated.pins,
    conflicts: (current?.conflicts ?? 0) + gated.held.length,
    // Outside words in the writer's view, or in a note the article cites, or in the page before, mark it: sealed in this same write, never lifted.
    ...(writer.outside === true || current?.outside === true || [...citedNotes(gated.article)].some((id) => room.note(id)?.outside === true)
      ? { outside: true as const }
      : {}),
    // The person's setting of how much the page matters stays through every write.
    ...(current?.importanceBy === "you" && current.importance !== undefined ? { importance: current.importance, importanceBy: "you" as const } : {}),
  };
  return { outcome: "write", page: written, made: current === undefined, answer: { outcome: "done", page: written, held: gated.held, long: gated.long } };
}

/** Plans a removal: a page with pins is removed only on the person's word. */
export function planPageRemoval(room: PageRoom, id: string, expectedVersion: number, writer: PageWriter): PageRemovalPlan {
  const who = checkedWriter(writer);
  const page = room.page(id);
  if (page === undefined) {
    return { outcome: "answer", answer: { outcome: "gone" } };
  }
  if (page.version !== expectedVersion) {
    return { outcome: "answer", answer: { outcome: "changed", page } };
  }
  if (page.pins.length > 0 && !isTheirs(who)) {
    throw new PageRefused("pinned");
  }
  return { outcome: "remove", page };
}

function samePins(one: readonly string[], other: readonly string[]): boolean {
  return one.length === other.length && one.every((key, index) => key === other[index]);
}

/** What the gate is handed: the article proposed, who writes it, which page, the page before if any, and what the store reads. */
export interface PageGateInput {
  readonly article: string;
  readonly writer: GateWriter;
  readonly page: Pick<Page, "address" | "title">;
  readonly current?: Pick<Page, "article" | "pins"> | undefined;
  readonly note: PageRoom["note"];
  readonly message: PageRoom["message"];
  readonly keeping: KeepingRead;
}

/** What the gate lets through: the article to keep, canonical; the pins after; where it was held to them; whether it is long. */
export interface PageGated {
  readonly article: string;
  readonly pins: string[];
  readonly held: PageConflict[];
  readonly long: boolean;
}

/** The gate. Throws `PageRefused` for the first rule the write breaks; answers what may be kept. */
export function gatePageWrite(input: PageGateInput): PageGated {
  const { writer, page, current } = input;
  const theirs = isTheirs(writer);
  const proposed = input.article.replace(/\r\n?/g, "\n");
  // A string longer in code units than the limit in bytes is over it: a code unit is one byte at least.
  if (proposed.length > ARTICLE_MAX_BYTES || articleSize(proposed).tooLarge) {
    throw new PageRefused("article_too_large");
  }
  if (!proposed.isWellFormed() || NOT_TEXT.test(proposed)) {
    throw new PageRefused("article_not_text");
  }
  if (proposed.trim() === "") {
    throw new PageRefused("article_empty");
  }
  let article = canonical(proposed);
  checkCitationSpelling(article);
  checkKeeping(input.keeping, writer.by);
  const before = current?.article ?? "";
  let held: PageConflict[] = [];
  if (!theirs && current !== undefined && current.pins.length > 0) {
    ({ article, held } = holdToPins(article, before, current.pins));
  }
  checkSources(article, before, input, page);
  checkWeb(article, input.writer, page);
  checkAdded(input, before, article, theirs);
  const pins = theirs ? pinsAfter(before, article, current?.pins ?? []) : [...(current?.pins ?? [])];
  if (articleSize(article).tooLarge) {
    throw new PageRefused("article_too_large");
  }
  return { article, pins, held, long: articleSize(article).long };
}

/** What a write adds that isn't the person's own: messages cited only in their turn; cited, on the page's subject, and not left out. */
function checkAdded(input: PageGateInput, before: string, article: string, theirs: boolean): void {
  const { writer, page, current } = input;
  const { units, added } = addedUnits(before, article);
  if (!theirs) {
    checkNoMessages(added);
  }
  if (writer.by !== "you") {
    // Only the person, your Sylo in their own turn, or an About they asked for may bring the web in: no pass of its own cites it, whatever it read.
    checkWebRead(article, added, writer.ownersTurn || (writer.by === "sylo" && writer.aboutAsked === page.address) ? (writer.web ?? []) : []);
    checkCited(units, new Set(added));
    checkPartlyTheirs(added, before, input);
    checkSubject(added, page, writer.names);
    checkLeftOut(input.keeping, current === undefined ? page.title : undefined, added);
  }
}

/** The article as it is kept: canonical. Throws `article_unparsed`, with the first line refused. */
function canonical(article: string): string {
  const derived = deriveArticle(article);
  if (derived.canonical === null) {
    const refused = derived.problems.find((problem) => problem.kind === "refusal");
    throw new PageRefused("article_unparsed", refused === undefined ? {} : { line: refused.line });
  }
  return derived.canonical;
}

/** The 1-based line of the first occurrence of `index` in `text`. */
function lineAt(text: string, index: number): number {
  let line = 1;
  for (let at = 0; at < index; at++) {
    if (text.charCodeAt(at) === 10) {
      line++;
    }
  }
  return line;
}

/**
 * Every citation spelled exactly `[^n<id>]`, `[^t<seq>]` or `[^w<n>]`: anything the forget cascade would read as a citation, and isn't, is
 * refused.
 */
function checkCitationSpelling(article: string): void {
  for (const match of article.matchAll(LOOSE_CITATION)) {
    const ref = match[1] ?? "";
    if (match[0] !== `[^${ref}]` || !(REF.test(ref) || WEB_REF.test(ref))) {
      throw new PageRefused("citation_malformed", { line: lineAt(article, match.index) });
    }
  }
}

function checkKeeping(keeping: KeepingRead, by: NoteAuthor): void {
  if (by === "you") {
    return;
  }
  if (keeping.state === "unavailable") {
    throw new PageRefused("keeping_unavailable");
  }
  if (by === "sylo" && keeping.state === "set" && !keeping.keeping.remember) {
    throw new PageRefused("remember_off");
  }
}

function checkLeftOut(keeping: KeepingRead, title: string | undefined, added: readonly Unit[]): void {
  if (keeping.state !== "set") {
    return;
  }
  if (leftOutBy(keeping.keeping.leaveOut, [title, ...added.map((unit) => unit.text)])) {
    throw new PageRefused("left_out");
  }
}

/** The refs an article cites, every one of them, as the grammar reads them. */
function refsOf(article: string): Set<string> {
  return new Set(citationsIn(article));
}

function checkSources(article: string, before: string, input: PageGateInput, page: Pick<Page, "address" | "title">): void {
  const had = refsOf(before);
  const key = pageKey(page);
  const you = isYouPage(page);
  // A web source's citation names one of the article's own sources, which `checkWeb` holds.
  for (const ref of [...refsOf(article)].filter((each) => !WEB_REF.test(each))) {
    const [, kind, number] = ref.match(REF) ?? [];
    const id = Number(number);
    const note = kind === "n" ? input.note(id) : undefined;
    if (kind === "t" ? !input.message(id) : note === undefined) {
      throw new PageRefused("citation_unknown", { ref });
    }
    if (note !== undefined && !had.has(ref) && !mayCite(note, id, key, you, input.writer)) {
      throw new PageRefused("citation_foreign", { ref });
    }
    checkNotSensitive(note, input.writer.by, ref);
  }
}

/**
 * A sensitive fact is never in prose, so only the person's own edit may cite one: not your Sylo, in their turn or out of it, and not one
 * the page cited before, since a page that still holds the prose of a sensitive fact must not be kept by a writer that is not the person.
 */
function checkNotSensitive(note: Pick<Note, "sensitive"> | undefined, by: NoteAuthor, ref: string): void {
  if (note?.sensitive === true && by !== "you") {
    throw new PageRefused("citation_foreign", { ref });
  }
}

/**
 * A note the person's own page may cite: about nobody but them, written by them, or stating something of them (`GateNote.ofPerson`); or
 * one only part of which is theirs, for the pass written from it (`writtenFrom`), which was given that part alone (`personTie`).
 */
function isTheirNote(note: Pick<GateNote, "by" | "about" | "ofPerson" | "tiedToPerson">, id: number, writer: Pick<GateWriter, "writtenFrom">): boolean {
  if (note.about === undefined || note.by === "you" || note.ofPerson === true) {
    return true;
  }
  return note.tiedToPerson === true && writer.writtenFrom?.some((read) => read.id === id) === true;
}

/**
 * On the person's own page, a sentence a writer adds may cite a note only partly theirs (`tiedToPerson`) only when it is the pass written
 * from it, even where the page cited that note before: else a writer that read the whole note (a turn, an import) could add the rest of it,
 * somebody else's, under a citation the pass put there.
 */
function checkPartlyTheirs(added: readonly Unit[], before: string, input: PageGateInput): void {
  if (!isYouPage(input.page)) {
    return;
  }
  // by sentence: one the page had, kept as it was, is no addition, so a writer may add beside the pass's sentence
  const had = new Set(unitsOf(before).flatMap((unit) => splitSentences(unit.text).map((sentence) => sentence.trim())));
  const sentences = added.flatMap((unit) => splitSentences(unit.text).map((sentence) => sentence.trim())).filter((sentence) => !had.has(sentence));
  for (const ref of sentences.flatMap((sentence) => citationsIn(sentence))) {
    const [, kind, number] = ref.match(REF) ?? [];
    const id = Number(number);
    const note = kind === "n" ? input.note(id) : undefined;
    if (note?.tiedToPerson === true && !isTheirNote(note, id, input.writer)) {
      throw new PageRefused("citation_foreign", { ref });
    }
  }
}

/** Whether a note a write newly cites may be cited on this page: on the person's own, a note that is theirs; on any other, one that names its subject or that the pass was handed for it. */
function mayCite(note: Pick<GateNote, "by" | "about" | "ofPerson" | "tiedToPerson">, id: number, key: string, you: boolean, writer: GateWriter): boolean {
  return you ? isTheirNote(note, id, writer) : mayCiteForSubject(note, key) || handedTo(writer, id);
}

/**
 * Whether the pass that writes was handed this note as one of the page's own (`PageWriter.writtenFrom`). The desk hands a page the notes its election gave
 * it, and the election folds subjects ruled one thing under two spellings (`@sylo/loop/page-subjects`), so a note that names the other spelling is the page's
 * own all the same. A note outside that set is still foreign: the pass never read it for this page.
 */
function handedTo(writer: GateWriter, id: number): boolean {
  return writer.writtenFrom?.some((each) => each.id === id) === true;
}

function namesSubject(note: Pick<Note, "about">, key: string): boolean {
  return note.about?.some((subject) => subjectKey(subject.name) === key) === true;
}

/**
 * Whether a note a write newly cites may be cited on the page keyed `key`: it names the subject, or a shorter name of it that is a whole-word prefix of
 * the key ("Desmond" on the page of "Desmond Aliyev"), which the second writer's election (`mergedVariants`) reads as one subject. Only a new
 * citation is read this way; the forget cascade and the subject checks that follow an edit still read the key alone.
 */
function mayCiteForSubject(note: Pick<Note, "about">, key: string): boolean {
  return namesSubject(note, key) || note.about?.some((subject) => key.startsWith(`${subjectKey(subject.name)} `)) === true;
}

// ── Web sources ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Whether a page may cite the web: one of a kind anyone may look up, never the person's own. */
export function mayCiteWeb(page: Pick<Page, "address">): boolean {
  const type = parseAddress(page.address)?.type;
  return !isYouPage(page) && type !== undefined && WEB_SOURCE_KINDS.includes(type);
}

/** Each unit of an article with the `##` section it stands in, lower-cased (empty for the lead and the rows). */
function unitsInSections(article: string): { readonly unit: Unit; readonly section: string }[] {
  let section = "";
  return unitsOf(article).map((unit) => {
    if (unit.kind === "block" && headingLevel(unit) === 2) {
      section = unit.text
        .replace(/^ {0,3}##\s*/, "")
        .trim()
        .toLowerCase();
    }
    return { unit, section };
  });
}

/** The article's web sources by ref, as the grammar reads them. */
function sourcesOf(article: string): ReadonlyMap<string, WebSource> {
  return new Map(parseArticle(article).sources.map((source) => [source.ref, source]));
}

/**
 * Where a web source may be cited (every writer is held to it): in a block of the `## About` section that cites nothing else, on a page that
 * may cite the web, naming a source of the article; and, but in the person's own words, on a page that also cites something of theirs.
 */
function checkWeb(article: string, writer: GateWriter, page: Pick<Page, "address" | "title">): void {
  const sources = sourcesOf(article);
  const about = ABOUT_SECTION_TITLE.toLowerCase();
  let first: number | undefined;
  let personal = false;
  for (const { unit, section } of unitsInSections(article)) {
    const refs = citationsIn(unit.text);
    const web = refs.filter((ref) => WEB_REF.test(ref));
    personal ||= refs.some((ref) => REF.test(ref));
    if (web.length === 0) {
      continue;
    }
    first ??= unit.line;
    const placed = unit.kind === "block" && section === about && web.length === refs.length && mayCiteWeb(page);
    if (!placed || web.some((ref) => !sources.has(ref))) {
      throw new PageRefused("citation_malformed", { line: unit.line });
    }
  }
  if (first !== undefined && !personal && writer.by !== "you") {
    throw new PageRefused("citation_malformed", { line: first });
  }
}

/** What your Sylo or an import adds that leans on the web leans on a page it read for this write: each source it adds, and each it cites. */
function checkWebRead(article: string, added: readonly Unit[], read: readonly string[]): void {
  const sources = sourcesOf(article);
  const known = new Set(read);
  for (const unit of added) {
    const refs =
      unit.kind === "row" ? [unit.text.match(WEB_ROW_REF)?.[1] ?? ""].filter((ref) => ref !== "") : citationsIn(unit.text).filter((ref) => WEB_REF.test(ref));
    if (refs.some((ref) => !known.has(sources.get(ref)?.url ?? ""))) {
      throw new PageRefused("uncited", { line: unit.line });
    }
  }
}

// ── What a write adds ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A metadata row, or a block of prose (lines between blank lines, a fenced block whole), with the line it starts on. */
interface Unit {
  readonly kind: "row" | "block";
  readonly text: string;
  readonly line: number;
}

// Fences as `markdown.ts` in `@sylo/mepedia` reads them, which is not one of its exports: three or more backticks or tildes, indented at most
// three spaces, a backtick fence's info string holding no backtick, closed by a line of the same character at least as long.
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
const ROW_INTENT = /^\s*\[(?:fact|link|web)\s/i;
/** The ref a source's row is for. */
const WEB_ROW_REF = /^\[web (w[1-9][0-9]{0,2})\]:/;
const SECTION_HEADING = /^##\s+\S/;

/** Reads lines in order and says of each whether it is code: a fence's own lines, and what is between them. */
class Fences {
  #open: { readonly char: string; readonly length: number } | undefined;

  isCode(line: string): boolean {
    if (this.#open !== undefined) {
      const [, marker = ""] = line.match(FENCE_CLOSE) ?? [];
      if (marker.charAt(0) === this.#open.char && marker.length >= this.#open.length) {
        this.#open = undefined;
      }
      return true;
    }
    const [, marker = "", info = ""] = line.match(FENCE_OPEN) ?? [];
    if (marker === "" || (marker.startsWith("`") && info.includes("`"))) {
      return false;
    }
    this.#open = { char: marker.charAt(0), length: marker.length };
    return true;
  }
}

function unitsOf(article: string): Unit[] {
  const units: Unit[] = [];
  const fences = new Fences();
  let block: string[] = [];
  let start = 0;
  const flush = () => {
    if (block.length > 0) {
      units.push({ kind: "block", text: block.map((line) => line.trimEnd()).join("\n"), line: start + 1 });
      block = [];
    }
  };
  article.split("\n").forEach((line, index) => {
    if (fences.isCode(line)) {
      start = block.length === 0 ? index : start;
      block.push(line);
      return;
    }
    if (line.trim() === "") {
      flush();
      return;
    }
    // A heading is a unit of its own, so blocks read the same however headings and blank lines are laid out around them.
    if (HEADING_LINE.test(line)) {
      flush();
      units.push({ kind: "block", text: line.trimEnd(), line: index + 1 });
      return;
    }
    if (ROW_INTENT.test(line)) {
      flush();
      units.push({ kind: "row", text: line.trim(), line: index + 1 });
      return;
    }
    start = block.length === 0 ? index : start;
    block.push(line);
  });
  flush();
  return units;
}

/** The rows and blocks of `after` (`units`, in order), and those of them `before` doesn't have word for word: what a write adds or changes. */
function addedUnits(before: string, after: string): { readonly units: Unit[]; readonly added: Unit[] } {
  const had = new Set(unitsOf(before).map((unit) => `${unit.kind}\u0000${unit.text}`));
  const units = unitsOf(after);
  return { units, added: units.filter((unit) => !had.has(`${unit.kind}\u0000${unit.text}`)) };
}

const HEADING_LINE = /^ {0,3}#{1,6}(?:\s|$)/;
const SAYS_SOMETHING = /[\p{L}\p{N}]/u;

/** A block that is only headings, or holds no letter or digit, claims nothing to cite. */
function claimsNothing(unit: Unit): boolean {
  const lines = unit.text.split("\n");
  return lines.every((line) => HEADING_LINE.test(line)) || !SAYS_SOMETHING.test(unit.text);
}

/**
 * Out of the person's own turn, what is added leans on notes only. A message carries no subject the gate can check, so a sentence the
 * subject rule misses would pass on any message of the person's; a note a write cites names the page's subject, so one that leans on notes
 * is at least about it, and goes when they do. In the person's turn the message is their own word to Sylo, as their edit is.
 */
function checkNoMessages(added: readonly Unit[]): void {
  for (const unit of added) {
    const ref = citationsIn(unit.text).find((each) => each.startsWith("t"));
    if (ref !== undefined) {
      throw new PageRefused("citation_foreign", { ref, line: unit.line });
    }
  }
}

/** How deep a heading line is (1 for `#`, 6 for `######`); undefined for a unit that is no heading. */
function headingLevel(unit: Unit): number | undefined {
  const [, marks] = unit.text.match(/^ {0,3}(#{1,6})(?:\s|$)/) ?? [];
  return unit.text.includes("\n") || marks === undefined ? undefined : marks.length;
}

/**
 * Whether a heading at `index` of `units` stands over something cited: a unit under it, before the next heading as deep or deeper, cites a
 * source. Forgetting what it stands over takes it too (`forgetCitation`); one over nothing cited would never go.
 */
function headsCited(units: readonly Unit[], index: number, level: number): boolean {
  for (const unit of units.slice(index + 1)) {
    const deep = headingLevel(unit);
    if (deep !== undefined && deep <= level) {
      return false;
    }
    if (citationsIn(unit.text).length > 0) {
      return true;
    }
  }
  return false;
}

/** Each row and block a write adds cites a source (a web source's row stands for what cites it); a heading it adds stands over something cited. */
function checkCited(units: readonly Unit[], added: ReadonlySet<Unit>): void {
  units.forEach((unit, index) => {
    // A web source's row claims nothing of its own: it stands for the sentences that cite it, and goes when they do.
    if (!added.has(unit) || citationsIn(unit.text).length > 0 || (unit.kind === "row" && WEB_ROW_REF.test(unit.text))) {
      return;
    }
    const level = headingLevel(unit);
    const claims = level === undefined ? !claimsNothing(unit) : SAYS_SOMETHING.test(unit.text) && !headsCited(units, index, level);
    if (claims) {
      throw new PageRefused("uncited", { line: unit.line });
    }
  });
}

// ── The page's own subject ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
//
// In the earlier implementation's spirit (its `subject.go`), in the simplest form that catches what it was made for: "my brother Tom's
// birthday is on 3 October" filed on another person's page. On a person's or a pet's page, what your Sylo or an import adds is refused
// when it states something personal (a birthday, a diet, an allergy, a home, a faith, a relationship's state) of somebody other than the
// page's subject:
//
// - a fact row of a personal kind whose value links another person's or pet's page;
// - a sentence that opens on another person's or pet's page (`[[person/tom|Tom]]`, `[[person/tom]]'s`), or on a capitalised name that is
//   then possessed, followed by a verb or by "and" ("Tom's", "Tom is", "Tom and"), or on "he", "she", "they" or their possessives after
//   such a sentence, and
//   says something personal without naming the page's subject.
//
// It reads form, never meaning: a link to Tom, or a sentence that says how Tom is related, stays; Tom's birthday belongs on Tom's page.

const PERSONAL_KINDS: ReadonlySet<string> = new Set(["allergy", "intolerance", "diet", "medication", "condition", "religion", "birthday", "based_in"]);
const PERSONAL_FACT =
  /\b(?:birthday|born|birth|years? old|aged|allerg\w*|intoleran\w*|anaphyla\w*|pescatarian|pescetarian|vegetarian|vegan|halal|kosher|gluten|dairy|lactose|diet\w*|eats|doesn'?t eat|does not eat|won'?t eat|avoids|teetotal|medication|meds|diagnos\w*|diabet\w*|asthma\w*|epilep\w*|pregnan\w*|lives|lived|living in|moved to|based in|pronouns|religion|christian|muslim|jewish|hindu|buddhist|married|engaged|divorced|favou?rite|prefers|likes|loves|hates)\b/i;
const WIKILINK_LEAD = /^\[\[([^[\]|/\s]+)\/([^[\]|\s]+)(?:\|([^[\]]*))?\]\](?:'s|’s)?/;
const PRONOUN_LEAD = /^(?:He|She|They|His|Her|Their|Him|Them)\b/;
const NAME_LEAD =
  /^(\p{Lu}[\p{L}-]*(?:\s+\p{Lu}[\p{L}-]*)?)(?:'s|’s|\s+(?:is|was|has|had|likes|loves|hates|lives|lived|eats|avoids|prefers|works|worked|studies|turns|turned|does|doesn'?t|did|didn'?t|will|would|can'?t|cannot|won'?t|isn'?t|wasn'?t|and|keeps|drinks|takes|needs|wants|enjoys|follows|became|also|always|never)\b)/u;
const NOT_NAMES: ReadonlySet<string> = new Set(
  (
    "the this that these those it he she they we i you his her their our my your in on at for since after before when while if as by from to " +
    "with also and but so then there here a an every each all both some most no not today tomorrow yesterday last next during until what who " +
    "how why where sylo mepedia monday tuesday wednesday thursday friday saturday sunday january february march april may june july august " +
    "september october november december"
  ).split(" "),
);
const MARKDOWN_NOISE = /\*\*|__|[*_`]/g;
const LIST_MARKER = /^\s*(?:[-*+]|\d{1,9}[.)])\s+/;
const QUOTE_MARKER = /^\s*>\s?/;
/** The longest name, and the most names, the host may give for the person: a name is a few words, and the person has one. */
const YOU_NAME_MAX = 80;
const YOU_NAMES_MAX = 4;
const YOU_NAMES: readonly string[] = ["you", "your", "yours", "yourself", "i", "me", "my", "mine"];

function hasPersonalFacts(page: Pick<Page, "address">): boolean {
  const type = parseAddress(page.address)?.type;
  return type === "person" || type === "pet";
}

/**
 * The words a sentence names the page's subject by: its title and each word of it, lower-cased; for the person, "you" and "I", and the name
 * the host gives (`named`), whole and its first word, which is what an article about them opens with. Not every word of it: a surname would
 * make a relative the person, and a word the rule reads as no name ("the", "is") would make any sentence a mention.
 */
function namesOf(page: Pick<Page, "address" | "title">, named: readonly string[] = []): string[] {
  if (isYouPage(page)) {
    const lowered = named.flatMap((name) => {
      const whole = name.trim().toLowerCase();
      return [whole, whole.split(/\s+/)[0] ?? ""];
    });
    return [...new Set([...YOU_NAMES, ...lowered.filter((word) => word.length > 1 && !NOT_NAMES.has(word))])];
  }
  const title = page.title.toLowerCase();
  return [...new Set([title, ...title.split(/\s+/).filter((word) => word.length > 1)])];
}

function wordIn(text: string, word: string): boolean {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "u").test(text);
}

function isOtherBeing(type: string, slug: string, page: Pick<Page, "address">): boolean {
  const address = parseAddress(`${type}/${slug}`);
  return address !== undefined && (address.type === "person" || address.type === "pet") && formatAddress(address) !== page.address;
}

function checkSubject(added: readonly Unit[], page: Pick<Page, "address" | "title">, named: readonly string[] = []): void {
  if (!hasPersonalFacts(page)) {
    return;
  }
  const names = namesOf(page, named);
  const mentions = (text: string) => {
    const lowered = text.toLowerCase();
    return names.some((name) => wordIn(lowered, name)) || text.includes(`[[${page.address}`);
  };
  for (const unit of added) {
    if (unit.kind === "row") {
      const facts = parseArticle(unit.text).facts;
      const personal = facts.some(
        (fact) => PERSONAL_KINDS.has(fact.predicate) && wikilinksIn(fact.value).some((link) => isOtherBeing(link.target.type, link.target.slug, page)),
      );
      if (personal) {
        throw new PageRefused("foreign_subject", { line: unit.line });
      }
      continue;
    }
    if (foreignSentence(unit.text, page, names, mentions) !== undefined) {
      throw new PageRefused("foreign_subject", { line: unit.line });
    }
  }
}

/** The first sentence of a block of prose that says something personal about somebody else (as written, citations included), or undefined; a fenced block is code, and says nothing. */
function foreignSentence(block: string, page: Pick<Page, "address">, names: readonly string[], mentions: (text: string) => boolean): string | undefined {
  if (FENCE_OPEN.test(block.split("\n")[0] ?? "")) {
    return undefined;
  }
  const prose = block
    .split("\n")
    .filter((line) => !HEADING_LINE.test(line))
    .map((line) => line.replace(QUOTE_MARKER, "").replace(LIST_MARKER, ""))
    .join("\n");
  let other: string | undefined;
  for (const sentence of splitSentences(prose)) {
    const text = withoutCitations(sentence).replace(MARKDOWN_NOISE, "").replace(LIST_MARKER, "").trim();
    const lead = leadOf(text, page, names, other);
    other = lead.other;
    if (other !== undefined && PERSONAL_FACT.test(lead.rest) && !mentions(lead.rest)) {
      return sentence;
    }
  }
  return undefined;
}

/** The sentence of a block of the person's own page that the gate refuses as `foreign_subject`, given the names the person is known by, so that a caller can cut it alone. */
export function foreignSentenceOnYouPage(block: string, page: Pick<Page, "address" | "title">, named: readonly string[]): string | undefined {
  const names = namesOf(page, named);
  const mentions = (text: string): boolean => names.some((name) => wordIn(text.toLowerCase(), name)) || text.includes(`[[${page.address}`);
  return foreignSentence(block, page, names, mentions);
}

/**
 * Who a sentence is about by how it opens, and what it says of them: somebody other than the page's subject, or no one this rule knows of.
 * A pronoun carries on whoever the sentence before was about.
 */
function leadOf(text: string, page: Pick<Page, "address">, names: readonly string[], before: string | undefined): { other: string | undefined; rest: string } {
  const [linked, type = "", slug = "", label] = text.match(WIKILINK_LEAD) ?? [];
  if (linked !== undefined) {
    return { other: isOtherBeing(type, slug, page) ? (label ?? slug) : undefined, rest: text.slice(linked.length) };
  }
  if (PRONOUN_LEAD.test(text)) {
    return { other: before, rest: text };
  }
  const [, named] = text.match(NAME_LEAD) ?? [];
  if (named === undefined) {
    return { other: undefined, rest: text };
  }
  const first = (named.split(/\s+/)[0] ?? "").toLowerCase();
  const nobody = NOT_NAMES.has(first) || names.includes(named.toLowerCase()) || names.includes(first);
  // What follows the name, its verb included: "lives" is what makes "Tom lives in Lisbon" personal.
  return { other: nobody ? undefined : named, rest: text.slice(named.length) };
}

// ── Pins ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

interface ClaimSection {
  readonly key: string;
  /** The heading line as written; empty for the lead. */
  readonly heading: string;
  text: string;
}

/** An article read as the claims pins are about: its facts, its link rows, the lead and each `##` section. */
interface Claims {
  facts: Fact[];
  links: Link[];
  sections: ClaimSection[];
  /** The web sources, which no pin is about: kept so a section put back still names what it cites. */
  sources: WebSource[];
}

function pinKey(text: string): string {
  return Array.from(text).slice(0, PIN_KEY_MAX).join("");
}

function factKey(fact: Pick<Fact, "predicate">): string {
  return pinKey(`fact:${fact.predicate}`);
}

function linkKey(link: Pick<Link, "relation" | "target">): string {
  return pinKey(`link:${link.relation} ${formatAddress(link.target)}`);
}

/**
 * The prose as its lead and `##` sections, as `outline` in `@sylo/mepedia` reads them (a `##` line inside a fence is code), with each
 * heading line kept as written, so putting a section back changes nothing around it.
 */
function sectionsOf(prose: string): { lead: string; sections: { heading: string; title: string; text: string }[] } {
  const lines = prose.split("\n");
  const fences = new Fences();
  const heads = lines.flatMap((line, index) => (!fences.isCode(line) && SECTION_HEADING.test(line) ? [index] : []));
  const sections = heads.map((start, order) => ({
    heading: (lines[start] ?? "").trimEnd(),
    title: (lines[start] ?? "").replace(/^##\s+/, "").trim(),
    text: lines
      .slice(start + 1, heads[order + 1] ?? lines.length)
      .join("\n")
      .trim(),
  }));
  return {
    lead: lines
      .slice(0, heads[0] ?? lines.length)
      .join("\n")
      .trim(),
    sections,
  };
}

function claimsOf(article: string): Claims {
  const parsed = parseArticle(article);
  const { lead, sections } = sectionsOf(parsed.prose);
  const seen = new Map<string, number>();
  const headed = sections.map((section): ClaimSection => {
    const base = pinKey(`section:${section.title.toLowerCase()}`);
    const times = (seen.get(base) ?? 0) + 1;
    seen.set(base, times);
    return { key: times === 1 ? base : `${base}#${times}`, heading: section.heading, text: section.text };
  });
  return {
    facts: parsed.facts.map(({ addition: _addition, ...fact }) => fact),
    links: [...parsed.links],
    sections: lead === "" ? headed : [{ key: "lead", heading: "", text: lead }, ...headed],
    sources: [...parsed.sources],
  };
}

/** A section's text as a reader compares it: line ends and trailing spaces don't count, and a run of blank lines is one. */
function normalized(text: string): string {
  return text
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function sameClaim(one: Fact, other: Fact): boolean {
  return one.value === other.value && one.validFrom === other.validFrom && one.validTo === other.validTo;
}

function items(value: string): string[] {
  return value
    .split(";")
    .map((item) => item.trim().toLowerCase())
    .filter((item) => item !== "");
}

/** A list kind's pinned value may be added to, as a pinned section may: every item it had is still there, under the same span. */
function addsTo(pinned: Fact, proposed: Fact): boolean {
  const have = items(proposed.value);
  return (
    isListKind(pinned.predicate) &&
    pinned.validFrom === proposed.validFrom &&
    pinned.validTo === proposed.validTo &&
    items(pinned.value).every((item) => have.includes(item))
  );
}

/** The pinned words are still there, first in the section; what was written after them may be anything. */
function keepsWords(proposed: string, pinned: string): boolean {
  const have = normalized(proposed);
  const want = normalized(pinned);
  return have === want || have.startsWith(`${want}\n`);
}

/** Every claim key `after` changed from `before`: set, changed or taken away. */
function changedClaims(before: string, after: string): string[] {
  const was = claimsOf(before);
  const now = claimsOf(after);
  const keys: string[] = [];
  const wasFacts = new Map(was.facts.map((fact) => [factKey(fact), fact]));
  const nowFacts = new Map(now.facts.map((fact) => [factKey(fact), fact]));
  for (const [key, fact] of nowFacts) {
    const prior = wasFacts.get(key);
    if (prior === undefined || !sameClaim(prior, fact)) {
      keys.push(key);
    }
  }
  keys.push(...[...wasFacts.keys()].filter((key) => !nowFacts.has(key)));
  const wasLinks = new Set(was.links.map(linkKey));
  const nowLinks = new Set(now.links.map(linkKey));
  keys.push(...[...nowLinks].filter((key) => !wasLinks.has(key)), ...[...wasLinks].filter((key) => !nowLinks.has(key)));
  const wasSections = new Map(was.sections.map((section) => [section.key, normalized(section.text)]));
  const nowSections = new Map(now.sections.map((section) => [section.key, normalized(section.text)]));
  for (const [key, text] of nowSections) {
    if (wasSections.get(key) !== text) {
      keys.push(key);
    }
  }
  keys.push(...[...wasSections.keys()].filter((key) => !nowSections.has(key)));
  return keys;
}

/** The pins after a write of the person's: those before, and each claim it changed. */
function pinsAfter(before: string, after: string, pins: readonly string[]): string[] {
  const kept = [...pins];
  for (const key of changedClaims(before, after)) {
    if (!kept.includes(key)) {
      kept.push(key);
    }
  }
  if (kept.length > MAX_PAGE_PINS) {
    throw new PageRefused("too_many_pins");
  }
  return kept;
}

/**
 * A write that isn't the person's, held to their pins: what each pinned key holds is what the article says for it now (`before`), or that it
 * says nothing there. Answers the article to keep and each place it was held.
 */
function holdToPins(proposed: string, before: string, pins: readonly string[]): { article: string; held: PageConflict[] } {
  const was = claimsOf(before);
  const now = claimsOf(proposed);
  // A pinned section put back may cite a source the proposal dropped: it comes back with it (one the proposal states keeps its words).
  const refs = new Set(now.sources.map((source) => source.ref));
  now.sources.push(...was.sources.filter((source) => !refs.has(source.ref)));
  const held = pins.flatMap((key): PageConflict[] => {
    if (key.startsWith("fact:")) {
      return holdFact(key, was, now) ? [{ kind: "fact", key: key.slice("fact:".length) }] : [];
    }
    if (key.startsWith("link:")) {
      return holdLink(key, was, now) ? [{ kind: "link", key: key.slice("link:".length) }] : [];
    }
    return holdSection(key, was, now) ? [{ kind: "section", key: key === "lead" ? "" : key.slice("section:".length) }] : [];
  });
  return held.length === 0 ? { article: proposed, held } : { article: canonical(compose(now)), held };
}

/** A pinned fact as the article had it: put back, kept over another value (a list kind may be added to), or kept away. Says whether held. */
function holdFact(key: string, was: Claims, now: Claims): boolean {
  const pinned = was.facts.find((fact) => factKey(fact) === key);
  const at = now.facts.findIndex((fact) => factKey(fact) === key);
  const offered = now.facts[at];
  if (pinned === undefined) {
    return offered !== undefined && now.facts.splice(at, 1).length > 0;
  }
  if (offered === undefined) {
    now.facts.push(pinned);
    return true;
  }
  if (sameClaim(pinned, offered) || addsTo(pinned, offered)) {
    return false;
  }
  now.facts[at] = pinned;
  return true;
}

function holdLink(key: string, was: Claims, now: Claims): boolean {
  const pinned = was.links.find((link) => linkKey(link) === key);
  const at = now.links.findIndex((link) => linkKey(link) === key);
  if (pinned !== undefined && at < 0) {
    now.links.push(pinned);
    return true;
  }
  return pinned === undefined && at >= 0 && now.links.splice(at, 1).length > 0;
}

/** A section's key as its title alone, and which of the sections so titled it is, from 1. */
function sectionPlace(key: string): { readonly base: string; readonly nth: number } {
  const [, base = key, nth = "1"] = key.match(/^(section:.*)#([0-9]+)$/) ?? [];
  return { base, nth: Number(nth) };
}

/**
 * A pinned section or lead: its words kept first, put back (the lead first, a section last), or kept away. Says whether held. Kept away,
 * every section of that title from that place on goes: a second written under the same title would take the first's key once composed.
 */
function holdSection(key: string, was: Claims, now: Claims): boolean {
  const pinned = was.sections.find((section) => section.key === key);
  const at = now.sections.findIndex((section) => section.key === key);
  const offered = now.sections[at];
  if (pinned === undefined) {
    if (key === "lead") {
      return offered !== undefined && now.sections.splice(at, 1).length > 0;
    }
    const away = sectionPlace(key);
    const before = now.sections.length;
    now.sections = now.sections.filter((section) => {
      const place = sectionPlace(section.key);
      return place.base !== away.base || place.nth < away.nth;
    });
    return now.sections.length < before;
  }
  if (offered === undefined) {
    if (key === "lead") {
      now.sections.unshift({ ...pinned });
    } else {
      now.sections.push({ ...pinned });
    }
    return true;
  }
  if (keepsWords(offered.text, pinned.text)) {
    return false;
  }
  offered.text = pinned.text;
  return true;
}

function compose(claims: Claims): string {
  const prose = claims.sections
    .map((section) => (section.key === "lead" ? section.text : `${section.heading}\n\n${section.text}`.trim()))
    .filter((text) => text.trim() !== "")
    .join("\n\n");
  return composeArticle(rowsOf(claims), prose);
}

// ── The forget cascade ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The refs an article cites, as the forget cascade reads a citation (loosely spelled, any case), each as `n<id>` or `t<seq>`. */
function citedRefs(article: string): Set<string> {
  const refs = new Set<string>();
  for (const match of article.matchAll(LOOSE_CITATION)) {
    const ref = (match[1] ?? "").toLowerCase();
    if (REF.test(ref)) {
      refs.add(ref);
    }
  }
  return refs;
}

/** What forgetting notes makes of a page: nothing, when it cites none of them; the page rewritten; or `gone`, for one left with nothing. */
export type PageForgetting = { readonly outcome: "kept"; readonly page: Page } | { readonly outcome: "gone"; readonly page: Page } | undefined;

/**
 * Cuts from `page` every row, sentence and block that cites one of `ids`, or leans on one that does (`forgetCitation`), in one step, at
 * `at`: its version goes up, and who wrote it stays. A pin whose claim the cut took goes with it, since what it held is gone; one that held
 * that a claim stays away still holds. A page left with no article and no pin is `gone`. Nothing cut is kept, and a note put back after
 * brings none of it back.
 */
/** The notes an article cites, by id, as the forget cascade reads a citation: what a store may hold of a page to find what to cut. */
export function citedNotes(article: string): Set<number> {
  const ids = new Set<number>();
  for (const ref of citedRefs(article)) {
    if (ref.startsWith("n")) {
      ids.add(Number(ref.slice(1)));
    }
  }
  return ids;
}

export function forgetNotes(page: Page, ids: ReadonlySet<number>, at: number): PageForgetting {
  return forgetRefs(page, new Set([...ids].map((id) => `n${id}`)), at);
}

/**
 * The citations of a page a history read back that lean on nothing kept now, which forgetting would have cut had the storage kept the change
 * that cut them: a note not kept (forgotten); a note whose words changed after the page last did (corrected); on a subject's page, a note
 * that no longer names its subject; a message that isn't the person's in the main thread. A page's change and its note's can reach the
 * backend in different changesets, and a storage lost between them reads back the one without the other.
 */
export function unsourcedRefs(page: Page, note: PageRoom["note"], message: PageRoom["message"]): Set<string> {
  const key = pageKey(page);
  const you = isYouPage(page);
  const refs = new Set<string>();
  for (const ref of citedRefs(page.article)) {
    const [, kind, number] = ref.match(REF) ?? [];
    const id = Number(number);
    if (kind === "t") {
      if (!message(id)) {
        refs.add(ref);
      }
      continue;
    }
    const cited = note(id);
    if (cited === undefined || (cited.changed !== undefined && cited.changed > page.at) || (!you && !namesSubject(cited, key))) {
      refs.add(ref);
    }
  }
  return refs;
}

/**
 * An article that holds nothing but what the web says, once the person's notes were cut from it, as nothing: a page is about a subject in
 * the person's life, and an About section left alone would keep that the person had one. Anything else of theirs left (their own words, a
 * row) keeps it all.
 */
function withoutWebAlone(article: string): string {
  const web = [...new Set(citationsIn(article).filter((ref) => WEB_REF.test(ref)))];
  if (web.length === 0) {
    return article;
  }
  let left = article;
  for (const ref of web) {
    left = forgetCitation(left, ref).article;
  }
  return left.trim() === "" ? "" : article;
}

/** Cuts every row, sentence and block citing one of `refs` from `page`, as `forgetNotes` does for notes. */
export function forgetRefs(page: Page, refs: ReadonlySet<string>, at: number): PageForgetting {
  const cited = [...citedRefs(page.article)].filter((ref) => refs.has(ref));
  if (cited.length === 0) {
    return undefined;
  }
  let article = page.article;
  for (const ref of cited) {
    article = forgetCitation(article, ref).article;
  }
  article = withoutWebAlone(article);
  const was = claimsOf(page.article);
  const now = claimsOf(article);
  const present = new Set([...was.facts.map(factKey), ...was.links.map(linkKey), ...was.sections.map((section) => section.key)]);
  const still = new Set([...now.facts.map(factKey), ...now.links.map(linkKey), ...now.sections.map((section) => section.key)]);
  const pins = page.pins.filter((key) => !(present.has(key) && !still.has(key)));
  const after: Page = { ...page, article, pins, version: page.version + 1, at };
  return article.trim() === "" && pins.length === 0 ? { outcome: "gone", page: after } : { outcome: "kept", page: after };
}

/**
 * Which pages a note's change takes it from (the correction cascade), or undefined for none. New words: every page that cites it, since a
 * correction keeps only the new words, and a sentence a page wrote from the old ones would keep them. The note no longer naming a subject: that
 * subject's page, since a page's citations name its subject. The note newly marked sensitive: every page that cites it. The person's page cites a note for whom it is about or who wrote it, and a
 * change of subjects alone leaves it. A topic alone, or a subject added, takes it from nothing. Each page so chosen is then cut as
 * forgetting cuts it (`forgetNotes`), and a later pass may write from the new words.
 */
export function pagesCorrected(
  was: Pick<Note, "text" | "about" | "sensitive">,
  now: Pick<Note, "text" | "about" | "sensitive">,
): ((page: Pick<Page, "address" | "title">) => boolean) | undefined {
  // A fact newly marked sensitive leaves every page that cites it: what a page says of it was written when the fact was not kept from pages.
  if (was.text !== now.text || (now.sensitive === true && was.sensitive !== true)) {
    return () => true;
  }
  const dropped = new Set((was.about ?? []).map((subject) => subjectKey(subject.name)).filter((key) => !namesSubject(now, key)));
  if (dropped.size === 0) {
    return undefined;
  }
  return (page) => !isYouPage(page) && dropped.has(pageKey(page));
}

// ── Reading a kept page ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/**
 * What a kept payload says a page is, or undefined when it isn't one this version keeps: an address and a title that go together, an
 * article, who wrote it and when, pin keys and a count. Both stores and the history read back through it. `id` and `version` are the
 * store's, from beside the payload.
 */
export function readPage(payload: Record<string, unknown>, id: string, version: number): Page | undefined {
  const { address, title, article, by, at, pins, conflicts } = payload;
  const author = noteAuthors.find((each) => each === by);
  if (typeof address !== "string" || typeof title !== "string" || typeof article !== "string" || author === undefined || !isCount(at)) {
    return undefined;
  }
  if (!Array.isArray(pins) || pins.length > MAX_PAGE_PINS || !pins.every((key) => typeof key === "string") || !isCount(conflicts)) {
    return undefined;
  }
  const parsed = parseAddress(address);
  const you = address === YOU_PAGE_ADDRESS;
  if (parsed === undefined || (you ? title !== YOU_PAGE_TITLE : !readTitle(title))) {
    return undefined;
  }
  return {
    id,
    address,
    title,
    article,
    version,
    by: author,
    at,
    pins: [...pins],
    conflicts,
    ...readImportance(payload),
    ...(payload.outside === true ? { outside: true as const } : {}),
  };
}

function readTitle(title: string): boolean {
  return readAbout([{ name: title, kind: "concept" } satisfies NoteSubject])?.[0]?.name === title;
}

/** What a page's record holds (payload 1): the page and the store it was kept in. */
export function pagePayload(storeId: string, page: Page): Record<string, unknown> {
  const { id, address, title, article, by, at, pins, conflicts, version } = page;
  // Only the person's own setting is kept; any other importance is worked out when the page is read.
  const set = page.importanceBy === "you" && page.importance !== undefined ? { importance: page.importance, importanceBy: "you" } : {};
  return {
    v: 1,
    store: storeId,
    id,
    address,
    title,
    article,
    by,
    at,
    pins: [...pins],
    conflicts,
    ...set,
    ...(page.outside === true ? { outside: true } : {}),
    rev: version,
  };
}

/** The importance a page was set to by the person, as its payload holds it: both members or neither, a whole percent. */
function readImportance(payload: Record<string, unknown>): Pick<Page, "importance" | "importanceBy"> {
  const { importance, importanceBy } = payload;
  return importanceBy === "you" && typeof importance === "number" && Number.isInteger(importance) && importance >= 0 && importance <= 100
    ? { importance, importanceBy: "you" }
    : {};
}

/** Most a page's importance rises above its most important fact for citing more of them. */
const IMPORTANCE_BOOST_MAX = 10;
/** What a page that cites no fact weighs, a whole percent. */
const PAGE_IMPORTANCE_DEFAULT = 50;

/**
 * `page` with its importance: the person's setting when it has one; the most (`OWN_PAGE_IMPORTANCE`) for the person's own page and their Sylo's,
 * which matter more than anything else Mepedia holds whatever the facts they cite say; else the greatest importance among the kept, unfaded
 * facts its article cites (a whole percent, 50 for one with none) plus one for each of them beyond the first, at most 10, and at most 100.
 * Stores nothing.
 */
export function withImportance(page: Page, note: PageRoom["note"]): Page {
  if (page.importanceBy === "you" && page.importance !== undefined) {
    return page;
  }
  if (page.address === YOU_PAGE_ADDRESS || page.address === SYLO_PAGE_ADDRESS) {
    return { ...page, importance: OWN_PAGE_IMPORTANCE };
  }
  const weights: number[] = [];
  for (const id of citedNotes(page.article)) {
    const found = note(id);
    if (found !== undefined && found.faded !== true) {
      weights.push(Math.round((found.importance ?? 0.5) * 100));
    }
  }
  if (weights.length === 0) {
    return { ...page, importance: PAGE_IMPORTANCE_DEFAULT };
  }
  return { ...page, importance: Math.min(100, Math.max(...weights) + Math.min(IMPORTANCE_BOOST_MAX, weights.length - 1)) };
}

/** `page` once the person sets its importance: one version on, the article, its author and its time as they were (`importanceBy` says whose the setting is). */
export function importanceSet(page: Page, importance: number): Page {
  return { ...page, version: page.version + 1, importance, importanceBy: "you" };
}

/** What is left of a removed page, in the one place it can be (a changeset already made): its id, when it went and its version. No word. */
export function pageRemains(storeId: string, id: string, gone: number, version: number): Record<string, unknown> {
  return { v: 1, store: storeId, id, gone, rev: version };
}
