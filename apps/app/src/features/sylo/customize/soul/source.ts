/**
 * Where the Soul section gets Sylo's personality: one small interface and whoever fills it. Live is a build with a backend (the text your Sylo
 * keeps, over the chat's connection, client protocol rules 615 to 617); the sample is the sample-data build's own, in memory. The screens read a
 * `SoulState` and call `save`; they never ask which one they were handed (./use-soul.ts picks).
 *
 *   loading   the profile hasn't come yet
 *   ready     the text is as your Sylo holds it, or as the person left it while a save is on its way (`waiting`)
 *   offline   this device isn't connected: a text it already knows can be changed, and goes when it is back
 *   older     the Sylo reached is from before personalities: there is nothing to show
 */
export type SoulStatus = "loading" | "ready" | "offline" | "older";

export type SoulState = {
  readonly status: SoulStatus;
  /** What the screen draws: the text in effect, or as last saved here until your Sylo's own shows it. */
  readonly text: string;
  /** The default every Sylo starts with, which Reset to default returns to. */
  readonly defaultText: string;
  /** The text is the person's own. */
  readonly edited: boolean;
  /** A saved text your Sylo hasn't shown yet. */
  readonly waiting: boolean;
  /** The text can be changed. */
  readonly editable: boolean;
};

export interface SoulSource {
  subscribe(listener: () => void): () => void;
  getState(): SoulState;
  /** Keeps `text` as the personality, or with `null` returns it to the default. False when nothing could take it. */
  save(text: string | null): boolean;
  /**
   * What this device itself last saved as the personality (`null` for the default), or undefined when it has saved nothing since the session began. A text that
   * arrived from another device is never this, so a screen can tell the person's own change from a sync.
   */
  savedHere(): string | null | undefined;
  /**
   * What the person wrote in the editor and hasn't saved, kept in memory while the editor is closed without Save or Cancel (a tap outside,
   * Escape, a swipe down), so the text isn't lost to a stray touch: undefined when there is none. Gone when the session ends.
   */
  keptDraft(): string | undefined;
  keepDraft(text: string | undefined): void;
}
