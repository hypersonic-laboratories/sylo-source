/**
 * One voice message take, from the tap on the mic to the take being handed over. Plain TypeScript, so every step is tested without a device.
 *
 *   idle → requesting → recording → writing → idle                  (stop has the take written down: the words go to the composer)
 *                                   ↘ stopped → sending → idle      (writing failed, or there is no writer: the take stays in hand to listen to; send hands it over)
 *                    ↘ recording → sending → idle                    (send while still recording stops it and hands it over)
 *                    ↘ idle (discard, from any step before sending)
 *                    ↘ error (no microphone, or a take with nothing in it); `dismiss` or the next start clears it
 *
 * A take is the controller's until `onTake` has it; the microphone is never opened for a start that has been discarded. Every async step
 * checks its generation, so a recorder that opens late for a take that was discarded is closed on arrival and changes nothing.
 */
import { MAX_VOICE_BYTES, MAX_VOICE_MS, SILENT_PEAK, type VoiceFormat } from "@sylo/protocol/client/voice";
import { BAR_MS, REST, smooth } from "./level";
import type { SentFailure, TakeFailure } from "./phrases";
import { type Recorded, type RecorderFactory, type Recording, VoiceStartError } from "./recording";

/** A take shorter than this has nothing to send: it is dropped with "Didn't catch that". */
export const MIN_TAKE_MS = 1000;
/** A take never runs longer than the cap, so the history of one bar per slice has a ceiling. */
const HISTORY_MAX = Math.ceil(MAX_VOICE_MS / BAR_MS) + 10;

export type VoicePhase = "idle" | "requesting" | "recording" | "writing" | "stopped" | "sending" | "error";

export type VoiceState = {
  readonly phase: VoicePhase;
  /** When the microphone opened, for the clock. */
  readonly startedAt?: number;
  /** How long the take in hand runs, in `stopped`. */
  readonly ms?: number;
  /** Why there is no take, in `error`. */
  readonly failure?: TakeFailure;
  /** Why the take in hand, in `stopped`, was not written down: it is kept, to listen to, send as it is or write down again. */
  readonly unwritten?: SentFailure;
};

/** A take ready to send, the same members `ChatSession.sendVoice` takes. */
export type HandedTake = { readonly bytes: Uint8Array; readonly format: VoiceFormat; readonly ms: number; readonly peak: number };

/** A take in hand after stop: what the pill plays and draws. */
export type HeldTake = { readonly bytes: Uint8Array; readonly format: VoiceFormat; readonly ms: number };

/** What writing a take down came to: the words, or why not. */
export type WriteResult = { readonly ok: true; readonly text: string } | { readonly ok: false; readonly code: SentFailure };

/** A take being written down; `cancel` lets the wait go, and nothing that comes after it is used. */
export type TakeWriting = { readonly result: Promise<WriteResult>; readonly cancel: () => void };

/** The speech-to-text behind the stop button: whether your Sylo writes takes down now, and the call that does. */
export type TakeWriter = { readonly available: () => boolean; readonly write: (take: HandedTake) => TakeWriting };

export class VoiceController {
  #recording: Recording | undefined;
  #held: Recorded | undefined;
  #halting: { readonly generation: number; readonly done: Promise<void> } | undefined;
  #sendWhenHalted = false;
  #generation = 0;
  #disposed = false;
  #writing: TakeWriting | undefined;
  #cap: ReturnType<typeof setTimeout> | undefined;
  #sampler: ReturnType<typeof setInterval> | undefined;
  #levels: number[] = [];
  readonly #listeners = new Set<() => void>();
  state: VoiceState = { phase: "idle" };

  readonly #open: RecorderFactory;
  readonly #onTake: (take: HandedTake) => void;
  readonly #changed: (state: VoiceState) => void;
  readonly #writer: TakeWriter | undefined;
  readonly #onWords: (text: string) => void;

  /** With a `writer` that is available, stop has the take written down and `onWords` gets the words; without one, stop keeps the take in hand. */
  constructor(
    open: RecorderFactory,
    onTake: (take: HandedTake) => void,
    changed: (state: VoiceState) => void,
    writer?: TakeWriter,
    onWords: (text: string) => void = () => {},
  ) {
    this.#open = open;
    this.#onTake = onTake;
    this.#changed = changed;
    this.#writer = writer;
    this.#onWords = onWords;
  }

  #publish(state: VoiceState): void {
    if (this.#disposed) return;
    this.state = state;
    this.#changed(this.state);
  }

  /** The tap on the mic: opens the microphone and records until stopped, sent or discarded. */
  async start(): Promise<void> {
    if (this.#disposed || (this.state.phase !== "idle" && this.state.phase !== "error")) return;
    const generation = ++this.#generation;
    this.#sendWhenHalted = false;
    this.#held = undefined;
    this.#levels = [];
    this.#publish({ phase: "requesting" });
    try {
      const recording = await this.#open();
      if (this.#disposed || generation !== this.#generation) {
        recording.dispose();
        return;
      }
      this.#recording = recording;
      // something took the microphone (a call, the system): what was said so far is kept, as a stopped take to listen to
      recording.onEnded(() => {
        if (this.#recording === recording && this.state.phase === "recording") void this.stop();
      });
      this.#cap = setTimeout(() => {
        if (this.#recording === recording && this.state.phase === "recording") void this.stop();
      }, MAX_VOICE_MS);
      // one bar per fixed slice of time: the strip scrolls in real time, and a stopped take is drawn from the same bars
      let smoothed = REST;
      this.#sampler = setInterval(() => {
        smoothed = smooth(smoothed, recording.level());
        if (this.#levels.length < HISTORY_MAX) this.#levels.push(smoothed);
        for (const listener of this.#listeners) listener();
      }, BAR_MS);
      this.#publish({ phase: "recording", startedAt: Date.now() });
    } catch (error) {
      if (generation === this.#generation) this.#fail(error instanceof VoiceStartError ? error.code : "failed");
    }
  }

  /** The stop button: ends the recording, and has the take written down into the composer; or, where it can't be, keeps it in hand to listen to, send or discard. */
  stop(): Promise<void> {
    if (this.state.phase !== "recording") return Promise.resolve();
    // Where the take will be written down, the bar says so from the press, not from when the recorder has closed the file
    if (this.#writer?.available() && !this.#sendWhenHalted) this.#publish({ phase: "writing", ms: this.state.ms });
    return this.#halt();
  }

  /** The send button: hands the take over, whether it is still recording or already stopped. */
  async send(): Promise<void> {
    if (this.state.phase === "recording") {
      this.#sendWhenHalted = true;
      await this.#halt();
    } else if (this.state.phase === "stopped") {
      this.#handOver();
    }
  }

  /** Asks for the words of the take in hand again, after they could not be written down. */
  writeAgain(): void {
    if (this.state.phase === "stopped" && this.state.unwritten !== undefined && this.#writer?.available()) this.#write();
  }

  /** Closes the note about a take that could not be written down; the take stays in hand. */
  dismissUnwritten(): void {
    if (this.state.phase === "stopped" && this.state.unwritten !== undefined) this.#publish({ phase: "stopped", ms: this.state.ms });
  }

  /** The ✕, Escape: throws the take away, whatever was said and however far it has got. */
  cancel(): void {
    const phase = this.state.phase;
    if (phase === "requesting" || phase === "recording" || phase === "stopped" || phase === "writing") this.#discard();
    else if (phase === "error") this.dismiss();
  }

  /**
   * The app left the screen: a take that is recording is kept as stopped. One still opening is left alone, as the system's permission sheet
   * hides the app while it asks and must not end the take it was asked for.
   */
  interrupt(): void {
    if (this.state.phase === "recording") void this.stop();
  }

  /** Clears an error. */
  dismiss(): void {
    if (this.state.phase === "error") this.#publish({ phase: "idle" });
  }

  /** Live input loudness while recording, 0 to 1; zero otherwise. */
  level(): number {
    return this.state.phase === "recording" ? (this.#recording?.level() ?? 0) : 0;
  }

  /** Whether `level` is a real reading: nothing is drawn as a live level when the meter has nothing behind it. */
  metered(): boolean {
    return this.state.phase === "recording" && (this.#recording?.metered() ?? false);
  }

  /** The loudness of this take, one bar per `BAR_MS` slice of it: what the strip scrolls and a stopped take is drawn from. */
  levels(): readonly number[] {
    return this.#levels;
  }

  /** Hears each new bar as the slice ends, until the returned function is called. */
  onBar(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** The take in hand, in `stopped`. */
  held(): HeldTake | undefined {
    const held = this.#held;
    return held && this.state.phase === "stopped" ? { bytes: held.bytes, format: held.format, ms: held.ms } : undefined;
  }

  dispose(): void {
    this.#discard();
    this.#disposed = true;
  }

  /** Takes taps again after a `dispose` that was only an effect's cleanup run twice (React's strict mode mounts, lets go, and mounts again). */
  revive(): void {
    this.#disposed = false;
  }

  #stopTimers(): void {
    clearTimeout(this.#cap);
    clearInterval(this.#sampler);
    this.#cap = undefined;
    this.#sampler = undefined;
  }

  /**
   * Throws the take away. Idle is published and the take released BEFORE the recorder is torn down: disposing first lets a recorder's own
   * "ended" callback fire while this still looks like it is recording, which would keep the audio the person just discarded.
   */
  #discard(): void {
    this.#generation += 1;
    this.#stopTimers();
    const recording = this.#recording;
    this.#recording = undefined;
    this.#held = undefined;
    this.#sendWhenHalted = false;
    this.#writing?.cancel();
    this.#writing = undefined;
    this.#publish({ phase: "idle" });
    recording?.dispose();
  }

  /** Closes the microphone and takes the file. One at a time: a send that comes while stop is under way waits for the same file. */
  #halt(): Promise<void> {
    if (this.#halting?.generation === this.#generation) return this.#halting.done;
    const recording = this.#recording;
    if (recording === undefined) return Promise.resolve();
    const generation = this.#generation;
    this.#recording = undefined;
    this.#stopTimers();
    const done = (async () => {
      try {
        const take = await recording.stop();
        if (this.#disposed || generation !== this.#generation) return;
        const problem = this.#problem(take);
        if (problem) return this.#fail(problem);
        this.#held = take;
        if (this.#sendWhenHalted) this.#handOver();
        else if (this.#writer?.available()) this.#write();
        else this.#publish({ phase: "stopped", ms: Math.min(take.ms, MAX_VOICE_MS) });
      } catch (error) {
        if (generation === this.#generation) this.#fail(error instanceof VoiceStartError ? error.code : "failed");
      } finally {
        recording.dispose();
        if (this.#halting?.generation === generation) this.#halting = undefined;
      }
    })();
    this.#halting = { generation, done };
    return done;
  }

  /** Why a finished take cannot be sent, found before anything is uploaded. */
  #problem(take: Recorded): TakeFailure | undefined {
    if (take.bytes.length === 0 || take.ms < MIN_TAKE_MS) return "empty";
    if (take.bytes.length > MAX_VOICE_BYTES) return "too_long";
    // silence is dropped here: a meter that read the microphone and never saw a voice
    if (take.metered && take.peak < SILENT_PEAK) return "silent";
    return undefined;
  }

  /** Has the take in hand written down. The words are the composer's; a take that could not be written down stays in hand, with why. */
  #write(): void {
    const take = this.#held;
    const writer = this.#writer;
    if (take === undefined || writer === undefined) return;
    const generation = this.#generation;
    const ms = Math.min(take.ms, MAX_VOICE_MS);
    if (this.state.phase !== "writing") this.#publish({ phase: "writing", ms });
    const writing = writer.write({ bytes: take.bytes, format: take.format, ms, peak: take.peak });
    this.#writing = writing;
    void writing.result.then((result) => {
      if (this.#disposed || generation !== this.#generation || this.#writing !== writing) return;
      this.#writing = undefined;
      const text = result.ok ? result.text.trim() : "";
      if (text !== "") {
        this.#held = undefined;
        this.#publish({ phase: "idle" });
        this.#onWords(text);
      } else {
        this.#publish({ phase: "stopped", ms, unwritten: result.ok ? "nothing_heard" : result.code });
      }
    });
  }

  #handOver(): void {
    const take = this.#held;
    if (take === undefined) return;
    this.#held = undefined;
    this.#sendWhenHalted = false;
    this.#publish({ phase: "sending" });
    this.#onTake({ bytes: take.bytes, format: take.format, ms: Math.min(take.ms, MAX_VOICE_MS), peak: take.peak });
    this.#publish({ phase: "idle" });
  }

  #fail(failure: TakeFailure): void {
    this.#held = undefined;
    this.#sendWhenHalted = false;
    this.#publish({ phase: "error", failure });
  }
}
