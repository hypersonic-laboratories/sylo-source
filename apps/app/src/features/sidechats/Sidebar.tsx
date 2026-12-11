/**
 * The phone's sidebar (under the app, revealed by SideDrawer): the sidebar's body (SidebarBody.tsx: who you're
 * talking to, where you can go, and your side chats), clear of the screen's edges. While it's open it's the one
 * thing VoiceOver and TalkBack read, and their escape gesture closes it.
 */
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useActiveLocale } from "@/i18n/updates";
import { SidebarBody } from "./SidebarBody";
import { useSideChats } from "./store";

export function Sidebar({ width }: { width: number }) {
  const insets = useSafeAreaInsets();
  const open = useSideChats((s) => s.drawer);
  // the compiler keeps a word it made once for the life of the component; a new language starts the sidebar over (it costs nothing the rest of the time)
  const locale = useActiveLocale();
  return (
    <View
      accessibilityViewIsModal
      onAccessibilityEscape={() => useSideChats.getState().setDrawer(false)}
      style={[styles.panel, { width, paddingTop: insets.top + 8, paddingBottom: Math.max(insets.bottom, 12), paddingStart: Math.max(insets.left, 12) }]}
    >
      <SidebarBody key={locale} open={open} />
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { position: "absolute", top: 0, bottom: 0, start: 0, paddingEnd: 12 },
});
