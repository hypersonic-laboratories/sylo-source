import { sha256 } from "@/core/platform/sha256";

import type { MusicTrack, TrackSource } from "./types";

export const WINDOW_MAX_MS = 60 * 60 * 1000;
export const WINDOW_MAX_TRACKS = 12;
export const WINDOW_PHONE_BYTES = 150 * 1024 * 1024;
export const WINDOW_WEB_BYTES = 64 * 1024 * 1024;

export interface WindowLimits {
  readonly maxMs: number;
  readonly maxTracks: number;
  readonly maxBytes: number;
}

export const PHONE_LIMITS: WindowLimits = { maxMs: WINDOW_MAX_MS, maxTracks: WINDOW_MAX_TRACKS, maxBytes: WINDOW_PHONE_BYTES };
export const WEB_LIMITS: WindowLimits = { maxMs: WINDOW_MAX_MS, maxTracks: WINDOW_MAX_TRACKS, maxBytes: WINDOW_WEB_BYTES };

/**
 * The songs to hold: the current one, then those that follow in play order until 60 minutes of play, 12 songs or the byte budget is reached.
 * The current song is always held (alone, if it is bigger than the budget); a song repeated in the order is held once.
 */
export function selectWindow(current: MusicTrack | undefined, following: readonly MusicTrack[], limits: WindowLimits): MusicTrack[] {
  if (!current) {
    return [];
  }
  const held: MusicTrack[] = [current];
  const seen = new Set([current.id]);
  let ms = current.durationMs;
  let bytes = current.sizeBytes;
  for (const track of following) {
    if (held.length >= limits.maxTracks || ms >= limits.maxMs) {
      break;
    }
    if (seen.has(track.id)) {
      continue;
    }
    if (bytes + track.sizeBytes > limits.maxBytes) {
      break;
    }
    held.push(track);
    seen.add(track.id);
    ms += track.durationMs;
    bytes += track.sizeBytes;
  }
  return held;
}

/** Where a held copy lives: a file in the cache on a phone, a Blob's address on the web. The window is the only writer of it. */
export interface HeldStore {
  /** Puts the bytes where the player can play them and returns the address to play. */
  put(track: MusicTrack, bytes: Uint8Array): string;
  /** Lets a copy go. A copy already gone is no error. */
  remove(address: string): void;
  /** Deletes every copy there is, whoever's it was (launch sweep). */
  removeAll(): void;
}

const hex = (bytes: Uint8Array): string => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

type Waiter = { resolve(address: string): void; reject(error: Error): void };

/**
 * The play-ahead window: decrypted songs held on the device so a locked phone, whose connection the app lets go of, can still advance. Fetches run one
 * at a time (the Files desk holds one at a time), the next song first; a copy is deleted the moment it leaves the window.
 */
export class PlayWindow {
  private wanted: MusicTrack[] = [];
  private readonly held = new Map<string, string>();
  private readonly waiters = new Map<string, Waiter[]>();
  private readonly failed = new Set<string>();
  private fetching: string | undefined;
  private disposed = false;

  private readonly source: TrackSource;
  private readonly store: HeldStore;
  private readonly limits: WindowLimits;
  private readonly onChange: () => void;
  private readonly digest: (bytes: Uint8Array) => string;

  constructor(
    source: TrackSource,
    store: HeldStore,
    limits: WindowLimits,
    onChange: () => void = () => {},
    digest: (bytes: Uint8Array) => string = (bytes) => hex(sha256(bytes)),
  ) {
    this.source = source;
    this.store = store;
    this.limits = limits;
    this.onChange = onChange;
    this.digest = digest;
  }

  /** Launch: removes what an earlier run left behind. */
  sweep(): void {
    this.store.removeAll();
  }

  /** The window follows the queue: what left it is deleted, what entered it is fetched (the next song first). */
  update(current: MusicTrack | undefined, following: readonly MusicTrack[]): void {
    if (this.disposed) {
      return;
    }
    this.wanted = selectWindow(current, following, this.limits);
    const ids = new Set(this.wanted.map((track) => track.id));
    for (const [id, address] of [...this.held]) {
      if (ids.has(id)) {
        continue;
      }
      this.held.delete(id);
      this.store.remove(address);
    }
    this.failed.clear();
    for (const [id, list] of [...this.waiters]) {
      if (ids.has(id)) {
        continue;
      }
      this.waiters.delete(id);
      for (const waiter of list) {
        waiter.reject(new Error("left_window"));
      }
    }
    void this.pump();
  }

  /** The address of a held copy, if there is one. */
  addressOf(track: MusicTrack): string | undefined {
    return this.held.get(track.id);
  }

  /** Resolves with the song's address once it is held: at once when it already is, else when its fetch lands. Rejects when the fetch or its check fails. */
  ready(track: MusicTrack): Promise<string> {
    const held = this.held.get(track.id);
    if (held !== undefined) {
      return Promise.resolve(held);
    }
    return new Promise<string>((resolve, reject) => {
      const list = this.waiters.get(track.id) ?? [];
      list.push({ resolve, reject });
      this.waiters.set(track.id, list);
      void this.pump();
    });
  }

  /** True while something the window wants is being fetched or still waits to be: what keeps the connection through the grace. */
  filling(): boolean {
    if (this.disposed) {
      return false;
    }
    return this.fetching !== undefined || this.wanted.some((track) => !this.held.has(track.id) && !this.failed.has(track.id));
  }

  /** The queue was cleared, Music was removed or the person signed out: every copy goes. */
  drop(): void {
    this.wanted = [];
    for (const address of this.held.values()) {
      this.store.remove(address);
    }
    this.held.clear();
    this.rejectAll(new Error("dropped"));
    this.onChange();
  }

  dispose(): void {
    this.drop();
    this.disposed = true;
  }

  private rejectAll(error: Error): void {
    for (const list of this.waiters.values()) {
      for (const waiter of list) {
        waiter.reject(error);
      }
    }
    this.waiters.clear();
  }

  private async pump(): Promise<void> {
    if (this.fetching !== undefined || this.disposed) {
      return;
    }
    const next = this.wanted.find((track) => !this.held.has(track.id) && !this.failed.has(track.id));
    if (!next) {
      return;
    }
    this.fetching = next.id;
    this.onChange();
    try {
      const bytes = await this.source.fetch(next);
      if (bytes.length !== next.sizeBytes || (next.sha256 !== "" && this.digest(bytes) !== next.sha256)) {
        throw new Error("check_failed");
      }
      if (this.disposed || !this.wanted.some((track) => track.id === next.id)) {
        throw new Error("left_window");
      }
      const address = this.store.put(next, bytes);
      this.held.set(next.id, address);
      for (const waiter of this.waiters.get(next.id) ?? []) {
        waiter.resolve(address);
      }
      this.waiters.delete(next.id);
    } catch (error) {
      // a song that left the window mid-fetch is not a failure to retry, only a copy never kept
      if (!(error instanceof Error && error.message === "left_window")) {
        this.failed.add(next.id);
      }
      const reason = error instanceof Error ? error : new Error("fetch_failed");
      for (const waiter of this.waiters.get(next.id) ?? []) {
        waiter.reject(reason);
      }
      this.waiters.delete(next.id);
    } finally {
      this.fetching = undefined;
      this.onChange();
      void this.pump();
    }
  }
}
