import type { VoiceFormat } from "@sylo/protocol/client/voice";

/** What a platform's player tells the playback: how far it has got, that it finished, or that it could not play. */
export type PlayerEvents = {
  onProgress(ms: number): void;
  onEnded(): void;
  onError(): void;
};

/** One clip, loaded for playing. The bytes were already in memory; the player puts them where the platform plays from. */
export interface ClipPlayer {
  play(): void;
  pause(): void;
  seek(ms: number): void;
  setRate(rate: number): void;
  /** Lets the clip, and anything made to play it (a temp file, a blob address), go. */
  dispose(): void;
}

export type MakePlayer = (clip: { readonly bytes: Uint8Array; readonly format: VoiceFormat }, events: PlayerEvents) => ClipPlayer;

/** The mime type a format is played as. */
export const MIME: Record<VoiceFormat, string> = { webm: "audio/webm", m4a: "audio/mp4", ogg: "audio/ogg", wav: "audio/wav", mp3: "audio/mpeg" };
