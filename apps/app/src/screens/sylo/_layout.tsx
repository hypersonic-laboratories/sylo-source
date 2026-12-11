/**
 * Your Sylo: a sheet over the app with its own stack (the page, and a sticker's or a routine's sheet over its section). The
 * page draws its own top (Close, Settings, Sylo).
 * The root Stack presents this group as a modal (app/_layout.tsx); on the web a transparent one, so a sticker's dialog, asked from the
 * Your Sylo panel, draws over the page you're on.
 *
 * Its own SafeAreaProvider: on iOS the sheet sits below the status bar, so the page measures its
 * insets inside the sheet (top 0), not the window's (59), and Close lands at the sheet's top. It starts from the sheet's insets too
 * (ui/page-insets `useSheetMetrics`), so the page doesn't draw a frame at the window's and jump up as the sheet rises.
 */
import { Stack } from "expo-router";
import { StyleSheet, View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { useTheme } from "@/design";
import { dialogOptions } from "@/features/settings/shell/dialog";
import { detailOptions } from "@/ui";
import { PageInsets, useSheetMetrics } from "@/ui/page-insets";
import { SkyBackdrop } from "@/ui/SkyBackdrop";

export default function YourSyloLayout() {
  const { colors, sky } = useTheme();
  const sheet = useSheetMetrics();
  return (
    <SafeAreaProvider initialMetrics={sheet}>
      <PageInsets>
        {/* the page lies over the app (a transparent modal on the web, a sheet on a phone): on the Sylo sky it draws its own sky under its clear
            page, so the app under it never shows through */}
        {sky ? (
          <View pointerEvents="none" style={StyleSheet.absoluteFill}>
            <SkyBackdrop id="your-sylo-sky" />
          </View>
        ) : null}
        <Stack
          screenOptions={{
            headerShown: false,
            contentStyle: { backgroundColor: colors.bg.canvas },
            headerTintColor: colors.text.primary,
            headerShadowVisible: false,
          }}
        >
          <Stack.Screen name="index" />
          {/* a sticker up close, from Achievements: the app's one sheet (@/ui/DetailSheet) */}
          <Stack.Screen name="sticker/[id]" options={detailOptions} />
          {/* Sylo's personality, from Customize → Soul: the editor, the same sheet */}
          <Stack.Screen name="soul" options={dialogOptions(colors.bg.canvas)} />
        </Stack>
      </PageInsets>
    </SafeAreaProvider>
  );
}
