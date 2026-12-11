/**
 * The sources facts cite, as a screen draws them: one small interface, and whoever fills it (./live, over the session's chat). The list of
 * sources, one read whole, forgetting everything that rests on one, and deleting an import's pasted words. A source that only reads
 * (the sample-data build has none at all) is absent from `MepediaSource`, and then nothing leads to a source.
 */
import type { ListedSource } from "@sylo/protocol/client/frames";
import type { SourcesStatus } from "@sylo/protocol/client/sources";

import type { NotedWhy } from "../noted/source";

/** One source read whole when it is not among the ones listed: on its way, as your Sylo has it, kept no more, or not read and why. */
export type SourceStanding =
  | { kind: "reading" }
  | { kind: "read"; source: ListedSource }
  | { kind: "gone" }
  | { kind: "unread"; why: "offline" | "locked" | "busy" | "unavailable" };

/** What became of forgetting everything from a source, or of deleting an import's pasted words. */
export type SourceAct =
  | { kind: "working"; source: string }
  /**
   * `removed`: how many facts your Sylo says went, for forgetting; none for deleting words. `said`: the words the screen that asked for the forgetting said it
   * would end in, when it said them with its hold (an import's: the count its hold named, never `removed`).
   */
  | { kind: "done"; source: string; removed: number; said?: string }
  | { kind: "failed"; source: string; why: NotedWhy };

export type SourcesState = {
  status: SourcesStatus;
  /** Newest first, as far as they are paged in. */
  sources: readonly ListedSource[];
  more: boolean;
  loadingMore: boolean;
  /** How many sources are kept in all, where your Sylo has said. */
  count?: number;
  /** The sources read whole that are not in the list, by id. */
  standing: ReadonlyMap<string, SourceStanding>;
  /** The last forgetting of a source's facts, until it is settled. */
  forgetting?: SourceAct;
  /** The last deleting of an import's pasted words, until it is settled. */
  deleting?: SourceAct;
  /** The last "Carry on" of a history import that stopped for want of its allowance, until it is settled. */
  resuming?: SourceAct;
  /** Your Sylo takes a paste as a source on this connection: only then is there a body to read or to delete. */
  imports: boolean;
};

/** A part of a paste read: the words are the person's own, handed to whoever asked and kept nowhere here. */
export type PartRead =
  | { kind: "read"; part: number; parts: number; text: string }
  | { kind: "none" }
  | { kind: "failed"; why: "offline" | "locked" | "busy" | "unavailable" | "unknown" };

export interface SourcesSource {
  subscribe(listener: () => void): () => void;
  getState(): SourcesState;
  /** A screen shows the sources: they are listed, and kept current until the returned function is called. */
  watch(): () => void;
  loadMore(): void;
  /** Asks for the list again, where it could not be read. */
  refresh(): void;
  /** Reads one source whole, for a screen that shows it and finds it not among the ones listed. */
  read(source: string): void;
  /** Reads part `part` of an import's pasted words. Held nowhere: whoever asked draws it while the screen shows it. */
  readPart(source: string, part: number): Promise<PartRead>;
  /** Forgets every fact that rests on `source`, for the `source.facts` the person was shown. `said`: the words it ends in, when the hold that asked named them. */
  forget(source: ListedSource, said?: string): void;
  settleForget(): void;
  /** Deletes the words of an import. */
  deleteBody(source: ListedSource): void;
  settleDelete(): void;
  /** Carries a history import that stopped for want of its allowance on from where it stopped, with a fresh allowance. */
  resume(source: string): void;
  settleResume(): void;
}
