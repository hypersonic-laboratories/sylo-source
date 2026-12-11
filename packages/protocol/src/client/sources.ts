// The sources facts cite as a client holds them (docs/specs/client-protocol/v1.md, rules 359 to 386): the list it paged in, kept current with
// every `source` your Sylo sends, and one source read whole when a screen asks. The session owns one and hands it frames; a screen reads
// what it holds. A source is forgotten with the session's `forgetSource`, an op like any note's, so nothing is kept here but the list.

import { encodeClientFrame, FrameError } from "./codec.ts";
import {
  type ImportBody,
  type ListedSource,
  SOURCE_IMPORT_MINOR,
  SOURCES_MINOR,
  type SourceFrame,
  type SourceKind,
  type SourcesFrame,
  type SourcesPageFrame,
  type SourceViewFrame,
} from "./frames.ts";
import type { ChatEvent } from "./session.ts";

/**
 * Where a client's list of sources stands, as the pages' list does (rule 364). `idle`: no screen asked for it. `offline`: no connection is
 * open. `unavailable`: the connection's Sylo has no sources, an older one's (rule 377). `locked`: your Sylo holds no keys. `busy`: it refused
 * the list for now. `loading`: the first page is on its way and nothing is held. `stale`: the sources held may lack a change, and a fresh
 * list is on its way (rule 363). `ready`: the sources held are current, as far as they are paged in.
 */
export type SourcesStatus = "idle" | "offline" | "unavailable" | "locked" | "busy" | "loading" | "stale" | "ready";

/** What a screen of the person's sources renders: read again after each `sources` event. */
export interface SourcesView {
  readonly status: SourcesStatus;
  /** The marker of the store the sources belong to (rules 138 and 363): what `source_get` and `source_forget` name. Undefined until your Sylo names one. */
  readonly store: string | undefined;
  /** Most recent first, as far as they are paged in, of the kind asked for when one was. */
  readonly sources: readonly ListedSource[];
  readonly more: boolean;
  readonly loadingMore: boolean;
  /** How many sources your Sylo keeps in all, as it last said; undefined until it has. */
  readonly count: number | undefined;
  /** The kind the list is of, or undefined for every kind. */
  readonly kind: SourceKind | undefined;
}

/** One source as your Sylo read it (rule 365), with the marker of the store it was read under. */
export interface SourceRead {
  readonly store: string;
  readonly source: ListedSource;
  /** A part of an import's pasted words, when `part` was asked for and the source keeps them (rule 462): the person's own, never kept past the screen that asked. */
  readonly body?: ImportBody;
}

/** What the session tells of the person's sources (`ChatEvent` lists each). */
export type SourcesEvent = Extract<ChatEvent, { readonly kind: "sources" | "source" | "source_view" }>;

/** What the session lends its sources: the connection as it stands, ids, and where frames and events go. */
export interface SourcesLink {
  /** Open, and the minor its `welcome` settled. */
  readonly open: () => boolean;
  readonly minor: () => number;
  readonly newId: () => string;
  readonly send: (wire: string) => void;
  readonly tell: (event: SourcesEvent) => void;
  /** Signs a session first where the connection's Sylo needs one for what is asked next. */
  readonly signIfNeeded: () => void;
}

type Place = { readonly at: number; readonly source: string };

/** The sources a client holds. */
export class HeldSources {
  readonly #link: SourcesLink;
  #store: string | undefined;
  /** The `changed` of the `sources` read last. */
  #changed: number | undefined;
  #count: number | undefined;
  #kind: SourceKind | undefined;
  #listed: boolean = false;
  #more: boolean = false;
  #sources: ListedSource[] = [];
  #wanted: boolean = false;
  #heard: boolean = false;
  #stale: boolean = false;
  #locked: boolean = false;
  #busy: boolean = false;
  #listRequest: string | undefined;
  #moreRequest: { readonly id: string; readonly before: Place } | undefined;
  /** The sources asked for whole on this connection: answered once, never asked again on another. */
  readonly #reads = new Set<string>();

  constructor(link: SourcesLink) {
    this.#link = link;
  }

  /** Whether your Sylo takes sources on this connection: it is open, and its `welcome` said the minor that added them. */
  get takes(): boolean {
    return this.#link.open() && this.#link.minor() >= SOURCES_MINOR;
  }

  view(syncHeld: boolean): SourcesView {
    return {
      status: this.#status(syncHeld),
      store: this.#store,
      sources: this.#sources,
      more: this.#more,
      loadingMore: this.#moreRequest !== undefined,
      count: this.#count,
      kind: this.#kind,
    };
  }

  #status(syncHeld: boolean): SourcesStatus {
    if (!this.#wanted) {
      return "idle";
    }
    if (!this.#link.open()) {
      return "offline";
    }
    if (this.#link.minor() < SOURCES_MINOR) {
      return "unavailable";
    }
    if (this.#locked || (syncHeld && !this.#heard)) {
      return "locked";
    }
    if (this.#busy) {
      return "busy";
    }
    if (!this.#listed) {
      return "loading";
    }
    return this.#stale || !this.#heard || this.#listRequest !== undefined ? "stale" : "ready";
  }

  /** A screen shows the sources, of one kind or of every kind: the most recent are asked for now, and again whenever the ones held are stale. */
  list(kind?: SourceKind): void {
    if (kind !== this.#kind) {
      this.#kind = kind;
      this.#clear();
      this.#listRequest = undefined;
      this.#moreRequest = undefined;
    }
    this.#wanted = true;
    this.#busy = false;
    if (this.takes && this.#listRequest === undefined) {
      this.#link.signIfNeeded();
      this.#askList();
    }
    this.#link.tell({ kind: "sources" });
  }

  /** Asks for the sources after the last one held, when more are left and nothing is on its way. */
  more(): void {
    const last = this.#sources.at(-1);
    const store = this.#store;
    const idle = this.#moreRequest === undefined && this.#listRequest === undefined;
    if (this.takes && this.#listed && this.#more && idle && last !== undefined && store !== undefined) {
      const before = { at: last.at, source: last.source };
      const requestId = this.#link.newId();
      const wire = wireOf({ type: "sources_list", requestId, before, store, ...(this.#kind === undefined ? {} : { kind: this.#kind }) });
      if (wire !== undefined) {
        this.#moreRequest = { id: requestId, before };
        this.#link.send(wire);
      }
      this.#link.tell({ kind: "sources" });
    }
  }

  /** No screen shows the sources any more: the ones held are let go. */
  forget(): void {
    this.#wanted = false;
    this.#stale = false;
    this.#listRequest = undefined;
    this.#moreRequest = undefined;
    this.#clear();
    this.#link.tell({ kind: "sources" });
  }

  /**
   * Asks for one source whole, as `requestId` (rule 365), of the store the caller read it under. Never kept: one asked on a connection that
   * closes first is told `offline`. When `store` isn't the one held, nothing is sent and it is told as refused with `stale`.
   */
  get(requestId: string, source: string, store: string, part?: number): void {
    if (!this.#link.open()) {
      this.#link.tell({ kind: "source_view", requestId, outcome: "offline" });
      return;
    }
    if (this.#link.minor() < SOURCES_MINOR) {
      this.#link.tell({ kind: "source_view", requestId, outcome: "unavailable" });
      return;
    }
    if (part !== undefined && this.#link.minor() < SOURCE_IMPORT_MINOR) {
      this.#link.tell({ kind: "source_view", requestId, outcome: "unavailable" });
      return;
    }
    if (store !== this.#store) {
      this.#link.tell({ kind: "source_view", requestId, outcome: "refused", code: "stale" });
      return;
    }
    // A source the frame cannot name (an id that is not a source's) is told refused, never thrown into a screen.
    const wire = wireOf({ type: "source_get", requestId, source, store, ...(part === undefined ? {} : { part }) });
    if (wire === undefined) {
      this.#link.tell({ kind: "source_view", requestId, outcome: "refused", code: "malformed" });
      return;
    }
    this.#link.signIfNeeded();
    this.#reads.add(requestId);
    this.#link.send(wire);
  }

  /** Your Sylo's `sources` (rule 363): another store's drops all that is held; one that doesn't follow the last one read says a change was missed. */
  sourcesFrame(frame: SourcesFrame): void {
    this.#heard = true;
    this.#locked = false;
    if (this.#store !== frame.store) {
      this.#newStore(frame.store);
    }
    const follows = frame.after !== undefined && frame.after === this.#changed;
    const missed = !follows && frame.changed !== this.#changed;
    if (follows && frame.removed !== undefined) {
      const gone = frame.removed.source;
      this.#sources = this.#sources.filter((held) => held.source !== gone);
    }
    this.#changed = frame.changed;
    this.#count = frame.count;
    if (this.#wanted && !this.#busy && this.#listRequest === undefined && (!this.#listed || missed)) {
      this.#askList();
    }
    this.#link.tell({ kind: "sources" });
  }

  /** A page of the list asked for last, or of the next one asked for; any other is dropped (rule 364). */
  sourcesPage(frame: SourcesPageFrame): void {
    if (frame.requestId === this.#listRequest) {
      this.#listRequest = undefined;
      this.#locked = frame.code === "no_keys";
      this.#busy = frame.code !== undefined && frame.code !== "no_keys";
      if (frame.store !== undefined) {
        if (frame.store !== this.#store) {
          this.#newStore(frame.store);
        }
        this.#sources = [...frame.sources];
        this.#listed = true;
        this.#more = frame.more;
        this.#stale = false;
      }
    } else if (frame.requestId === this.#moreRequest?.id) {
      const { before } = this.#moreRequest;
      this.#moreRequest = undefined;
      const last = this.#sources.at(-1);
      // Taken only while the sources held still end where it was asked from, and under the same store.
      if (frame.store !== undefined && frame.store === this.#store && this.#listed && last?.at === before.at && last.source === before.source) {
        const held = new Set(this.#sources.map((source) => source.source));
        this.#sources.push(...frame.sources.filter((source) => !held.has(source.source) && sortsAfter(source, before)));
        this.#more = frame.more;
      } else if (this.#wanted && this.takes && this.#listRequest === undefined) {
        this.#askList();
      }
    } else {
      return;
    }
    this.#link.tell({ kind: "sources" });
  }

  /** A source was made or changed (rule 366): told on, and applied to the sources held. */
  source(frame: SourceFrame): void {
    this.#link.tell({ kind: "source", source: frame, store: this.#store });
    if (this.#apply(frame)) {
      this.#link.tell({ kind: "sources" });
    }
  }

  #apply(frame: SourceFrame): boolean {
    if (!this.#listed || (this.#kind !== undefined && frame.kind !== this.#kind)) {
      return false;
    }
    const { type: _, ...line } = frame;
    const at = this.#sources.findIndex((each) => each.source === frame.source);
    const held = this.#sources[at];
    if (held !== undefined) {
      // An older version is one this client has read past already.
      if (frame.version < held.version) {
        return false;
      }
      this.#sources[at] = line;
      return true;
    }
    const last = this.#sources.at(-1);
    // After the last source held while more are left to list: it comes with its page.
    if (this.#more && last !== undefined && sortsAfter(line, last)) {
      return false;
    }
    const after = this.#sources.findIndex((each) => sortsAfter(each, line));
    this.#sources.splice(after < 0 ? this.#sources.length : after, 0, line);
    return true;
  }

  /** The answer to a `get` of this connection's; any other is dropped. */
  sourceView(frame: SourceViewFrame): void {
    if (!this.#reads.delete(frame.requestId)) {
      return;
    }
    if (frame.store !== undefined && frame.source !== undefined) {
      this.#link.tell({
        kind: "source_view",
        requestId: frame.requestId,
        outcome: "answered",
        read: { store: frame.store, source: frame.source, ...(frame.body === undefined ? {} : { body: frame.body }) },
      });
    } else {
      this.#link.tell({ kind: "source_view", requestId: frame.requestId, outcome: "refused", code: frame.code ?? "refused" });
    }
  }

  /** Keys may have come (rule 149): a list answered `no_keys` is asked for again when your Sylo wakes. */
  keysMayHaveCome(how: "session" | "awake"): void {
    if (how === "awake" && this.takes && this.#wanted && this.#locked && this.#listRequest === undefined) {
      this.#locked = false;
      this.#askList();
    }
  }

  /** After a `welcome`: what is held waits for the new connection's `sources`, and a Sylo that takes none leaves nothing held (rule 377). */
  welcomed(): void {
    this.#heard = false;
    this.#locked = false;
    this.#busy = false;
    this.#listRequest = undefined;
    this.#moreRequest = undefined;
    if (this.#link.minor() < SOURCES_MINOR) {
      this.#clear();
      this.#store = undefined;
      this.#changed = undefined;
      this.#count = undefined;
      this.#stale = false;
    }
    if (this.#wanted) {
      this.#link.tell({ kind: "sources" });
    }
  }

  /** The connection closed: a list or a source on its way went with it. */
  disconnected(): void {
    for (const requestId of this.#reads) {
      this.#link.tell({ kind: "source_view", requestId, outcome: "offline" });
    }
    this.#reads.clear();
    this.#listRequest = undefined;
    this.#moreRequest = undefined;
    if (this.#wanted) {
      this.#link.tell({ kind: "sources" });
    }
  }

  #askList(): void {
    const requestId = this.#link.newId();
    this.#moreRequest = undefined;
    const wire = wireOf({ type: "sources_list", requestId, ...(this.#kind === undefined ? {} : { kind: this.#kind }) });
    if (wire === undefined) {
      this.#listRequest = undefined;
      return;
    }
    this.#listRequest = requestId;
    this.#stale = this.#listed;
    this.#link.send(wire);
  }

  /** Sources are held under `store` from now on: those of another are dropped (rule 138). */
  #newStore(store: string): void {
    const before = this.#store;
    this.#store = store;
    if (before === undefined) {
      return;
    }
    this.#clear();
    this.#changed = undefined;
    this.#count = undefined;
    this.#stale = false;
    this.#moreRequest = undefined;
  }

  #clear(): void {
    this.#listed = false;
    this.#more = false;
    this.#sources = [];
  }
}

/** Whether `source` comes after `other` in a list: made earlier, or at the same time with a lower id (rule 364). */
/**
 * A client frame as it goes on the wire, or undefined when the frame refuses what it is asked to name (a source or page id of another shape): a held list's ask
 * is told to its screen as refused and never thrown into it.
 */
export function wireOf(frame: Parameters<typeof encodeClientFrame>[0]): string | undefined {
  try {
    return encodeClientFrame(frame);
  } catch (error) {
    if (error instanceof FrameError) {
      return undefined;
    }
    throw error;
  }
}

function sortsAfter(source: Place, other: Place): boolean {
  return source.at < other.at || (source.at === other.at && source.source < other.source);
}
