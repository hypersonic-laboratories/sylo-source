import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const recorder = {
  prepareToRecordAsync: vi.fn(async () => {}),
  record: vi.fn(),
  stop: vi.fn(async () => {}),
  release: vi.fn(),
  getStatus: () => ({ durationMillis: 0, isRecording: true }),
  uri: "file:///take.m4a" as string | null,
};

vi.mock("expo-audio", () => ({
  AudioModule: {
    AudioRecorder: class {
      prepareToRecordAsync = recorder.prepareToRecordAsync;
      record = recorder.record;
      stop = recorder.stop;
      release = recorder.release;
      getStatus = recorder.getStatus;
      get uri() {
        return recorder.uri;
      }
    },
  },
  getRecordingPermissionsAsync: vi.fn(async () => ({ granted: true, canAskAgain: true })),
  requestRecordingPermissionsAsync: vi.fn(async () => ({ granted: true, canAskAgain: true })),
  setAudioModeAsync: vi.fn(async () => {}),
  RecordingPresets: { HIGH_QUALITY: { ios: {}, android: {}, web: {} } },
}));
vi.mock("expo-file-system", () => ({
  File: class {
    exists = false;
    delete() {}
    async bytes() {
      return new Uint8Array([1]);
    }
  },
}));
vi.mock("react-native", () => ({ AppState: { addEventListener: vi.fn() }, Linking: { openSettings: vi.fn() }, Platform: { OS: "android" } }));
vi.mock("@/api", () => ({ MOCK: false }));
vi.mock("@/features/chat/keyboard-down", () => ({ keyboardDown: vi.fn() }));

import { openRecording } from "./recorder.native";
import { voiceAudio } from "./voice-audio";

describe("the native recorder and the Music player", () => {
  const began = vi.fn();
  const ended = vi.fn();
  let unsubscribe = () => {};
  beforeEach(() => {
    began.mockClear();
    ended.mockClear();
    unsubscribe = voiceAudio.subscribe({ began, ended });
  });
  afterEach(() => unsubscribe());

  it("tells the voice listeners when a take starts and, once, when it is let go", async () => {
    const take = await openRecording();
    expect(began).toHaveBeenCalledTimes(1);
    expect(ended).not.toHaveBeenCalled();
    await take.stop();
    take.dispose();
    expect(ended).toHaveBeenCalledTimes(1);
  });

  it("tells them once when a take is disposed twice", async () => {
    const take = await openRecording();
    take.dispose();
    take.dispose();
    expect(ended).toHaveBeenCalledTimes(1);
  });
});
