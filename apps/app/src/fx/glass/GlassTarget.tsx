/**
 * GlassTarget (iOS, web): a plain view (nothing samples it). Android: GlassTarget.android.tsx.
 */
import type { ReactNode, Ref } from "react";
import { View } from "react-native";

import type { ViewStyleProp } from "@/design";

import type { ViewRef } from "./types";

export function GlassTarget({ ref, style, children }: { ref?: Ref<ViewRef>; style?: ViewStyleProp; children: ReactNode }) {
  return (
    <View ref={ref} style={style}>
      {children}
    </View>
  );
}
