import type { SharedValue } from "react-native-reanimated";

import type { ViewStyleProp } from "../design/styles";
import type { TextColorRole } from "../design/tokens";
import type { TypeToken } from "../design/typography";

export type FocusTextProps = {
  text: string;
  variant?: TypeToken;
  color?: TextColorRole;
  align?: "start" | "center";
  /**
   * 0..1, owned by the caller's choreography. 0 = nothing drawn, 1 = the real native text.
   * In between, glyphs focus in left to right (blur -> sharp, rise, fade) within the line.
   */
  progress: SharedValue<number>;
  /** Reduce Motion: no blur, no rise; the line fades with `progress`. */
  reduced?: boolean;
  /** Accessible name (defaults to `text`). The line is announced as a header. */
  accessibilityLabel?: string;
  style?: ViewStyleProp;
};
