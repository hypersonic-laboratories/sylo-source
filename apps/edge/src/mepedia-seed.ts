// The pages every new person starts Mepedia with: their own, their primary Sylo's, and the reference article every Sylo has (what Sylo is).
// Written once, on the first wake with keys, whether or not there is a profile yet, each from a few notes your Sylo keeps: when the person started
// (only when this object knows it) and that your Sylo works for them; the reference article from the guide's notes, cited to one built-in source,
// "About Sylo". The person's page and the primary Sylo's are written as an encyclopedia writes, in the third person, by name. When the operator has the
// names as tokens on (`NAME_TOKENS`; off unless set), each is also written as a template of the same words with `{user}` and `{sylo}` where the
// names stand (`SeedNames.tokens`, `@sylo/mepedia/names`), made by the same code that writes the words and never by looking for a name in them; the
// store keeps the template when it reads as exactly the words, and every reader sees the names held now, so a rename in Settings changes the pages at
// once (`moved` keeps the version each page was drawn at in step when a rename gives it a new one). With the flag off the pages are words, as they
// were, and a page that keeps tokens still reads right. `tokenForms` is what the names migration moves (`name-tokens.ts`): these pages alone.
// A page the person edited, or the article pass wrote since, is theirs, and left alone.
//
// Once means once: a marker in this object's own storage (a number, no word) says the seed was made, so a page the person forgot is never made
// again. A person who already has notes or pages when the seed first wakes began before it existed and is marked seeded without their own two pages
// written: nothing is made over what they kept or forgot. The reference article is made once for everyone, those who began before and those seeded by
// an earlier version of this (the guide's revision, a number in storage, is how this knows), unless a page is already at its address. A page that
// exists already is left as it is, whoever wrote it. The article is locked: only the seed writes its text, and the one section the person owns,
// "You and Sylo", is built from their own notes about Sylo. A person who has the guide of an earlier revision (the page titled "Sylo (Product)" and the
// pod's) keeps it until the operator sets `GUIDE_MIGRATE` on the Worker: `dry` counts what it would change and writes nothing, `apply` makes the
// article again at the revision now, takes the old pages and the seed's old notes away where they are still exactly what the seed wrote, moves the
// person's own notes about Sylo to the subject `Sylo` (they fill "You and Sylo"), and leaves any old page the person wrote or pinned, with the notes it
// cites. Counts alone reach the log. Without keys, with remembering off, while the setting can't be read, or while a lost storage's history may still
// be read back (what the seed wrote would refuse it), nothing is written and no marker is set: the next wake, or the read-back's end, tries again.
//
// One serialized step does it all (the checks, the notes, the pages), and the ids of the notes it keeps are written down as each is kept, so a
// try that a lock cut off carries on from them and never keeps a note twice. The seed's own notes and pages are told apart from the person's by
// those ids, for as long as they are kept; ones the person forgets stop being taken out of a count. Nothing is logged but counts and codes.

import type { KeptValues } from "@sylo/loop/reaction-turns";
import type { KeepingRead, Note, NoteOrigin, NoteStore, Page, PageStore } from "@sylo/loop/store";
import { PageRefused, YOU_PAGE_ADDRESS } from "@sylo/loop/store";
import { expandNames } from "@sylo/mepedia/names";
import {
  legacySyloArticle,
  SEED_NOTE_IMPORTANCE,
  SEED_SOURCE,
  type SeedNames,
  type SeedNotes,
  SYLO_PAGE_ADDRESS,
  SYLO_SUBJECT,
  seedNotes,
  seedYouTokens,
  syloArticle,
  youArticle,
} from "@sylo/mepedia/seed";
import {
  GUIDE_IMPORTANCE,
  GUIDE_PAGES,
  GUIDE_REVISION,
  GUIDE_SOURCE,
  type GuidePage,
  LEGACY_POD_GUIDE,
  LEGACY_PRODUCT_GUIDE,
  type PersonalFact,
  SYLO_GUIDE,
} from "@sylo/mepedia/seed-guide";
import { type Log, logEvent } from "./log.ts";
import { SameNoteRefused } from "./notes.ts";
import { SealedStoreLocked } from "./sealed-store.ts";

/** Where the marker is kept: 1 once the seed was made. */
const SEEDED_KEY = "mepedia.seeded";
/** Where it is kept that your Sylo's page was tried again for an account seeded without it: 1, once. */
const SYLO_REPAIR_KEY = "mepedia.seed.sylo_repair";
/** Where the ids of what the seed has made are kept as it goes: numbers only. */
const MADE_KEY = "mepedia.seed.made";
/** Where the guide's revision is kept once its pages were made (or found made, or refused): a number, so a forgotten guide page is never made again. */
const GUIDE_KEY = "mepedia.seed.guide";
/** Where a `dry` migration's revision is kept once it counted: a dry count pages through every note, so it runs once a store, not on every wake. */
const GUIDE_DRY_KEY = "mepedia.seed.guide_dry";
/** Where the version each of the seed's pages had when the seed last wrote it is kept, by page id: numbers only. A page at any other version is not the seed's now. */
const DRAWN_KEY = "mepedia.seed.drawn";
/** The id of the Sylo page's old role note while it waits to be taken away, once the page cites the new one. */
const ROLE_OLD_KEY = "mepedia.seed.role.old";
/** How the Sylo page's role note said it before "primary Sylo": the first Sylo created. */
const FIRST_SYLO = /\bfirst Sylo\b/;

/** The ids of the notes and pages the seed made, by the part of the seed each belongs to. Content-free numbers and page ids. */
interface Made {
  readonly you: Readonly<Record<string, number>>;
  readonly sylo: Readonly<Record<string, number>>;
  /** The guide's notes, by page and sentence (`sylo.what`). */
  readonly guide: Readonly<Record<string, number>>;
  /** The ids of the pages it wrote. */
  readonly pages: readonly string[];
}

function madeOf(kept: KeptValues): Made | undefined {
  const value = kept.get(MADE_KEY);
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const { you, sylo, guide, pages } = value as Partial<Made>;
  const ids = (record: unknown): Record<string, number> =>
    typeof record === "object" && record !== null
      ? Object.fromEntries(Object.entries(record).filter((entry): entry is [string, number] => typeof entry[1] === "number" && Number.isInteger(entry[1])))
      : {};
  return {
    you: ids(you),
    sylo: ids(sylo),
    guide: ids(guide),
    pages: Array.isArray(pages) ? pages.filter((page): page is string => typeof page === "string") : [],
  };
}

/** Whether the seed was made in this storage: it then holds the person's history from before, and was never lost since. */
export function seedMade(kept: KeptValues): boolean {
  return kept.get(SEEDED_KEY) === 1;
}

/** What a seeded note is about: `you` (the person's start day and role: code's, never something they said), `sylo` (the Sylo's own), `guide` (the guide's). */
export type SeedKind = "you" | "sylo" | "guide";

/** The ids of the notes the seed made, by what each is about. Numbers alone. */
export function seededNotes(kept: KeptValues): ReadonlyMap<number, SeedKind> {
  const made = madeOf(kept);
  const notes = new Map<number, SeedKind>();
  for (const [kind, ids] of [
    ["you", made?.you],
    ["sylo", made?.sylo],
    ["guide", made?.guide],
  ] as const) {
    for (const id of Object.values(ids ?? {})) {
      notes.set(id, kind);
    }
  }
  return notes;
}

/** The id of the seed's note that says whose Sylo the person uses ("is the main user of"), or undefined. */
export function seedRoleNote(kept: KeptValues): number | undefined {
  return madeOf(kept)?.you.role;
}

/** The id of the seed's note that says the day the person started, or undefined. */
export function seedStartedNote(kept: KeptValues): number | undefined {
  return madeOf(kept)?.you.started;
}

/**
 * How many of the notes the seed made are kept now, and how many of its pages: what is taken out of a count to leave the person's own. A new
 * person has "no notes yet" and no pages for the greeting, the stickers and what counts as a first page or note, whatever the seed has kept;
 * and one the person forgot is no longer taken out, so their own notes and pages count from the first.
 */
export async function seededKept(
  kept: KeptValues,
  stores: { readonly notes?: Pick<NoteStore, "keptAmong">; readonly pages?: Pick<PageStore, "get"> },
): Promise<{ readonly notes: number; readonly pages: number }> {
  const made = madeOf(kept);
  if (made === undefined) {
    return { notes: 0, pages: 0 };
  }
  let notes = 0;
  if (stores.notes !== undefined) {
    notes = await stores.notes.keptAmong([...Object.values(made.you), ...Object.values(made.sylo), ...Object.values(made.guide)]);
  }
  let pages = 0;
  if (stores.pages !== undefined) {
    for (const id of made.pages) {
      pages += (await stores.pages.get({ id })) === undefined ? 0 : 1;
    }
  }
  return { notes, pages };
}

/** The one binding the seed reads: `after-name` makes it wait for the Sylo's name, as it did before every account was seeded; unset, it does not wait. */
export interface MepediaSeedEnv {
  readonly MEPEDIA_SEED?: string;
  /** The operator's migration of an earlier guide: `dry` counts and changes nothing, `apply` moves it; anything else, or none, is off. */
  readonly GUIDE_MIGRATE?: string;
}

/** What a page is written as: its words, and the same article as a template with the names as tokens when they are on (`PageWriter.template`). */
interface Drawing {
  readonly article: string;
  readonly template?: string;
}

export interface MepediaSeedHost {
  readonly kept: KeptValues;
  /** Whether keys are held (always for a plaintext Sylo). */
  readonly ready: () => boolean;
  /**
   * Whether a lost storage's history may still be read back into this one: the seed waits for it, since a note or a page it wrote first would refuse
   * every later read-back (`History.restore`, `not_empty`). Absent, nothing is owed.
   */
  readonly readBackOwed?: () => Promise<boolean>;
  /**
   * Whether the seed may go on. Every account is seeded, named or not; only a deployment that sets `MEPEDIA_SEED` to `after-name` (the tests, whose
   * many other suites count a new account's notes and pages from zero) waits until the person has named their Sylo.
   */
  readonly named: () => boolean;
  /** What the person is called (when they have said) and what they called their Sylo: the two articles are written with them. */
  readonly names: () => SeedNames;
  /** When this object's storage began (the account's start), in milliseconds; undefined where it is not known (storage that predates keeping it). */
  readonly startedAt: () => number | undefined;
  readonly now: () => number;
  /** The person's local day at a time, `YYYY-MM-DD`. */
  readonly dayOf: (at: number) => Promise<string>;
  readonly keeping: () => Promise<KeepingRead>;
  readonly pages: Pick<PageStore, "get" | "write" | "count" | "remove">;
  /** Runs after the seed takes notes and pages away, as the person's own removal does (the debug capture of their content is cleared). */
  readonly forget?: () => void;
  /** The operator's `GUIDE_MIGRATE`. */
  readonly guideMigrate?: () => string | undefined;
  /** Whether the operator has the names as tokens on (`NAME_TOKENS`): the two pages are then written with a template of tokens beside their words. Off unless set. */
  readonly nameTokens?: () => boolean;
  /** The notes as the store keeps them: no sticker, journal line or filing follows a seed note, as none follows an import's. */
  readonly notes: Pick<NoteStore, "list" | "count" | "remove" | "edit">;
  /**
   * Keeps a note as the notes desk keeps one (`NotesDesk.addChecked`): in the lab a note that says what a live one of the person's does is refused with `SameNoteRefused`,
   * and the seed then makes no note of it and never takes the person's for its own. It runs in the step the seed is in.
   */
  readonly addNote: (text: string, at: number, origin: NoteOrigin, own: ReadonlySet<number>) => Promise<Note>;
  /** Every connection lists the notes again. */
  readonly notesChanged: () => Promise<void>;
  /** Runs a change among the object's other changes, one at a time in order. */
  readonly serialize: <T>(task: () => Promise<T>) => Promise<T>;
  /** The pages written are told to the connections. */
  readonly tell: () => Promise<void>;
  /** Settles what the background article pass would write these pages from, so it leaves them as the seed wrote them until something new comes. */
  readonly settle: (pageIds: readonly string[]) => Promise<void>;
  readonly log?: Log;
  readonly failed: (error: unknown) => void;
}

/** What one try came to: nothing yet (the next wake tries again), or done with this many pages made. */
type Step = { readonly done: false } | { readonly done: true; readonly made: number };

export class MepediaSeed {
  readonly #host: MepediaSeedHost;
  readonly #log: Log;
  #pending: Promise<void> = Promise.resolve();
  /** The pages this try wrote, by id: what the article pass is told to take as written, and no other. */
  #wrote: string[] = [];

  constructor(host: MepediaSeedHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /** Makes the seed if it is due: on a wake with keys, and again when the profile is kept (a name that comes later is written in). Queued, so two calls never write twice. */
  sweep(): void {
    this.#pending = this.#pending.then(() => this.#seed()).catch((error: unknown) => this.#host.failed(error));
  }

  /**
   * A rename gave the pages that keep a name as a token one version more, so a device reads them again: the seed's own pages among them are still
   * what it wrote, at the version they now have.
   */
  moved(pages: readonly { readonly id: string; readonly was: number; readonly now: number }[]): void {
    const mine = madeOf(this.#host.kept)?.pages ?? [];
    for (const page of pages) {
      if (mine.includes(page.id) && (this.#drawnVersion(page.id) ?? 1) === page.was) {
        this.#drawn(page.id, page.now);
      }
    }
  }

  /** Resolves once everything queued so far has ended, however it ended. */
  settled(): Promise<void> {
    return this.#pending;
  }

  async #seed(): Promise<void> {
    const host = this.#host;
    if (!host.ready() || !host.named()) {
      return;
    }
    if ((await host.readBackOwed?.()) === true) {
      this.#log("mepedia.seed_skipped", { why: "read_back_owed" });
      return;
    }
    const first = host.kept.get(SEEDED_KEY) !== 1;
    let step: Step;
    try {
      step = await host.serialize(() => this.#step());
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        return;
      }
      throw error;
    }
    if (!step.done) {
      return;
    }
    host.kept.put(SEEDED_KEY, 1);
    if (step.made > 0) {
      await host.notesChanged();
    }
    if (first || step.made > 0) {
      this.#log("mepedia.seeded", { pages: step.made });
    }
  }

  /**
   * The whole of a try, as one step among the object's changes: nothing else writes a note or a page between its checks and its writes. The first
   * try makes the person's page and your Sylo's; every try makes the reference pages once, and writes the two pages again when a name changed.
   */
  async #step(): Promise<Step> {
    const host = this.#host;
    if (!(await this.#remembering())) {
      return { done: false };
    }
    const at = host.now();
    const started = host.startedAt();
    const day = started === undefined ? undefined : await host.dayOf(started);
    const words = seedNotes(day, host.names().person, host.names().sylo, true);
    if (words === undefined) {
      return { done: false };
    }
    this.#wrote = [];
    const first = host.kept.get(SEEDED_KEY) !== 1;
    const began = first && madeOf(host.kept) === undefined && ((await host.notes.count()) > 0 || (await host.pages.count()) > 0);
    if (began) {
      // They kept things here before the seed existed: whatever they kept or forgot is theirs, and no page of theirs is made beside it. Marked at
      // once, since the notes of the reference pages that follow would otherwise look like theirs to the next try.
      host.kept.put(SEEDED_KEY, 1);
      this.#log("mepedia.seed_skipped", { why: "began_before" });
    }
    let made = await this.#guide(at);
    if (!began) {
      const which = first ? "both" : await this.#syloMissing();
      made += await this.#own(words, at, day, which);
      await this.#refreshRole(words.sylo.role, at);
      await this.#redraw(day);
      await this.#dropOldRole(at);
    }
    // The pages written now say what the article pass would write them from, so it waits for something new. A page not written now (one the pass
    // wrote since, or the person did) is not settled: its names and notes are the pass's to read.
    await host.settle(this.#wrote);
    return { done: true, made };
  }

  /**
   * Whether (`sylo`) an account seeded before the fix to the checked add never got your Sylo's page (its notes were refused, the person's own page was made, none of the Sylo's
   * was): tried once more, once, and only for an account whose Sylo's part was never kept; a page the person forgot has its notes recorded and is never made again.
   */
  async #syloMissing(): Promise<"sylo" | "none"> {
    const host = this.#host;
    const made = madeOf(host.kept);
    if (host.kept.get(SYLO_REPAIR_KEY) === 1 || made === undefined || Object.keys(made.you).length === 0 || Object.keys(made.sylo).length > 0) {
      return "none";
    }
    host.kept.put(SYLO_REPAIR_KEY, 1);
    return "sylo";
  }

  /** The person's page and your Sylo's, each when none is at its address (the first try both; a repair, your Sylo's alone). Returns how many were made. */
  async #own(words: SeedNotes, at: number, day: string | undefined, which: "both" | "sylo" | "none"): Promise<number> {
    const host = this.#host;
    let made = 0;
    if (which === "none") {
      return 0;
    }
    if (which === "both" && (await host.pages.get({ address: YOU_PAGE_ADDRESS })) === undefined) {
      made += await this.#make(
        "you",
        words.you,
        at,
        (ids, said) => youArticle(day, { role: ids.role as number, ...optional(ids, "started") }, said),
        {
          subject: "you",
        },
        undefined,
        seedYouTokens(day),
      );
    }
    if ((await host.pages.get({ address: SYLO_PAGE_ADDRESS })) === undefined) {
      made += await this.#make(
        "sylo",
        words.sylo,
        at,
        (ids, said) => syloArticle(day, { role: ids.role as number, named: ids.named as number, ...optional(ids, "hatched") }, said),
        { subject: SYLO_SUBJECT },
        [SYLO_SUBJECT],
      );
    }
    return made;
  }

  /**
   * The reference pages, once: for a person with none at those addresses and a guide not made for them at this revision. What is at an address
   * already is left alone, with its notes unmade; a page the person forgot is not made again (the revision is kept however it went).
   */
  async #guide(at: number): Promise<number> {
    const host = this.#host;
    const revision = host.kept.get(GUIDE_KEY);
    if (revision === GUIDE_REVISION) {
      return 0;
    }
    if (typeof revision === "number" && revision < GUIDE_REVISION) {
      return this.#migrateGuide(at);
    }
    let made = 0;
    for (const guide of GUIDE_PAGES) {
      if ((await host.pages.get({ address: guide.address })) === undefined) {
        made += await this.#makeGuide(guide, at);
      }
    }
    host.kept.put(GUIDE_KEY, GUIDE_REVISION);
    return made;
  }

  /**
   * A guide of an earlier revision, brought to this one when the operator asks (`GUIDE_MIGRATE`; `dry` counts and writes nothing). The page that said what
   * Sylo is, titled `Sylo (Product)`, is replaced by the reference article now, titled `Sylo`, whatever became of it since (an import may have rewritten it):
   * what the person's own notes say about Sylo moves to the subject `Sylo` and shows in the article's "You and Sylo" section, and the old page, the pod's,
   * and the seed's own old notes go. Every step looks before it acts, so a try a lock cut off carries on from where it was. Returns the pages made.
   */
  async #migrateGuide(at: number): Promise<number> {
    const host = this.#host;
    const mode = host.guideMigrate?.();
    if (mode !== "dry" && mode !== "apply") {
      return 0;
    }
    if (mode === "dry" && host.kept.get(GUIDE_DRY_KEY) === GUIDE_REVISION) {
      return 0;
    }
    const made = madeOf(host.kept);
    const old = (await Promise.all([LEGACY_PRODUCT_GUIDE.address, LEGACY_POD_GUIDE.address].map((address) => host.pages.get({ address })))).filter(
      (page): page is Page => page !== undefined,
    );
    const mine = new Set(Object.values(made?.guide ?? {}));
    const personal = await this.#personal(mine);
    if (mode === "dry") {
      this.#log("mepedia.guide_migrate", { dry: 1, pages: old.length, personal: personal.length });
      host.kept.put(GUIDE_DRY_KEY, GUIDE_REVISION);
      return 0;
    }
    // the new notes first, so no page is ever left without the words it rests on
    const kept = await this.#guideNotes(SYLO_GUIDE, at);
    const ids = Object.fromEntries(Object.keys(SYLO_GUIDE.notes).flatMap((key) => (kept[key] === undefined ? [] : [[key, kept[key]]])));
    await this.#aboutSylo(mine, old.filter(MepediaSeed.#isTheirs), at);
    const { removed, theirs } = await this.#retire(old, at);
    const stale = await this.#dropStale(mine, ids, removed, theirs, at);
    const created = await this.#writeGuide(ids, await this.#personal(new Set([...mine, ...Object.values(ids)])), at);
    host.kept.put(GUIDE_KEY, GUIDE_REVISION);
    this.#log("mepedia.guide_migrate", { pages: old.length, kept: theirs.length, personal: personal.length, stale, made: created });
    return created;
  }

  /** Whether the person wrote or pinned a page: it is theirs, and no migration takes it away. */
  static #isTheirs(page: Page): boolean {
    return page.by === "you" || page.pins.length > 0;
  }

  /**
   * The earlier guide pages taken away, each when the store allows it, whatever an import or the pass made of it since. A page the person wrote or pinned
   * is theirs and stays (and so does every note it cites). Returns the pages removed and those left.
   */
  async #retire(old: readonly Page[], at: number): Promise<{ readonly removed: Page[]; readonly theirs: Page[] }> {
    const removed: Page[] = [];
    const theirs: Page[] = [];
    for (const page of old) {
      if (MepediaSeed.#isTheirs(page)) {
        theirs.push(page);
        continue;
      }
      try {
        await this.#host.pages.remove(page.id, page.version, { by: "sylo", outside: false }, at);
        removed.push(page);
      } catch (error) {
        if (!(error instanceof PageRefused)) {
          throw error;
        }
        theirs.push(page);
        this.#log("mepedia.seed_refused", { code: error.code });
      }
    }
    return { removed, theirs };
  }

  /**
   * The seed's own earlier notes that the new guide no longer rests on, taken away and forgotten with the pages that were taken. A note a page left in
   * place cites stays. Returns how many.
   */
  async #dropStale(
    mine: ReadonlySet<number>,
    ids: Readonly<Record<string, number>>,
    removed: readonly Page[],
    theirs: readonly Page[],
    at: number,
  ): Promise<number> {
    const host = this.#host;
    const current = new Set(Object.values(ids));
    const stale = [...mine].filter((id) => !current.has(id) && !theirs.some((page) => page.article.includes(`[^n${id}]`)));
    if (stale.length === 0) {
      return 0;
    }
    await host.notes.remove({ ids: stale }, at);
    host.forget?.();
    const before = madeOf(host.kept);
    host.kept.put(MADE_KEY, {
      ...emptyMade(before),
      guide: Object.fromEntries(Object.entries(before?.guide ?? {}).filter(([, id]) => !stale.includes(id))),
      pages: (before?.pages ?? []).filter((id) => !removed.some((page) => page.id === id)),
    });
    return stale.length;
  }

  /** The reference article written from the notes now; a page at the address already (an import may have made it) takes it over. Returns 1 for a page made. */
  async #writeGuide(ids: Readonly<Record<string, number>>, personal: readonly PersonalFact[], at: number): Promise<number> {
    const host = this.#host;
    const article = SYLO_GUIDE.article(ids, personal);
    if (article === undefined) {
      return 0;
    }
    const found = await host.pages.get({ address: SYLO_GUIDE.address });
    try {
      const written = await this.#write(found === undefined ? { subject: SYLO_GUIDE.subject } : { id: found.id }, { article }, found?.version ?? 0, at);
      if (written.outcome !== "done") {
        return 0;
      }
      this.#drawn(written.page.id, written.page.version);
      const kept = madeOf(host.kept);
      host.kept.put(MADE_KEY, { ...emptyMade(kept), pages: [...new Set([...(kept?.pages ?? []), written.page.id])] });
      return found === undefined ? 1 : 0;
    } catch (error) {
      if (!(error instanceof PageRefused)) {
        throw error;
      }
      this.#log("mepedia.seed_refused", { code: error.code });
      return 0;
    }
  }

  /** Whether a note's subject is the product page's: Sylo, or Sylo (Product) as the page was titled before. */
  static #isGuideSubject(subject: { readonly name: string; readonly kind: string }): boolean {
    return (
      subject.kind === "concept" &&
      [SYLO_GUIDE.subject.name, LEGACY_PRODUCT_GUIDE.name].some((name) => name.toLowerCase() === subject.name.trim().toLowerCase())
    );
  }

  /** The person's own notes about Sylo (not the guide's), newest first: what the "You and Sylo" section says. Sensitive and faded notes are left out. */
  async #personal(guideNotes: ReadonlySet<number>): Promise<PersonalFact[]> {
    const found: PersonalFact[] = [];
    let before: number | undefined;
    for (let rounds = 0; rounds < 50; rounds++) {
      const batch = await this.#host.notes.list({ limit: 200, leaveOutSensitive: true, leaveOutFaded: true, ...(before === undefined ? {} : { before }) });
      for (const note of batch) {
        if (!guideNotes.has(note.id) && note.about?.some(MepediaSeed.#isGuideSubject) === true) {
          found.push({ id: note.id, text: note.text });
        }
      }
      if (batch.length < 200) {
        break;
      }
      before = batch[batch.length - 1]?.id;
    }
    return found.reverse();
  }

  /**
   * The person's own notes under the old title are about the subject `Sylo` now, so no page of that old title is made again. The seed's own old notes
   * are left (they go with the old pages), and a note that a page left in place cites keeps its old subject as well, so that page is never cut.
   */
  async #aboutSylo(seeds: ReadonlySet<number>, staying: readonly Page[], at: number): Promise<void> {
    const old = LEGACY_PRODUCT_GUIDE.name.toLowerCase();
    const isOld = (subject: { readonly name: string; readonly kind: string }) => subject.kind === "concept" && subject.name.toLowerCase() === old;
    let before: number | undefined;
    for (let rounds = 0; rounds < 50; rounds++) {
      const batch = await this.#host.notes.list({ limit: 200, ...(before === undefined ? {} : { before }) });
      for (const note of batch) {
        const subjects = note.about ?? [];
        if (seeds.has(note.id) || !subjects.some(isOld) || subjects.some((subject) => subject.name === SYLO_GUIDE.subject.name && subject.kind === "concept")) {
          continue;
        }
        const cited = staying.some((page) => page.article.includes(`[^n${note.id}]`));
        const moved = cited ? [...subjects, SYLO_GUIDE.subject] : subjects.map((subject) => (isOld(subject) ? SYLO_GUIDE.subject : subject));
        await this.#host.notes.edit(note.id, note.version, { about: moved }, at, "sylo");
      }
      if (batch.length < 200) {
        break;
      }
      before = batch[batch.length - 1]?.id;
    }
  }

  /** Whether a page is exactly what the seed last wrote: its page, by your Sylo, nothing pinned, at the version the seed kept. */
  #isSeeds(page: Page, seedPages: readonly string[]): boolean {
    return seedPages.includes(page.id) && page.by === "sylo" && page.pins.length === 0 && page.version === (this.#drawnVersion(page.id) ?? 1);
  }

  /**
   * The Sylo page's role note said "the first Sylo created"; now it says "primary Sylo". Where the note is the seed's still, unchanged, and the page it
   * rests on is too, the new note is kept first and the page written again from it (`#redraw`), then the old one is taken away (`#dropOldRole`): no sentence
   * is ever cut out of the page. Under the same operator setting as the guide.
   */
  async #refreshRole(words: string, at: number): Promise<void> {
    const host = this.#host;
    const mode = host.guideMigrate?.();
    if (mode !== "dry" && mode !== "apply") {
      return;
    }
    const made = madeOf(host.kept);
    const id = made?.sylo.role;
    const old = id === undefined ? undefined : await this.#note(id);
    if (made === undefined || old === undefined || old.by !== "sylo" || old.changed !== undefined || !FIRST_SYLO.test(old.text)) {
      return;
    }
    const page = await host.pages.get({ address: SYLO_PAGE_ADDRESS });
    if (page === undefined || !this.#isSeeds(page, made.pages)) {
      return;
    }
    if (mode === "dry") {
      this.#log("mepedia.role_migrate", { dry: 1, notes: 1 });
      return;
    }
    const fresh = await this.#added(words, at, {
      outside: false,
      by: "sylo",
      importance: SEED_NOTE_IMPORTANCE,
      sourceOrigin: SEED_SOURCE,
      about: [SYLO_SUBJECT],
    });
    if (fresh === undefined) {
      this.#log("mepedia.role_migrate", { notes: 0, same: 1 });
      return;
    }
    host.kept.put(ROLE_OLD_KEY, old.id);
    host.kept.put(MADE_KEY, { ...emptyMade(made), sylo: { ...made.sylo, role: fresh.id } });
    this.#log("mepedia.role_migrate", { notes: 1 });
  }

  /** Takes the Sylo page's old role note away once the page no longer cites it (the page is written again from the new one in the same step). */
  async #dropOldRole(at: number): Promise<void> {
    const host = this.#host;
    const old = host.kept.get(ROLE_OLD_KEY);
    if (typeof old !== "number" || old <= 0) {
      return;
    }
    const page = await host.pages.get({ address: SYLO_PAGE_ADDRESS });
    if (page?.article.includes(`[^n${old}]`) === true) {
      return;
    }
    // a page of the person's own that cites it keeps it: taking the note away would cut that page's sentence
    const yours = await host.pages.get({ address: YOU_PAGE_ADDRESS });
    if (yours?.article.includes(`[^n${old}]`) !== true) {
      await host.notes.remove({ ids: [old] }, at);
      host.forget?.();
    }
    host.kept.put(ROLE_OLD_KEY, 0);
  }

  async #note(id: number): Promise<Note | undefined> {
    const found = (await this.#host.notes.list({ limit: 1, before: id + 1 }))[0];
    return found?.id === id ? found : undefined;
  }

  /** One reference page and its notes. Returns 1 for a page made; no page leaves no note behind. */
  async #makeGuide(guide: GuidePage, at: number): Promise<number> {
    const host = this.#host;
    const ids = await this.#guideNotes(guide, at);
    const article = guide.article(ids);
    let page: string | undefined;
    try {
      const written = article === undefined ? undefined : await this.#write({ subject: guide.subject }, { article }, 0, at);
      if (written?.outcome === "done") {
        page = written.page.id;
        this.#drawn(written.page.id, written.page.version);
      }
    } catch (error) {
      if (!(error instanceof PageRefused)) {
        throw error;
      }
      this.#log("mepedia.seed_refused", { code: error.code });
    }
    if (page === undefined) {
      // No page came of these notes: they are not left kept with nothing to say them.
      await host.notes.remove({ ids: Object.values(ids) }, at);
      this.#rememberGuide(guide.key, {});
      return 0;
    }
    const before = madeOf(host.kept);
    host.kept.put(MADE_KEY, { ...emptyMade(before), pages: [...(before?.pages ?? []), page] });
    return 1;
  }

  /** The notes of a reference page by sentence: those a cut-off try kept and are still kept, and the rest kept now, each written down as it is. */
  async #guideNotes(guide: GuidePage, at: number): Promise<Record<string, number>> {
    const host = this.#host;
    const ids: Record<string, number> = {};
    for (const [key, id] of Object.entries(guideIdsOf(madeOf(host.kept)?.guide ?? {}, guide))) {
      if (await this.#kept(id)) {
        ids[key] = id;
      }
    }
    for (const [key, text] of Object.entries(guide.notes)) {
      if (!Object.hasOwn(ids, key)) {
        const note = await this.#added(text, at, {
          outside: false,
          by: "sylo",
          about: [guide.subject],
          importance: GUIDE_IMPORTANCE,
          sourceOrigin: GUIDE_SOURCE,
        });
        if (note !== undefined) {
          ids[key] = note.id;
          this.#rememberGuide(guide.key, ids);
        }
      }
    }
    return ids;
  }

  /**
   * Each of the seed's pages as the seed would write it now, written again where it differs (a name changed, or the words did) and the page is
   * still exactly what the seed last wrote: its version is the one the seed kept, written by your Sylo, with nothing pinned. Anything else is the
   * person's or the article pass's, and left as it is.
   */
  async #redraw(day: string | undefined): Promise<void> {
    const made = madeOf(this.#host.kept);
    if (made === undefined) {
      return;
    }
    for (const each of await this.#wanted(day, made)) {
      await this.#redrawOne(each, made.pages);
    }
  }

  /** The seed's pages as they should read now. */
  async #wanted(day: string | undefined, made: Made): Promise<Wanted[]> {
    // an earlier role note says "first Sylo", and the guide has not moved: the two pages keep the words and the guide page that account has, and still follow a name,
    // until the migration (`GUIDE_MIGRATE`) replaces the note. Nothing here waits on the operator.
    const roleNote = Object.hasOwn(made.sylo, "role") ? await this.#note(made.sylo.role as number) : undefined;
    const waiting = roleNote !== undefined && FIRST_SYLO.test(roleNote.text);
    // the person's page also says they named their Sylo, while that note is kept: a person who forgot it still has their page follow their name. Not on an
    // account that has not moved: its page is written again only for a name, as it was
    const named = !waiting && Object.hasOwn(made.sylo, "named") && (await this.#kept(made.sylo.named as number)) ? optional(made.sylo, "named") : {};
    return [
      {
        address: YOU_PAGE_ADDRESS,
        notes: { ...made.you, ...named },
        article: () => (Object.hasOwn(made.you, "role") ? this.#drawing((names) => youArticle(day, { ...seedIds(made.you), ...named }, names)) : undefined),
      },
      {
        address: SYLO_PAGE_ADDRESS,
        notes: made.sylo,
        article: () =>
          Object.hasOwn(made.sylo, "role") && Object.hasOwn(made.sylo, "named")
            ? this.#drawing((names) => (waiting ? legacySyloArticle : syloArticle)(day, syloIds(made.sylo), names))
            : undefined,
      },
      ...(await Promise.all(
        GUIDE_PAGES.map(async (guide): Promise<Wanted> => {
          const ids = guideIdsOf(made.guide, guide);
          const personal = await this.#personal(new Set(Object.values(made.guide)));
          return {
            address: guide.address,
            notes: ids,
            article: () => {
              const article = guide.article(ids, personal);
              return article === undefined ? undefined : { article };
            },
          };
        }),
      )),
    ];
  }

  /**
   * The seed's own pages that are still exactly what it wrote and that read the same with the names as tokens: each with its version and the template.
   * What the names migration moves (`name-tokens.ts`), and nothing else: not a page the person or the pass wrote, and no note.
   */
  async tokenForms(): Promise<{ readonly id: string; readonly version: number; readonly template: string }[]> {
    const host = this.#host;
    const made = madeOf(host.kept);
    if (made === undefined) {
      return [];
    }
    const started = host.startedAt();
    const day = started === undefined ? undefined : await host.dayOf(started);
    const names = host.names();
    const forms: { id: string; version: number; template: string }[] = [];
    for (const each of await this.#wanted(day, made)) {
      if (each.address !== YOU_PAGE_ADDRESS && each.address !== SYLO_PAGE_ADDRESS) {
        continue;
      }
      const page = await host.pages.get({ address: each.address });
      const drawing = each.article();
      if (page !== undefined && drawing?.template !== undefined && this.#isSeeds(page, made.pages) && expandNames(drawing.template, names) === page.article) {
        forms.push({ id: page.id, version: page.version, template: drawing.template });
      }
    }
    return forms;
  }

  /** One page written again when it is the seed's still and says something else now; never over a note it would cite that is gone. */
  async #redrawOne(each: Wanted, seedPages: readonly string[]): Promise<void> {
    const host = this.#host;
    const page = await host.pages.get({ address: each.address });
    if (page === undefined || !this.#isSeeds(page, seedPages)) {
      return;
    }
    const drawing = each.article();
    if (drawing === undefined || drawing.article === page.article) {
      return;
    }
    for (const id of Object.values(each.notes)) {
      if (!(await this.#kept(id))) {
        return;
      }
    }
    try {
      const written = await this.#write({ id: page.id }, drawing, page.version, host.now());
      if (written.outcome === "done") {
        this.#drawn(written.page.id, written.page.version);
      }
    } catch (error) {
      if (!(error instanceof PageRefused)) {
        throw error;
      }
      this.#log("mepedia.seed_refused", { code: error.code });
    }
  }

  /** The version the seed last wrote a page at, when it kept one. */
  #drawnVersion(page: string): number | undefined {
    const value = this.#host.kept.get(DRAWN_KEY);
    const version = typeof value === "object" && value !== null ? (value as Record<string, unknown>)[page] : undefined;
    return typeof version === "number" && Number.isInteger(version) ? version : undefined;
  }

  /** Writes down the version the seed wrote a page at, so that any later change of it is known for someone else's. */
  #drawn(page: string, version: number): void {
    const value = this.#host.kept.get(DRAWN_KEY);
    const before = typeof value === "object" && value !== null ? (value as Record<string, number>) : {};
    this.#host.kept.put(DRAWN_KEY, { ...before, [page]: version });
  }

  #rememberGuide(page: string, ids: Readonly<Record<string, number>>): void {
    const before = madeOf(this.#host.kept);
    const rest = Object.fromEntries(Object.entries(before?.guide ?? {}).filter(([key]) => !key.startsWith(`${page}.`)));
    const own = Object.fromEntries(Object.entries(ids).map(([key, id]) => [`${page}.${key}`, id]));
    this.#host.kept.put(MADE_KEY, { ...emptyMade(before), guide: { ...rest, ...own } });
  }

  /** Whether the person's setting lets notes be kept: not while it can't be read, nor with remembering off. */
  async #remembering(): Promise<boolean> {
    const keeping = await this.#host.keeping();
    return keeping.state !== "unavailable" && (keeping.state !== "set" || keeping.keeping.remember);
  }

  /**
   * One page and its notes. A note kept by an earlier try is kept again by no one: its id was written down when it was made, and is used if
   * the note is still there. Returns 1 for a page made, else 0.
   */
  async #make(
    part: "you" | "sylo",
    words: SeedNotes["you"] | SeedNotes["sylo"],
    at: number,
    article: (ids: Record<string, number>, names: SeedNames) => string | undefined,
    target: Parameters<PageStore["write"]>[0],
    about?: NonNullable<NoteOrigin["about"]>,
    tokens?: Readonly<Record<string, string | undefined>>,
  ): Promise<number> {
    const host = this.#host;
    const ids: Record<string, number> = { ...(madeOf(host.kept)?.[part] ?? {}) };
    // The person says one of these already: a page that cites a note it lacks is no page, and the notes made for it are taken away below.
    const refused = await this.#makeNotes(part, words, ids, at, about, tokens);
    const drawing = refused ? undefined : this.#drawing((names) => article(ids, names));
    try {
      const written = drawing === undefined ? undefined : await this.#write(target, drawing, 0, at);
      if (written?.outcome === "done") {
        const before = madeOf(host.kept);
        host.kept.put(MADE_KEY, { ...emptyMade(before), [part]: ids, pages: [...(before?.pages ?? []), written.page.id] });
        this.#drawn(written.page.id, written.page.version);
        return 1;
      }
    } catch (error) {
      if (!(error instanceof PageRefused)) {
        throw error;
      }
      this.#log("mepedia.seed_refused", { code: error.code });
    }
    // No page came of these notes: they are not left kept with nothing to say them.
    await host.notes.remove({ ids: Object.values(ids) }, at);
    this.#remember(part, {});
    return 0;
  }

  /** The notes of one part of the seed that are not kept yet, each written down as it is kept. Says whether the person's own notes refused any of them. */
  async #makeNotes(
    part: "you" | "sylo",
    words: SeedNotes["you"] | SeedNotes["sylo"],
    ids: Record<string, number>,
    at: number,
    about: NoteOrigin["about"],
    tokens?: Readonly<Record<string, string | undefined>>,
  ): Promise<boolean> {
    let refused = false;
    for (const [name, text] of Object.entries(words)) {
      const id = ids[name];
      if (id !== undefined && (await this.#kept(id))) {
        continue;
      }
      const note = await this.#added(text, at, {
        outside: false,
        by: "sylo",
        importance: SEED_NOTE_IMPORTANCE,
        sourceOrigin: SEED_SOURCE,
        ...(about === undefined ? {} : { about }),
        ...(tokens?.[name] === undefined ? {} : { stored: tokens[name] }),
      });
      if (note === undefined) {
        refused = true;
        continue;
      }
      ids[name] = note.id;
      this.#remember(part, ids);
    }
    return refused;
  }

  /** One note of the seed's, kept through the checked add; undefined when the person has what it says already, and nothing of theirs is then the seed's. */
  async #added(text: string, at: number, origin: NoteOrigin): Promise<Note | undefined> {
    try {
      // The seed's own notes are not held against each other: the person's "started" and their Sylo's "hatched" share a day and a word, and one refusing the other left no page for the Sylo.
      const made = madeOf(this.#host.kept);
      return await this.#host.addNote(
        text,
        at,
        origin,
        new Set([...Object.values(made?.you ?? {}), ...Object.values(made?.sylo ?? {}), ...Object.values(made?.guide ?? {})]),
      );
    } catch (error) {
      if (error instanceof SameNoteRefused) {
        this.#log("mepedia.seed_refused", { code: error.code });
        return undefined;
      }
      throw error;
    }
  }

  async #kept(id: number): Promise<boolean> {
    return (await this.#host.notes.list({ limit: 1, before: id + 1 }))[0]?.id === id;
  }

  /** Writes down the ids kept so far for a part of the seed, before anything else is done with them. */
  #remember(part: "you" | "sylo", ids: Readonly<Record<string, number>>): void {
    this.#host.kept.put(MADE_KEY, { ...emptyMade(madeOf(this.#host.kept)), [part]: ids });
  }

  /**
   * An article as the generator writes it now: its words, and, with the names as tokens on, the very same template said with `{user}` and `{sylo}`
   * where the names stand (`SeedNames.tokens`). The store keeps the template only when it reads as exactly the words.
   */
  #drawing(build: (names: SeedNames) => string | undefined): Drawing | undefined {
    const names = this.#host.names();
    const article = build(names);
    if (article === undefined) {
      return undefined;
    }
    if (this.#host.nameTokens?.() !== true) {
      return { article };
    }
    const template = build({ ...names, tokens: true });
    return template === undefined || template === article ? { article } : { article, template };
  }

  async #write(target: Parameters<PageStore["write"]>[0], drawing: Drawing, version: number, at: number): Promise<Awaited<ReturnType<PageStore["write"]>>> {
    try {
      const written = await this.#host.pages.write(
        target,
        drawing.article,
        version,
        { by: "sylo", outside: false, system: true, ...(drawing.template === undefined ? {} : { template: drawing.template }) },
        at,
      );
      if (written.outcome === "done") {
        this.#wrote.push(written.page.id);
      }
      return written;
    } finally {
      await this.#host.tell();
    }
  }
}

/** A seed page as it should read now: where it lives, the notes it cites, and its article (undefined where a note it needs was never kept). */
interface Wanted {
  readonly address: string;
  readonly notes: Readonly<Record<string, number>>;
  readonly article: () => Drawing | undefined;
}

/** The person's notes as the article reads them. Only called when `role` is kept. */
const seedIds = (ids: Readonly<Record<string, number>>) => ({ role: ids.role as number, ...optional(ids, "started") });
const syloIds = (ids: Readonly<Record<string, number>>) => ({ role: ids.role as number, named: ids.named as number, ...optional(ids, "hatched") });

/** One reference page's note ids by sentence, from the record that holds every page's by `page.sentence`. */
function guideIdsOf(all: Readonly<Record<string, number>>, guide: { readonly key: string }): Record<string, number> {
  const prefix = `${guide.key}.`;
  return Object.fromEntries(Object.entries(all).flatMap(([key, id]): [string, number][] => (key.startsWith(prefix) ? [[key.slice(prefix.length), id]] : [])));
}

/** What was made so far, as the record is kept again: every member as it stands, so a change to one never loses another. */
function emptyMade(before: Made | undefined): Made {
  return { you: before?.you ?? {}, sylo: before?.sylo ?? {}, guide: before?.guide ?? {}, pages: before?.pages ?? [] };
}

/** `{ [name]: id }` when the id is there, else nothing, for a member that may be absent. */
function optional<K extends string>(ids: Readonly<Record<string, number>>, name: K): { readonly [P in K]?: number } {
  const id = ids[name];
  return id === undefined ? {} : ({ [name]: id } as { readonly [P in K]?: number });
}
