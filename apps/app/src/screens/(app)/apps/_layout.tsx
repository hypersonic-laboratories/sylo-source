/** The pod apps: one stack inside the shell's container, the screen of each app at `/apps/<id>`. The bar and the sidebar are the shell's. */
import { Stack } from "expo-router";

import { useTheme } from "@/design";

export default function PodAppsLayout() {
  const { colors } = useTheme();
  return <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.bg.canvas } }} />;
}
