/** The web has no swipe to reply (./SwipeReply.tsx): the slide is a plain view. */
import type { ReactNode } from "react";
import { View, type ViewStyle } from "react-native";

import type { SwipeReply } from "./SwipeReply.web";

export const SwipeSlide = ({ style, children }: { swipe: SwipeReply | null; said?: number; style?: ViewStyle | ViewStyle[]; children: ReactNode }) => (
  <View style={style}>{children}</View>
);
