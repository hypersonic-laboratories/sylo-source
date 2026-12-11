/**
 * NetCheck (dev probe only): a plain in-process WebView that loads one address and says whether it arrived (`netcheck=loaded`) or not (`netcheck=failed`). The probe screen
 * mounts it with an app frame open and again after the frame is closed, to show on a device that Android's proxy override lives exactly as long as an app view does
 * (the other WebViews of the app, Expo's DOM components among them, share the process's network stack).
 */
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { WebView } from "react-native-webview";

export function NetCheck({ uri }: { uri: string }) {
  const [result, setResult] = useState("loading");
  return (
    <View style={styles.box}>
      <WebView
        source={{ uri }}
        incognito
        cacheEnabled={false}
        onLoad={() => setResult("loaded")}
        onError={() => setResult("failed")}
        onHttpError={() => setResult("failed")}
        style={styles.view}
      />
      <Text style={styles.text}>{`netcheck=${result}`}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { height: 60 },
  view: { height: 20 },
  text: { fontSize: 13, color: "#111111", fontFamily: "monospace" },
});
