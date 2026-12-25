/**
 * The card that turns on location or notifications from the chat (client protocol, change `permission_ask`): `PermissionAsk("location"|"notifications")`,
 * drawn in the app's own words and never the block's. The tap on Turn on is the person's own, so the phone's prompt may show from it; Not now closes the
 * card and sends nothing. A permission already held draws as its outcome, and one the phone will not ask again offers the phone's settings.
 *
 *   ┌──────────────────────────────────────────┐
 *   │ ◎ Turn on location for local answers…    │
 *   │ [   Turn on   ]  [   Not now   ]         │
 *   └──────────────────────────────────────────┘
 */
import { t } from "@lingui/core/macro";
import type { UiPermission } from "@sylo/protocol/client/ui";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { openNotificationSettings } from "@/core/notifications/open-settings";
import { rowPress } from "@/core/notifications/settings-row";
import { useNotifications } from "@/core/notifications/use-notifications";
import { useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useSession } from "@/session/session";
import { Button, Text } from "@/ui";
import { Decline, Pair } from "../cards/parts";
import { ACT_MAX } from "../cards/size";
import { UiPanel } from "../ui/parts";
import { askLine, onLine } from "./access";
import { useLocationAccess } from "./use-location";

const GLYPH = {
  location: { ios: "mappin.and.ellipse", android: "location_on", web: "location_on" },
  notifications: { ios: "bell", android: "notifications", web: "notifications" },
  on: { ios: "checkmark.circle.fill", android: "check_circle", web: "check_circle" },
} as const satisfies Record<string, SymbolViewProps["name"]>;

/** What a card of this kind can do now: ask, send the person to the phone's settings, or nothing (it is on, or this device has nothing to turn on). */
type Access = { readonly press: "ask" | "settings" | undefined; readonly on: boolean; readonly turnOn: () => Promise<void> };

function useNotificationAccess(): Access {
  const core = useSession((s) => s.notifications);
  const snapshot = useNotifications(core);
  const press = core === undefined ? undefined : rowPress(snapshot);
  return {
    press,
    on: core !== undefined && snapshot.permission === "granted",
    turnOn: async () => {
      if (press === "ask") await core?.ask();
      else if (press === "settings") await openNotificationSettings();
    },
  };
}

function useAccess(kind: UiPermission): Access {
  const location = useLocationAccess();
  const notifications = useNotificationAccess();
  return kind === "location" ? { press: location.press, on: location.access?.state === "granted", turnOn: location.turnOn } : notifications;
}

export function UiPermissionAsk({ what }: { what: UiPermission }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const access = useAccess(what);
  const [closed, setClosed] = useState(false);
  const [busy, setBusy] = useState(false);
  const outcome = (icon: SymbolViewProps["name"], line: string) => (
    <UiPanel accessible accessibilityLabel={line} style={styles.card}>
      <View style={styles.head}>
        <SymbolView name={icon} size={20} tintColor={colors.text.secondary} />
        <Text variant="headline" style={styles.line}>
          {line}
        </Text>
      </View>
    </UiPanel>
  );
  if (access.on) return outcome(GLYPH.on, onLine(what));
  if (closed) return null;
  // the web and a build without push have nothing to turn on here: the card says where it is, never a button that does nothing
  if (access.press === undefined) {
    return outcome(GLYPH[what], Platform.OS === "web" ? t`Open Sylo on your phone to turn this on.` : t`You can change this in Settings.`);
  }
  const press = async () => {
    setBusy(true);
    try {
      await access.turnOn();
    } finally {
      setBusy(false);
    }
  };
  return (
    <UiPanel style={styles.card} accessibilityState={{ disabled: busy }}>
      <View style={styles.head}>
        <SymbolView name={GLYPH[what]} size={20} weight="medium" tintColor={colors.text.secondary} />
        <Text variant="headline" style={styles.line} accessibilityRole="header">
          {askLine(what)}
        </Text>
      </View>
      <Pair>
        <Button size="card" label={access.press === "settings" ? t`Open settings` : t`Turn on`} onPress={() => void press()} disabled={busy} block={false} />
        <Decline onPress={() => setClosed(true)} disabled={busy} hint={t`Closes this. You can turn it on later in Settings`} />
      </Pair>
    </UiPanel>
  );
}

const styles = StyleSheet.create({
  card: { gap: 12 },
  head: { flexDirection: "row", alignItems: "center", gap: 10 },
  line: { flex: 1, maxWidth: ACT_MAX },
});
