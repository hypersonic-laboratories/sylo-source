import type { ShapeId } from "./shapes";
import type { PlushState, Pose } from "./sim";

export type PlushBotProps = {
  shape: ShapeId;
  state?: PlushState;
  /** The canvas's side (pt); the body takes about two thirds of it, the rest is room to hop. */
  size?: number;
  /** The body's colour (default: the shape's own). */
  color?: string;
  /** The pile: 0 a clean felt edge, 1 the plush fringe (up to 1.5). */
  fur?: number;
  /** How round the body is front to back (0.4 flat – 1 a full dome). */
  depth?: number;
  /** Its shadow on the ground (default on): off where the host draws one of its own (the egg's canvas). */
  shadow?: boolean;
  /** A tap makes it jump and turn round (default on). */
  pokeable?: boolean;
  /** Hold the state's still pose. */
  paused?: boolean;
  /** Hold a pose of your own over the state's (implies paused): a turn, a spin, a squash. */
  pose?: Partial<Pose>;
  /** Its own timing (blinks, looks, jumps); two with one seed move in step. */
  seed?: number;
  accessibilityLabel?: string;
};
