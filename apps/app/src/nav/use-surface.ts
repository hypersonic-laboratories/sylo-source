/** The surface this window shows the apps on (nav/surface.ts) and its words. */

import { useLanguageUpdates } from "@/i18n/updates";
import { SURFACE, type Surface, type SurfaceWords, surfaceOf } from "./surface";
import { useWideShell } from "./use-wide";

export function useSurface(): { surface: Surface; words: SurfaceWords } {
  useLanguageUpdates();
  const surface = surfaceOf(useWideShell());
  return { surface, words: SURFACE[surface] };
}
