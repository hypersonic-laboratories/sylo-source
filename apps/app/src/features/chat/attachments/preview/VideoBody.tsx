/**
 * A video of a file preview, played from the copy the viewer holds (a file of the app's cache on a phone, an object URL on the web), never from a string of
 * its bytes. The player's own controls (play and pause, scrub, mute, full screen); it does not start by itself, and it shows its first frame once the file
 * is read. The copy is let go by the one that holds it when the preview closes.
 */
import { t } from "@lingui/core/macro";
import { useVideoPlayer, VideoView } from "expo-video";
import { useEffect } from "react";
import { StyleSheet, View } from "react-native";
import { colors as palette } from "@/design";

/** The stage is dark in both themes; a video never sits in a themed frame. */
const STAGE_BLACK = palette.dark.bg.canvas;

export function VideoBody({ uri, name, onFail }: { uri: string; name: string; onFail: (words: string) => void }) {
  const player = useVideoPlayer({ uri }, (created) => {
    created.loop = false;
    created.muted = false;
  });
  useEffect(() => {
    const watch = player.addListener("statusChange", ({ status }) => {
      if (status === "error") onFail(t`This video can’t be played here. Open it on your computer to see it.`);
    });
    return () => watch.remove();
  }, [player, onFail]);
  return (
    <View style={styles.stage}>
      <VideoView player={player} nativeControls fullscreenOptions={{ enable: true }} contentFit="contain" accessibilityLabel={name} style={styles.video} />
    </View>
  );
}

const styles = StyleSheet.create({
  stage: { flex: 1, backgroundColor: STAGE_BLACK, justifyContent: "center" },
  video: { width: "100%", height: "100%", backgroundColor: STAGE_BLACK },
});
