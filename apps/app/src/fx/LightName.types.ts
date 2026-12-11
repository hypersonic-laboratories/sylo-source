import type { SharedValue } from "react-native-reanimated";

import type { ViewStyleProp } from "../design/styles";
import type { TextColorRole } from "../design/tokens";
import type { TypeToken } from "../design/typography";

export type LightNameProps = {
  /** The name. One line; the caller sizes it (fontSize) so it fits. */
  text: string;
  variant?: TypeToken;
  /** Override the token's size (long names shrink to fit one line). Tracking scales with it. */
  fontSize?: number;
  /** The ink the name starts in before the light reaches it. */
  color?: TextColorRole;
  /**
   * 0..1, owned by the caller's choreography; drive it LINEARLY (LightName eases its own readings:
   * the front on `inOut` over the first 70%, the bands on `sylo` to the end).
   * 0 = the name in ink, exactly as typed.
   * In between, a soft front crosses the name left to right; behind it the glyphs are Sylo Light,
   * with colour bands flowing through them and one white highlight riding the front.
   * 1 = the name at rest in the Sylo Light gradient (the one gradient-text exception).
   */
  progress: SharedValue<number>;
  /** Reduce Motion: no front, no bands; the gradient crossfades over the ink with `progress`. */
  reduced?: boolean;
  /** Called once the light layer is ready to play (native: after the snapshot). */
  onReady?: () => void;
  accessibilityLabel?: string;
  style?: ViewStyleProp;
};
