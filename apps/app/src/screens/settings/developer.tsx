/**
 * The developer screen (General → Account, ten quick taps on its title): what this app is, its connection to your Sylo, this
 * device's keys, notifications and the two logs, with Copy all (src/core/diagnostics). In
 * every build; nothing on screen links to it.
 */
import { Stack } from "expo-router";

import { DeveloperPanel } from "@/core/diagnostics/developer-screen";
import { ThemeProvider as CoreTheme } from "@/core/theme/theme";
import { useTheme } from "@/design";
import { SettingsPage } from "@/features/settings/parts";
import { useSession } from "@/session/session";

export default function DeveloperRoute() {
  const { scheme } = useTheme();
  const chat = useSession((s) => s.chat);
  const endpoints = useSession((s) => s.endpoints);
  const notifications = useSession((s) => s.notifications);
  return (
    <SettingsPage title="Developer">
      <Stack.Screen options={{ title: "Developer" }} />
      <CoreTheme scheme={scheme}>
        <DeveloperPanel chat={chat} endpoints={endpoints ?? undefined} notifications={notifications} />
      </CoreTheme>
    </SettingsPage>
  );
}
