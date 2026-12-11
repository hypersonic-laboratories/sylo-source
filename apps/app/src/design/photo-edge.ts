/**
 * A person's picture as the background: its colour at the window's top or foot (after its treatment), for a fade there to start from until it is drawn
 * as the picture itself. Its own small module so that ui/EdgeFade.tsx reads one hook and loads nothing else of the picture's.
 */

import { useDrawnPhoto } from "./drawn-photo";
import type { Scheme } from "./tokens";

export function usePhotoEdge(on: boolean, scheme: Scheme, edge: "top" | "bottom"): string | undefined {
  // (the picture as it is drawn: ./drawn-photo.ts)
  return useDrawnPhoto((p) => (on ? p?.colors[scheme][edge] : undefined));
}
