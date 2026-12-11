/**
 * Music's host: the layout all of its routes sit in. It binds the library to the signed-in connection (one read, then the frames keep it current) and
 * draws the mini-player over every page while anything is queued. Music keeps playing when the person goes to another app: the player is the app's, not a screen's.
 */
import { Redirect, Stack } from "expo-router";
import { useEffect } from "react";
import { StyleSheet, View } from "react-native";

import { appById } from "@/apps/registry";
import { appPresence } from "@/core/app-presence-platform";
import { useTheme } from "@/design";
import { BarKeyContext } from "@/nav/tabs";
import { useSession } from "@/session/session";
import { detailOptions } from "@/ui/DetailSheet";
import { linkOf } from "./data/link";
import { music } from "./data/store";

export function MusicLayout() {
  const { colors } = useTheme();
  const chat = useSession((s) => s.chat);
  useEffect(() => {
    music.attach(chat === undefined ? undefined : linkOf(chat));
    music.sync();
    // the connection opens, drops and comes back: the library is read when it can be, and again after a drop
    const stopChat = chat?.subscribe(() => music.sync());
    // back from another app (the file chooser, Home): the connection may have been cut and frames missed, so the library is read again
    const stopPresence = appPresence.subscribe((event) => {
      if (event === "front" || event === "back") music.refresh();
    });
    return () => {
      stopChat?.();
      stopPresence();
    };
  }, [chat]);
  // a build that doesn't ship Music has no such address: a stale link lands in Chat
  if (appById("music") === undefined) return <Redirect href="/chat" />;
  return (
    <View style={styles.fill}>
      <BarKeyContext value="music">
        <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.bg.canvas }, animation: "default" }}>
          <Stack.Screen name="index" />
          <Stack.Screen name="album/[id]" />
          <Stack.Screen name="artist/[id]" />
          <Stack.Screen name="playlist/[id]" />
          <Stack.Screen name="now" />
          <Stack.Screen name="make" options={detailOptions} />
          <Stack.Screen name="add" options={detailOptions} />
          <Stack.Screen name="song/[id]" options={detailOptions} />
        </Stack>
      </BarKeyContext>
    </View>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
