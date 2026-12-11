/**
 * Hearing a call voice while you choose it (Settings › Phone calls): each voice's sample, the call's opening said in that voice, fetched from
 * the link host (`/voices/<voice>.mp3`) and played through the same platform player a voice message uses (features/voice/clip-player). One
 * at a time: playing one stops the one before, and pauses any voice message. A sample that can't be fetched or played goes back to quiet,
 * and nothing else changes. The controller is plain, so the states are tested without a screen.
 *
 *   const preview = new VoicePreview({ load: (v) => fetchSample(base, v), make: makePlayer, pauseOthers: () => playback.pauseAll() });
 *   preview.toggle("hazel")   // plays Hazel's sample; again while it loads or plays stops it
 *   preview.stop()            // the screen goes: nothing goes on playing
 *
 * Samples are kept in memory while the screen is up, so a voice heard again plays at once; nothing is written to disk but the native player's
 * temp file, which is deleted when the sample ends or is let go.
 */
import type { ClipPlayer, MakePlayer } from "../voice/player";
import type { SyloVoiceId } from "./voice";

export type PreviewPhase = "idle" | "loading" | "playing";

export interface PreviewView {
  /** The voice loading or playing; undefined when quiet. */
  readonly voice: SyloVoiceId | undefined;
  readonly phase: PreviewPhase;
}

export interface PreviewPorts {
  /** The sample's MP3 bytes; rejects when it can't be had. */
  readonly load: (voice: SyloVoiceId) => Promise<Uint8Array>;
  readonly make: MakePlayer;
  /** Pauses any voice message playing: one sound at a time. */
  readonly pauseOthers?: () => void;
}

/** How long a sample may take to come. */
export const SAMPLE_WAIT_MS = 15_000;
/** A sample is a few seconds of speech, about 150 KB; anything far bigger isn't one. */
export const SAMPLE_MAX_BYTES = 1024 * 1024;

const QUIET: PreviewView = { voice: undefined, phase: "idle" };

/** A voice's sample from the link host's `/voices`, or a rejection: not there, not in time, empty or too big. */
export async function fetchSample(base: string, voice: SyloVoiceId, fetcher: typeof fetch = fetch): Promise<Uint8Array> {
  const answer = await fetcher(`${base}/${voice}.mp3`, { signal: AbortSignal.timeout(SAMPLE_WAIT_MS) });
  if (!answer.ok) {
    throw new Error(`sample ${answer.status}`);
  }
  const bytes = new Uint8Array(await answer.arrayBuffer());
  if (bytes.length === 0 || bytes.length > SAMPLE_MAX_BYTES) {
    throw new Error(`sample of ${bytes.length} bytes`);
  }
  return bytes;
}

export class VoicePreview {
  readonly #ports: PreviewPorts;
  readonly #listeners = new Set<() => void>();
  readonly #held = new Map<SyloVoiceId, Uint8Array>();
  #player: ClipPlayer | undefined;
  #view: PreviewView = QUIET;
  /** Counts the plays: a sample that arrives, or a player that speaks, for a play since replaced is dropped. */
  #turn = 0;

  constructor(ports: PreviewPorts) {
    this.#ports = ports;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getView = (): PreviewView => this.#view;

  /** Whether `voice` is the one loading or playing. */
  isOn(voice: SyloVoiceId): boolean {
    return this.#view.voice === voice && this.#view.phase !== "idle";
  }

  /** Plays the voice's sample, or stops it when it's the one loading or playing. */
  toggle(voice: SyloVoiceId): void {
    if (this.isOn(voice)) this.stop();
    else void this.play(voice);
  }

  /** Plays the voice's sample from its start, stopping whatever played before. */
  async play(voice: SyloVoiceId): Promise<void> {
    const turn = this.#begin();
    this.#ports.pauseOthers?.();
    let bytes = this.#held.get(voice);
    if (bytes === undefined) {
      this.#set({ voice, phase: "loading" });
      try {
        bytes = await this.#ports.load(voice);
      } catch {
        if (turn === this.#turn) this.#set(QUIET);
        return;
      }
      this.#held.set(voice, bytes);
      if (turn !== this.#turn) return;
    }
    try {
      this.#player = this.#ports.make(
        { bytes, format: "mp3" },
        {
          onProgress: () => undefined,
          onEnded: () => {
            if (turn === this.#turn) this.stop();
          },
          onError: () => {
            if (turn === this.#turn) this.stop();
          },
        },
      );
      this.#player.play();
      this.#set({ voice, phase: "playing" });
    } catch {
      if (turn === this.#turn) this.stop();
    }
  }

  /** Stops whatever loads or plays, and lets its player go. */
  stop(): void {
    this.#begin();
    if (this.#view !== QUIET) this.#set(QUIET);
  }

  /** The screen went: stops, and lets the samples held go. */
  dispose(): void {
    this.stop();
    this.#held.clear();
  }

  /** A new turn: the player before is let go, and anything still coming for it is dropped. */
  #begin(): number {
    this.#turn += 1;
    this.#player?.dispose();
    this.#player = undefined;
    return this.#turn;
  }

  #set(view: PreviewView): void {
    this.#view = view;
    for (const listener of this.#listeners) listener();
  }
}
