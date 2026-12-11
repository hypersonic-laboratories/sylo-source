/**
 * The phone's recorder: expo-audio at the system's default microphone, mono 16 kHz AAC in an m4a (32 kbps, speech). The meter is the
 * recorder's own level (Android reports the peak since the last read, iOS an average), read every 50 ms so the take's loudest moment is known
 * whatever the screen polls. The file is read once into memory and deleted, whatever came of the take.
 */
import {
  AudioModule,
  getRecordingPermissionsAsync,
  type RecordingOptions,
  RecordingPresets,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
} from "expo-audio";
import { File } from "expo-file-system";
import { AppState, Linking, Platform } from "react-native";

import { MOCK } from "@/api";
import { keyboardDown } from "@/features/chat/keyboard-down";

import { levelFromDb, PEAK_WINDOW, RMS_WINDOW } from "./level";
import { type Recorded, type Recording, VoiceStartError } from "./recording";
import { voiceAudio } from "./voice-audio";

const METER_MS = 50;
/** How long the recorder may sit stopped before the take is called lost. */
const LOST_AFTER_MS = 600;

/**
 * What the recorder is made with, in the platform's own shape: the options expo-audio's hook would flatten to are flattened here, because a
 * recorder this module owns is made and let go of by hand. The high quality preset, brought down to what speech needs.
 */
function options(): Partial<RecordingOptions> {
  const { ios, android, web: _web, ...common } = RecordingPresets.HIGH_QUALITY;
  const speech = { ...common, sampleRate: 16_000, numberOfChannels: 1, bitRate: 32_000, isMeteringEnabled: true };
  return (Platform.OS === "ios" ? { ...speech, ...ios, audioQuality: 64 } : { ...speech, ...android }) as Partial<RecordingOptions>;
}

/** Whether this build can record. */
export function canRecord(): boolean {
  return true;
}

/** Takes the person to the app's page in the system's Settings, where the microphone is allowed. */
export function openMicSettings(): void {
  void Linking.openSettings().catch(() => {});
}

function discardFile(uri: string | null | undefined): void {
  if (!uri) return;
  try {
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch {
    // already gone
  }
}

// ---- Opening ------------------------------------------------------------------------------------------------------------------------
// A tap should find the microphone ready. What takes the time is the same each tap (the permission's answer, the audio mode, building the
// recorder and preparing its file), so it is done ahead: when the finger lands on the mic, and when the composer opens with the permission
// already given. A prepared recorder is not recording (the system shows the microphone as in use only once `record` is called), and is let
// go after `WARM_MS` if no take comes.

/** How long a prepared recorder waits for a take before it is let go. */
const WARM_MS = 30_000;

type Prepared = {
  readonly recorder: InstanceType<typeof AudioModule.AudioRecorder>;
  readonly ready: Promise<void>;
  timer: ReturnType<typeof setTimeout> | undefined;
};

let allowed = false;
let prepared: Prepared | undefined;

AppState.addEventListener("change", (state) => {
  // the person may have changed the permission in the system's settings, and a recorder prepared before the app left is stale
  if (state === "active") allowed = false;
  else dropPrepared();
});

function dropPrepared(): void {
  const gone = prepared;
  prepared = undefined;
  if (gone === undefined) return;
  clearTimeout(gone.timer);
  void gone.ready.then(
    () => gone.recorder.release(),
    () => gone.recorder.release(),
  );
  void setAudioModeAsync({ allowsRecording: false }).catch(() => {});
}

function prepare(): Prepared {
  const recorder = new AudioModule.AudioRecorder(options());
  const ready = setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true }).then(() => recorder.prepareToRecordAsync());
  const next: Prepared = { recorder, ready, timer: undefined };
  // an unused recorder that failed to prepare is dropped quietly; the tap that wanted it prepares its own and says why
  ready.catch(() => {
    if (prepared === next) dropPrepared();
  });
  return next;
}

/** Whether the microphone is already allowed, without asking (the permission sheet is the take's to open). */
async function alreadyAllowed(): Promise<boolean> {
  if (allowed) return true;
  const state = await getRecordingPermissionsAsync().catch(() => undefined);
  allowed = state?.granted === true;
  return allowed;
}

/**
 * Gets a recorder ready for the take that is about to start: the finger is on the mic (`touch`), or the composer has opened. Does nothing until
 * the microphone is allowed. Only Android prepares without a touch: iOS's audio mode for recording moves a headset's sound to the call
 * profile, which nobody should hear change for a take they may not make.
 */
export function warmRecorder(touch: boolean): void {
  if (prepared !== undefined || (!touch && Platform.OS !== "android")) return;
  void alreadyAllowed().then((yes) => {
    if (!yes || prepared !== undefined) return;
    const next = prepare();
    next.timer = setTimeout(() => {
      if (prepared === next) dropPrepared();
    }, WARM_MS);
    prepared = next;
  });
}

async function permitted(): Promise<void> {
  if (await alreadyAllowed()) return;
  // the permission screen takes the front: a keyboard still up goes under it unseen, and the composer is left where it stood
  await keyboardDown();
  const permission = await requestRecordingPermissionsAsync().catch(() => undefined);
  if (!permission?.granted) throw new VoiceStartError(permission && permission.canAskAgain === false ? "blocked" : "denied");
  allowed = true;
}

export async function openRecording(): Promise<Recording> {
  await permitted();
  const taken = prepared;
  prepared = undefined;
  clearTimeout(taken?.timer);
  const ready = taken ?? prepare();
  const recorder = ready.recorder;
  try {
    await ready.ready;
    recorder.record();
    // the Music player pauses while the microphone is in use and takes the session back when the take is let go
    voiceAudio.began();
  } catch {
    void setAudioModeAsync({ allowsRecording: false }).catch(() => {});
    try {
      recorder.release();
    } catch {
      // already gone
    }
    // a permission taken away while the app was open fails here: say so rather than "failed"
    const now = await getRecordingPermissionsAsync().catch(() => undefined);
    if (now && !now.granted) {
      allowed = false;
      throw new VoiceStartError(now.canAskAgain === false ? "blocked" : "denied");
    }
    throw new VoiceStartError("failed");
  }

  let done = false;
  const startedAt = Date.now();
  const window = Platform.OS === "android" ? PEAK_WINDOW : RMS_WINDOW;
  let last = 0;
  let peak = 0;
  let heard = false;
  let durationMs = 0;
  let ended: (() => void) | undefined;
  let lostSince = 0;
  const read = () => {
    try {
      const status = recorder.getStatus();
      durationMs = Math.max(durationMs, status.durationMillis);
      // a call or the system stopped the recorder under the take: said once it has stayed stopped for a moment, so a take that is only
      // still starting up is not taken for one
      if (!done && Date.now() - startedAt > LOST_AFTER_MS && !status.isRecording) {
        lostSince ||= Date.now();
        if (Date.now() - lostSince > LOST_AFTER_MS && ended) {
          const tell = ended;
          ended = undefined;
          tell();
        }
      } else {
        lostSince = 0;
      }
      if (typeof status.metering === "number") {
        last = levelFromDb(status.metering, window);
        peak = Math.max(peak, last);
        heard = true;
      }
    } catch {
      // the recorder is gone; the last reading stands
    }
  };
  const meter = setInterval(read, METER_MS);

  let released = false;
  const release = () => {
    clearInterval(meter);
    if (!released) {
      released = true;
      voiceAudio.ended();
    }
    void setAudioModeAsync({ allowsRecording: false }).catch(() => {});
  };

  return {
    // the controller times the limit; this is the system taking the microphone (a call, another app)
    onEnded: (callback) => {
      ended = callback;
    },
    level: () => last,
    metered: () => heard,
    stop: async (): Promise<Recorded> => {
      done = true;
      read();
      release();
      const uri = recorder.uri;
      try {
        await recorder.stop();
        const bytes = new Uint8Array(await new File(recorder.uri ?? uri ?? "").bytes());
        // the sample-data build has no Sylo to hear a take, so a silent one (an emulator has no microphone) is not judged; a shipped app never is a sample build
        return { bytes, format: "m4a", ms: Math.max(durationMs, Date.now() - startedAt), peak, metered: heard && !MOCK };
      } finally {
        discardFile(recorder.uri ?? uri);
        recorder.release();
      }
    },
    dispose: () => {
      if (done) return;
      done = true;
      release();
      // the microphone and the file go: stopped first, since a recorder still recording holds the file open
      const uri = recorder.uri;
      void recorder
        .stop()
        .catch(() => {})
        .then(() => {
          discardFile(recorder.uri ?? uri);
          recorder.release();
        });
    },
  };
}
