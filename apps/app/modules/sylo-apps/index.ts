/**
 * sylo-apps (Android only): which AI apps are installed here, and opening one. Each is named by its word ("chatgpt", "claude", "gemini");
 * the packages behind the words are the module's own fixed list. src/features/mepedia/assistant-apps.ts reaches it, never directly.
 *
 * null on iOS and the web, and in a binary built before this module existed.
 */
import { type NativeModule, requireOptionalNativeModule } from "expo";

declare class SyloAppsModule extends NativeModule {
  /** The words of the listed apps this phone can open, in the list's order. */
  installed(): string[];
  /** Opens the app `word` names; false for a word not on the list, or an app that can't be opened. */
  open(word: string): boolean;
}

export const SyloApps = requireOptionalNativeModule<SyloAppsModule>("SyloApps");
