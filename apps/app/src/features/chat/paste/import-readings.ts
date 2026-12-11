/**
 * How the reading of each import source stands, as your Sylo says it (client protocol, rule 459): the counts and the state of `extraction` and the `status`
 * the server made of how it stands, kept by source id from every `source` it sends and from a source read once on a bubble's behalf. Counts and the server's
 * fixed words only; nothing of a paste is here.
 *
 *   importReadings.get(source)        // a `Reading`, or undefined until your Sylo has said
 *   importReadings.want(source)       // a bubble shows the source: it is read once if nothing has said, and as soon as the store is known
 */
import type { ListedSource } from "@sylo/protocol/client/frames";

import { sameStatus } from "../../mepedia/imports/status-view";
import { type Holding, holdingOf, type Reading } from "./import-words";

/** The source events this reads: a source made or changed, a source read whole, and the list changing. */
export type ReadingEvent =
  | { readonly kind: "source"; readonly source: ListedSource }
  | { readonly kind: "source_view"; readonly requestId: string; readonly outcome: string; readonly read?: { readonly source: ListedSource } }
  | { readonly kind: "sources" };

export type ReadingPorts = {
  /** The marker of the store the sources belong to, once your Sylo has named it. */
  store(): string | undefined;
  /** The sources the list holds, when a screen has listed them. */
  listed(): readonly ListedSource[];
  /** Asks to read one source whole as `requestId`; false when it can't be asked now. */
  ask(requestId: string, source: string, store: string): boolean;
  newId(): string;
};

export const readingOf = (source: ListedSource): Reading | undefined => {
  const e = source.extraction;
  if (source.kind !== "import" || e === undefined) return undefined;
  return {
    state: e.state,
    chunks: e.chunks,
    done: e.done,
    ...(e.history === undefined ? {} : { history: e.history }),
    ...(source.from === undefined ? {} : { from: source.from }),
    sourceState: source.state,
    ...(e.cut === undefined ? {} : { cut: e.cut }),
    ...(source.status === undefined ? {} : { status: source.status }),
  };
};

export class ImportReadings {
  readonly #ports: ReadingPorts;
  readonly #listeners = new Set<() => void>();
  #held = new Map<string, Reading>();
  /** The source version each held reading came from: a source one moves on with every change, so an older one never takes a newer back. */
  readonly #versions = new Map<string, number>();
  /** Sources a bubble asked after, and the ones asked for and not yet answered or refused. */
  readonly #wanted = new Set<string>();
  readonly #asking = new Map<string, string>();
  readonly #asked = new Set<string>();
  #readingFor: ReadonlyMap<string, Reading> | undefined;
  #readingNow: readonly (readonly [string, Reading])[] = [];

  constructor(ports: ReadingPorts) {
    this.#ports = ports;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  get = (source: string): Reading | undefined => this.#held.get(source);

  /** The sources your Sylo is reading now, with how far it has got: what the banner over Mepedia shows. */
  reading = (): readonly (readonly [string, Reading])[] => {
    // the same array until a reading changes: it is read by a store hook, which asks again on every render
    if (this.#readingFor !== this.#held) {
      this.#readingFor = this.#held;
      this.#readingNow = [...this.#held].filter(([, each]) => each.state === "reading");
    }
    return this.#readingNow;
  };

  /** The note under Sylo's end message of an import, if that import has been forgotten: the server's own words, kept on the source's status. */
  later = (source: string): string | undefined => this.#held.get(source)?.status?.later;

  /** A history import that is held: paused, or stopped for its allowance until Carry on. A stopped one wins, since it needs the person. */
  holding = (): Holding | undefined => {
    let found: Holding | undefined;
    for (const each of this.#held.values()) {
      const holding = holdingOf(each);
      if (holding === "stopped") return holding;
      found ??= holding;
    }
    return found;
  };

  /** The sources your Sylo has said it reads or has read. */
  sources = (): readonly string[] => [...this.#held.keys()];

  /** Whether your Sylo has said this source is an import it reads (only an import has an extraction). */
  has = (source: string): boolean => this.#held.has(source);

  /** A bubble shows `source`. Nothing is asked when your Sylo has already said how it stands. */
  want(source: string): void {
    if (this.#held.has(source)) return;
    this.#wanted.add(source);
    this.#askWanted();
  }

  hear(event: ReadingEvent): void {
    if (event.kind === "source") this.#take(event.source);
    else if (event.kind === "source_view") {
      const source = this.#asking.get(event.requestId);
      this.#asking.delete(event.requestId);
      if (event.read !== undefined) this.#take(event.read.source);
      else if (source !== undefined) {
        // not answered: it is asked again when the list or a source next says something, never on the refusal itself
        this.#asked.delete(source);
        return;
      }
    } else {
      let changed = false;
      for (const each of this.#ports.listed()) changed = this.#set(each) || changed;
      if (changed) this.#tell();
    }
    this.#askWanted();
  }

  /** Another chat linked, or signed out. */
  reset(): void {
    const had = this.#held.size > 0;
    this.#held = new Map();
    this.#versions.clear();
    this.#wanted.clear();
    this.#asking.clear();
    this.#asked.clear();
    if (had) this.#tell();
  }

  #take(source: ListedSource): void {
    if (this.#set(source)) this.#tell();
  }

  #set(source: ListedSource): boolean {
    const next = readingOf(source);
    if (next === undefined) return false;
    this.#wanted.delete(source.source);
    // An answer to a read, or a list, made before the source last changed arrives after the change's own frame: the newer state wins.
    if (source.version < (this.#versions.get(source.source) ?? 0)) return false;
    this.#versions.set(source.source, source.version);
    const known = this.#held.get(source.source);
    if (known !== undefined && sameReading(known, next)) return false;
    this.#held = new Map(this.#held).set(source.source, next);
    return true;
  }

  #askWanted(): void {
    const store = this.#ports.store();
    if (store === undefined) return;
    for (const source of this.#wanted) {
      if (this.#asked.has(source)) continue;
      this.#asked.add(source);
      const requestId = this.#ports.newId();
      this.#asking.set(requestId, source);
      if (!this.#ports.ask(requestId, source, store)) this.#asking.delete(requestId);
    }
  }

  #tell(): void {
    for (const listener of [...this.#listeners]) listener();
  }
}

function sameReading(a: Reading, b: Reading): boolean {
  return (
    a.state === b.state &&
    a.chunks === b.chunks &&
    a.done === b.done &&
    a.from === b.from &&
    a.sourceState === b.sourceState &&
    a.cut === b.cut &&
    sameStatus(a.status, b.status) &&
    sameHistory(a.history, b.history)
  );
}

function sameHistory(a: Reading["history"], b: Reading["history"]): boolean {
  if (a === undefined || b === undefined) return a === b;
  return (
    a.phase === b.phase &&
    a.day === b.day &&
    a.read === b.read &&
    a.messages === b.messages &&
    a.paused === b.paused &&
    a.pages?.done === b.pages?.done &&
    a.pages?.of === b.pages?.of &&
    a.from === b.from &&
    a.to === b.to &&
    (a.known ?? 0) === (b.known ?? 0) &&
    (a.knownGone ?? 0) === (b.knownGone ?? 0) &&
    a.knownAt === b.knownAt
  );
}
