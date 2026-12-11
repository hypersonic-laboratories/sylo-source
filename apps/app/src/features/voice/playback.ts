/**
 * Voice messages playing, one at a time for the whole app. The player and its state live here and not in a bubble, so a clip goes on playing
 * when its row scrolls out of view, and a row drawn again shows where it stands.
 *
 *   playback.toggle(rowId, clipId, ms)    play, pause or resume that bubble's clip; starting one pauses the one playing
 *   playback.pauseAll()                   a recording starts: nothing else is heard
 *   usePlayback(rowId)                    a bubble's view of it (./use-playback.ts)
 *
 * The bytes come from the clip store (in memory only); a native player writes a temp file for them and deletes it when the clip ends, is
 * replaced or is let go.
 */
import { type Clip, ClipMissing } from "./clips";
import type { ClipPlayer, MakePlayer } from "./player";

export const RATES = [1, 1.5, 2] as const;
export type Rate = (typeof RATES)[number];

export type PlaybackView = {
  /** `idle`: not playing, nothing loaded; `loading`: the clip is coming; `error`: it could not be played (tap to try again). */
  readonly phase: "idle" | "loading" | "playing" | "paused" | "error";
  /** 0 to 1 of the clip. */
  readonly progress: number;
  readonly rate: Rate;
};

const IDLE: PlaybackView = { phase: "idle", progress: 0, rate: 1 };
/** One idle view for each speed, so a bubble that is not the one playing reads the same object each time. */
const IDLE_AT = new Map<Rate, PlaybackView>(RATES.map((rate) => [rate, { phase: "idle", progress: 0, rate }]));

export type PlaybackPorts = {
  clip(clipId: string): Promise<Clip>;
  make: MakePlayer;
};

export class Playback {
  readonly #ports: PlaybackPorts;
  readonly #listeners = new Set<() => void>();
  #rate: Rate = 1;
  #id: string | undefined;
  #player: ClipPlayer | undefined;
  #view: PlaybackView = IDLE;
  #ms = 1;
  /** Clips your Sylo has none of: their bubbles show the words alone. */
  readonly #gone = new Set<string>();
  /** Counts the loads: a clip that arrives for a bubble no longer asked for is dropped. */
  #turn = 0;

  constructor(ports: PlaybackPorts) {
    this.#ports = ports;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** How the bubble `rowId` stands: its own state while it is the one loaded, idle otherwise. */
  viewOf(rowId: string): PlaybackView {
    return this.#id === rowId ? this.#view : (IDLE_AT.get(this.#rate) as PlaybackView);
  }

  /** Whether the clip is known to be gone from your Sylo. */
  isGone(clipId: string): boolean {
    return this.#gone.has(clipId);
  }

  /** The bubble `rowId` was pressed on: plays its clip, pauses it while it plays, or goes on from where it paused. */
  async toggle(rowId: string, clipId: string, ms: number): Promise<void> {
    if (this.#id === rowId && this.#player !== undefined) {
      if (this.#view.phase === "playing") this.#pause();
      else if (this.#view.phase === "paused") this.#play(this.#view.progress >= 1);
      return;
    }
    const turn = ++this.#turn;
    this.#let();
    this.#id = rowId;
    this.#ms = Math.max(1, ms);
    this.#set({ phase: "loading", progress: 0, rate: this.#rate });
    let clip: Clip;
    try {
      clip = await this.#ports.clip(clipId);
    } catch (error) {
      if (turn !== this.#turn) return;
      if (error instanceof ClipMissing && error.reason === "gone") this.#gone.add(clipId);
      this.#set({ phase: "error", progress: 0, rate: this.#rate });
      return;
    }
    if (turn !== this.#turn) return;
    try {
      this.#player = this.#ports.make(clip, {
        onProgress: (at) => {
          if (turn === this.#turn && this.#view.phase === "playing") this.#set({ ...this.#view, progress: Math.min(1, at / this.#ms) });
        },
        onEnded: () => {
          if (turn === this.#turn) this.#let(true);
        },
        onError: () => {
          if (turn === this.#turn) this.#fail();
        },
      });
      this.#player.setRate(this.#rate);
      this.#play(false);
    } catch {
      if (turn === this.#turn) this.#fail();
    }
  }

  /** Moves the playing or paused clip to a place in it, 0 to 1. */
  seek(rowId: string, fraction: number): void {
    if (this.#id !== rowId || this.#player === undefined) return;
    const at = Math.max(0, Math.min(1, fraction));
    this.#player.seek(at * this.#ms);
    this.#set({ ...this.#view, progress: at });
  }

  /** 1×, 1.5×, 2×: the speed of what plays now and of what plays next. */
  cycleRate(): Rate {
    const next = RATES[(RATES.indexOf(this.#rate) + 1) % RATES.length] as Rate;
    this.#rate = next;
    this.#player?.setRate(next);
    this.#set({ ...this.#view, rate: next });
    return next;
  }

  /** Pauses whatever plays (a recording starts, the app goes away). */
  pauseAll(): void {
    if (this.#view.phase === "playing") this.#pause();
    else if (this.#view.phase === "loading") {
      this.#turn += 1;
      this.#let();
    }
  }

  /** Lets everything go: the chat was let go. */
  reset(): void {
    this.#let();
    this.#gone.clear();
  }

  #play(fromStart: boolean): void {
    if (fromStart) this.#player?.seek(0);
    this.#player?.play();
    this.#set({ phase: "playing", progress: fromStart ? 0 : this.#view.progress, rate: this.#rate });
  }

  #pause(): void {
    this.#player?.pause();
    this.#set({ ...this.#view, phase: "paused" });
  }

  #fail(): void {
    this.#player?.dispose();
    this.#player = undefined;
    this.#set({ phase: "error", progress: 0, rate: this.#rate });
  }

  /** Lets the loaded clip go, and the bubble back to idle; `finished` keeps its row's progress at the end so it reads as played. */
  #let(finished = false): void {
    this.#player?.dispose();
    this.#player = undefined;
    if (finished) {
      // played to the end: back to the start, idle, ready to play again
      this.#set({ phase: "idle", progress: 0, rate: this.#rate });
      return;
    }
    this.#id = undefined;
    this.#set({ ...IDLE, rate: this.#rate });
  }

  #set(view: PlaybackView): void {
    this.#view = view;
    for (const listener of this.#listeners) listener();
  }
}
