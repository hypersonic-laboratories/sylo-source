/**
 * What a voice bubble shows and says, from the message's voice, where playback stands and whether the clip is known gone. Plain TypeScript
 * so every state is tested without a screen.
 */
import { t } from "@lingui/core/macro";
import { elapsedLabel } from "./level";
import { notKeptWords, type SentFailure, sentFailureWords } from "./phrases";
import type { PlaybackView } from "./playback";
import type { VoiceInfo } from "./types";

export type BubbleView = {
  /** The play button does something: the clip is here or can be asked for. */
  readonly playable: boolean;
  /** Which glyph the play button wears. */
  readonly glyph: "play" | "pause" | "loading" | "retry";
  /** The button's name for a screen reader. */
  readonly playLabel: string;
  /** The clock beside the level bars. */
  readonly clock: string;
  /** How much of the bars are played, 0 to 1. */
  readonly played: number;
  /** The speed chip shows only once something is loaded. */
  readonly showRate: boolean;
  /** `sending`: on its way; `failed`: turned away; `ready`: a message. */
  readonly status: "sending" | "failed" | "ready";
  /** The words under a failed bubble, and whether tapping retries. */
  readonly failure?: { readonly words: string; readonly again: boolean };
  /** Under a sent message whose recording was not kept (no clip): a short note; the words were sent all the same. */
  readonly notKept?: string;
  /** The head of a screen reader's line for the bubble: "Voice message, 0:07". */
  readonly spoken: string;
};

export function bubbleView(voice: VoiceInfo, view: PlaybackView, gone: boolean): BubbleView {
  const local = voice.local;
  const status = local === undefined ? "ready" : local.phase === "sending" ? "sending" : "failed";
  const playable = status === "ready" && voice.clip !== undefined && !gone;
  const loaded = view.phase === "playing" || view.phase === "paused";
  const glyph = view.phase === "playing" ? "pause" : view.phase === "loading" ? "loading" : view.phase === "error" ? "retry" : "play";
  const length = elapsedLabel(voice.ms);
  const spoken = t`Voice message, ${length}`;
  const base = {
    playable,
    glyph,
    playLabel: view.phase === "playing" ? t`Pause` : view.phase === "loading" ? t`Loading` : view.phase === "error" ? t`Couldn’t play. Try again` : t`Play`,
    clock: elapsedLabel(loaded ? view.progress * voice.ms : voice.ms),
    played: loaded ? view.progress : 0,
    showRate: playable && loaded,
    status,
    spoken,
  } as const;
  if (local?.phase === "failed") return { ...base, failure: { words: sentFailureWords(local.code as SentFailure), again: local.again } };
  if (local === undefined && voice.clip === undefined) return { ...base, notKept: notKeptWords() };
  return base;
}

/** The line a screen reader says for a voice bubble: its head, then the words. A voice with no words says so. */
export function voiceSaid(spoken: string, body: string): string {
  return body === "" ? spoken : `${spoken}: ${body}`;
}

/** Where a tap at `x` of `width` points lands in the bars, 0 to 1. */
export function seekFraction(x: number, width: number): number {
  return width > 0 ? Math.max(0, Math.min(1, x / width)) : 0;
}
