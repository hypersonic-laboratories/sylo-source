/**
 * Where a provider's sign-in comes back to, through the edge (`CONNECT_RETURN_WEB` and `CONNECT_RETURN_NATIVE` end in /connected): the result
 * reaches the app over its connection to your Sylo, so this page only gets out of the way. On the web it closes the window the sign-in opened in;
 * on phones, where the system's sheet already closed, it steps back to the screen that connected.
 */
import { router } from "expo-router";
import { useEffect } from "react";
import { Platform } from "react-native";

export default function ConnectedRoute() {
  useEffect(() => {
    if (Platform.OS === "web") {
      // A provider that cuts the opener off (cross-origin-opener-policy) leaves `opener` null here, yet the window is still one the sign-in
      // opened: ask to close it anyway. A browser tab the person navigated here ignores the call, and the steps below take it back.
      window.close();
      if (window.opener !== null) {
        return;
      }
    }
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/");
    }
  }, []);
  return null;
}
