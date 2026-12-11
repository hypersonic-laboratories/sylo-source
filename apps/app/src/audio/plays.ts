/** A play counts after 30 s or half the song, whichever comes first. */
export const PLAY_COUNT_MS = 30_000;
/** At most this many ids go in one `music_played` frame, a song repeated once per play. */
export const PLAYS_PER_FRAME = 50;
/** The batch goes out this often while any plays are pending, and when the app goes to the background. */
export const PLAYS_FLUSH_MS = 5 * 60 * 1000;

export interface PlaysTimers {
  setInterval(run: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

/**
 * Counts plays and batches them: a long listening session is a few frames, not one a song. `send` carries one frame's ids and may fail,
 * in which case they stay pending for the next flush.
 */
export class PlayCounter {
  private pending: string[] = [];
  private playing: { readonly id: string; readonly threshold: number; counted: boolean } | undefined;
  private timer: unknown;

  private readonly send: (trackIds: readonly string[]) => Promise<void>;
  private readonly timers: PlaysTimers;

  constructor(send: (trackIds: readonly string[]) => Promise<void>, timers: PlaysTimers) {
    this.send = send;
    this.timers = timers;
  }

  /** A song starts (a tap, a finish, a skip): a new play, which counts once it has run long enough. */
  started(id: string, durationMs: number): void {
    const half = durationMs > 0 ? durationMs / 2 : PLAY_COUNT_MS;
    this.playing = { id, threshold: Math.min(PLAY_COUNT_MS, half), counted: false };
  }

  /** How far into the song it plays, in ms of play: counted at the threshold, once a play. */
  progressed(positionMs: number): void {
    const play = this.playing;
    if (!play || play.counted || positionMs < play.threshold) {
      return;
    }
    play.counted = true;
    this.pending.push(play.id);
    this.timer ??= this.timers.setInterval(() => void this.flush(), PLAYS_FLUSH_MS);
  }

  pendingCount(): number {
    return this.pending.length;
  }

  async flush(): Promise<void> {
    while (this.pending.length > 0) {
      const chunk = this.pending.slice(0, PLAYS_PER_FRAME);
      this.pending = this.pending.slice(chunk.length);
      try {
        await this.send(chunk);
      } catch {
        this.pending = [...chunk, ...this.pending];
        return;
      }
    }
    this.stopTimer();
  }

  dispose(): void {
    this.stopTimer();
    this.pending = [];
    this.playing = undefined;
  }

  private stopTimer(): void {
    if (this.timer === undefined) {
      return;
    }
    this.timers.clearInterval(this.timer);
    this.timer = undefined;
  }
}
