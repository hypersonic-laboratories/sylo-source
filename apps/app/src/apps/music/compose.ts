/**
 * The composer's own checks, before Make is enabled: the lyrics plan's rules are the desk's (one function in the protocol), so the screen and the desk cannot
 * disagree, and the frame the screen sends is built here from what the person filled in.
 */
import { lyricsPlan } from "@sylo/protocol/client/music-plan";
import type { MakeRequest } from "./data/store";

export const MIN_SECONDS = 30;
export const MAX_SECONDS = 240;
export const DEFAULT_SECONDS = 150;
export const PROMPT_MAX = 1500;
export const LYRICS_MAX = 3000;
export const STYLE_MAX = 200;

export type Words = "style" | "lyrics";

export interface Draft {
  readonly words: Words;
  /** A style prompt (words = "style") or the styles beside lyrics (words = "lyrics"). */
  readonly style: string;
  readonly lyrics: string;
  readonly instrumental: boolean;
  readonly length: number;
  readonly takes: 1 | 2;
  readonly title: string;
}

export const EMPTY_DRAFT: Draft = { words: "style", style: "", lyrics: "", instrumental: false, length: DEFAULT_SECONDS, takes: 2, title: "" };

/** Why Make is not available yet: the plan's own sentence for lyrics it cannot sing in that length, or undefined when it can go (silence while nothing is typed). */
export function problem(draft: Draft): { ready: boolean; line?: string } {
  const style = draft.style.trim();
  if (draft.words === "style") return { ready: style.length > 0 && style.length <= PROMPT_MAX };
  const lyrics = draft.lyrics.trim();
  if (lyrics.length === 0) return { ready: false };
  if (lyrics.length > LYRICS_MAX) return { ready: false, line: undefined };
  if (draft.instrumental) return { ready: false };
  const plan = lyricsPlan(lyrics, draft.length * 1000, style === "" ? undefined : style);
  return plan.ok ? { ready: true } : { ready: false, line: plan.message };
}

/** The frame's body for a draft: a prompt, or lyrics with their styles, and never both; the instrumental switch only with a style prompt. */
export function requestOf(draft: Draft): MakeRequest {
  const style = draft.style.trim();
  const title = draft.title.trim();
  const base = { length: draft.length, takes: draft.takes, ...(title === "" ? {} : { title }) };
  if (draft.words === "style") return { ...base, prompt: style, ...(draft.instrumental ? { instrumental: true } : {}) };
  return { ...base, lyrics: draft.lyrics.trim(), ...(style === "" ? {} : { style }) };
}
