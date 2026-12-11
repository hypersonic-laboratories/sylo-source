/**
 * The faces on the globe: the picture each page's disc wears, found where the page keeps it (never copied).
 *
 *   const faces = useFaces(pages)    // one per page, in order: a bundled image, a data address, or null for its letter or glyph
 *
 * - You: the picture you chose for your own page (./pictures), else null (your glyph).
 * - Your Sylo: its creature as the chat shows it now (the filmed still of the look you chose), else null (a drawn look has no still).
 * - Any other page: the picture you gave it, else the one memory found for it (`PageEntry.photo`), else null (its initial or kind's glyph).
 */
import { useMemo } from "react";

import { useTheme } from "@/design";
import { useCreatureArt, useCreatureMedia } from "@/presence/media/art";
import { stillOf } from "@/presence/media/media";
import { useOnboarding } from "@/state/onboarding";

import type { PageEntry } from "../pages/source";
import { chosenPicture, usePictures } from "../pictures";
import { YOU } from "../types";

/** A bundled image module, or a data address. */
export type Face = number | string;

export function useFaces(pages: readonly PageEntry[]): (Face | null)[] {
  const held = usePictures((s) => s.held);
  const local = usePictures((s) => s.local);
  const species = useOnboarding((s) => s.species);
  const bot = useOnboarding((s) => s.bot);
  const art = useCreatureArt();
  const media = useCreatureMedia();
  const { isDark } = useTheme();
  // the node's disc is the page's own hue: a clear creature sits on it, a pill one in its pill
  const look = media === "clear" ? "clear" : isDark ? "dark" : "light";
  const creature = useMemo(() => (bot === null && art === "filmed" ? stillOf(species, "idle", look) : null), [species, bot, art, look]);
  return useMemo(
    () =>
      pages.map((p) => {
        if (p.own === "sylo") return creature;
        const chosen = chosenPicture(p, local, held);
        if (chosen !== undefined) return chosen;
        return p.id === YOU ? null : (p.photo?.file ?? null);
      }),
    [pages, held, local, creature],
  );
}
