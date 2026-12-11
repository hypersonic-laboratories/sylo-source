/**
 * The autonomy level the screens draw: the live one (./live-link) in a build with a backend, the sample one on sample data, or a dev
 * state's stand-in (./dev) while one is up. A real session always wins over a stand-in, so nothing pretend shows beside a signed-in one.
 *
 *   const source = useAutonomySource();
 *   const state = useAutonomyState(source);
 *   source.does.choose(state.shown, "conservative");
 */
import { useSyncExternalStore } from "react";
import { create } from "zustand";

import { MOCK } from "@/api/config";
import { useTodos } from "@/features/things/todo-store";
import { useSession } from "@/session/session";
import { useOnboarding } from "@/state/onboarding";

import { liveAutonomy } from "./live-link";
import { SampleAutonomy } from "./sample";
import type { AutonomySource, AutonomyState } from "./source";

/** Dev: the stand-in a dev state put up, if any. */
export const useStandInAutonomy = create<{ source: AutonomySource | undefined }>()(() => ({ source: undefined }));

const sample = new SampleAutonomy({
  get: () => useOnboarding.getState().autonomy,
  set: (level) => {
    useOnboarding.getState().set({ autonomy: level });
    // choosing a level, the one already held too, is the fact that completes (or, once reopened, completes again) "Choose how much I do on my own", as your Sylo records it
    useTodos.getState().see("autonomy");
  },
  subscribe: (listener) => useOnboarding.subscribe((s, was) => s.autonomy !== was.autonomy && listener()),
});

/** The source the screens read: a signed-in session's level, else a dev stand-in, else the sample's (or the live one, linked to nothing yet). */
export function useAutonomySource(): AutonomySource {
  const chat = useSession((s) => s.chat);
  const standIn = useStandInAutonomy((s) => s.source);
  if (chat) return liveAutonomy;
  if (standIn) return standIn;
  return MOCK ? sample : liveAutonomy;
}

/** The source's state, re-rendered as it changes. */
export function useAutonomyState(source: AutonomySource): AutonomyState {
  return useSyncExternalStore(source.subscribe, source.getState);
}
