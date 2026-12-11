/**
 * ClearClip (web, the desktop app): nothing. The web draws a clear clip through WebClip.web.tsx (`stacked`, a WebGL canvas); this file gives
 * the phones' ClearClip.native.tsx its types and lets `import { ClearClip }` resolve everywhere.
 */
import type { SharedValue } from "react-native-reanimated";

import type { Grow } from "./grow";

export type ClearClipProps = {
  readonly source: number;
  readonly size: number;
  readonly loop: boolean;
  readonly paused?: boolean;
  readonly grow?: SharedValue<Grow>;
  readonly originY?: number;
  readonly onReady: () => void;
  readonly onEnd: () => void;
};

export function ClearClip(_props: ClearClipProps): null {
  return null;
}
