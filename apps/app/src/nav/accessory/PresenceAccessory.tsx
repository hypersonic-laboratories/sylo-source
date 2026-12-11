/**
 * PresenceAccessory (iOS 26+ iPhone only: imported by nav/NativeShell.ios.tsx). The host for the presence accessory: our content inside the system's
 * UITabAccessory glass. iOS renders this twice (regular above the bar, inline beside the minimised bar); each copy asks where it is and
 * both read the same store, so they always agree.
 */
import { NativeTabs } from "expo-router/unstable-native-tabs";
import { StyleSheet, useWindowDimensions, View } from "react-native";

import { reportAccessoryWidth } from "../barInset";
import { appSpec } from "../tabs";
import { AccessoryContent } from "./AccessoryContent";
import { accessoryShown, useAccessoryView, useHeldAccessoryView, useShell } from "./store";

export function PresenceAccessory() {
  const placement = NativeTabs.BottomAccessory.usePlacement();
  const view = useHeldAccessoryView();
  const idle = !accessoryShown(useAccessoryView());
  // hidden on Chat and while idle (bottomAccessoryHidden), but still mounted: it must not speak there
  const hidden = useShell((s) => s.tab === null || !appSpec(s.tab).accessory) || idle;
  const { width: windowWidth } = useWindowDimensions();
  return (
    <View
      style={styles.fill}
      // the regular capsule has the bar's edges: Chat's composer lines up on them (nav/barInset.ts)
      onLayout={placement === "regular" ? (e) => reportAccessoryWidth(e.nativeEvent.layout.width, windowWidth) : undefined}
    >
      <AccessoryContent view={view} placement={placement} hidden={hidden} />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, flexDirection: "row" },
});
