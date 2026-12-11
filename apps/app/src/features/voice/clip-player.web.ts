/** Plays a clip in the browser: a Blob, an address made for it, and an audio element. The address is let go with the clip. */
import { type ClipPlayer, type MakePlayer, MIME, type PlayerEvents } from "./player";
import { voiceAudio } from "./voice-audio";

export const makePlayer: MakePlayer = (clip, events: PlayerEvents): ClipPlayer => {
  const url = URL.createObjectURL(new Blob([clip.bytes as Uint8Array<ArrayBuffer>], { type: MIME[clip.format] }));
  // the session pauses for a clip on the web as on a phone, and carries on when the clip is let go
  voiceAudio.began();
  const audio = new Audio(url);
  audio.preload = "auto";
  // the clock of the clip: the element's own events are too coarse to look smooth, so a frame loop reads it while it plays
  let frame = 0;
  const tick = () => {
    events.onProgress(audio.currentTime * 1000);
    frame = requestAnimationFrame(tick);
  };
  audio.onplaying = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(tick);
  };
  audio.onpause = () => cancelAnimationFrame(frame);
  audio.onended = () => {
    cancelAnimationFrame(frame);
    events.onEnded();
  };
  audio.onerror = () => events.onError();
  let gone = false;
  return {
    play: () => {
      void audio.play().catch(() => events.onError());
    },
    pause: () => audio.pause(),
    seek: (ms) => {
      audio.currentTime = ms / 1000;
    },
    setRate: (rate) => {
      audio.playbackRate = rate;
    },
    dispose: () => {
      if (gone) return;
      gone = true;
      voiceAudio.ended();
      cancelAnimationFrame(frame);
      audio.onended = null;
      audio.onerror = null;
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      URL.revokeObjectURL(url);
    },
  };
};
