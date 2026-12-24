import type { MusicTrack, RepeatMode } from "./types";

/** Within this many ms of a song's start, "previous" goes back a song; past it, it restarts the song. */
export const RESTART_AFTER_MS = 3000;

type Entry = { readonly track: MusicTrack };

/**
 * The play queue: the list the person built and the order it plays in (shuffled or not). Pure: a test hands it a `random`.
 * A song may be in it twice, so everything is by position in `entries`, never by track id.
 */
export class PlayQueue {
  private entries: Entry[] = [];
  /** Indices into `entries`, in play order. */
  private order: number[] = [];
  /** Position in `order` of the song that plays now, or -1 when nothing is queued. */
  private at = -1;
  private shuffled = false;
  private repeatMode: RepeatMode = "off";

  private readonly random: () => number;

  constructor(random: () => number = Math.random) {
    this.random = random;
  }

  get shuffle(): boolean {
    return this.shuffled;
  }

  get repeat(): RepeatMode {
    return this.repeatMode;
  }

  get size(): number {
    return this.entries.length;
  }

  current(): MusicTrack | undefined {
    const index = this.order[this.at];
    return index === undefined ? undefined : this.entries[index]?.track;
  }

  /** The songs in play order from the current one, as the queue screen lists them. */
  list(): MusicTrack[] {
    return this.order.map((index) => this.entries[index]?.track).filter((track): track is MusicTrack => track !== undefined);
  }

  /** Replaces the queue and starts at `start` (an index in `tracks`); with shuffle on, that song is first and the rest follow shuffled. */
  playNow(tracks: readonly MusicTrack[], start = 0): void {
    this.entries = tracks.map((track) => ({ track }));
    this.order = this.entries.map((_, index) => index);
    this.at = this.entries.length === 0 ? -1 : Math.min(Math.max(start, 0), this.entries.length - 1);
    if (this.shuffled) {
      this.shuffleRest();
    }
  }

  /** Puts songs right after the current one. */
  playNext(tracks: readonly MusicTrack[]): void {
    if (this.at < 0) {
      this.playNow(tracks);
      return;
    }
    const added = this.append(tracks);
    this.order.splice(this.at + 1, 0, ...added);
  }

  /** Puts songs at the end of what plays. */
  addToQueue(tracks: readonly MusicTrack[]): void {
    if (this.at < 0) {
      this.playNow(tracks);
      return;
    }
    this.order.push(...this.append(tracks));
  }

  setShuffle(on: boolean): void {
    if (on === this.shuffled) {
      return;
    }
    this.shuffled = on;
    if (this.at < 0) {
      return;
    }
    if (on) {
      this.shuffleRest();
      return;
    }
    // back to the list's own order, keeping the song that plays now
    const now = this.order[this.at] ?? 0;
    this.order = this.entries.map((_, index) => index);
    this.at = now;
  }

  setRepeat(mode: RepeatMode): void {
    this.repeatMode = mode;
  }

  /**
   * The song after this one. `ended` is the song running out on its own (repeat one replays it then); a person's "next" always moves on.
   * Past the last song it wraps with repeat all (reshuffling the whole queue when shuffled) and otherwise returns undefined, leaving the position on the last song.
   */
  advance(ended: boolean): MusicTrack | undefined {
    if (this.at < 0) {
      return undefined;
    }
    if (ended && this.repeatMode === "one") {
      return this.current();
    }
    if (this.at + 1 < this.order.length) {
      this.at += 1;
      return this.current();
    }
    if (this.repeatMode !== "all") {
      return undefined;
    }
    this.wrap();
    return this.current();
  }

  /** "Previous": past 3 s into a song it restarts it (`restart` true); sooner it goes back one, wrapping with repeat all, else restarting the first. */
  previous(positionMs: number): { readonly track: MusicTrack | undefined; readonly restart: boolean } {
    if (this.at < 0) {
      return { track: undefined, restart: false };
    }
    if (positionMs > RESTART_AFTER_MS) {
      return { track: this.current(), restart: true };
    }
    if (this.at > 0) {
      this.at -= 1;
      return { track: this.current(), restart: false };
    }
    if (this.repeatMode === "all" && this.order.length > 1) {
      this.at = this.order.length - 1;
      return { track: this.current(), restart: false };
    }
    return { track: this.current(), restart: true };
  }

  /** The songs that follow the current one in play order, at most `count`: what the play-ahead window holds (repeat all wraps; repeat one holds the next songs too). */
  following(count: number): MusicTrack[] {
    const out: MusicTrack[] = [];
    if (this.at < 0 || this.entries.length === 0) {
      return out;
    }
    const wraps = this.repeatMode === "all";
    for (let step = 1; out.length < count; step += 1) {
      let position = this.at + step;
      if (position >= this.order.length) {
        if (!wraps) {
          break;
        }
        // a full lap is the whole queue; one song alone follows itself
        if (step > this.order.length) {
          break;
        }
        position %= this.order.length;
      }
      const index = this.order[position];
      const track = index === undefined ? undefined : this.entries[index]?.track;
      if (track) {
        out.push(track);
      }
    }
    return out;
  }

  /**
   * Takes songs out. `kept`: the one that plays now stays. `next`: it was one of them, and the song that follows is current. `end`: it was, and none follows (the last one left, if
   * any, is current).
   */
  remove(isGone: (track: MusicTrack) => boolean): "kept" | "next" | "end" {
    const now = this.order[this.at];
    const moved = new Map<number, number>();
    const entries: Entry[] = [];
    for (const [index, entry] of this.entries.entries()) {
      if (!isGone(entry.track)) {
        moved.set(index, entries.length);
        entries.push(entry);
      }
    }
    const kept = (order: readonly number[]): number[] => order.flatMap((index) => moved.get(index) ?? []);
    const before = kept(this.order.slice(0, Math.max(this.at, 0))).length;
    this.entries = entries;
    this.order = kept(this.order);
    if (now === undefined || moved.has(now)) {
      this.at = now === undefined ? -1 : before;
      return "kept";
    }
    const follows = before < this.order.length || (this.repeatMode === "all" && this.order.length > 0);
    this.at = follows ? before % this.order.length : this.order.length - 1;
    return follows ? "next" : "end";
  }

  clear(): void {
    this.entries = [];
    this.order = [];
    this.at = -1;
  }

  private append(tracks: readonly MusicTrack[]): number[] {
    const first = this.entries.length;
    this.entries.push(...tracks.map((track) => ({ track })));
    return tracks.map((_, offset) => first + offset);
  }

  /** Fisher-Yates over every other song (those behind the current one too, so a tap in the middle of a list still shuffles the whole list); the current one goes first. */
  private shuffleRest(): void {
    const now = this.order[this.at] as number;
    const others = this.order.filter((_, position) => position !== this.at);
    this.order = [now, ...this.shuffledCopy(others)];
    this.at = 0;
  }

  private shuffledCopy(items: number[]): number[] {
    const out = [...items];
    for (let i = out.length - 1; i > 0; i -= 1) {
      const j = Math.floor(this.random() * (i + 1));
      [out[i], out[j]] = [out[j] as number, out[i] as number];
    }
    return out;
  }

  private wrap(): void {
    const all = this.entries.map((_, index) => index);
    this.order = this.shuffled ? this.shuffledCopy(all) : all;
    this.at = 0;
  }
}
