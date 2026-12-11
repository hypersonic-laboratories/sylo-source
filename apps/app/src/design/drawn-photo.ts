/**
 * The picture behind the app as it is drawn, for everything that takes its colours: the theme (its look, the panels' tint), the window's tint, the fades'
 * flat colour, and the backdrop itself. A phone draws a new picture over the old one as soon as it is read, so this is the picture on show; the web
 * waits for the browser to decode it first (./drawn-photo.web.ts).
 *
 *   const top = useDrawnPhoto((p) => p?.colors[look].top ?? null);   // a string or a boolean: redrawn only when it moves
 */
import { type BackdropPhoto, useBackdrop } from "./backdrop-store";

export function useDrawnPhoto<T>(select: (photo: BackdropPhoto | null) => T): T {
  return useBackdrop((s) => select(s.photo));
}
