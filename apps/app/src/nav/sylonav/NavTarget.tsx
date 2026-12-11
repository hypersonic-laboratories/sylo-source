/**
 * NavTarget (iOS/web): a plain full-size view. Web frosts with CSS backdrop-filter, which samples
 * whatever is painted behind the bar, so nothing needs wrapping. Android: NavTarget.android.tsx.
 * On web it is the app's one <main> landmark: a role and an
 * id on the same element, so TabSlot's parent never changes and nothing remounts.
 */
import { Platform, View } from "react-native";

import { MAIN_ID, type NavTargetProps } from "./target";

// why tabIndex -1: the skip link moves focus here (programmatically focusable, not a Tab stop)
const WEB_MAIN = { role: "main", nativeID: MAIN_ID, tabIndex: -1 } as object;

export function NavTarget({ blurRef, style, children }: NavTargetProps) {
  return (
    <View ref={blurRef} style={style} {...(Platform.OS === "web" ? WEB_MAIN : null)}>
      {children}
    </View>
  );
}
