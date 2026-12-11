/**
 * The one thing a coding-session thread (Remote's) draws while the thread it will show is not yet on its way to the screen: the chat's own bones at the foot of the column, with the room
 * the composer takes left clear beneath them. It is drawn ONCE per visit, by ONE owner: Remote's layout (apps/code/CodeApp.tsx), over the whole of Remote's box, from the layout's first
 * frame to the frame the thread is drawn in (apps/code/threadWait.ts). While the layout's chunk is still on its way (the web) the route's own fallback (lazy/fallback.tsx) draws this same frame
 * (`WaitFrame`) in the same box, so the bones do not move when the chunk arrives. The bones are cut, never faded, when whatever follows takes their place: a fade is a second copy of them
 * drawn for its length over the thread's rows.
 */
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useTheme } from "@/design";
import { ChatBones } from "./ChatBones";
import { COMPOSER_CLEAR } from "./composerClear";

/** `foot`: what the box ends at. `window` (the layout's box) still holds the composer's room, so it is kept clear; `rows` (a thread's rows area) already ends where the composer starts. */
export function ThreadWait({ foot = "window" }: { readonly foot?: "window" | "rows" }) {
  const insets = useSafeAreaInsets();
  const clear = foot === "window" ? insets.bottom + COMPOSER_CLEAR : 0;
  return (
    <View style={[styles.fill, { paddingTop: insets.top, paddingBottom: clear }]} testID="remote-thread-wait">
      <ChatBones delay={0} exit="cut" />
    </View>
  );
}

/** The whole frame of the wait: the canvas and the bones over the box it is put in (the layout's root, or the fallback's), the one component both draw. */
export function WaitFrame() {
  const { colors } = useTheme();
  return (
    <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.bg.canvas }]} testID="remote-wait-frame">
      <ThreadWait />
    </View>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
