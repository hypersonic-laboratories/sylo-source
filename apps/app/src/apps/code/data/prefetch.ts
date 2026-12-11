/**
 * The newest sessions of a computer's list, read once into the sealed cache so that the first open of one draws from the device instead of waiting on the round
 * trip phone, your Sylo, computer. A read is exactly the open the thread would make (the same channel, the same credit, the newest blocks, nothing more) and is
 * closed at its first answer; what comes goes through `saveThreadSoon`, the sealed shelf's one door (the web's stays in memory), never anywhere else.
 *
 * It runs only when a connected session's list has just been heard, never on a timer of its own; while Remote is not in front or the shelf is not open it does
 * nothing; and it holds at most `PREFETCH_TOP` sessions in the list's top and `PREFETCH_MAX` reads for one connection, one at a time.
 *
 * A session already kept that the list says is working has moved on since: up to `REFRESH_TOP` of them a pass are read again, each at most once in
 * `REFRESH_EVERY_MS`, from the cursor of the blocks held for it (only what is new comes) or whole where none are held, so a switch to it draws its newest lines.
 */
import { DEFAULT_DATA_TAIL } from "@sylo/protocol/data-plane";

import { currentForeground } from "../store";
import { cacheIdOf, codeCache, type HeldBlocks, heldBlocks, isCodeCacheOpen, keepBlocks, saveThreadSoon } from "./cache";
import { keepNewest, MAX_BLOCKS, upsertBlocks } from "./history";
import { blocksToRows, withStreaming } from "./rows";
import { useSessions } from "./sessions";
import { watchOf } from "./watch";
import type { BlocksFrame, Cursor, WatchKey } from "./wire";

/** How many of the list's newest sessions one list pass reads. */
export const PREFETCH_TOP = 3;
/** The most reads one connection makes in all, so a list that keeps changing is not read through. */
export const PREFETCH_MAX = 6;
/** How long after a list is heard the reads begin: the list's own first draw and a thread being opened go first. */
export const PREFETCH_AFTER_MS = 1500;
/** How many times a pass that finds a thread still waiting for its first answer asks again, each after `PREFETCH_AFTER_MS`. */
export const PREFETCH_RETRIES = 4;
/** How many kept sessions that are working one pass reads again. */
export const REFRESH_TOP = 3;
/** The least time between two reads ahead of one kept session. */
export const REFRESH_EVERY_MS = 10_000;

export interface PrefetchSource {
  /** The connection speaks the data plane now. */
  connected(): boolean;
  /** Opens the session's stream as a thread would (from `have` when given), takes its first answer and closes it; undefined when it did not answer. */
  read(key: WatchKey, have?: Cursor): Promise<BlocksFrame | undefined>;
  /** A thread is streaming this session already (its own open is the read). */
  watching(key: WatchKey): boolean;
  /** Every stream a thread opened has had its first answer: the session on show is drawn before any read ahead of a tap starts. */
  settled(): boolean;
}

export function createPrefetch(source: PrefetchSource, now: () => number = Date.now): { listed(hostId: string): void; stop(): void } {
  const tried = new Set<string>();
  const refreshed = new Map<string, number>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let stopped = false;

  const held = (id: string): boolean => {
    try {
      return codeCache()?.readThread(id) != null;
    } catch {
      return true;
    }
  };

  // `onto`: the blocks the read went on from; a reset or none replaces them
  const keep = (id: string, f: BlocksFrame, onto?: HeldBlocks): void => {
    if (f.refused || (f.blocks.length === 0 && !onto)) return;
    const from = onto !== undefined && !f.reset;
    const trimmed = keepNewest([...upsertBlocks(from ? onto.blocks : [], f.blocks)], MAX_BLOCKS);
    const blocks = trimmed.items;
    if (blocks.length === 0) return;
    const rows = withStreaming(blocksToRows(blocks), f.state?.state === "working");
    const cursor = { epoch: f.epoch, seq: f.seq };
    const hasOlder = trimmed.cut || (from ? onto.hasOlder : (f.hasMoreBefore ?? f.blocks.length >= DEFAULT_DATA_TAIL));
    keepBlocks(id, { blocks, cursor, hasOlder });
    saveThreadSoon(id, rows, { cursor, hasOlder, ...(f.state ? { state: f.state } : null) });
  };

  // the kept sessions the list says are working, newest first: read again from where their blocks end (or whole), a few a pass
  const refresh = async (hostId: string): Promise<void> => {
    const { order, byKey, openKey } = useSessions.getState();
    let reads = 0;
    for (const key of order) {
      if (reads >= REFRESH_TOP) break;
      const s = byKey[key];
      if (!s || s.hostId !== hostId || key === openKey || s.state !== "working") continue;
      const watch: WatchKey | undefined = watchOf(s);
      if (!watch) continue;
      const id = cacheIdOf(watch);
      const onto = heldBlocks(id);
      if (source.watching(watch) || (onto === undefined && !held(id))) continue;
      if (now() - (refreshed.get(id) ?? Number.NEGATIVE_INFINITY) < REFRESH_EVERY_MS) continue;
      if (stopped || !source.connected() || !isCodeCacheOpen() || !currentForeground().active() || !source.settled()) break;
      refreshed.set(id, now());
      reads += 1;
      const answer = await source.read(watch, onto?.cursor);
      // a thread that opened this session during the read holds newer blocks than the answer
      if (answer && !stopped && !source.watching(watch) && heldBlocks(id) === onto) keep(id, answer, onto);
    }
  };

  const pass = async (hostId: string, retries = PREFETCH_RETRIES): Promise<void> => {
    if (running || stopped) return;
    if (!source.settled()) {
      if (retries > 0) timer = setTimeout(() => void pass(hostId, retries - 1), PREFETCH_AFTER_MS);
      return;
    }
    running = true;
    try {
      const { order, byKey, openKey } = useSessions.getState();
      for (const key of order.slice(0, PREFETCH_TOP)) {
        const s = byKey[key];
        if (!s || s.hostId !== hostId || key === openKey || tried.size >= PREFETCH_MAX) continue;
        const watch: WatchKey | undefined = watchOf(s);
        if (!watch) continue;
        const id = cacheIdOf(watch);
        if (tried.has(id) || source.watching(watch) || held(id)) continue;
        // the connection and the screen are looked at before each read: a person who has moved on, or a link that dropped, ends the pass
        // a tap during the pass puts its thread first: the next read waits for that thread's first answer
        if (stopped || !source.connected() || !isCodeCacheOpen() || !currentForeground().active() || !source.settled()) break;
        tried.add(id);
        refreshed.set(id, now());
        const answer = await source.read(watch);
        // a thread that opened or saved this session during the read has newer rows than the answer
        if (answer && !stopped && !source.watching(watch) && !held(id)) keep(id, answer);
      }
      if (!stopped) await refresh(hostId);
    } finally {
      running = false;
    }
  };

  return {
    listed: (hostId) => {
      if (stopped) return;
      clearTimeout(timer);
      timer = setTimeout(() => void pass(hostId), PREFETCH_AFTER_MS);
    },
    stop: () => {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
