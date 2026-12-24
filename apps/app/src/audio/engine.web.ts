import { createAudioPlayer } from "expo-audio";

import { appPresence } from "@/core/app-presence-platform";
import { voiceAudio } from "@/features/voice/voice-audio";

import { coverPng } from "./art";
import { type AudioBackend, type LockScreenMetadata, MusicEngine } from "./engine-core";
import { heldStore } from "./held-store";
import type { TrackSource } from "./types";
import { PlayWindow, WEB_LIMITS } from "./window";

export { MusicEngine } from "./engine-core";

const session = (): MediaSession | undefined => (typeof navigator === "undefined" ? undefined : navigator.mediaSession);

const toMedia = (metadata: LockScreenMetadata): MediaMetadata =>
  new MediaMetadata({
    title: metadata.title,
    artist: metadata.artist,
    album: metadata.albumTitle ?? "",
    artwork: metadata.artworkUrl === undefined ? [] : [{ src: metadata.artworkUrl }],
  });

const covers = new Map<number, string>();

/** One address per hue for the page's life: the media session reads it as an image URL. */
function coverUrl(hue: number): string | undefined {
  const held = covers.get(hue);
  if (held !== undefined) {
    return held;
  }
  try {
    const url = URL.createObjectURL(new Blob([coverPng(hue) as BlobPart], { type: "image/png" }));
    covers.set(hue, url);
    return url;
  } catch {
    return undefined;
  }
}

/** expo-audio's web player with the browser's media session for the keys, the lock screen and the notification (no service worker). */
export function webBackend(): AudioBackend {
  const player = createAudioPlayer(null, { updateInterval: 250 });
  const handlers: [MediaSessionAction, MediaSessionActionHandler | null][] = [];
  const handle = (action: MediaSessionAction, run: MediaSessionActionHandler | null): void => {
    try {
      session()?.setActionHandler(action, run);
      handlers.push([action, run]);
    } catch {
      // a browser without this action
    }
  };
  return {
    applyMode: () => {},
    activateLockScreen: (metadata) => {
      const media = session();
      if (media) {
        media.metadata = toMedia(metadata);
      }
      handle("play", () => player.play());
      handle("pause", () => player.pause());
      handle("seekto", (details) => void player.seekTo(details.seekTime ?? 0).catch(() => {}));
    },
    replace: (address) => player.replace({ uri: address }),
    updateLockScreenMetadata: (metadata) => {
      const media = session();
      if (media) {
        media.metadata = toMedia(metadata);
      }
    },
    cover: coverUrl,
    // a `data:` address is one a media session reads as it is
    picture: (uri) => uri,
    play: () => player.play(),
    pause: () => player.pause(),
    seek: (ms) => {
      void player.seekTo(ms / 1000).catch(() => {});
    },
    unload: () => {
      player.pause();
      player.replace(null);
      const media = session();
      if (media) {
        media.metadata = null;
      }
    },
    onStatus: (listener) => {
      const subscription = player.addListener("playbackStatusUpdate", (status) =>
        listener({
          positionMs: status.currentTime * 1000,
          // the status calls a song at its first moment, or one that is seeking, stopped: the player itself says whether it was told to play
          playing: player.playing,
          waiting: status.isBuffering || !status.isLoaded,
          didJustFinish: status.didJustFinish,
        }),
      );
      return () => subscription.remove();
    },
    onRemote: (listener) => {
      handle("nexttrack", () => listener(true));
      handle("previoustrack", () => listener(false));
      return () => {
        for (const [action] of handlers) {
          session()?.setActionHandler(action, null);
        }
        handlers.length = 0;
      };
    },
    release: () => {
      const media = session();
      if (media) {
        media.metadata = null;
      }
      player.remove();
    },
  };
}

export interface MusicEngineParts {
  readonly source: TrackSource;
  readonly sendPlays: (trackIds: readonly string[]) => Promise<void>;
  readonly openToKeepListening: string;
}

export function createMusicEngine(parts: MusicEngineParts): MusicEngine {
  const window = new PlayWindow(parts.source, heldStore, WEB_LIMITS);
  window.sweep();
  const engine = new MusicEngine({
    backend: webBackend(),
    window,
    presence: appPresence,
    sendPlays: parts.sendPlays,
    timers: { setInterval: (run, ms) => setInterval(run, ms), clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>) },
    openToKeepListening: parts.openToKeepListening,
  });
  // a voice message on the web pauses the session as on a phone
  engine.onDispose(voiceAudio.subscribe({ began: () => engine.voiceBegan(), ended: () => engine.voiceEnded() }));
  return engine;
}
