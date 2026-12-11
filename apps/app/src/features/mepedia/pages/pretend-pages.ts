/**
 * A pretend Sylo's Mepedia pages: the far end of the page frames (client protocol, rules 186 to 195 and 201 to 203), beside the notes'
 * stand-in (../noted/pretend) on the same socket, kept as close to the edge's pages desk as the screens can tell. The tests put src/core's
 * real chat store on it and drive the live pages (./live, ./articles) through that; the sample-data build's dev worlds do the same on a
 * clock (../noted/dev-notes). Nothing here is reachable from a build with a backend, and nothing here is the wire's own code.
 *
 *   const sylo = new PretendSylo({ now, minor: PAGE_RECEIPTS_MINOR, notes });
 *   const pages = new PretendPages(sylo, { now, pages: [{ subject: ANA, article: (notes) => `Ana is kind.[^n${notes.about("Ana")[0]}]` }] });
 *   pages.syloWrites(ANA, "…", talk.where());      // your Sylo writes a page in a turn: every connection told, then the receipt
 *   pages.elsewhereWrites(id, "…");                // another device's edit: told, no receipt
 *   pages.refuse = (frame) => ({ code: "citation_unknown", ref: "n9" });
 *
 * What it keeps to, because the screens depend on it: pages listed most recently changed first, fifty at a time; a page read whole by its id
 * or its address, `gone` for none; the person's edit and removal named under the notes' marker (another is `stale`) and from the version
 * drawn (another shows the page as it is, then `changed`); the gate's checks a person's edit meets (a line that doesn't parse, a citation of
 * a note not kept or not about the page's subject, a message not in the conversation, no words); every change told to every connection
 * (`page`, then `pages` following the one before) before its answer; and a receipt after them for a change your Sylo made in a turn.
 */

import { t } from "@lingui/core/macro";
import { slugify } from "@sylo/mepedia/address";
import { deriveArticle } from "@sylo/mepedia/article";
import type { ClientFrame, ListedPage, NoteSubject, ServerFrame } from "@sylo/protocol/client/frames";
import { subjectKey } from "@sylo/protocol/client/keeping";
import type { PretendSocket, PretendSylo, PretendWhere } from "../noted/pretend";

/** The notes the pretend Sylo keeps, as an article written for them reads them: each note's id, by a subject's name. */
export type PretendNotes = { about(name: string): number[]; unfiled(): number[] };

/** A page the pretend Sylo starts with: who it is about, and its article, written for the notes it keeps (their ids). */
export type PretendPage = {
  subject: NoteSubject | "you";
  article: string | ((notes: PretendNotes) => string);
  by?: "sylo" | "you" | "import";
  ago?: number;
  pins?: number;
  conflicts?: number;
  /** How much it matters, 0 to 100, as listed. */
  importance?: number;
};

type Kept = {
  page: string;
  address: string;
  title: string;
  article: string;
  version: number;
  by: "sylo" | "you" | "import";
  at: number;
  pins: number;
  conflicts: number;
  importance?: number;
  importanceBy?: "you";
};

type PageOp = Extract<ClientFrame, { type: "page_edit" | "page_remove" | "page_importance" }>;
type Refusal = { code: string; line?: number; ref?: string };

const YOU_ADDRESS = "person/you";

export class PretendPages {
  readonly #sylo: PretendSylo;
  readonly #now: () => number;
  readonly #after: number | undefined;
  readonly #pages = new Map<string, Kept>();
  readonly #done = new Map<string, ServerFrame[]>();
  #made = 0;
  #changed: number;
  /** What the app sent of pages, on any connection, in order. */
  readonly asked: ClientFrame[] = [];
  /** A refusal to give the person's edit or removal, asked before anything is checked. */
  refuse: ((frame: PageOp) => Refusal | undefined) | undefined;
  /** Told of the person's edit before it is looked at: a change made elsewhere just before it arrives. */
  beforeOp: ((frame: PageOp) => void) | undefined;
  /** A code to answer a read with in place of the page (`busy`, `no_keys`, `gone`), asked before the page is looked for. */
  refuseRead: ((frame: Extract<ClientFrame, { type: "page_get" }>) => string | undefined) | undefined;
  /** Reads that wait for `release()`. */
  holdReads = false;
  readonly #waiting: (() => void)[] = [];

  constructor(sylo: PretendSylo, options: { now: () => number; pages?: readonly PretendPage[]; after?: number }) {
    this.#sylo = sylo;
    this.#now = options.now;
    this.#after = options.after;
    this.#changed = options.now();
    const notes = this.#notes();
    for (const each of options.pages ?? []) {
      const article = typeof each.article === "string" ? each.article : each.article(notes);
      this.#keep(
        each.subject,
        deriveArticle(article).canonical ?? article,
        each.by ?? "sylo",
        this.#now() - (each.ago ?? 0),
        each.pins ?? 0,
        each.conflicts ?? 0,
        each.importance,
      );
    }
    const heard = sylo.heard;
    sylo.heard = (socket, frame) => {
      if (
        frame.type === "pages_list" ||
        frame.type === "page_get" ||
        frame.type === "page_edit" ||
        frame.type === "page_remove" ||
        frame.type === "page_importance"
      )
        this.#took(socket, frame);
      else heard?.(socket, frame);
    };
    const replay = sylo.replay;
    sylo.replay = (afterSeq) => [...(replay?.(afterSeq) ?? []), this.#pagesFrame()];
  }

  /** The pages it keeps now, most recently changed first. */
  get pages(): readonly Kept[] {
    return [...this.#pages.values()].sort((a, b) => b.at - a.at || (a.page < b.page ? 1 : -1));
  }

  /** The page it keeps for a subject (or the person's), if any. */
  pageOf(subject: NoteSubject | "you"): Kept | undefined {
    const key = subject === "you" ? undefined : subjectKey(subject.name);
    return [...this.#pages.values()].find((page) =>
      key === undefined ? page.address === YOU_ADDRESS : page.address !== YOU_ADDRESS && subjectKey(page.title) === key,
    );
  }

  release(): void {
    for (const answer of this.#waiting.splice(0)) answer();
  }

  /** Your Sylo writes a subject's page in a turn: every connection is told, then shown the receipt (rule 201). */
  syloWrites(subject: NoteSubject | "you", article: string, where: PretendWhere = {}, held?: number): string {
    const was = this.pageOf(subject);
    const canonical = deriveArticle(article).canonical ?? article;
    const page = was === undefined ? this.#keep(subject, canonical, "sylo", this.#now(), 0, 0) : this.#change(was, canonical, "sylo", 0);
    if (held !== undefined) page.conflicts += held;
    this.#tell([this.#line(page)]);
    this.#sylo.say({
      type: "page_receipt",
      page: page.page,
      version: page.version,
      change: was === undefined ? "made" : "written",
      cause: "turn",
      ...where,
      ...(held === undefined ? {} : { held }),
    });
    return page.page;
  }

  /** Your Sylo removes a page's article in a turn. */
  syloForgets(page: string, where: PretendWhere = {}): void {
    const kept = this.#pages.get(page);
    if (kept === undefined) return;
    const gone = this.#remove(kept);
    this.#tell([gone]);
    this.#sylo.say({ type: "page_receipt", page, version: gone.version, change: "forgotten", cause: "turn", ...where });
  }

  /** Another device edits a page: every connection told, and no receipt. */
  elsewhereWrites(page: string, article: string): void {
    const kept = this.#pages.get(page);
    if (kept === undefined) return;
    this.#tell([this.#line(this.#change(kept, deriveArticle(article).canonical ?? article, "you", kept.pins + 1))]);
  }

  /** Its store was read back under another marker (../noted/pretend `startAgain`, `readsBack`): every connection is told the pages anew. */
  toldAgain(): void {
    this.#changed = Math.max(this.#changed + 1, this.#now());
    this.#sylo.say(this.#pagesFrame());
  }

  /** Another device removes a page's article. */
  elsewhereRemoves(page: string): void {
    const kept = this.#pages.get(page);
    if (kept !== undefined) this.#tell([this.#remove(kept)]);
  }

  // ─────────────────────────────────────────

  #notes(): PretendNotes {
    const kept = this.#sylo.notes;
    return {
      about: (name) => kept.filter((note) => note.about?.some((subject) => subjectKey(subject.name) === subjectKey(name))).map((note) => note.note),
      unfiled: () => kept.filter((note) => note.about === undefined || note.about.length === 0).map((note) => note.note),
    };
  }

  #id(): string {
    this.#made += 1;
    return `P${String(this.#made).padStart(21, "0")}`;
  }

  #keep(subject: NoteSubject | "you", article: string, by: Kept["by"], at: number, pins: number, conflicts: number, importance?: number): Kept {
    const taken = new Set([...this.#pages.values()].map((page) => page.address));
    let address = subject === "you" ? YOU_ADDRESS : `${subject.kind}/${slugify(subject.name)}`;
    for (let n = 2; taken.has(address); n++) address = `${address.replace(/-\d+$/, "")}-${n}`;
    const page: Kept = {
      page: this.#id(),
      address,
      title: subject === "you" ? t`You` : subject.name,
      article,
      version: 1,
      by,
      at,
      pins,
      conflicts,
      ...(importance === undefined ? {} : { importance }),
    };
    this.#pages.set(page.page, page);
    return page;
  }

  #change(page: Kept, article: string, by: Kept["by"], pins: number): Kept {
    Object.assign(page, { article, by, version: page.version + 1, at: Math.max(this.#now(), page.at + 1), pins });
    return page;
  }

  #remove(page: Kept): Extract<ServerFrame, { type: "page" }> {
    this.#pages.delete(page.page);
    return { type: "page", page: page.page, version: page.version + 1, gone: this.#now() };
  }

  #line(page: Kept): Extract<ServerFrame, { type: "page" }> {
    const { article: _, pins: __, conflicts: ___, ...line } = page;
    return { type: "page", ...line, size: new TextEncoder().encode(page.article).length };
  }

  #listed(page: Kept): ListedPage {
    const { type: _, ...line } = this.#line(page) as Extract<ServerFrame, { type: "page" }> & ListedPage;
    return line;
  }

  #pagesFrame(after?: number): ServerFrame {
    return { type: "pages", store: this.#sylo.marker, count: this.#pages.size, changed: this.#changed, ...(after === undefined ? {} : { after }) };
  }

  /** A change told to every connection: its `page` frames, then `pages` following the one before (rule 190). */
  #tell(frames: ServerFrame[]): void {
    const after = this.#changed;
    this.#changed = Math.max(this.#changed + 1, this.#now());
    this.#sylo.say(...frames, this.#pagesFrame(after));
  }

  #whole(page: Kept): Extract<ServerFrame, { type: "page_article" }> {
    const { page: id, address, title, article, version, by, at, pins, conflicts } = page;
    return { type: "page_article", store: this.#sylo.marker, page: id, address, title, article, version, by, at, pins, conflicts } as Extract<
      ServerFrame,
      { type: "page_article" }
    >;
  }

  #took(socket: PretendSocket, frame: Extract<ClientFrame, { type: "pages_list" | "page_get" | "page_edit" | "page_remove" | "page_importance" }>): void {
    this.asked.push(frame);
    const answer = () => {
      if (frame.type === "pages_list") socket.say(this.#list(frame));
      else if (frame.type === "page_get") socket.say(this.#get(frame));
      else socket.say(...this.#op(frame));
    };
    const later = () => (this.#after === undefined ? answer() : setTimeout(answer, this.#after));
    if (this.holdReads && frame.type === "page_get") this.#waiting.push(later);
    else later();
  }

  #list(frame: Extract<ClientFrame, { type: "pages_list" }>): ServerFrame {
    const ordered = this.pages;
    const before = frame.before;
    const from = before === undefined ? ordered : ordered.filter((page) => page.at < before.at || (page.at === before.at && page.page < before.page));
    return {
      type: "pages_page",
      requestId: frame.requestId,
      store: this.#sylo.marker,
      pages: from.slice(0, 50).map((page) => this.#listed(page)),
      more: from.length > 50,
    };
  }

  #get(frame: Extract<ClientFrame, { type: "page_get" }>): ServerFrame {
    const code = this.refuseRead?.(frame);
    if (code !== undefined) return { type: "page_article", requestId: frame.requestId, code } as ServerFrame;
    const page =
      "page" in frame && frame.page !== undefined ? this.#pages.get(frame.page) : [...this.#pages.values()].find((each) => each.address === frame.address);
    if (page === undefined) return { type: "page_article", requestId: frame.requestId, code: "gone" } as ServerFrame;
    return { ...this.#whole(page), requestId: frame.requestId } as ServerFrame;
  }

  #op(frame: PageOp): ServerFrame[] {
    const done = this.#done.get(frame.opId);
    if (done !== undefined) return done;
    const refused = (refusal: Refusal, ...before: ServerFrame[]): ServerFrame[] => [
      ...before,
      { type: "page_result", opId: frame.opId, outcome: "refused", ...refusal } as ServerFrame,
    ];
    if (frame.store !== this.#sylo.marker) return refused({ code: "stale" });
    this.beforeOp?.(frame);
    const turned = this.refuse?.(frame);
    if (turned !== undefined) return refused(turned);
    if (frame.type === "page_remove") {
      const page = this.#pages.get(frame.page);
      if (page === undefined) return refused({ code: "gone" });
      if (page.version !== frame.version) return refused({ code: "changed" }, { ...this.#whole(page), opId: frame.opId } as ServerFrame);
      const gone = this.#remove(page);
      this.#tell([gone]);
      return this.#remember(frame.opId, { type: "page_result", opId: frame.opId, outcome: "done", page: page.page, version: gone.version });
    }
    if (frame.type === "page_importance") {
      const page = this.#pages.get(frame.page);
      if (page === undefined) return refused({ code: "gone" });
      if (page.version !== frame.version) return refused({ code: "changed" }, { ...this.#whole(page), opId: frame.opId } as ServerFrame);
      Object.assign(page, { version: page.version + 1, importance: frame.importance, importanceBy: "you" });
      this.#tell([this.#line(page)]);
      return this.#remember(frame.opId, { type: "page_result", opId: frame.opId, outcome: "done", page: page.page, version: page.version });
    }
    // which page: one by its id, or a subject's or the person's not made yet
    const current = "page" in frame && frame.page !== undefined ? this.#pages.get(frame.page) : undefined;
    const subject: NoteSubject | "you" | undefined = "you" in frame && frame.you ? "you" : "subject" in frame ? frame.subject : undefined;
    if ("page" in frame && frame.page !== undefined) {
      if (current === undefined) return refused({ code: "gone" });
      if (current.version !== frame.version) return refused({ code: "changed" }, { ...this.#whole(current), opId: frame.opId } as ServerFrame);
    } else if (subject !== undefined) {
      const made = this.pageOf(subject);
      if (made !== undefined) return refused({ code: "changed" }, { ...this.#whole(made), opId: frame.opId } as ServerFrame);
      if (subject !== "you" && this.#notes().about(subject.name).length === 0) return refused({ code: "subject_unknown" });
    }
    const article = frame.article.replace(/\r\n?/g, "\n");
    if (article.trim() === "") return refused({ code: "article_empty" });
    const derived = deriveArticle(article);
    const refusal = derived.problems.find((problem) => problem.kind === "refusal");
    if (refusal !== undefined || derived.canonical === null)
      return refused({ code: "article_unparsed", ...(refusal === undefined ? {} : { line: refusal.line }) });
    const had = new Set(current === undefined ? [] : deriveArticle(current.article).citations);
    const yours = current?.address === YOU_ADDRESS || subject === "you";
    const about = yours ? undefined : (current?.title ?? (typeof subject === "object" ? subject.name : undefined));
    for (const ref of derived.citations) {
      const number = Number(ref.slice(1));
      // a web page the article keeps (an About your Sylo read): the store's gate holds where it may stand; here it names a source or nothing
      if (ref.startsWith("w")) {
        if (!derived.sources.some((source) => source.ref === ref)) return refused({ code: "citation_malformed" });
        continue;
      }
      if (ref.startsWith("t")) {
        if (number > this.#sylo.latestSeq) return refused({ code: "citation_unknown", ref });
        continue;
      }
      const note = this.#sylo.notes.find((each) => each.note === number);
      if (note === undefined) return refused({ code: "citation_unknown", ref });
      const ours =
        about === undefined
          ? note.about === undefined || note.about.length === 0 || note.by === "you"
          : note.about?.some((each) => subjectKey(each.name) === subjectKey(about)) === true;
      if (!had.has(ref) && !ours) return refused({ code: "citation_foreign", ref });
    }
    const pins = Math.min(32, (current?.pins ?? 0) + changedClaims(current?.article ?? "", derived.canonical));
    const page =
      current === undefined
        ? this.#keep(subject ?? "you", derived.canonical, "you", this.#now(), pins, 0)
        : current.article === derived.canonical
          ? current
          : this.#change(current, derived.canonical, "you", pins);
    if (page !== current || current.version !== frame.version) this.#tell([this.#line(page)]);
    return this.#remember(frame.opId, { type: "page_result", opId: frame.opId, outcome: "done", page: page.page, version: page.version });
  }

  #remember(opId: string, result: ServerFrame): ServerFrame[] {
    this.#done.set(opId, [result]);
    return [result];
  }
}

/** How many claims of an article differ from the one before (a fact, a link, the lead, a section): what the person's write pins. */
function changedClaims(before: string, after: string): number {
  const was = deriveArticle(before);
  const now = deriveArticle(after);
  const claims = (derived: ReturnType<typeof deriveArticle>) =>
    new Set([
      ...derived.facts.map((fact) => `fact:${fact.predicate}:${fact.value}`),
      ...derived.links.filter((link) => link.origin === "row").map((link) => `link:${link.relation}:${link.target.type}/${link.target.slug}`),
      `lead:${derived.lead}`,
      ...derived.sections.map((section) => `section:${section.title}:${section.text}`),
    ]);
  const a = claims(was);
  const b = claims(now);
  return [...b].filter((claim) => !a.has(claim)).length;
}
