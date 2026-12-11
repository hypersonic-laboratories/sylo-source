/**
 * Look became Appearance (src/features/settings/AppearanceScreen.tsx), with the chat theme and the avatar's size beside what Look had.
 * A link kept to it lands there.
 */
import { type Href, Redirect } from "expo-router";

export default function SettingsLookRoute() {
  return <Redirect href={"/settings/appearance" as Href} />;
}
