/** The web and the desktop window: the icon font and the avatar's still are loaded before the first screen (./chrome-ready.ts says why). */
import { Asset } from "expo-asset";
import { useSyncExternalStore } from "react";

import { clipAssets } from "@/presence/clips";
import { stillOf } from "@/presence/media/media";
import { useOnboarding } from "@/state/onboarding";
import { loadSymbolFont } from "@/stubs/expo-symbols-web";

import { CHROME_CAP_MS, settled } from "./chrome-cap";

export { CHROME_CAP_MS, settled };

let ready = false;
const listeners = new Set<() => void>();

/** The picture is fetched and decoded, so the first frame that shows it does not wait for either. */
function decoded(uri: string): Promise<void> {
  const image = new Image();
  image.src = uri;
  return image.decode();
}

/**
 * The stills the first frame's avatar draws: the person's own creature at rest (the idle still, which offline greys), in both themes, as the app's
 * persisted choice has it before the first render. The still above is the site's hedgehog: a person who chose another creature drew an empty disc until
 * theirs had loaded. A plush bot, or a build with nothing filmed for the creature, has no picture to wait for.
 */
function avatarStills(): number[] {
  try {
    const { species, bot } = useOnboarding.getState();
    if (bot !== null) return [];
    return (["light", "dark"] as const).flatMap((look) => {
      const still = stillOf(species, "idle", look);
      return still === null ? [] : [still];
    });
  } catch {
    // the first screen never waits on a picture it cannot name
    return [];
  }
}

/** Starts when this module first loads (the root layout's first render): the session's read of what the device kept runs alongside, and the routes wait for both. */
const loading = settled(
  [loadSymbolFont(), decoded(Asset.fromModule(clipAssets.idle.still).uri), ...avatarStills().map((still) => decoded(Asset.fromModule(still).uri))],
  CHROME_CAP_MS,
).then(() => {
  ready = true;
  for (const listener of [...listeners]) listener();
});
void loading;

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export function useChromeReady(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => ready,
    () => ready,
  );
}
