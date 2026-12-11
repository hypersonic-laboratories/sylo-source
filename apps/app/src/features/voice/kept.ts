/**
 * Whether your Sylo wrote takes down, as it last said (its `welcome`), kept in the app's sealed cache (core/cache) beside what Remote keeps of its list. A page
 * opened straight on draws the composer before the chat links and before the welcome comes, a few seconds on: the mic is painted from this at the first frame, and
 * the welcome's own word replaces it as soon as it comes (./send.ts `useTranscribesVoice`).
 *
 * It is a picture and nothing more: a take is only ever written down by `takeWriter.available`, which reads the live connection and never this. One yes or no,
 * checked on read; wiped with the cache at sign-out and for another account.
 */
import { create } from "zustand";

import { keepInCache, onCacheWipe } from "@/core/cache/cache";

export const VOICE_SLOT = "voice-transcribes";
const VERSION = 1;

export interface KeptVoice {
  readonly v: 1;
  /** When the welcome said it (ms); 0 is nothing kept. */
  readonly at: number;
  readonly transcribes: boolean;
}

const NONE: KeptVoice = { v: VERSION, at: 0, transcribes: false };

export function isKeptVoice(value: unknown): value is KeptVoice {
  return (
    typeof value === "object" &&
    value !== null &&
    Reflect.get(value, "v") === VERSION &&
    typeof Reflect.get(value, "transcribes") === "boolean" &&
    Number.isFinite(Reflect.get(value, "at"))
  );
}

interface VoiceKept {
  readonly kept: KeptVoice;
  readonly keep: (transcribes: boolean) => void;
  readonly clear: () => void;
}

export const useVoiceKept = create<VoiceKept>()((set, get) => ({
  kept: NONE,
  // the same word again is not a change: nothing is written for it
  keep: (transcribes) => {
    const now = get().kept;
    if (now.at !== 0 && now.transcribes === transcribes) return;
    set({ kept: { v: VERSION, at: Date.now(), transcribes } });
  },
  clear: () => set({ kept: NONE }),
}));

/** What the last welcome said, for the first frame; false when nothing is kept. */
export function keptTranscribes(): boolean {
  return useVoiceKept.getState().kept.transcribes;
}

keepInCache<VoiceKept, KeptVoice>(useVoiceKept, VOICE_SLOT, {
  pick: (state) => state.kept,
  isValue: isKeptVoice,
  // under what the welcome said since the cache opened
  restore: (kept) => useVoiceKept.setState((state) => (state.kept.at === 0 ? { kept } : state)),
  hasLive: (state) => state.kept.at !== 0,
  worth: (value) => value.at !== 0,
});

// signing out, or another account on this device: the shelf is wiped; what is held in memory goes with it
onCacheWipe(() => useVoiceKept.getState().clear());
