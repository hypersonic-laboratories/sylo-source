/**
 * The call player: one kept call's WAV, played through the same platform player a voice message uses (features/voice/clip-player: a temp file
 * on a phone, deleted when the clip is let go; a blob address on the web). Made on the first play and let go with the screen, so nothing of the
 * recording outlives it. Playing it pauses every voice message first. The controller is plain, so play, pause, seek and the end are tested
 * without a screen.
 *
 *   const player = new CallPlayer({ make: makePlayer, pauseOthers: () => playback.pauseAll() });
 *   player.load(wav, durationMs)   // a new recording: the one before is let go
 *   player.toggle()                // play, pause, or play again from the start once it ended
 *   player.seek(ms)                // from the transcript's line or the scrubber
 */
import type { ClipPlayer, MakePlayer } from "../voice/player";

export type PlayerPhase = "idle" | "playing" | "paused" | "error";

export interface PlayerView {
  readonly phase: PlayerPhase;
  /** Where it is, ms into the playback. */
  readonly positionMs: number;
  readonly durationMs: number;
}

export interface CallPlayerPorts {
  readonly make: MakePlayer;
  /** Pauses any voice message playing: one sound at a time. */
  readonly pauseOthers?: () => void;
}

const NONE: PlayerView = { phase: "idle", positionMs: 0, durationMs: 0 };

export class CallPlayer {
  readonly #ports: CallPlayerPorts;
  readonly #listeners = new Set<() => void>();
  #wav: Uint8Array | undefined;
  #player: ClipPlayer | undefined;
  #view: PlayerView = NONE;
  /** Counts the loads: a player's events from a recording let go are dropped. */
  #turn = 0;

  constructor(ports: CallPlayerPorts) {
    this.#ports = ports;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getView = (): PlayerView => this.#view;

  /** Holds a new recording, ready to play from its start; the one before is let go. */
  load(wav: Uint8Array, durationMs: number): void {
    this.#let();
    this.#turn += 1;
    this.#wav = wav;
    this.#set({ phase: "idle", positionMs: 0, durationMs: Math.max(0, durationMs) });
  }

  toggle(): void {
    if (this.#wav === undefined) return;
    if (this.#view.phase === "playing") {
      this.#player?.pause();
      this.#set({ ...this.#view, phase: "paused" });
      return;
    }
    const player = this.#player ?? this.#make();
    if (player === undefined) return;
    // played to the end: again from the start
    if (this.#view.positionMs >= this.#view.durationMs) {
      player.seek(0);
      this.#set({ ...this.#view, positionMs: 0 });
    }
    this.#ports.pauseOthers?.();
    player.play();
    this.#set({ ...this.#view, phase: "playing" });
  }

  /** Moves to `ms` into the playback; it keeps playing if it was, and a recording not started yet starts there when played. */
  seek(ms: number): void {
    if (this.#wav === undefined) return;
    const at = Math.min(this.#view.durationMs, Math.max(0, ms));
    if (this.#player === undefined && at > 0) this.#make();
    this.#player?.seek(at);
    this.#set({ ...this.#view, positionMs: at, phase: this.#view.phase === "error" ? "idle" : this.#view.phase });
  }

  /** Lets the recording go, and anything made to play it. */
  dispose(): void {
    this.#let();
    this.#turn += 1;
    this.#wav = undefined;
    this.#set(NONE);
  }

  #make(): ClipPlayer | undefined {
    const wav = this.#wav;
    if (wav === undefined) return undefined;
    const turn = this.#turn;
    try {
      this.#player = this.#ports.make(
        { bytes: wav, format: "wav" },
        {
          onProgress: (ms) => {
            if (turn === this.#turn && this.#view.phase === "playing") this.#set({ ...this.#view, positionMs: Math.min(this.#view.durationMs, ms) });
          },
          onEnded: () => {
            if (turn === this.#turn) this.#set({ ...this.#view, phase: "idle", positionMs: this.#view.durationMs });
          },
          onError: () => {
            if (turn === this.#turn) this.#fail();
          },
        },
      );
      return this.#player;
    } catch {
      this.#fail();
      return undefined;
    }
  }

  #fail(): void {
    this.#let();
    this.#set({ ...this.#view, phase: "error" });
  }

  #let(): void {
    this.#player?.dispose();
    this.#player = undefined;
  }

  #set(view: PlayerView): void {
    this.#view = view;
    for (const listener of this.#listeners) listener();
  }
}
