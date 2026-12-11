import type { SentFailure } from "./phrases";

/** The voice of a message of the person's, as the thread's row carries it. Its words (the transcript) are the row's `text`. */
export type VoiceInfo = {
  /** How long it ran. */
  readonly ms: number;
  /** The clip to play it from: the one your Sylo kept (fetched on the first play), or a clip held on this device. Absent: your Sylo kept no audio. */
  readonly clip?: string;
  /** Only on a take that is not a message yet: on its way to your Sylo, or turned away. */
  readonly local?: LocalVoice;
};

export type LocalVoice =
  | { readonly phase: "sending" }
  | {
      readonly phase: "failed";
      readonly code: SentFailure;
      /** The take is still in hand here: tap to send it again. */
      readonly again: boolean;
    };
