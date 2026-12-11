/**
 * Where the Custom words screen gets its list: one small interface and whoever fills it. Live is a build with a backend (the list your Sylo
 * keeps, over the chat's connection); the sample is the sample-data build's own, kept in memory. The screens read a `WordsState` and call
 * `save`; they never ask which one they were handed (./use-words.ts picks).
 *
 *   loading   the list hasn't come yet
 *   ready     the list is as your Sylo holds it, or as the person left it while a save is on its way (`waiting`)
 *   offline   this device isn't connected: a list it already knows can be changed, and goes when it is back
 *   older     the Sylo reached is from before custom words
 */
import type { CustomWord } from "@sylo/protocol/client/voice";

export type WordsStatus = "loading" | "ready" | "offline" | "older";

export type WordsState = {
  readonly status: WordsStatus;
  /** What the screen draws: the list as last saved here until your Sylo's own shows it. */
  readonly words: readonly CustomWord[];
  /** A saved list your Sylo hasn't shown yet. */
  readonly waiting: boolean;
  /** The list can be added to, edited and deleted from. */
  readonly editable: boolean;
};

export interface WordsSource {
  subscribe(listener: () => void): () => void;
  getState(): WordsState;
  /** Keeps `words` as the whole list. False when nothing could take it (the list is not editable, or it can't be kept). */
  save(words: readonly CustomWord[]): boolean;
}
