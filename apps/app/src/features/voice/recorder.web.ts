/**
 * The browser's recorder: getUserMedia and MediaRecorder, Opus in WebM where the browser has it (Safari records AAC in MP4, which goes as
 * m4a). Speech needs little: 24 kbps mono keeps five minutes under the size a take may be. The meter is an AnalyserNode's RMS on the same
 * stream, read every 50 ms so the take's loudest moment is known whatever the screen polls.
 */
import type { VoiceFormat } from "@sylo/protocol/client/voice";

import { levelFromDb, RMS_WINDOW } from "./level";
import { type Recorded, type Recording, VoiceStartError } from "./recording";

const BITS_PER_SECOND = 24_000;
const METER_MS = 50;
/** The containers to try, best first, and the format each is in. */
const TYPES: readonly { readonly mime: string; readonly format: VoiceFormat }[] = [
  { mime: "audio/webm;codecs=opus", format: "webm" },
  { mime: "audio/webm", format: "webm" },
  { mime: "audio/mp4", format: "m4a" },
  { mime: "audio/ogg;codecs=opus", format: "ogg" },
];

/** Whether this browser can record at all (a secure page with a microphone API). */
export function canRecord(): boolean {
  return typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== "undefined";
}

/** There is no Settings to open from a page: the browser's own address bar holds the microphone's permission. */
export function openMicSettings(): void {}

/** A page has nothing to prepare ahead: the browser asks for the microphone when the take starts. */
export function warmRecorder(_touch: boolean): void {}

function formatOf(mime: string): VoiceFormat {
  const found = TYPES.find((type) => mime.toLowerCase().startsWith(type.mime.split(";")[0] ?? ""));
  return found?.format ?? "webm";
}

async function denial(): Promise<"denied" | "blocked"> {
  try {
    const status = await navigator.permissions?.query({ name: "microphone" as PermissionName });
    return status?.state === "denied" ? "blocked" : "denied";
  } catch {
    return "denied";
  }
}

export async function openRecording(): Promise<Recording> {
  if (!canRecord()) throw new VoiceStartError("failed", "no recording here");
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
  } catch (error) {
    const name = (error as { name?: string } | null)?.name;
    if (name === "NotAllowedError" || name === "SecurityError") throw new VoiceStartError(await denial());
    if (name === "NotFoundError" || name === "OverconstrainedError") throw new VoiceStartError("no_mic");
    throw new VoiceStartError("failed");
  }
  const chosen = TYPES.find((type) => MediaRecorder.isTypeSupported(type.mime));
  let recorder: MediaRecorder;
  try {
    recorder = new MediaRecorder(stream, { ...(chosen ? { mimeType: chosen.mime } : {}), audioBitsPerSecond: BITS_PER_SECOND });
  } catch {
    for (const track of stream.getTracks()) track.stop();
    throw new VoiceStartError("failed");
  }

  const chunks: Blob[] = [];
  recorder.ondataavailable = (event) => {
    if (event.data.size > 0) chunks.push(event.data);
  };

  // the meter: an analyser on the same stream; without one the take is sent unjudged rather than called silent
  let context: AudioContext | undefined;
  let analyser: AnalyserNode | undefined;
  let samples: Float32Array<ArrayBuffer> | undefined;
  try {
    const Context = globalThis.AudioContext ?? (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (Context) {
      context = new Context();
      void context.resume().catch(() => {});
      analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      context.createMediaStreamSource(stream).connect(analyser);
      samples = new Float32Array(analyser.fftSize);
    }
  } catch {
    analyser = undefined;
  }

  let last = 0;
  let peak = 0;
  let heard = false;
  const read = () => {
    if (!analyser || !samples) return;
    analyser.getFloatTimeDomainData(samples);
    let sum = 0;
    for (const v of samples) sum += v * v;
    const rms = Math.sqrt(sum / samples.length);
    last = levelFromDb(rms > 0 ? 20 * Math.log10(rms) : -160, RMS_WINDOW);
    peak = Math.max(peak, last);
    heard = true;
  };
  const meter = setInterval(read, METER_MS);

  let ended: (() => void) | undefined;
  let done = false;
  const startedAt = performance.now();
  const release = () => {
    clearInterval(meter);
    for (const track of stream.getTracks()) track.stop();
    void context?.close().catch(() => {});
  };
  for (const track of stream.getAudioTracks()) {
    track.onended = () => {
      if (!done) ended?.();
    };
  }
  recorder.onerror = () => {
    if (!done) ended?.();
  };
  recorder.start();

  return {
    onEnded: (callback) => {
      ended = callback;
    },
    level: () => last,
    metered: () => analyser !== undefined && heard,
    stop: async (): Promise<Recorded> => {
      done = true;
      read();
      const ms = Math.round(performance.now() - startedAt);
      try {
        // a recorder that already stopped (its track ended) will not say so again: waiting for it would never end
        if (recorder.state !== "inactive") {
          const stopped = new Promise<void>((resolve) => {
            recorder.onstop = () => resolve();
          });
          recorder.stop();
          await stopped;
        }
      } finally {
        release();
      }
      const blob = new Blob(chunks, { type: recorder.mimeType || chosen?.mime || "audio/webm" });
      const bytes = new Uint8Array(await blob.arrayBuffer());
      return { bytes, format: formatOf(blob.type), ms, peak, metered: analyser !== undefined && heard };
    },
    dispose: () => {
      if (done) return;
      done = true;
      // the chunks are dropped with the recorder: nothing of a cancelled take is kept
      recorder.ondataavailable = null;
      recorder.onstop = null;
      if (recorder.state !== "inactive") {
        try {
          recorder.stop();
        } catch {
          // already stopped
        }
      }
      release();
    },
  };
}
