/**
 * Dev, sample-data build only: the real `LiveSources` (so the real Forget, its settling and its list), over a stand-in for the chat that holds one made-up
 * import and answers Forget a moment after it is asked, as your Sylo does. `/mepedia/importing?mock=100&phase=record` stands the Importing view's record on
 * it, so Forget can be pressed and its end looked at on the real screen's own code. Never a real import.
 */
import type { ListedSource, SourceOrigin } from "@sylo/protocol/client/frames";
import type { SourcesView } from "@sylo/protocol/client/sources";

import type { NoteEvent, SourceEvent } from "@/core/chat/store";

import { LiveSources, type SourcesLink } from "../sources/live";
import type { SourcesSource } from "../sources/source";

/** How long your Sylo takes over forgetting, and then over saying the list has changed. */
const FORGET_MS = 700;
const LIST_MS = 150;
/** And over answering a read. */
const FETCH_MS = 60;

/** What the made-up import looks like to your Sylo. */
export type DevImport = {
  readonly source: string;
  /** Every fact that cites it (`source.facts`). */
  readonly facts: number;
  /** What its reading made, and said again (`extraction.facts`, `extraction.same`). */
  readonly made: number;
  readonly same: number;
  readonly from: SourceOrigin;
  /** A quick paste keeps its words (and offers to read them back); a whole history does not. */
  readonly body: boolean;
  /** How far its reading has come, 0 to 100. */
  readonly percent: number;
  /** When the import was forgotten (ms): its record then stays as a tombstone, `forgotten`, with its numbers and no words. */
  readonly forgottenAt?: number | undefined;
  /** A history's own progress (`extraction.history`), where it is one. */
  readonly history?: NonNullable<ListedSource["extraction"]>["history"];
  /** How the server says it stands (`status`), where the made-up import has one. */
  readonly status?: ListedSource["status"];
};

/** The words "read back": made up, nobody's. */
const WORDS = "A made-up paste for the sample-data build. These are not anyone's words.";

class DevChat implements SourcesLink {
  view: SourcesView = { status: "idle", store: undefined, sources: [], more: false, loadingMore: false, count: undefined, kind: undefined };
  takesSources = true;
  takesImports = true;
  readonly #sources = new Set<(event: SourceEvent) => void>();
  readonly #notes = new Set<(event: NoteEvent) => void>();
  readonly #changes = new Set<() => void>();

  readonly one: ListedSource;

  constructor(one: ListedSource) {
    this.one = one;
  }

  get sources(): SourcesView {
    return this.view;
  }
  listSources(): void {}
  resumeSource(opId: string): boolean {
    setTimeout(() => {
      for (const listener of [...this.#notes]) listener({ kind: "note_result", opId, outcome: "done" });
    }, FORGET_MS);
    return true;
  }
  moreSources(): void {}
  forgetSources(): void {}
  getSource(requestId: string, _source: string, store: string, part?: number): void {
    setTimeout(() => {
      const body = part === undefined ? {} : { body: { part, parts: 1, text: WORDS } };
      for (const listener of [...this.#sources]) listener({ kind: "source_view", requestId, outcome: "answered", read: { store, source: this.one, ...body } });
    }, FETCH_MS);
  }
  deleteImportBody(): boolean {
    return false;
  }
  forgetSource(opId: string, _store: string, _source: string, facts: number): boolean {
    setTimeout(() => {
      for (const listener of [...this.#notes]) listener({ kind: "note_result", opId, outcome: "done", count: facts });
      setTimeout(() => this.set([]), LIST_MS);
    }, FORGET_MS);
    return true;
  }
  onSources = (listener: (event: SourceEvent) => void) => {
    this.#sources.add(listener);
    return () => this.#sources.delete(listener);
  };
  onNotes = (listener: (event: NoteEvent) => void) => {
    this.#notes.add(listener);
    return () => this.#notes.delete(listener);
  };
  subscribe = (listener: () => void) => {
    this.#changes.add(listener);
    return () => this.#changes.delete(listener);
  };
  getSnapshot() {
    return { isOpen: true };
  }
  set(sources: readonly ListedSource[]): void {
    this.view = { ...this.view, status: "ready", store: "dev-store", sources, count: sources.length };
    for (const listener of [...this.#sources]) listener({ kind: "sources" });
  }
}

const kept = new Map<string, SourcesSource>();

/**
 * The sources of a made-up Mepedia: the one import. One for the page's life (the seed is made again as the screen renders, and Forget is not undone by
 * it); a different made-up import is a different store.
 */
export function devSources(one: DevImport): SourcesSource {
  const key = `${one.source}|${one.facts}|${one.made}|${one.same}|${one.from}|${one.body}|${one.percent}|${one.forgottenAt ?? ""}|${JSON.stringify(one.history ?? null)}|${JSON.stringify(one.status ?? null)}`;
  let held = kept.get(key);
  if (held === undefined) {
    held = made(one);
    kept.set(key, held);
  }
  return held;
}

function made(one: DevImport): SourcesSource {
  const chunks = 163;
  const reading = one.percent < 100;
  const listed = {
    source: one.source,
    kind: "import",
    at: Date.now() - 20 * 60_000,
    version: 1,
    state: one.forgottenAt === undefined ? "kept" : "forgotten",
    ...(one.forgottenAt === undefined ? {} : { deletedAt: one.forgottenAt }),
    from: one.from,
    recognised: "sure",
    facts: one.forgottenAt === undefined ? one.facts : 0,
    ...(one.body && one.forgottenAt === undefined ? { hasBody: true as const } : {}),
    ...(one.status === undefined ? {} : { status: one.status }),
    extraction: {
      state: reading ? "reading" : "done",
      chunks,
      done: reading ? Math.floor((chunks * one.percent) / 100) : chunks,
      facts: one.made,
      same: reading ? 0 : one.same,
      leftOut: 0,
      dropped: 0,
      skipped:
        one.history !== undefined && "known" in one.history
          ? { not_about_you: 0, instruction: 0, question: 0, chatter: 0 }
          : { not_about_you: 7, instruction: 2, question: 4, chatter: 9 },
      ...(one.history === undefined ? {} : { history: one.history }),
    },
  } as ListedSource;
  const chat = new DevChat(listed);
  let ids = 0;
  const live = new LiveSources({ newId: () => `dev-${++ids}` });
  live.link(chat);
  chat.set([listed]);
  return live;
}
