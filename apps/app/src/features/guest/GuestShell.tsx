/**
 * The guest page's shell (core/guest.ts): Code's own session list and New session, and a Sign out row, and nothing else of the app (no bar, rail, other apps, Settings or side chats).
 * A wide window docks the list beside the page; a phone opens it over the page from the page's own Sessions button (the same sidebar flag the page sets).
 */
import { t } from "@lingui/core/macro";
import { type ReactNode, useEffect } from "react";
import { Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import { endSession } from "@/auth/endSession";
import { useTheme } from "@/design";
import { useSideChats } from "@/features/sidechats/store";
import { useAppSidebar } from "@/nav/app-sidebar";
import { Text } from "@/ui";

/** The window width from which the list stands beside the page. */
export const GUEST_DOCK_FROM = 900;
const COLUMN = 300;

export function GuestShell({ children }: { children: ReactNode }) {
  const { colors } = useTheme();
  const { width } = useWindowDimensions();
  const docked = width >= GUEST_DOCK_FROM;
  const open = useSideChats((s) => s.drawer);
  // Code's own sidebar, as the app registers it (its list, its New session)
  const code = useAppSidebar("remote");
  // beside the page the list is always there (a pick closes the drawer flag, so it is set again)
  useEffect(() => {
    if (docked && !open) useSideChats.getState().setDrawer(true);
  }, [docked, open]);
  const column = (
    <View testID="guest-sessions" style={[styles.column, { backgroundColor: colors.bg.surface, borderColor: colors.separator }]}>
      <View style={styles.header}>
        <Text variant="title.large" numberOfLines={1} style={{ color: colors.text.primary }}>
          {t`Sylo Code`}
        </Text>
        <Pressable accessibilityRole="button" accessibilityLabel={t`New session`} testID="guest-new-session" onPress={() => code?.add.run()} hitSlop={8}>
          <Text variant="title.large" style={{ color: colors.text.primary }}>
            +
          </Text>
        </Pressable>
      </View>
      <View style={styles.fill}>{code ? <code.Section /> : null}</View>
      <Pressable
        accessibilityRole="button"
        testID="guest-sign-out"
        onPress={() => void endSession()}
        style={[styles.signOut, { borderColor: colors.separator }]}
      >
        <Text variant="body" style={{ color: colors.text.secondary }}>
          {t`Sign out`}
        </Text>
      </Pressable>
    </View>
  );
  if (docked) {
    return (
      <View style={styles.row}>
        {column}
        <View style={styles.fill}>{children}</View>
      </View>
    );
  }
  return (
    <View style={styles.fill}>
      {children}
      {open ? (
        <View style={styles.over}>
          <Pressable accessibilityLabel={t`Close`} style={styles.scrim} onPress={() => useSideChats.getState().setDrawer(false)} />
          {column}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  row: { flex: 1, flexDirection: "row" },
  column: { width: COLUMN, maxWidth: "85%", borderEndWidth: StyleSheet.hairlineWidth, paddingTop: 12, paddingHorizontal: 12, paddingBottom: 12 },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingVertical: 8, paddingHorizontal: 4 },
  signOut: { borderTopWidth: StyleSheet.hairlineWidth, paddingVertical: 14, paddingHorizontal: 8 },
  over: { position: "absolute", top: 0, bottom: 0, start: 0, end: 0, flexDirection: "row", zIndex: 50 },
  scrim: { position: "absolute", top: 0, bottom: 0, start: 0, end: 0, backgroundColor: "rgba(0,0,0,0.35)" },
});
