// Where the clips of the person's voice messages are kept (client protocol, rules 532 to 537): one sealed record for each message the person
// spoke, holding the audio as the recorder made it. Every store implements it, the sealed one for an account and the plaintext one for local
// development. A clip is a copy for playing the message back: the message itself is its transcript, so a clip past the caps below, or one
// that couldn't be kept, leaves the message as it is, without a play button. What a store keeps in the clear is content-free: an id, a time, a
// size and the thread it was spoken in, which erasing the thread takes it away by.
import { MAX_VOICE_BYTES, type VoiceFormat, voiceFormats } from "@sylo/protocol/client/voice";

/** The most audio an account keeps in all, in bytes (about nine hours): past it a message is heard and answered as ever, and its audio is not kept. */
export const MAX_CLIPS_BYTES = 128 * 1024 * 1024;

/** A clip as a store holds it. */
export interface VoiceClip {
  readonly id: string;
  readonly format: VoiceFormat;
  /** How long the take ran, in milliseconds. */
  readonly ms: number;
  readonly bytes: Uint8Array;
  /** When it was kept, in milliseconds. */
  readonly at: number;
  /** The side thread it was spoken in; absent for the main thread. */
  readonly thread?: string;
}

export interface VoiceStore {
  /** Keeps a clip, once: false (and nothing kept) when it would pass the caps or isn't a clip a take could be. */
  put(clip: VoiceClip): Promise<boolean>;
  /** The clip with this id, or none. Needs the key. */
  get(id: string): Promise<VoiceClip | undefined>;
  /** Removes a clip; false for none with the id. */
  remove(id: string): Promise<boolean>;
  /** How many clips are kept, and how many bytes of audio together. */
  usage(): Promise<{ readonly count: number; readonly bytes: number }>;
}

/** Whether a clip is one a take could be: a known container, audio within a take's size and time. */
export function isClip(clip: VoiceClip): boolean {
  return voiceFormats.includes(clip.format) && clip.bytes.length > 0 && clip.bytes.length <= MAX_VOICE_BYTES && Number.isInteger(clip.ms) && clip.ms > 0;
}

/** Whether a clip of `size` bytes fits beside what is kept. */
export function fitsCaps(kept: { readonly count: number; readonly bytes: number }, size: number): boolean {
  return kept.bytes + size <= MAX_CLIPS_BYTES;
}
