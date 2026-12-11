/**
 * The egg screen's two colours. The scene is always the theme's canvas (black in dark mode, white in light), like every other screen, so a
 * filmed creature's round window shows as a circle in its own pill colour instead of melting into a scene painted that colour. `frame` is
 * the colour right around the creature: that window's pill when it is filmed, the canvas for a drawn rig or bot (no window).
 */
export type EggScene = {
  /** The whole screen's background; the egg's edge is measured against it (palette.ts). */
  canvas: string;
  /** What the creature stands in, where the next page's pod window is compared against it (handoff.ts `carriesGhost`). */
  frame: string;
};

export function eggScene(themeCanvas: string, filmed: boolean, room: string): EggScene {
  return { canvas: themeCanvas, frame: filmed ? room : themeCanvas };
}
