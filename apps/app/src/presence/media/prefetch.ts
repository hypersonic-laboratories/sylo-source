/**
 * Warming the stills a page is about to show, on the web, where each still is a file fetched and decoded the first time it is drawn: Make it
 * yours' look row came in as six bare circles for a few frames, then the creatures. A phone draws bundled files from disk and needs none of this.
 *
 *   prefetchStills(["hedgehog", "fox"], "idle", "light");   // features/onboarding/name/YourName.tsx, while your name is asked
 */
import { Asset } from "expo-asset";
import { Image } from "expo-image";
import { Platform } from "react-native";

import type { AvatarState } from "../rig/pose";
import type { Species } from "../store";
import { stillOf } from "./media";
import { type MediaTheme, shotFor } from "./names";

/** The addresses of the stills of these creatures in this state (one per creature that has one). */
export function stillAddresses(species: readonly Species[], state: AvatarState, theme: MediaTheme, address: (file: number) => string): string[] {
  const clip = shotFor(state).still;
  return species.flatMap((each) => {
    const file = stillOf(each, clip, theme);
    return file === null ? [] : [address(file)];
  });
}

export function prefetchStills(species: readonly Species[], state: AvatarState, theme: MediaTheme): void {
  if (Platform.OS !== "web") return;
  const uris = stillAddresses(species, state, theme, (file) => Asset.fromModule(file).uri);
  // best effort: a still that isn't warmed is drawn as before
  if (uris.length > 0) void Image.prefetch(uris).catch(() => false);
}
