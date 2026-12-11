/**
 * WebClip (iOS, Android): nothing. The phones play a clip through expo-video's shared, pooled players (./players.ts, ../clips.ts); only the
 * web draws a clip with WebClip.web.tsx. This file gives the web file its types and lets `import { WebClip }` resolve everywhere.
 */
import type { StyleProp, ViewStyle } from "react-native";

export type WebClipProps = {
  /** The bundled mp4 (a `require`d asset). */
  readonly source: number;
  /** A clear clip (stacked alpha: colour on top, its transparency below): drawn into a canvas with the halves put together (./stackedAlpha.web.ts). */
  readonly stacked?: boolean;
  /** Loaded and held on its first frame until this turns false (the egg's hatch waits for the shell to break). */
  readonly paused?: boolean;
  /** A loop plays on; a one-shot plays once and calls `onEnd`. */
  readonly loop: boolean;
  /** Called once, when the clip's first frame can be drawn. */
  readonly onReady?: () => void;
  /** Called when a one-shot played to its end, or when the clip could not play at all (so whoever waits on it moves on). */
  readonly onEnd?: () => void;
  readonly style?: StyleProp<ViewStyle>;
};

export function WebClip(_props: WebClipProps): null {
  return null;
}
