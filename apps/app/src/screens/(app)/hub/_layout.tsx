/**
 * The Hub app: its home, a shelf in full and a page for each entry, one stack inside the shell's container like any app (the bar and the sidebar
 * are the shell's). Each screen draws its own top (features/hub/parts Header); there is no native bar. The Hub's sheets (removing an app, the research
 * preview note) are drawn here, once for the stack: the home stays mounted under a page, so a host on each page would open the same sheet twice.
 */
import { Stack } from "expo-router";
import { StyleSheet, View } from "react-native";

import { useTheme } from "@/design";
import { HubSheets } from "@/features/hub/sheets";

export const unstable_settings = { anchor: "index" };

export default function HubLayout() {
  const { colors } = useTheme();
  return (
    <View style={styles.fill}>
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.bg.canvas } }} />
      <HubSheets />
    </View>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
