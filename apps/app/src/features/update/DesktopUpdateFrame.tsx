/**
 * The update banner of the desktop app's window: one quiet line over the window when the app has something for the person to do about its
 * update, with the one thing to do on the right (core/desktop/update.ts says when and what). Only the desktop window has it: a phone and a
 * browser tab render the app as it is. It is one line on the page's own colour with no band or rule, as the headers under it are. ✕ hides it until the update changes; Settings → About still shows it, with Check for updates.
 * A press of Restart is the window's one press (./use-app-update.ts): the line says it is under way, with nothing to press again, until the window goes.
 */

import { t } from "@lingui/core/macro";
import { SymbolView } from "expo-symbols";
import { type ReactNode, useCallback, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { BANNER_ACTION, bannerFor, gettingNewest } from "@/core/desktop/update";
import { FloatScope, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/updates";
import { DESKTOP } from "@/nav/desktop";
import { useTitleRow } from "@/nav/title-row";
import { kv } from "@/state/storage";
import { Text } from "@/ui";
import { pressUpdate, useUpdateView } from "./use-app-update";

const HEIGHT = 34;
const DISMISSED_KEY = "sylo.desktopUpdate.dismissed";

/** The window's app, with the banner over it when there is one to show. */
export function DesktopUpdateFrame({ children }: { children: ReactNode }) {
  // the Mac window's title row stands where the line would: its rail's update button says it there (nav/sylonav/RailFoot.web.tsx)
  const titleRow = useTitleRow();
  if (!DESKTOP || titleRow) return <>{children}</>;
  return (
    <View style={styles.fill}>
      {/* a floating layer's ground: on the sky or a picture (drawn under it from the window's top) its line still has the ground it is drawn for */}
      <FloatScope>
        <Banner />
      </FloatScope>
      <View style={styles.fill}>{children}</View>
    </View>
  );
}

function Banner() {
  useLanguageUpdates();
  const { colors } = useTheme();
  const { status, busy: pressing, failed, nothing } = useUpdateView();
  const [dismissed, setDismissed] = useState(() => kv.getString(DISMISSED_KEY));
  const banner = bannerFor(status, dismissed, failed, nothing);
  const busy = pressing !== undefined;
  const dismiss = useCallback(() => {
    if (banner?.key === undefined) return;
    kv.set(DISMISSED_KEY, banner.key);
    setDismissed(banner.key);
  }, [banner?.key]);
  if (!banner) return null;
  const action = banner.action;
  return (
    <View style={[styles.strip, { backgroundColor: colors.bg.canvas }]} testID="desktop-update">
      <View role="status" accessibilityLiveRegion="polite" style={styles.words}>
        <SymbolView name={{ ios: "arrow.down.circle", android: "system_update", web: "download" }} size={15} tintColor={colors.text.secondary} />
        <Text variant="footnote" color="secondary" numberOfLines={1} style={styles.text}>
          {pressing === "restart" && action === "restart" ? gettingNewest() : banner.text}
        </Text>
      </View>
      {action ? (
        <Pressable
          onPress={() => void pressUpdate(action)}
          disabled={busy}
          accessibilityRole="button"
          accessibilityLabel={BANNER_ACTION[action]}
          accessibilityState={{ busy, disabled: busy }}
          hitSlop={8}
          style={[styles.action, busy ? styles.quiet : null]}
          testID="desktop-update-action"
        >
          <Text variant="footnote" color="accent" style={styles.strong}>
            {BANNER_ACTION[action]}
          </Text>
        </Pressable>
      ) : null}
      {banner.key !== undefined ? (
        <Pressable onPress={dismiss} accessibilityRole="button" accessibilityLabel={t`Not now`} hitSlop={10} style={styles.close}>
          <SymbolView name={{ ios: "xmark", android: "close", web: "close" }} size={15} tintColor={colors.text.tertiary} />
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  strip: {
    height: HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    gap: 12,
  },
  words: { flex: 1, flexDirection: "row", alignItems: "center", gap: 8, minWidth: 0 },
  text: { flexShrink: 1, fontWeight: "600" },
  strong: { fontWeight: "600" },
  action: { paddingVertical: 6 },
  quiet: { opacity: 0.5 },
  close: { paddingVertical: 6, paddingStart: 4 },
});
