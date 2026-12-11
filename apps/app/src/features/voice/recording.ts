/** What a recorder hands the controller, and the one interface both platforms' recorders keep. Types only: no platform code. */
import type { VoiceFormat } from "@sylo/protocol/client/voice";

/** A finished take, as the recorder measured it. `peak` is the loudest meter reading (0 to 1); only a `metered` one says anything about silence. */
export type Recorded = {
  readonly bytes: Uint8Array;
  readonly format: VoiceFormat;
  readonly ms: number;
  readonly peak: number;
  readonly metered: boolean;
};

export interface Recording {
  /** Ends the take and hands over its file. The microphone is closed by the time this resolves. */
  stop(): Promise<Recorded>;
  /** Lets the take go: the microphone closes and the file is deleted. Safe to call twice, and after `stop`. */
  dispose(): void;
  /** Input loudness right now, 0 to 1. */
  level(): number;
  /** Whether `level` really reads the microphone: a strip with nothing behind it would say "I can hear you" untruthfully. */
  metered(): boolean;
  /** Something other than the person ended the take: the system took the microphone away. */
  onEnded(callback: () => void): void;
}

/** Why a recorder could not open: the person said no, the browser or system blocks it for good, there is no microphone, or it failed. */
export type StartFailure = "denied" | "blocked" | "no_mic" | "failed";

export class VoiceStartError extends Error {
  readonly code: StartFailure;
  constructor(code: StartFailure, message?: string) {
    super(message ?? code);
    this.name = "VoiceStartError";
    this.code = code;
  }
}

export type RecorderFactory = () => Promise<Recording>;
