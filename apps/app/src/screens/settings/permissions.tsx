/**
 * Permissions became Autonomy (src/features/settings/AutonomyScreen.tsx), which holds what Permissions held. A link kept to it lands there,
 * with its dev parameters.
 */
import { type Href, Redirect, useLocalSearchParams } from "expo-router";

export default function SettingsPermissionsRoute() {
  const params = useLocalSearchParams<{ state?: string; seed?: string }>();
  const query = new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => typeof e[1] === "string")).toString();
  return <Redirect href={`/settings/autonomy${query ? `?${query}` : ""}` as Href} />;
}
