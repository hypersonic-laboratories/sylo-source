/**
 * Plays a clip on a phone: the bytes are written to a temp file in the cache, expo-audio plays that, and the file is deleted when the clip
 * ends, is replaced or is let go. Nothing of a voice message stays on the phone.
 */
import { createAudioPlayer, setAudioModeAsync } from "expo-audio";
import { File, Paths } from "expo-file-system";

import type { ClipPlayer, MakePlayer, PlayerEvents } from "./player";
import { voiceAudio } from "./voice-audio";

let counter = 0;

export const makePlayer: MakePlayer = (clip, events: PlayerEvents): ClipPlayer => {
  counter += 1;
  const file = new File(Paths.cache, `voice-play-${Date.now()}-${counter}.${clip.format}`);
  file.create({ overwrite: true });
  file.write(clip.bytes);
  // a voice message plays when the ringer is off, as a messages app's does, and the microphone is not held open for it
  voiceAudio.began();
  void setAudioModeAsync({ playsInSilentMode: true, allowsRecording: false }).catch(() => {});
  const player = createAudioPlayer({ uri: file.uri }, { updateInterval: 100 });
  const subscription = player.addListener("playbackStatusUpdate", (status) => {
    if (status.didJustFinish) events.onEnded();
    else events.onProgress(status.currentTime * 1000);
  });
  let gone = false;
  return {
    play: () => player.play(),
    pause: () => player.pause(),
    seek: (ms) => {
      void player.seekTo(ms / 1000).catch(() => {});
    },
    setRate: (rate) => player.setPlaybackRate(rate),
    dispose: () => {
      if (gone) return;
      gone = true;
      voiceAudio.ended();
      subscription.remove();
      try {
        player.pause();
      } catch {
        // already released
      }
      player.remove();
      try {
        if (file.exists) file.delete();
      } catch {
        // already gone
      }
    },
  };
};
