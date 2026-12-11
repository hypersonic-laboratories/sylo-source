// The person's sources on the wire (client protocol, rules 359 to 369 and 375): where each fact was learned. A device lists them a page at a
// time, reads one, and forgets everything that rests on one with an op done once however often it is sent; every change, whoever made it (a
// fact kept, corrected or removed that moves a `facts` count, a thread erased, the backfill), is told to every connection that reads sources;
// and a content-free frame says how many there are, when they last changed and which store they belong to. Nothing here keeps a word of a
// source: the store does, sealed, and what this writes beside it holds ids, counts, codes and times.

import type { Source, SourceAnchor, SourceStore } from "@sylo/loop/sources";
import {
  type ListedSource,
  listedSourceSchema,
  MAX_PAGE_SOURCES,
  type NoteResultFrame,
  type noteCodes,
  type ServerFrame,
  type SourceForgetFrame,
  type SourceGetFrame,
  type SourcesFrame,
  type SourcesListFrame,
  type SourcesPageFrame,
  sourceFrameSchema,
} from "@sylo/protocol/client/frames";
import { type Log, logEvent } from "./log.ts";
import { type Allowances, NOTE_OP_MEMORY_MS, NOTE_OPS_REMEMBERED, newAllowances } from "./notes.ts";
import { SealedStoreLocked } from "./sealed-store.ts";

/** The time that stands for the latest change to the sources (rule 363): later with each, so no two changes share one. */
const CHANGED_KEY = "sources.changed";
/**
 * The most `source` frames one change sends each connection (rule 366). A change of more is told by a `sources` that follows nothing a device
 * holds, so each lists again: what a change sends stays bounded by this, whatever it touched.
 */
export const MAX_SOURCES_TOLD = 100;

/** The ops remembered, as the notes' are: an id the device made, when it was done, and its answer, which holds a count and no word. */
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS source_ops (
    op TEXT PRIMARY KEY,
    at INTEGER NOT NULL,
    result TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS source_ops_at ON source_ops (at);
`;

/** Why an op wasn't carried out, or a list not made (rule 368). */
type SourceCode = (typeof noteCodes)[number];

/** One time for the latest change and the one it follows. */
type Stamp = { readonly after: number; readonly changed: number };

/** What an op came to: what its `note_result` holds besides its `opId`. */
type OpResult = Omit<NoteResultFrame, "type" | "opId">;

/** The sources a change touched: these ids, or every one when it is not known which (a removal of many notes at once). */
export type TouchedSources = Iterable<string> | "all";

export interface SourcesHost {
  /** Where events go: Workers Logs, and your Sylo's record. Workers Logs alone when absent. */
  readonly log?: Log;
  readonly storage: Pick<DurableObjectStorage, "sql" | "kv">;
  /** The person's sources, sealed for an account's Sylo. */
  readonly sources: SourceStore;
  /** The marker of the store the note ids and the sources belong to (rules 138 and 363): the notes desk's. */
  readonly marker: () => string;
  readonly now: () => number;
  /** Whether sources can be read now: always for a plaintext Sylo, and for a sealed one while it holds a session's keys. */
  readonly ready: () => boolean;
  /** Sends a frame to every connection that had its sync, each as its minor reads it: one that reads no sources gets none. */
  readonly broadcast: (frame: ServerFrame) => void;
  /**
   * The same, to the connections that did (`has`) or did not say capability `cap`. Where it is absent every connection is told as `broadcast` tells it, and a forgotten
   * import is told by its removal alone.
   */
  readonly broadcastCap?: (frame: ServerFrame, cap: "import_forgotten", has: boolean) => void;
  readonly sendTo: (socket: WebSocket, frame: ServerFrame) => void;
  /** Asks the person's devices for a session. */
  readonly rekey: () => void;
  /** A source changed: what the outbox holds goes to the backend. */
  readonly changed: () => void;
  /** Something failed that the person can't see, for the error tracker: never anything of a source. */
  readonly failed: (error: unknown) => void;
  /** The minute's ops and lists, counted with the notes' and the pages' (rule 375). */
  readonly allowances?: Allowances;
  /**
   * What the notes desk tells when a source is forgotten: the `notes` that carries `removed` `{source}` (rule 367), and with it, in their turn
   * among the frames, the pages the cascade cut. Resolves once they are told.
   */
  readonly tellForgotten: (source: string) => Promise<void>;
  /** The notes may be others than before under the same ids, or were all re-listed (a backfill): they and the sources are told anew. */
  readonly tellAnew: () => Promise<void>;
  /** Whether a connection is a companion's browser, which is never sent the words of a paste (rule 461); every connection is a device's when absent. */
  readonly companion?: (socket: WebSocket) => boolean;
  /**
   * What a telling found changed in the sources, for what keeps words about an import (the Journal's line): `all` where a forgetting, a removal for good or a change it
   * can't name moved them, else the ids whose facts or reading moved. Called after the telling, and never throws into it.
   */
  readonly moved?: (which: "all" | readonly string[]) => void;
  /**
   * The import status desk's part in a forget (client protocol, change `import_status`): the import says `forgetting`, quiet, before its first fact goes, and is settled
   * again when the forget is over, whatever it came to. Absent where no import is read.
   */
  readonly importStatus?: { readonly forgetting: (source: string) => Promise<boolean>; readonly forgetDone: (source: string) => Promise<void> };
}

export class SourcesDesk {
  readonly #host: SourcesHost;
  readonly #log: Log;
  readonly #ops: Allowances["ops"];
  readonly #lists: Allowances["lists"];
  /** The sources a change touched since the last telling: each is told as it is now. */
  readonly #touched = new Set<string>();
  /** `all` when a change touched sources it can't name, which every client then lists again. */
  #scope: "named" | "all" = "named";
  /** The source whose forgetting is being told: the `sources` that follows carries it as `removed`. */
  #forgotten: string | undefined;
  /** Whether the backfill (rule 370) is known to be done, in this object's lifetime. */
  #backfill: "owed" | "done" = "owed";
  #backfilling: Promise<void> | undefined;

  constructor(host: SourcesHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
    const allowances = host.allowances ?? newAllowances();
    this.#ops = allowances.ops;
    this.#lists = allowances.lists;
    host.storage.sql.exec(SCHEMA);
  }

  /** The `sources` of a sync (rule 363): the store's marker, how many sources are kept, and the time that stands for their latest change. */
  async syncFrame(): Promise<SourcesFrame> {
    return { type: "sources", store: this.#host.marker(), count: await this.#host.sources.count(), changed: this.#changed() };
  }

  /**
   * The sources may be others than a device holds: a history was read back into this storage, under a new marker (rule 363). Every connected
   * device is told at once and lists again.
   */
  async renew(): Promise<void> {
    this.#touched.clear();
    this.#scope = "named";
    this.#host.broadcast(await this.syncFrame());
  }

  /** A change touched these sources (their `facts` count moved, or one was made): they are told with the next telling. */
  touch(sources: TouchedSources): void {
    if (sources === "all") {
      this.#scope = "all";
      return;
    }
    for (const source of sources) {
      this.#touched.add(source);
    }
  }

  /**
   * Gives the notes written before sources their citations, once (rule 370), before the first note is listed, sent or counted in a sync. When
   * it made any, the notes and the sources carry a new `changed` with no `after`, so each client lists again. Safe to call at every use: it
   * does its work once, and a crash leaves what is left to the next call. Without keys it does nothing.
   */
  backfilled(): Promise<void> {
    if (this.#backfill === "done" || !this.#host.ready()) {
      return Promise.resolve();
    }
    this.#backfilling ??= this.#backfillNow().finally(() => {
      this.#backfilling = undefined;
    });
    return this.#backfilling;
  }

  async #backfillNow(): Promise<void> {
    try {
      const done = await this.#host.sources.backfill(this.#host.now());
      this.#backfill = "done";
      if (done.notes > 0 || done.sources > 0) {
        this.#log("sources.backfill", { notes: done.notes, sources: done.sources });
        this.#moveOn();
        await this.#host.tellAnew();
        this.#host.broadcast(await this.syncFrame());
        this.#host.changed();
      }
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        this.#log("sources.backfill", { outcome: "failed" });
        this.#host.failed(error);
      }
    }
  }

  /**
   * A device asks for a page (rule 364): answered on its connection alone. A sealed Sylo without keys reads nothing and says so; past the
   * minute's lists, or under another store's marker, nothing is read either.
   */
  async list(socket: WebSocket, frame: SourcesListFrame): Promise<void> {
    const refuse = (code: SourceCode): void => {
      this.#log("sources.list", { code });
      this.#host.sendTo(socket, { type: "sources_page", requestId: frame.requestId, sources: [], more: false, code } satisfies SourcesPageFrame);
    };
    if (!this.#host.ready()) {
      refuse("no_keys");
      this.#host.rekey();
      return;
    }
    if (!this.#lists.take(this.#host.now())) {
      refuse("busy");
      return;
    }
    if (frame.store !== undefined && frame.store !== this.#host.marker()) {
      refuse("stale");
      return;
    }
    try {
      await this.backfilled();
      // One more than a page tells whether another follows.
      const found = await this.#host.sources.list({
        limit: MAX_PAGE_SOURCES + 1,
        ...(frame.before === undefined ? {} : { before: frame.before }),
        ...(frame.kind === undefined ? {} : { kind: frame.kind }),
      });
      const shown = found.slice(0, MAX_PAGE_SOURCES);
      const sources = await this.#listed(shown);
      this.#log("sources.list", { sources: sources.length, more: found.length > MAX_PAGE_SOURCES });
      this.#host.sendTo(socket, {
        type: "sources_page",
        requestId: frame.requestId,
        sources,
        more: found.length > MAX_PAGE_SOURCES,
        store: this.#host.marker(),
      } satisfies SourcesPageFrame);
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        throw error;
      }
      refuse("no_keys");
      this.#host.rekey();
    }
  }

  /** A device reads one source (rule 365): answered on its connection alone, counted with the lists. */
  async get(socket: WebSocket, frame: SourceGetFrame): Promise<void> {
    const refuse = (code: SourceCode | "device_required"): void => {
      this.#log("sources.get", { code });
      this.#host.sendTo(socket, { type: "source_view", requestId: frame.requestId, code });
    };
    // Whatever the source: the words of a paste are read where the person's device is (rule 462).
    if (frame.part !== undefined && this.#host.companion?.(socket) === true) {
      refuse("device_required");
      return;
    }
    if (!this.#host.ready()) {
      refuse("no_keys");
      this.#host.rekey();
      return;
    }
    if (!this.#lists.take(this.#host.now())) {
      refuse("busy");
      return;
    }
    if (frame.store !== this.#host.marker()) {
      refuse("stale");
      return;
    }
    let source: ListedSource | undefined;
    try {
      await this.backfilled();
      const kept = await this.#host.sources.get(frame.source);
      [source] = kept === undefined ? [] : await this.#listed([kept]);
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        throw error;
      }
      refuse("no_keys");
      this.#host.rekey();
      return;
    }
    if (source === undefined) {
      refuse("gone");
      return;
    }
    if (frame.part !== undefined) {
      // A source that keeps no words, one deleted, or a part past the parts is gone (rule 462).
      // A deep import's body is the server's to replay, not the device's to read back: its source answers no part (change `history_import`).
      const body = this.#readableBody(source, frame.part);
      if (body === undefined) {
        refuse("gone");
        return;
      }
      this.#log("sources.get", { part: body.part, parts: body.parts });
      this.#host.sendTo(socket, { type: "source_view", requestId: frame.requestId, store: this.#host.marker(), source, body });
      return;
    }
    this.#log("sources.get", {});
    this.#host.sendTo(socket, { type: "source_view", requestId: frame.requestId, store: this.#host.marker(), source });
  }

  /** The part of a source's kept words a device may read back: none for a deep import's, whose body is the server's to replay. */
  #readableBody(source: ListedSource, part: number): ReturnType<SourceStore["bodies"]["part"]> {
    return source.hasBody === true && source.extraction?.history === undefined ? this.#host.sources.bodies.part(source.source, part) : undefined;
  }

  /**
   * A device's `source_forget` (rule 367): answered on its connection alone with a `note_result`, after the frames that tell every connection
   * of the change. Done once: an op remembered is answered as it was, and changes nothing. Refused, it changed nothing and is forgotten.
   */
  async op(socket: WebSocket, frame: SourceForgetFrame): Promise<void> {
    const result = await this.#answer(socket, frame);
    this.#log("sources.op", { op: frame.type, outcome: result.outcome, code: result.code, count: result.count });
    this.#host.sendTo(socket, { type: "note_result", opId: frame.opId, ...result });
    // After the answer, so the device reads why before it is asked for a session (rule 149).
    if (result.code === "no_keys") {
      this.#host.rekey();
    }
  }

  async #answer(socket: WebSocket, frame: SourceForgetFrame): Promise<OpResult> {
    const now = this.#host.now();
    // Without keys nothing is read, the remembered ops included: the answer says nothing about any source (rule 149).
    if (!this.#host.ready()) {
      return refused("no_keys");
    }
    const remembered = this.#remembered(frame.opId, now);
    if (remembered !== undefined) {
      return remembered;
    }
    if (!this.#ops.take(now)) {
      return refused("busy");
    }
    if (frame.store !== this.#host.marker()) {
      return refused("stale");
    }
    let result: OpResult;
    // An import being forgotten says so from here to the answer: no count, no state line, whatever the forget comes to.
    let forgetting = false;
    const settled = async (): Promise<void> => {
      if (forgetting) {
        forgetting = false;
        await this.#host.importStatus?.forgetDone(frame.source);
      }
    };
    try {
      await this.backfilled();
      forgetting = (await this.#host.importStatus?.forgetting(frame.source)) === true;
      // The store checks the count the person was shown in the step that forgets (rule 367): `gone` before `changed` (rule 368).
      // The op is remembered inside the store's step: a crash then keeps the forgetting and the record together, or neither.
      const forgot = await this.#host.sources.forgetFacts(frame.source, now, frame.facts, (done) => {
        // The facts forgotten: a told note removed with them is no fact (`DoneForgetting.told`).
        const recorded: OpResult = { outcome: "done", count: done.removed.length - (done.told ?? 0) };
        this.#host.storage.sql.exec("INSERT INTO source_ops (op, at, result) VALUES (?, ?, ?)", frame.opId, now, JSON.stringify(recorded));
      });
      // The status is the tombstone's (made in the step that forgot) or, for a forget that changed nothing, the settled one again.
      await settled();
      if (forgot.outcome === "changed") {
        await this.#show(socket, frame.source);
        return refused("changed");
      }
      if (forgot.outcome === "gone") {
        return refused("gone");
      }
      // The imports whose known lines rested on this one say so now (`knownGone`): they are told as any source that changed.
      this.touch(forgot.moved ?? []);
      result = { outcome: "done", count: forgot.removed.length - (forgot.told ?? 0) };
    } catch (error) {
      await settled().catch((again: unknown) => this.#host.failed(again));
      if (error instanceof SealedStoreLocked) {
        return refused("no_keys");
      }
      throw error;
    }
    // The row was written with the store's change, so no device hears of a change whose op, sent again, would be done again.
    this.#forgetOldest();
    this.#forgotten = frame.source;
    // The `notes` that carries `removed`, then (in the notes desk's own telling) the pages it cut and the `sources` that follows (rule 367).
    await this.#host.tellForgotten(frame.source);
    return result;
  }

  /**
   * One message is being deleted (rule 644): the facts that cite it alone are forgotten for good and the others lose the citation, as `source_forget`
   * does (rule 367), and the person's devices are told as they are for that. A message no fact rests on has no source, and nothing is made for it.
   */
  async forgetMessage(thread: string | undefined, seq: number): Promise<void> {
    // The backfill first: notes from before sources existed get theirs now, so none is made for a gone message afterwards.
    await this.backfilled();
    const source = await this.#host.sources.find({ kind: "message", ...(thread === undefined ? {} : { thread }), seq });
    if (source === undefined || source.state === "deleted") {
      return;
    }
    const forgot = await this.#host.sources.forgetFacts(source.source, this.#host.now());
    if (forgot.outcome !== "done") {
      return;
    }
    this.touch(forgot.moved ?? []);
    this.#forgotten = source.source;
    await this.#host.tellForgotten(source.source);
  }

  /**
   * A side thread was erased (rule 369): the sources turned `deleted` and the quotes cut from the notes are told after the `thread_erased`.
   * `notes` carries a `changed` and no `after`, so each client lists again; then a `source` for each source it turned, and `sources`.
   */
  async erased(sources: readonly string[], notesChanged: boolean): Promise<void> {
    if (sources.length === 0 && !notesChanged) {
      return;
    }
    this.touch(sources);
    if (notesChanged) {
      await this.#host.tellAnew();
    }
    await this.tell();
  }

  /**
   * Tells every connection of the sources a change touched (rule 366): a `source` for each, as it is now, then the `sources` that follows them,
   * with the time before so a device knows it missed none. Past `MAX_SOURCES_TOLD`, or when it isn't known which, or when the store removed
   * sources to make room, the `sources` alone, which follows nothing a device holds. A forgotten source has no frame but `removed`. Then the
   * outbox goes. Called after the notes' telling and the pages' (rule 366).
   *
   * The change is made by now, so nothing here may fail its caller. The time that stands for the latest change moves on first, in the
   * storage: if the telling then fails, it is reported, and every device still learns its list is stale from the next `sources` it reads.
   */
  async tell(): Promise<void> {
    const pruned = this.#host.sources.pruned() > 0;
    const swept = this.#host.sources.swept();
    const forgotten = this.#forgotten;
    this.#forgotten = undefined;
    if (this.#touched.size === 0 && this.#scope === "named" && !pruned && forgotten === undefined && swept.length === 0) {
      return;
    }
    const touched = [...this.#touched];
    const moved: "all" | readonly string[] = this.#scope === "all" || pruned || forgotten !== undefined || swept.length > 0 ? "all" : touched;
    // A forgotten import that stays as a tombstone (change `import_forgotten`) is told as a source to a device that has them, and as a removal to one that does not.
    const tombstone = await this.#tombstoneOf(forgotten);
    // The sources that went, a forgotten one first (rule 367) and those nothing cited any more after it (rule 359): each is told by its own `sources`.
    const removed = forgotten === undefined ? swept : [forgotten, ...swept];
    const unnamed = this.#scope === "all" || pruned || touched.length > MAX_SOURCES_TOLD || removed.length > MAX_SOURCES_TOLD;
    // A change told source by source follows the time before it; the store's own pruning, or too many to name, follows nothing a device holds.
    const follows = !unnamed || (forgotten !== undefined && !pruned && removed.length <= MAX_SOURCES_TOLD);
    this.#touched.clear();
    this.#scope = "named";
    const stamps = this.#stamps(follows ? Math.max(removed.length, 1) : 1);
    try {
      if (!unnamed) {
        await this.#tellSources(touched);
      }
      if (tombstone !== undefined) {
        await this.#tellSources([tombstone]);
      }
      await this.#tellCounts(stamps, follows ? removed : [], follows, tombstone);
    } catch (error) {
      this.#log("sources.untold", { sources: touched.length });
      this.#host.failed(error);
    }
    this.#host.changed();
    this.#tellMoved(moved);
  }

  /** The forgotten source that stays as a tombstone, when the host can tell the connections that have them apart from those that do not. */
  async #tombstoneOf(forgotten: string | undefined): Promise<string | undefined> {
    if (forgotten === undefined || this.#host.broadcastCap === undefined) {
      return undefined;
    }
    return (await this.#host.sources.get(forgotten))?.state === "forgotten" ? forgotten : undefined;
  }

  // What rested on the sources that moved is the host's to say again (the Journal's lines); never in the telling's way.
  #tellMoved(moved: "all" | readonly string[]): void {
    try {
      this.#host.moved?.(moved);
    } catch (error) {
      this.#host.failed(error);
    }
  }

  /**
   * The `sources` of each stamp, with the source that went in the same place of `removed` (none where nothing is told source by source), and
   * following the time before it when `follows`.
   */
  async #tellCounts(stamps: readonly Stamp[], removed: readonly string[], follows: boolean, tombstone?: string): Promise<void> {
    const count = await this.#host.sources.count();
    const store = this.#host.marker();
    for (const [index, stamp] of stamps.entries()) {
      const gone = removed[index];
      const frame = { type: "sources", store, count, changed: stamp.changed, ...(follows ? { after: stamp.after } : {}) } as const;
      if (gone !== undefined && gone === tombstone && this.#host.broadcastCap !== undefined) {
        // The source was told above to a device that keeps tombstones, which keeps it: only the others are told it went.
        this.#host.broadcastCap(frame, "import_forgotten", true);
        this.#host.broadcastCap({ ...frame, removed: { source: gone } }, "import_forgotten", false);
      } else {
        this.#host.broadcast({ ...frame, ...(gone === undefined ? {} : { removed: { source: gone } }) });
      }
    }
  }

  /** The source as it is now, to this connection alone: what a refused forget leaves the device holding. */
  async #show(socket: WebSocket, id: string): Promise<void> {
    const kept = await this.#host.sources.get(id);
    const [shown] = kept === undefined ? [] : await this.#listed([kept]);
    if (shown !== undefined) {
      this.#host.sendTo(socket, { type: "source", ...shown });
    }
  }

  /** A `source` for each of these that is still kept, as it is now. */
  async #tellSources(ids: readonly string[]): Promise<void> {
    const kept = (await Promise.all(ids.map((id) => this.#host.sources.get(id)))).filter((each): each is Source => each !== undefined);
    for (const listed of await this.#listed(kept)) {
      // A forgotten import is told as a source to the devices that keep them (change `import_forgotten`) and to no other.
      if (listed.state !== "forgotten") {
        this.#host.broadcast({ type: "source", ...listed });
      } else {
        this.#host.broadcastCap?.({ type: "source", ...listed }, "import_forgotten", true);
      }
    }
  }

  /** `count` successive times for the latest change, each after the one before, the last kept in the storage for the next telling to follow. */
  #stamps(count: number): Stamp[] {
    const stamps: Stamp[] = [];
    let after = this.#changed();
    for (let index = 0; index < count; index += 1) {
      const changed = Math.max(this.#host.now(), after + 1);
      stamps.push({ after, changed });
      after = changed;
    }
    this.#host.storage.kv.put(CHANGED_KEY, after);
    return stamps;
  }

  /**
   * The notes' citations were set again, which no frame told: every client lists the notes and the sources again (the recitation of the notes
   * that cited one shared conversation, ./source-recitation).
   */
  async recited(): Promise<void> {
    this.#moveOn();
    await this.#host.tellAnew();
    this.#host.broadcast(await this.syncFrame());
    this.#host.changed();
  }

  /** The time of the latest change moves on with nothing told source by source: every client lists again. */
  #moveOn(): void {
    this.#host.storage.kv.put(CHANGED_KEY, Math.max(this.#host.now(), this.#changed() + 1));
  }

  /** Sources as a frame lists them, each with how many kept facts cite it: one that no frame can carry is left out, and counted. */
  async #listed(sources: readonly Source[]): Promise<ListedSource[]> {
    if (sources.length === 0) {
      return [];
    }
    const facts = await this.#host.sources.facts(sources.map(({ source }) => source));
    const lines: ListedSource[] = [];
    let unsendable = 0;
    for (const source of sources) {
      const line = lineOf(source, facts.get(source.source) ?? 0);
      if (listedSourceSchema.safeParse(line).success && sourceFrameSchema.safeParse({ type: "source", ...line }).success) {
        lines.push(line);
      } else {
        unsendable += 1;
      }
    }
    if (unsendable > 0) {
      this.#log("sources.unsendable", { sources: unsendable });
    }
    return lines;
  }

  #changed(): number {
    const kept: unknown = this.#host.storage.kv.get(CHANGED_KEY);
    return typeof kept === "number" && Number.isSafeInteger(kept) && kept >= 0 ? kept : 0;
  }

  /** The answer an op got when it was done, if that was less than a day ago; what is older is forgotten here. */
  #remembered(opId: string, now: number): OpResult | undefined {
    const { sql } = this.#host.storage;
    sql.exec("DELETE FROM source_ops WHERE at <= ?", now - NOTE_OP_MEMORY_MS);
    const row = sql.exec("SELECT result FROM source_ops WHERE op = ?", opId).toArray()[0];
    return typeof row?.result === "string" ? (JSON.parse(row.result) as OpResult) : undefined;
  }

  /** Keeps the newest ops and forgets the rest, as the notes' are (rule 150): none is refused for want of room. */
  #forgetOldest(): void {
    this.#host.storage.sql.exec(
      "DELETE FROM source_ops WHERE op IN (SELECT op FROM source_ops ORDER BY at DESC, rowid DESC LIMIT -1 OFFSET ?)",
      NOTE_OPS_REMEMBERED,
    );
  }
}

function refused(code: SourceCode): OpResult {
  return { outcome: "refused", code };
}

/**
 * A source as a list, a `source` frame and a `source_view` carry it (rule 359), with how many kept facts cite it. An anchor the wire has no
 * place for (a conversation anchored to a thread alone, a file's, a mail's) is left out: a tap on it goes nowhere.
 */
function lineOf(source: Source, facts: number): ListedSource {
  const carried = anchorOf(source.anchor);
  return {
    source: source.source,
    kind: source.kind,
    at: source.at,
    version: source.version,
    state: source.state,
    ...(source.deletedAt === undefined ? {} : { deletedAt: source.deletedAt }),
    ...(carried === undefined ? {} : { anchor: carried }),
    ...(source.from === undefined || source.kind !== "import" ? {} : { from: source.from }),
    ...(source.recognised === undefined || source.kind !== "import" ? {} : { recognised: source.recognised }),
    ...(source.mime === undefined ? {} : { mime: source.mime }),
    ...(source.title === undefined ? {} : { title: source.title.toWellFormed() }),
    ...(source.hasBody !== true || source.kind !== "import" ? {} : { hasBody: true as const }),
    ...(source.extraction === undefined || source.kind !== "import" ? {} : { extraction: source.extraction }),
    ...(source.status === undefined || source.kind !== "import" ? {} : { status: source.status }),
    facts,
  };
}

/** The anchor the wire has a place for: a message, or a stretch of messages (rule 359). */
function anchorOf(anchor: SourceAnchor | undefined): ListedSource["anchor"] {
  if (anchor === undefined) {
    return undefined;
  }
  if ("seq" in anchor) {
    return { ...(anchor.thread === undefined ? {} : { thread: anchor.thread }), seq: anchor.seq };
  }
  if ("from" in anchor && "to" in anchor) {
    return { thread: anchor.thread, from: anchor.from, to: anchor.to };
  }
  return undefined;
}
