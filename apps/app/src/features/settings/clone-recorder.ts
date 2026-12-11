/**
 * Recording the take Your voice is made from: live from this device's microphone (features/voice/recorder, the same recorder a voice message
 * uses), never a file picked from somewhere, stopped by the person or at the ring's end. Plain, so starting, stopping, the limit, a microphone
 * taken away and a refusal are tested without a screen.
 *
 *   const recorder = new CloneRecorder({ open: openRecording });
 *   await recorder.start()        // asks for the microphone the first time
 *   await recorder.stop()         // the take, held here until it's sent or recorded again
 *   recorder.discard()            // the take let go
 */
import { type Recorded, type RecorderFactory, type Recording, type StartFailure, VoiceStartError } from "../voice/recording";

export type CloneRecorderPhase = "idle" | "starting" | "recording" | "stopping" | "taken" | "failed";

export interface CloneRecorderView {
  readonly phase: CloneRecorderPhase;
  /** How long it has recorded, ms; the take's length once taken. */
  readonly elapsedMs: number;
  /** The microphone's loudness now, 0 to 1, while recording. */
  readonly level: number;
  readonly take?: Recorded;
  /** Why it couldn't record, while `failed`. */
  readonly failure?: StartFailure;
}

export interface CloneRecorderPorts {
  readonly open: RecorderFactory;
  readonly now?: () => number;
  /** Where it stops by itself, ms. */
  readonly limitMs: number;
  /** Pauses any voice message playing as recording starts. */
  readonly quiet?: () => void;
}

const IDLE: CloneRecorderView = { phase: "idle", elapsedMs: 0, level: 0 };

export class CloneRecorder {
  readonly #ports: CloneRecorderPorts;
  readonly #now: () => number;
  readonly #listeners = new Set<() => void>();
  #recording: Recording | undefined;
  #startedAt = 0;
  #view: CloneRecorderView = IDLE;
  /** Counts the starts: a recorder that opens after the person gave up is closed at once. */
  #turn = 0;

  constructor(ports: CloneRecorderPorts) {
    this.#ports = ports;
    this.#now = ports.now ?? Date.now;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getView = (): CloneRecorderView => this.#view;

  async start(): Promise<void> {
    if (this.#view.phase === "starting" || this.#view.phase === "recording" || this.#view.phase === "stopping") return;
    const turn = ++this.#turn;
    this.#set({ phase: "starting", elapsedMs: 0, level: 0 });
    this.#ports.quiet?.();
    let recording: Recording;
    try {
      recording = await this.#ports.open();
    } catch (error) {
      if (turn !== this.#turn) return;
      this.#set({ phase: "failed", elapsedMs: 0, level: 0, failure: error instanceof VoiceStartError ? error.code : "failed" });
      return;
    }
    if (turn !== this.#turn) {
      recording.dispose();
      return;
    }
    this.#recording = recording;
    this.#startedAt = this.#now();
    // the system took the microphone (a call came in): what was recorded so far is the take
    recording.onEnded(() => void this.stop());
    this.#set({ phase: "recording", elapsedMs: 0, level: 0 });
  }

  /** Reads the time and the level; stops at the limit. The screen calls this on its own clock while recording. */
  tick(): void {
    const recording = this.#recording;
    if (recording === undefined || this.#view.phase !== "recording") return;
    const elapsedMs = this.#now() - this.#startedAt;
    if (elapsedMs >= this.#ports.limitMs) {
      void this.stop();
      return;
    }
    this.#set({ ...this.#view, elapsedMs, level: recording.metered() ? recording.level() : 0 });
  }

  async stop(): Promise<Recorded | undefined> {
    const recording = this.#recording;
    if (recording === undefined || this.#view.phase !== "recording") return undefined;
    this.#recording = undefined;
    const turn = this.#turn;
    this.#set({ ...this.#view, phase: "stopping", level: 0 });
    try {
      const take = await recording.stop();
      if (turn !== this.#turn) return undefined;
      // the take's own length, at most the limit: a recorder's clock may run a little past the press
      const elapsedMs = Math.min(this.#ports.limitMs, Math.max(take.ms, 0));
      const held = { ...take, ms: elapsedMs };
      this.#set({ phase: "taken", elapsedMs, level: 0, take: held });
      return held;
    } catch {
      if (turn === this.#turn) this.#set({ phase: "failed", elapsedMs: 0, level: 0, failure: "failed" });
      return undefined;
    }
  }

  /** Lets the take, or the recording under way, go: the microphone closes and nothing is kept. */
  discard(): void {
    this.#turn += 1;
    this.#recording?.dispose();
    this.#recording = undefined;
    this.#set(IDLE);
  }

  /** A take to show without recording one: a dev route's stopped take. */
  hold(take: Recorded): void {
    this.discard();
    this.#set({ phase: "taken", elapsedMs: take.ms, level: 0, take });
  }

  #set(view: CloneRecorderView): void {
    this.#view = view;
    for (const listener of this.#listeners) listener();
  }
}
