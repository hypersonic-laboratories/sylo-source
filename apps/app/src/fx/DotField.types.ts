/** What both DotField renderers take (./DotField.native.tsx, ./DotField.web.tsx). */
export type DotFieldProps = {
  /** The dots' ink, as hex (the accent). */
  color: string;
  /** Let the light sweep (the living-motion gate applies: Reduced chosen in the app, the app in the background, its screen not in front). Default true. */
  moving?: boolean;
  /** How far along the work is, 0 to 1: the resting dots grow a little stronger as it goes, as a picture coming up in a tray. */
  progress?: number;
};

/** The grid's pitch and a dot's radius at rest, pt. */
export const DOT_PITCH = 11;
export const DOT_RADIUS = 1.5;
/** One sweep of the light across the field, s, and the clock's rate (30 fps is plenty for a band moving some 100 pt a second). */
export const SWEEP_S = 2.6;
export const TICK_S = 1 / 30;
/** The resting dots' strength at the start and at the end of the work, and the sweep's at its crest. */
export const REST_FROM = 0.22;
export const REST_TO = 0.42;
export const CREST = 1;
