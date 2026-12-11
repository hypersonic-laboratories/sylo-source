/** Your Sylo moved into Pod (src/features/settings/PodScreen.tsx): the old address still opens, on Pod, with its dev seeds (`?home=…`). */
import { Redirect, useLocalSearchParams } from "expo-router";

export default function SettingsHomeRoute() {
  const params = useLocalSearchParams<Record<string, string>>();
  return <Redirect href={{ pathname: "/settings/pod", params }} />;
}
