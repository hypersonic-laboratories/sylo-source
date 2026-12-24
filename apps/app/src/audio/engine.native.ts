import { type AudioPlayer, createAudioPlayer, setAudioModeAsync } from "expo-audio";
import { Directory, File, Paths } from "expo-file-system";

import { appPresence } from "@/core/app-presence-platform";
import { voiceAudio } from "@/features/voice/voice-audio";

import { artName, coverPng } from "./art";
import { type AudioBackend, type LockScreenMetadata, MusicEngine } from "./engine-core";
import { heldStore } from "./held-store";
import type { TrackSource } from "./types";
import { PHONE_LIMITS, PlayWindow } from "./window";

export { MusicEngine } from "./engine-core";

const SETTINGS = { updateInterval: 250 } as const;

/** The media session opens an address as a URL and decodes a bitmap: a generated cover is written once per hue to a file in the cache and reused. */
function coverFile(hue: number): string | undefined {
  try {
    const dir = new Directory(Paths.cache, "music");
    if (!dir.exists) {
      dir.create({ intermediates: true, idempotent: true });
    }
    const file = new File(dir, artName(hue));
    if (!file.exists) {
      file.create({ overwrite: true });
      file.write(coverPng(hue));
    }
    return file.uri;
  } catch {
    return undefined;
  }
}

let pictures = 0;
let shown: File | undefined;

/** A song's own cover as a file beside the held songs, which are deleted the same way: one at a time, gone with the next song, a cleared queue or the launch sweep. */
function pictureFile(uri: string | undefined): string | undefined {
  try {
    if (shown?.exists) {
      shown.delete();
    }
    shown = undefined;
    if (uri === undefined) {
      return undefined;
    }
    const bytes = Uint8Array.from(atob(uri.slice(uri.indexOf(",") + 1)), (char) => char.charCodeAt(0));
    const dir = new Directory(Paths.cache, "music");
    if (!dir.exists) {
      dir.create({ intermediates: true, idempotent: true });
    }
    // a name of its own each time: the platform reads an address it already read from memory
    pictures += 1;
    shown = new File(dir, `cover-${Date.now()}-${pictures}`);
    shown.create({ overwrite: true });
    shown.write(bytes);
    return shown.uri;
  } catch {
    return undefined;
  }
}

const toLockScreen = (metadata: LockScreenMetadata) => ({
  title: metadata.title,
  artist: metadata.artist,
  albumTitle: metadata.albumTitle,
  artworkUrl: metadata.artworkUrl,
});

/** expo-audio under the engine: one player for the whole app, outside any screen, with the lock screen's next and previous (the patched `showTrackButtons`). */
export function expoBackend(): AudioBackend {
  let player: AudioPlayer | undefined;
  const one = (): AudioPlayer => {
    player ??= createAudioPlayer(null, SETTINGS);
    return player;
  };
  const applyMode = (): void => {
    void setAudioModeAsync({ playsInSilentMode: true, shouldPlayInBackground: true, interruptionMode: "doNotMix", allowsRecording: false }).catch(() => {});
  };
  return {
    applyMode,
    activateLockScreen: (metadata) =>
      one().setActiveForLockScreen(true, toLockScreen(metadata), { showSeekForward: false, showSeekBackward: false, showTrackButtons: true }),
    replace: (address) => one().replace({ uri: address }),
    updateLockScreenMetadata: (metadata) => one().updateLockScreenMetadata(toLockScreen(metadata)),
    cover: coverFile,
    picture: pictureFile,
    play: () => one().play(),
    pause: () => {
      // nothing plays before the first song: a pause then has no player to reach
      player?.pause();
    },
    seek: (ms) => {
      void one()
        .seekTo(ms / 1000)
        .catch(() => {});
    },
    unload: () => {
      player?.pause();
      player?.clearLockScreenControls();
      // Android keeps a paused song loaded until the next one replaces it, with nothing left that could play it
      player?.replace(null);
    },
    onStatus: (listener) => {
      const subscription = one().addListener("playbackStatusUpdate", (status) =>
        listener({
          positionMs: status.currentTime * 1000,
          playing: status.playing,
          waiting: status.isBuffering || !status.isLoaded,
          didJustFinish: status.didJustFinish,
        }),
      );
      return () => subscription.remove();
    },
    onRemote: (listener) => {
      const next = one().addListener("remoteNext", () => listener(true));
      const previous = one().addListener("remotePrevious", () => listener(false));
      return () => {
        next.remove();
        previous.remove();
      };
    },
    release: () => {
      pictureFile(undefined);
      if (!player) {
        return;
      }
      player.clearLockScreenControls();
      player.remove();
      player = undefined;
    },
  };
}

export interface MusicEngineParts {
  readonly source: TrackSource;
  /** One `music_played` frame's ids. */
  readonly sendPlays: (trackIds: readonly string[]) => Promise<void>;
  readonly openToKeepListening: string;
}

/** The app's one engine. The window's folder is swept here, at launch. */
export function createMusicEngine(parts: MusicEngineParts): MusicEngine {
  const backend = expoBackend();
  backend.applyMode();
  const window = new PlayWindow(parts.source, heldStore, PHONE_LIMITS);
  window.sweep();
  const engine = new MusicEngine({
    backend,
    window,
    presence: appPresence,
    sendPlays: parts.sendPlays,
    timers: { setInterval: (run, ms) => setInterval(run, ms), clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>) },
    openToKeepListening: parts.openToKeepListening,
  });
  // voice playback and recording pause the music first and hand the session back after
  const stopVoice = voiceAudio.subscribe({ began: () => engine.voiceBegan(), ended: () => engine.voiceEnded() });
  engine.onDispose(stopVoice);
  return engine;
}
