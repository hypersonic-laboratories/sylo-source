/** Whoever must stop for a voice message (the Music player): told when a clip starts to be played and when its player is let go. */
export interface VoiceAudioListener {
  began(): void;
  ended(): void;
}

const listeners = new Set<VoiceAudioListener>();

export const voiceAudio = {
  subscribe(listener: VoiceAudioListener): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  began(): void {
    for (const listener of listeners) listener.began();
  },
  ended(): void {
    for (const listener of listeners) listener.ended();
  },
};
