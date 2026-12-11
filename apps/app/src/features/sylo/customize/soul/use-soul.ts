/**
 * The Soul the screens draw: the live text in a build with a backend, the sample one on sample data. A signed-in session always wins.
 * Dev (sample build only): `?soul=older`, `offline`, `loading` the statuses, so each state can be looked at.
 */
import { useGlobalSearchParams } from "expo-router";
import { useSyncExternalStore } from "react";

import { MOCK } from "@/api/config";
import { useSession } from "@/session/session";

import { liveSoul } from "./live";
import { SampleSoul } from "./sample";
import type { SoulSource, SoulState } from "./source";

const samples: Record<string, SampleSoul> = {
  default: new SampleSoul(),
  older: new SampleSoul("older"),
  offline: new SampleSoul("offline"),
  loading: new SampleSoul("loading"),
};
/** The preview the last screen asked for: the editor is another route, and must edit the text the page drew. */
let preview = "default";

export function useSoulSource(): SoulSource {
  const chat = useSession((s) => s.chat);
  const { soul } = useGlobalSearchParams<{ soul?: string }>();
  if (chat) return liveSoul;
  if (!MOCK) return liveSoul;
  if (soul !== undefined && samples[soul] !== undefined) preview = soul;
  return samples[preview] as SampleSoul;
}

export function useSoulState(source: SoulSource): SoulState {
  return useSyncExternalStore(source.subscribe, source.getState);
}
