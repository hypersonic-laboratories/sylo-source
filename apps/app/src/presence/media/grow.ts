/**
 * Grow: a clip's size and drop as it plays, for a moment a screen choreographs (the egg's hatch grows its creature from half size).
 * `scale` is about the point (50%, originY) of the clip's square; `y` (pt) moves it down after. OnceClip draws it on the web as a transform
 * and on the phones inside the clip's own drawing (./ClearClip.native.tsx says why).
 */
export type Grow = { readonly scale: number; readonly y: number };
