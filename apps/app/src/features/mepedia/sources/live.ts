/**
 * A signed-in build's sources: the ones facts cite, listed, read whole, forgotten and (for a paste) emptied of its words, over the chat's
 * own connection (client protocol, rules 359 to 386 and 447 to 477). The session lists them a page at a time and keeps the list current
 * with every `source` your Sylo sends; this file turns that into what a screen draws (./source). It opens no connection and keeps
 * nothing on the device.
 *
 *   const live = new LiveSources({ newId });   // ../noted/live-link makes the app's one, linked to the session's chat with the notes
 *   const stop = live.watch();                 // a screen shows the list; stop() when it goes
 *
 * WHAT IT WILL NOT DO
 * - Say a source was forgotten before your Sylo said so. Forgetting shows as working until the answer; the number that went is your
 *   Sylo's own count, never the one the person was shown.
 * - Forget under a count the person did not see. The facts shown go back with the op, and your Sylo refuses (`changed`) when they differ.
 * - Keep a word of a paste. A part is read for the screen that asked and handed to it; nothing here stores it, logs it or puts it in a route.
 */
import type { ListedSource } from "@sylo/protocol/client/frames";

import type { ChatSnapshot, ChatStore, NoteEvent, SourceEvent } from "@/core/chat/store";

import { whyOf } from "../noted/live";
import type { PartRead, SourceAct, SourceStanding, SourcesSource, SourcesState } from "./source";

/** What this file needs of the chat: src/core's chat store has it. */
export type SourcesLink = Pick<
  ChatStore,
  | "sources"
  | "takesSources"
  | "takesImports"
  | "listSources"
  | "moreSources"
  | "forgetSources"
  | "getSource"
  | "forgetSource"
  | "deleteImportBody"
  | "resumeSource"
  | "onSources"
  | "onNotes"
  | "subscribe"
> & { getSnapshot(): Pick<ChatSnapshot, "isOpen"> };

export type LiveSourcesOptions = {
  newId: () => string;
  /** Runs `run` once the moment is over (the next turn of the event loop); hands back what cancels it. */
  later?: (run: () => void) => () => void;
};

const nextTurn = (run: () => void): (() => void) => {
  const timer = setTimeout(run, 0);
  return () => clearTimeout(timer);
};

const NO_SOURCES: readonly ListedSource[] = Object.freeze([]);

type Op = { kind: "forget" | "delete" | "resume"; source: string; said?: string };

export class LiveSources implements SourcesSource {
  readonly #newId: () => string;
  readonly #later: (run: () => void) => () => void;
  /** Cancels the letting go of the list that the last screen to leave set for the next moment. */
  #letGoLater: (() => void) | undefined;
  readonly #listeners = new Set<() => void>();
  #chat: SourcesLink | undefined;
  #unhear: (() => void) | undefined;
  #watching = 0;
  /** Sources a screen asked to read whole, waiting for the store's marker or for their answer. */
  readonly #wanted = new Set<string>();
  /** The reads on their way: request id → the source. */
  readonly #reads = new Map<string, string>();
  readonly #standing = new Map<string, SourceStanding>();
  /** The reads of a part of a paste on their way: request id → who is waiting. */
  readonly #parts = new Map<string, (read: PartRead) => void>();
  readonly #ops = new Map<string, Op>();
  #forgetting: SourceAct | undefined;
  #deleting: SourceAct | undefined;
  #resuming: SourceAct | undefined;
  #state: SourcesState = { status: "idle", sources: NO_SOURCES, more: false, loadingMore: false, standing: new Map(), imports: false };

  constructor(options: LiveSourcesOptions) {
    this.#newId = options.newId;
    this.#later = options.later ?? nextTurn;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  getState = (): SourcesState => this.#state;

  link(chat: SourcesLink): void {
    if (this.#chat === chat) return;
    this.unlink();
    this.#letGo();
    this.#chat = chat;
    const unsources = chat.onSources((event) => this.#heardSource(event));
    const unnotes = chat.onNotes((event) => this.#heardNote(event));
    const unwatch = chat.subscribe(() => this.#publish());
    this.#unhear = () => {
      unsources();
      unnotes();
      unwatch();
    };
    if (this.#watching > 0) chat.listSources();
    this.#publish();
  }

  unlink(chat?: SourcesLink): void {
    if (this.#chat === undefined || (chat !== undefined && chat !== this.#chat)) return;
    const linked = this.#chat;
    this.#unhear?.();
    this.#unhear = undefined;
    this.#chat = undefined;
    linked.forgetSources();
    this.#letGo();
    this.#publish();
  }

  /** Everything held is one session's: a part waiting is told it never came, and the rest goes. */
  #letGo(): void {
    this.#letGoLater?.();
    this.#letGoLater = undefined;
    for (const answer of this.#parts.values()) answer({ kind: "failed", why: "offline" });
    this.#parts.clear();
    this.#reads.clear();
    this.#standing.clear();
    this.#wanted.clear();
    this.#ops.clear();
    this.#forgetting = undefined;
    this.#deleting = undefined;
    this.#resuming = undefined;
  }

  // The list is let go a moment after the last screen leaves, not at once: one screen often hands over to another in the same moment (New's
  // segment to Sources', the facts to Sources), React runs the leaving one's cleanup before the coming one's effect, and letting go between
  // them threw the list away and asked for it again, so the pages loaded below were lost and, offline, the list read "Not connected" empty.
  watch(): () => void {
    this.#watching += 1;
    if (this.#letGoLater !== undefined) {
      this.#letGoLater();
      this.#letGoLater = undefined;
    } else if (this.#watching === 1) {
      this.#chat?.listSources();
    }
    this.#publish();
    let live = true;
    return () => {
      if (!live) return;
      live = false;
      this.#watching -= 1;
      if (this.#watching === 0) {
        this.#letGoLater = this.#later(() => {
          this.#letGoLater = undefined;
          if (this.#watching === 0) this.#chat?.forgetSources();
          this.#publish();
        });
      }
      this.#publish();
    };
  }

  loadMore(): void {
    this.#chat?.moreSources();
  }

  refresh(): void {
    if (this.#watching > 0) this.#chat?.listSources();
  }

  read(source: string): void {
    this.#wanted.add(source);
    this.#askWanted();
  }

  #askWanted(): void {
    const chat = this.#chat;
    if (chat === undefined) return;
    const store = chat.sources.store;
    if (store === undefined) return;
    for (const source of this.#wanted) {
      if ([...this.#reads.values()].includes(source)) continue;
      const requestId = this.#newId();
      this.#reads.set(requestId, source);
      this.#standing.set(source, { kind: "reading" });
      chat.getSource(requestId, source, store);
    }
    this.#publish();
  }

  readPart(source: string, part: number): Promise<PartRead> {
    const chat = this.#chat;
    const store = chat?.sources.store;
    if (chat === undefined || store === undefined) return Promise.resolve({ kind: "failed", why: "offline" });
    return new Promise((resolve) => {
      const requestId = this.#newId();
      this.#parts.set(requestId, resolve);
      chat.getSource(requestId, source, store, part);
    });
  }

  /** `said`: the words the forgetting ends in, when the hold that asked for it named them (an import's, `forgetView`). */
  forget(source: ListedSource, said?: string): void {
    const chat = this.#chat;
    if (this.#forgetting?.kind === "working") return;
    const store = chat?.sources.store;
    if (chat === undefined || store === undefined) {
      this.#forgetting = { kind: "failed", source: source.source, why: chat === undefined ? "offline" : "reread" };
      this.#publish();
      return;
    }
    const opId = this.#newId();
    this.#ops.set(opId, { kind: "forget", source: source.source, ...(said === undefined ? {} : { said }) });
    this.#forgetting = { kind: "working", source: source.source };
    if (!chat.forgetSource(opId, store, source.source, source.facts)) this.#notTaken(opId);
    this.#publish();
  }

  deleteBody(source: ListedSource): void {
    const chat = this.#chat;
    if (this.#deleting?.kind === "working") return;
    const store = chat?.sources.store;
    if (chat === undefined || store === undefined) {
      this.#deleting = { kind: "failed", source: source.source, why: chat === undefined ? "offline" : "reread" };
      this.#publish();
      return;
    }
    const opId = this.#newId();
    this.#ops.set(opId, { kind: "delete", source: source.source });
    this.#deleting = { kind: "working", source: source.source };
    if (!chat.deleteImportBody(opId, store, source.source)) this.#notTaken(opId);
    this.#publish();
  }

  /** "Carry on": a history import that stopped for want of its allowance reads on from where it stopped. */
  resume(source: string): void {
    const chat = this.#chat;
    if (this.#resuming?.kind === "working") return;
    const store = chat?.sources.store;
    if (chat === undefined || store === undefined) {
      this.#resuming = { kind: "failed", source, why: chat === undefined ? "offline" : "reread" };
      this.#publish();
      return;
    }
    const opId = this.#newId();
    this.#ops.set(opId, { kind: "resume", source });
    this.#resuming = { kind: "working", source };
    if (!chat.resumeSource(opId, store, source)) this.#notTaken(opId);
    this.#publish();
  }

  settleResume(): void {
    if (this.#resuming === undefined || this.#resuming.kind === "working") return;
    this.#resuming = undefined;
    this.#publish();
  }

  settleForget(): void {
    if (this.#forgetting === undefined || this.#forgetting.kind === "working") return;
    this.#forgetting = undefined;
    this.#publish();
  }

  settleDelete(): void {
    if (this.#deleting === undefined || this.#deleting.kind === "working") return;
    this.#deleting = undefined;
    this.#publish();
  }

  #notTaken(opId: string): void {
    this.#answered({ kind: "note_result", opId, outcome: "refused", code: "refused" });
  }

  #heardNote(event: NoteEvent): void {
    if (event.kind === "note_result") this.#answered(event);
  }

  #answered(event: Extract<NoteEvent, { kind: "note_result" }>): void {
    const op = this.#ops.get(event.opId);
    if (op === undefined) return;
    this.#ops.delete(event.opId);
    const why = whyOf(event);
    const act: SourceAct =
      why === undefined
        ? { kind: "done", source: op.source, removed: event.count ?? 0, ...(op.said === undefined ? {} : { said: op.said }) }
        : { kind: "failed", source: op.source, why };
    if (op.kind === "forget") this.#forgetting = act;
    else if (op.kind === "resume") this.#resuming = act;
    else this.#deleting = act;
    this.#publish();
  }

  #heardSource(event: SourceEvent): void {
    if (event.kind === "source_view") this.#viewed(event);
    else this.#askWanted();
    this.#publish();
  }

  #viewed(event: Extract<SourceEvent, { kind: "source_view" }>): void {
    const part = this.#parts.get(event.requestId);
    if (part !== undefined) {
      this.#parts.delete(event.requestId);
      part(partOf(event));
      return;
    }
    const source = this.#reads.get(event.requestId);
    if (source === undefined) return;
    this.#reads.delete(event.requestId);
    if (event.outcome === "answered") {
      this.#standing.set(source, { kind: "read", source: event.read.source });
      this.#wanted.delete(source);
    } else if (event.outcome === "refused") {
      if (event.code === "gone") this.#standing.set(source, { kind: "gone" });
      else if (event.code === "stale") {
        // the list was read again under another store: asked once more under the one now held
        this.#standing.delete(source);
        queueMicrotask(() => this.#askWanted());
      } else this.#standing.set(source, { kind: "unread", why: event.code === "no_keys" ? "locked" : "busy" });
    } else this.#standing.set(source, { kind: "unread", why: event.outcome });
  }

  #publish(): void {
    const chat = this.#chat;
    const view = chat?.sources;
    this.#state = {
      status: view?.status ?? "idle",
      sources: view?.sources ?? NO_SOURCES,
      more: view?.more ?? false,
      loadingMore: view?.loadingMore ?? false,
      ...(view?.count === undefined ? {} : { count: view.count }),
      standing: new Map(this.#standing),
      ...(this.#forgetting === undefined ? {} : { forgetting: this.#forgetting }),
      ...(this.#deleting === undefined ? {} : { deleting: this.#deleting }),
      ...(this.#resuming === undefined ? {} : { resuming: this.#resuming }),
      imports: chat?.takesImports ?? false,
    };
    for (const listener of [...this.#listeners]) listener();
  }
}

/** What a `source_view` of a part says of it. */
function partOf(event: Extract<SourceEvent, { kind: "source_view" }>): PartRead {
  if (event.outcome === "answered") {
    const body = event.read.body;
    return body === undefined ? { kind: "none" } : { kind: "read", part: body.part, parts: body.parts, text: body.text };
  }
  if (event.outcome === "refused") {
    if (event.code === "gone") return { kind: "none" };
    return { kind: "failed", why: event.code === "no_keys" ? "locked" : event.code === "busy" ? "busy" : "unknown" };
  }
  return { kind: "failed", why: event.outcome };
}
