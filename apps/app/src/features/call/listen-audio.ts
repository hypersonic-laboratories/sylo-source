/**
 * The call's audio on the web and in the desktop app: an `<audio>` element plays the listen-in's stream, kept out of the page, and goes
 * when listening stops.
 */
import { voiceAudio } from "../voice/voice-audio";
import type { ListenStream } from "./listen";

export function playListen(stream: ListenStream): () => void {
  // a call's sound pauses the session for its length
  voiceAudio.began();
  const audio = new Audio();
  audio.autoplay = true;
  audio.srcObject = stream as MediaStream;
  void audio.play().catch(() => undefined);
  let ended = false;
  return () => {
    if (!ended) {
      ended = true;
      voiceAudio.ended();
    }
    audio.pause();
    audio.srcObject = null;
  };
}
