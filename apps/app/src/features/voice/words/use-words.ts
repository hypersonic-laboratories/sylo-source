/**
 * The custom words the screens draw: the live list in a build with a backend, the sample one on sample data. A signed-in session always wins.
 * Dev (sample build only): `?words=none` an empty list, `older`, `offline`, `loading` the statuses, so each state can be looked at.
 */
import { useGlobalSearchParams } from "expo-router";
import { useSyncExternalStore } from "react";

import { MOCK } from "@/api/config";
import { useSession } from "@/session/session";

import { liveWords } from "./live";
import { SampleWords } from "./sample";
import type { WordsSource, WordsState } from "./source";

const samples: Record<string, SampleWords> = {
  default: new SampleWords(),
  none: new SampleWords([]),
  older: new SampleWords([], "older"),
  offline: new SampleWords(undefined, "offline"),
  loading: new SampleWords([], "loading"),
};
/** The preview the last screen asked for: the add sheet is another route, and must edit the list the screen drew. */
let preview = "default";

export function useWordsSource(): WordsSource {
  const chat = useSession((s) => s.chat);
  const { words } = useGlobalSearchParams<{ words?: string }>();
  if (chat) return liveWords;
  if (!MOCK) return liveWords;
  if (words !== undefined && samples[words] !== undefined) preview = words;
  return samples[preview] as SampleWords;
}

export function useWordsState(source: WordsSource): WordsState {
  return useSyncExternalStore(source.subscribe, source.getState);
}
