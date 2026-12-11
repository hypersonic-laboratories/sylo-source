// The person's Mepedia pages on the wire (client protocol, rules 186 to 195): a device lists them by recency, reads one whole, and writes or
// removes one as the person, each op done once however often it is sent; every change, whoever made it (a device, your Sylo, the forget
// cascade, a correction's cut), is told to every connection that reads pages; and a content-free frame says how many there are and when
// they last changed. The store's one gate does every write: this desk hands it the person's article and passes its answer on. Nothing here
// keeps a word of a page: the store does, sealed, and what this writes beside it holds ids, numbers, codes and times.
import { type Page, PageRefused, type PageStore, type PageTarget } from "@sylo/loop/store";
import { utf8Length } from "@sylo/mepedia/limits";
import {
  type ListedPage,
  listedPageSchema,
  MAX_PAGE_LINES,
  type PageArticleFrame,
  type PageFrame,
  type PageGetFrame,
  type PageImportanceFrame,
  type PageKeptOpFrame,
  type PageReceiptFrame,
  type PageResultFrame,
  type PagesFrame,
  type PagesListFrame,
  type PagesPageFrame,
  pageArticleFrameSchema,
  pageFrameSchema,
  pageReceiptFrameSchema,
  type ServerFrame,
} from "@sylo/protocol/client/frames";
import { type Log, logEvent } from "./log.ts";
import { Allowance, type Allowances, NOTE_OP_MEMORY_MS, NOTE_OPS_REMEMBERED, newAllowances } from "./notes.ts";
import type { PageWatch } from "./page-watch.ts";
import { SealedStoreLocked } from "./sealed-store.ts";
import type { StickerSighting } from "./stickers.ts";

/** The time that stands for the latest change to the pages (rule 187): later with each, so no two changes share one. */
const CHANGED_KEY = "pages.changed";
/**
 * The most `page` frames one change sends each connection (rule 190). A change of more, as forgetting every note may be, is told by a
 * `pages` that follows nothing a device holds, so each lists again: what a change sends stays bounded by this, whatever it touched.
 */
export const MAX_PAGES_TOLD = 100;
/**
 * The most reads by address a minute (rule 189), beside the lists they count with: the store finds a page by its address only by opening
 * every page, up to a second at its largest, where a read by id opens one. A device has every page's id from its list and the `page`
 * frames, and reads by id; an address is for a person typing one, or a link to a page not paged in.
 */
export const PAGE_ADDRESS_READS_A_MINUTE = 10;

/** The ops remembered, as the notes' are: an id the device made, when it was done, and its answer, which holds an id and numbers. */
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS page_ops (
    op TEXT PRIMARY KEY,
    at INTEGER NOT NULL,
    result TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS page_ops_at ON page_ops (at);
`;

/** What an op came to: what its `page_result` holds besides its `opId`. */
type OpResult = Omit<PageResultFrame, "type" | "opId">;

/** The turn whose commands change pages: what its receipts name (rule 201). */
export interface PageWork {
  readonly turn: string;
  /** The side thread the turn is in; none in the main thread. */
  readonly thread: () => string | undefined;
  /** The person's message the turn answers. */
  readonly seq: () => number | undefined;
}

export interface PagesHost {
  /** Where events go: Workers Logs, and your Sylo's record. Workers Logs alone when absent. */
  readonly log?: Log;
  readonly storage: Pick<DurableObjectStorage, "sql" | "kv">;
  /** The person's pages, sealed for an account's Sylo. */
  readonly pages: PageStore;
  /** The marker of the store the notes' ids and the pages' versions are counted under (rules 138 and 187): the notes desk's. */
  readonly marker: () => string;
  readonly now: () => number;
  /** Whether pages can be read now: always for a plaintext Sylo, and for a sealed one while it holds a session's keys. */
  readonly ready: () => boolean;
  /** Sends a frame to every connection that had its sync, each as its minor reads it: one that reads no pages gets none. */
  readonly broadcast: (frame: ServerFrame) => void;
  readonly sendTo: (socket: WebSocket, frame: ServerFrame) => void;
  /** Asks the person's devices for a session. */
  readonly rekey: () => void;
  /** A page changed: what the outbox holds goes to the backend. */
  readonly changed: () => void;
  /** Something failed that the person can't see, for the error tracker: never anything of a page. */
  readonly failed: (error: unknown) => void;
  /** The minute's ops and lists, counted with the notes' (rule 191). */
  readonly allowances?: Allowances;
  /** A page was removed, by a device or by your Sylo's command: a debug trace that may quote it goes (client protocol, rule 649). */
  readonly forget?: () => void;
  /** Told when your Sylo's own command made, wrote or forgot a page: the activity log keeps one event (rule 682). It is given a page's id, never its words. */
  readonly audited?: (change: { readonly item: string }) => void;
  /**
   * Told each `page_receipt` it sends (rule 201): the receipts desk keeps a pointer to it for a sync to replay (rules 860 to 866). It is given
   * the frame as sent, ids and numbers only, and never fails or holds up the change.
   */
  readonly receipted?: (frame: PageReceiptFrame) => Promise<void>;
  /** Runs a change of your Sylo's commands in its turn among the frames, as the notes' are (`NotesHost.serialize`). In place when absent. */
  readonly serialize?: <T>(task: () => Promise<T>) => Promise<T>;
  /**
   * The sticker desk, told when a change kept a page (every page holds an article), whoever made it: a device's edit, your Sylo's write, an
   * import's pass. It queues, and never fails or holds up the change.
   */
  readonly saw?: (seen: StickerSighting) => void;
}

export class PagesDesk {
  readonly #host: PagesHost;
  readonly #log: Log;
  readonly #allowances: Allowances;
  readonly #addressReads = new Allowance(PAGE_ADDRESS_READS_A_MINUTE);
  /**
   * The pages the store said it kept, changed or removed since the last telling, by id, with the version a removal took. The store says so
   * from inside a step that may be undone, so each is read again before it is told.
   */
  readonly #pending = new Map<string, number | undefined>();
  /** Pages changed while hushed, until they are told. */
  readonly #hushed = new Set<string>();
  #hushing = 0;

  constructor(host: PagesHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
    this.#allowances = host.allowances ?? newAllowances();
    host.storage.sql.exec(SCHEMA);
  }

  /**
   * The pages as your Sylo's commands write them: the store's own, through its one gate with the writer the command names, each change told
   * to every connection as a device's is, in its turn among the frames, as `NotesDesk.announcing` does for notes. A write the gate refuses
   * throws as the store's does, and tells nothing. Reads pass through. For a turn's commands (`work`), each change made is followed by a
   * `page_receipt` (rules 201 to 203) naming the turn, its thread and the message it answers: ids and numbers, never a word.
   */
  announcing(work?: PageWork): PageStore {
    const { pages } = this.#host;
    const serialize = this.#host.serialize ?? (<T>(task: () => Promise<T>) => task());
    const told = <T>(
      change: () => Promise<T>,
      receipt: (answer: T) => Omit<PageReceiptFrame, "type" | "cause" | "turn" | "thread" | "seq"> | undefined,
    ): Promise<T> =>
      serialize(async () => {
        let answer: T | undefined;
        try {
          answer = await change();
          return answer;
        } finally {
          // Whatever the store changed, a refusal's undone step included, which the telling reads again and finds as it was.
          await this.tell();
          const made = answer === undefined || work === undefined ? undefined : receipt(answer);
          if (made !== undefined && work !== undefined) {
            this.#receipt(made, work);
            this.#host.audited?.({ item: made.page });
          }
        }
      });
    return {
      get: (which) => pages.get(which),
      list: (page) => pages.list(page),
      count: () => pages.count(),
      setImportance: (id, expectedVersion, importance) => pages.setImportance(id, expectedVersion, importance),
      write: (target, article, expectedVersion, writer, at) =>
        told(
          () => pages.write(target, article, expectedVersion, writer, at),
          (written) =>
            written.outcome === "done" && written.page.version !== expectedVersion
              ? {
                  page: written.page.id,
                  version: written.page.version,
                  change: expectedVersion === 0 ? "made" : "written",
                  ...(written.held.length === 0 ? {} : { held: written.held.length }),
                }
              : undefined,
        ),
      remove: (id, expectedVersion, writer, at) =>
        told(
          async () => {
            const removal = await pages.remove(id, expectedVersion, writer, at);
            if (removal.outcome === "done") {
              this.#host.forget?.();
            }
            return removal;
          },
          (removal) => (removal.outcome === "done" ? { page: removal.id, version: removal.version, change: "forgotten" } : undefined),
        ),
    };
  }

  /** A receipt to every connection that reads them (rule 201): sent once, live, never replayed, so a reconnect brings none twice. */
  #receipt(change: Omit<PageReceiptFrame, "type" | "cause" | "turn" | "thread" | "seq">, work: PageWork): void {
    const thread = work.thread();
    const seq = work.seq();
    const frame: PageReceiptFrame = {
      type: "page_receipt",
      ...change,
      cause: "turn",
      turn: work.turn,
      ...(thread === undefined ? {} : { thread }),
      ...(seq === undefined ? {} : { seq }),
    };
    if (pageReceiptFrameSchema.safeParse(frame).success) {
      this.#host.broadcast(frame);
      void this.#host.receipted?.(frame);
    } else {
      this.#log("pages.unsendable", { pages: 1 });
    }
  }

  /**
   * How the page a receipt is about stands now (rules 862 and 863): `current` when it reads as the change left it (a forgotten page, as long as
   * none is kept under its id), `changed` when it reads otherwise, `gone` when a page made or written is out of the pages. The line is told while
   * the page is kept, as `page` would tell it: no word of the article.
   */
  async receiptStanding(
    id: string,
    version: number,
    forgot: boolean,
  ): Promise<{ readonly standing: "current" | "changed" | "gone"; readonly shown?: ListedPage }> {
    const page = await this.#host.pages.get({ id });
    if (forgot) {
      return { standing: page === undefined ? "current" : "changed" };
    }
    if (page === undefined) {
      return { standing: "gone" };
    }
    const line = lineOf(page);
    const shown = listedPageSchema.safeParse(line).success ? { shown: line } : {};
    return { standing: page.version === version ? "current" : "changed", ...shown };
  }

  /** What moves on with every change of the pages told, whoever made it: a time, and nothing of a page. */
  stamp(): string {
    return String(this.#changed());
  }

  /** The store's watcher (`watchPages`): each page it keeps, changes or removes waits here to be told. */
  readonly watch: PageWatch = (id, gone) => {
    this.#pending.set(id, gone);
    if (this.#hushing > 0) {
      this.#hushed.add(id);
    } else {
      this.#hushed.delete(id);
    }
  };

  /**
   * Runs a change whose pages are told as any are, but are not said to the sticker book to have been made: the person's own page and your Sylo's,
   * which the seed (./mepedia-seed) makes, are not the first page your Sylo writes for them. The change must be one made in its turn.
   */
  async hushed<T>(change: () => Promise<T>): Promise<T> {
    this.#hushing++;
    try {
      return await change();
    } finally {
      this.#hushing--;
    }
  }

  /** The `pages` of a sync (rule 187): the store's marker, how many pages are kept, and the time that stands for their latest change. */
  async syncFrame(): Promise<PagesFrame> {
    return { type: "pages", store: this.#host.marker(), count: await this.#host.pages.count(), changed: this.#changed() };
  }

  /**
   * The pages may be others than a device holds: a history was read back into this storage, under a new marker. What the read-back changed
   * is told by that marker, not page by page: every connected device is told at once and lists again.
   */
  async renew(): Promise<void> {
    this.#pending.clear();
    this.#host.broadcast(await this.syncFrame());
  }

  /**
   * A device asks for a page of the list (rule 188): answered on its connection alone. A sealed Sylo without keys reads nothing and says
   * so; past the minute's lists nothing is read either.
   */
  async list(socket: WebSocket, frame: PagesListFrame): Promise<void> {
    const refuse = (code: string): void => {
      this.#log("pages.list", { code });
      this.#host.sendTo(socket, { type: "pages_page", requestId: frame.requestId, pages: [], more: false, code });
    };
    if (!this.#host.ready()) {
      refuse("no_keys");
      this.#host.rekey();
      return;
    }
    if (!this.#allowances.lists.take(this.#host.now())) {
      refuse("busy");
      return;
    }
    let found: readonly Page[];
    try {
      // One more than a page tells whether another follows.
      const before = frame.before === undefined ? {} : { before: { at: frame.before.at, id: frame.before.page } };
      found = await this.#host.pages.list({ limit: MAX_PAGE_LINES + 1, ...before });
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        throw error;
      }
      refuse("no_keys");
      this.#host.rekey();
      return;
    }
    const lines: ListedPage[] = [];
    let unsendable = 0;
    for (const page of found.slice(0, MAX_PAGE_LINES)) {
      const line = lineOf(page);
      if (listedPageSchema.safeParse(line).success) {
        lines.push(line);
      } else {
        unsendable += 1;
      }
    }
    if (unsendable > 0) {
      this.#log("pages.unsendable", { pages: unsendable });
    }
    const more = found.length > MAX_PAGE_LINES;
    this.#log("pages.list", { pages: lines.length, more });
    this.#host.sendTo(socket, { type: "pages_page", requestId: frame.requestId, pages: lines, more, store: this.#host.marker() } satisfies PagesPageFrame);
  }

  /**
   * A device reads one page whole (rule 189), by its id or its address: answered on its connection alone, counted with the lists, and by
   * address also among `PAGE_ADDRESS_READS_A_MINUTE`.
   */
  async get(socket: WebSocket, frame: PageGetFrame): Promise<void> {
    const refuse = (code: string): void => {
      this.#log("pages.get", { code });
      this.#host.sendTo(socket, { type: "page_article", requestId: frame.requestId, code });
    };
    if (!this.#host.ready()) {
      refuse("no_keys");
      this.#host.rekey();
      return;
    }
    if (!this.#allowances.lists.take(this.#host.now()) || (frame.address !== undefined && !this.#addressReads.take(this.#host.now()))) {
      refuse("busy");
      return;
    }
    let page: Page | undefined;
    try {
      page = await this.#host.pages.get(frame.page === undefined ? { address: frame.address ?? "" } : { id: frame.page });
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        throw error;
      }
      refuse("no_keys");
      this.#host.rekey();
      return;
    }
    const answer = page === undefined ? undefined : this.#article(page, { requestId: frame.requestId });
    if (answer === undefined) {
      refuse("gone");
      return;
    }
    this.#log("pages.get", { bytes: utf8Length(answer.article ?? "") });
    this.#host.sendTo(socket, answer);
  }

  /**
   * A device's edit or removal (rule 191): answered on its connection alone, after the frames that tell every connection of its change.
   * Done once: an op remembered is answered as it was, and changes nothing. Refused, it changed nothing and is forgotten.
   */
  async op(socket: WebSocket, frame: PageKeptOpFrame): Promise<void> {
    const result = await this.#answer(socket, frame);
    this.#log("pages.op", { op: frame.type, outcome: result.outcome, code: result.code });
    this.#host.sendTo(socket, { type: "page_result", opId: frame.opId, ...result });
    if (result.code === "no_keys") {
      this.#host.rekey();
    }
  }

  async #answer(socket: WebSocket, frame: PageKeptOpFrame): Promise<OpResult> {
    const now = this.#host.now();
    // Without keys nothing is read, the remembered ops included: the answer says nothing about any page.
    if (!this.#host.ready()) {
      return refused("no_keys");
    }
    const remembered = this.#remembered(frame.opId, now);
    if (remembered !== undefined) {
      return remembered;
    }
    if (!this.#allowances.ops.take(now)) {
      return refused("busy");
    }
    // A version counts under one store: under another marker it may stand for another page's words (rules 138 and 191).
    if (frame.store !== this.#host.marker()) {
      return refused("stale");
    }
    let result: OpResult;
    try {
      result = await this.#carryOut(socket, frame, now);
    } catch (error) {
      const refusal = refusalOf(error);
      if (refusal === undefined) {
        throw error;
      }
      return refusal;
    }
    if (result.outcome === "done") {
      // Remembered before anything is told: the store's change and this row are written with nothing awaited between them, so the
      // object's storage commits them together, and no device hears of a change whose op, sent again, would be done again.
      this.#host.storage.sql.exec("INSERT INTO page_ops (op, at, result) VALUES (?, ?, ?)", frame.opId, now, JSON.stringify(result));
      this.#forgetOldest();
      await this.tell();
      if (frame.type === "page_edit") {
        // The person's own article for a page, kept: after the telling, as every sighting is.
        this.#host.saw?.({ fact: "page_written" });
      }
    }
    return result;
  }

  #carryOut(socket: WebSocket, frame: PageKeptOpFrame, now: number): Promise<OpResult> {
    switch (frame.type) {
      case "page_edit":
        return this.#edit(socket, frame, now);
      case "page_remove":
        return this.#remove(socket, frame, now);
      case "page_importance":
        return this.#importance(socket, frame);
    }
  }

  /** The person's article for a page, whole, from the version they drew it at: written by the gate as theirs, so it pins what they changed. */
  async #edit(socket: WebSocket, frame: Extract<PageKeptOpFrame, { type: "page_edit" }>, now: number): Promise<OpResult> {
    const target: PageTarget = frame.page !== undefined ? { id: frame.page } : { subject: frame.subject ?? "you" };
    const write = await this.#host.pages.write(target, frame.article, frame.version, { by: "you", outside: false }, now);
    if (write.outcome === "gone") {
      return refused("gone");
    }
    if (write.outcome === "changed") {
      this.#show(socket, write.page, frame.opId);
      return refused("changed");
    }
    return { outcome: "done", page: write.page.id, version: write.page.version, ...(write.long ? { long: true } : {}) };
  }

  /** The person removes a page's article, at the version they saw (rule 192): the notes it cites stay. */
  async #remove(socket: WebSocket, frame: Extract<PageKeptOpFrame, { type: "page_remove" }>, now: number): Promise<OpResult> {
    const removal = await this.#host.pages.remove(frame.page, frame.version, { by: "you", outside: false }, now);
    if (removal.outcome === "gone") {
      return refused("gone");
    }
    if (removal.outcome === "changed") {
      this.#show(socket, removal.page, frame.opId);
      return refused("changed");
    }
    return { outcome: "done", page: removal.id, version: removal.version };
  }

  /**
   * The person sets how much a page matters, at the version they saw (rule 386): one version on, its article, `by` and `at` untouched, and its
   * importance theirs from then on (`importanceBy`). Done even when the value is the one the page shows.
   */
  async #importance(socket: WebSocket, frame: PageImportanceFrame): Promise<OpResult> {
    const set = await this.#host.pages.setImportance(frame.page, frame.version, frame.importance);
    if (set.outcome === "gone") {
      return refused("gone");
    }
    if (set.outcome === "changed") {
      this.#show(socket, set.page, frame.opId);
      return refused("changed");
    }
    return { outcome: "done", page: set.page.id, version: set.page.version };
  }

  /** The page as it is now, to the device whose op it refuses for a change meanwhile, so the person can redo theirs on it (rule 191). */
  #show(socket: WebSocket, page: Page, opId: string): void {
    const answer = this.#article(page, { opId });
    if (answer !== undefined) {
      this.#host.sendTo(socket, answer);
    }
  }

  /**
   * Tells every connection of the pages the store changed since the last telling (rule 190): a `page` for each, as it is now or gone, then
   * the `pages` that follows them, with the time before so a device knows it missed none. Past `MAX_PAGES_TOLD`, the `pages` alone, which
   * follows nothing a device holds. Then the outbox goes.
   *
   * The change is made by now, so nothing here may fail its caller. The time that stands for the latest change moves on first, in the
   * storage: if the telling then fails, it is reported, and every device still learns its list is stale from the next `pages` it reads.
   */
  async tell(): Promise<void> {
    if (this.#pending.size === 0) {
      return;
    }
    const pending = [...this.#pending];
    this.#pending.clear();
    const after = this.#changed();
    const changed = Math.max(this.#host.now(), after + 1);
    this.#host.storage.kv.put(CHANGED_KEY, changed);
    try {
      const frames: PageFrame[] = [];
      let loud = false;
      for (const [id, gone] of pending.length > MAX_PAGES_TOLD ? [] : pending) {
        const frame = await this.#frameOf(id, gone, changed);
        if (frame !== undefined) {
          frames.push(frame);
          loud ||= frame.gone === undefined && !this.#hushed.has(id);
        }
        this.#hushed.delete(id);
      }
      for (const frame of frames) {
        this.#host.broadcast(frame);
      }
      const count = await this.#host.pages.count();
      this.#host.broadcast({ type: "pages", store: this.#host.marker(), count, changed, ...(pending.length > MAX_PAGES_TOLD ? {} : { after }) });
      // A page told as it is now was kept with its article; past the most told, that some page is kept says as much.
      if (pending.length > MAX_PAGES_TOLD ? count > 0 : loud) {
        this.#host.saw?.({ fact: "page_made" });
        this.#host.saw?.({ fact: "pages", count });
      }
    } catch (error) {
      this.#log("pages.untold", { pages: pending.length });
      this.#host.failed(error);
    }
    this.#host.changed();
  }

  /** What to tell of a page the store said it changed: as it is now, or gone at the version its removal took; nothing when neither holds. */
  async #frameOf(id: string, gone: number | undefined, at: number): Promise<PageFrame | undefined> {
    const page = await this.#host.pages.get({ id });
    if (page !== undefined) {
      const frame: PageFrame = { type: "page", ...lineOf(page) };
      if (pageFrameSchema.safeParse(frame).success) {
        return frame;
      }
      this.#log("pages.unsendable", { pages: 1 });
      return undefined;
    }
    // A page made and undone in the same step never was.
    return gone === undefined ? undefined : { type: "page", page: id, version: gone, gone: at };
  }

  /** A page whole, as `page_article` carries it: undefined, and counted, for one no frame can carry, which the store's limits rule out. */
  #article(page: Page, answering: { readonly requestId: string } | { readonly opId: string }): PageArticleFrame | undefined {
    const frame: PageArticleFrame = {
      type: "page_article",
      ...answering,
      store: this.#host.marker(),
      page: page.id,
      address: page.address,
      title: page.title.toWellFormed(),
      article: page.article.toWellFormed(),
      version: page.version,
      by: page.by,
      at: page.at,
      pins: page.pins.length,
      conflicts: page.conflicts,
    };
    if (pageArticleFrameSchema.safeParse(frame).success) {
      return frame;
    }
    this.#log("pages.unsendable", { pages: 1 });
    return undefined;
  }

  #changed(): number {
    const kept: unknown = this.#host.storage.kv.get(CHANGED_KEY);
    return typeof kept === "number" && Number.isSafeInteger(kept) && kept >= 0 ? kept : 0;
  }

  /** The answer an op got when it was done, if that was less than a day ago; what is older is forgotten here. */
  #remembered(opId: string, now: number): OpResult | undefined {
    const { sql } = this.#host.storage;
    sql.exec("DELETE FROM page_ops WHERE at <= ?", now - NOTE_OP_MEMORY_MS);
    const row = sql.exec("SELECT result FROM page_ops WHERE op = ?", opId).toArray()[0];
    return typeof row?.result === "string" ? (JSON.parse(row.result) as OpResult) : undefined;
  }

  /** Keeps the newest ops and forgets the rest, as the notes' are (rule 150): none is refused for want of room. */
  #forgetOldest(): void {
    this.#host.storage.sql.exec(
      "DELETE FROM page_ops WHERE op IN (SELECT op FROM page_ops ORDER BY at DESC, rowid DESC LIMIT -1 OFFSET ?)",
      NOTE_OPS_REMEMBERED,
    );
  }
}

function refused(code: string): OpResult {
  return { outcome: "refused", code };
}

/**
 * What a store threw at an op, as its answer: no keys after all, or the gate's own code with the line or the citation it is about, numbers
 * and an id, never a word (rule 191). Anything else is no refusal.
 */
function refusalOf(error: unknown): OpResult | undefined {
  if (error instanceof SealedStoreLocked) {
    return refused("no_keys");
  }
  if (!(error instanceof PageRefused)) {
    return undefined;
  }
  return { ...refused(error.code), ...(error.line === undefined ? {} : { line: error.line }), ...(error.ref === undefined ? {} : { ref: error.ref }) };
}

/** A page as a list and a `page` frame carry it (rule 188): no word of its article, only how many bytes it holds. */
function lineOf(page: Page): ListedPage {
  return {
    page: page.id,
    address: page.address,
    title: page.title.toWellFormed(),
    version: page.version,
    by: page.by,
    at: page.at,
    size: utf8Length(page.article),
    ...(page.importance === undefined ? {} : { importance: page.importance }),
    ...(page.importanceBy === undefined ? {} : { importanceBy: page.importanceBy }),
  };
}
