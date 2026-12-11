/**
 * The body of an audio preview, bound to the app's one session: the name, a scrubber and play or pause. It makes no player: Play hands the item to the session,
 * and leaving the preview leaves the sound playing, with the global player taking over.
 */
import { t } from "@lingui/core/macro";
import { useEffect, useRef } from "react";
import { StyleSheet, View } from "react-native";

import { useLanguageUpdates } from "@/i18n/updates";
import { Button, Text } from "@/ui";
import { shareOf } from "./dock-model";
import { Scrubber } from "./GlobalPlayerSlot";
import { loadSession } from "./load-session";
import { useAudioNow } from "./now-playing";
import { itemKey, toggleAudio } from "./play-audio";
import type { AudioItem } from "./types";

/** `load` makes the item when Play is pressed (a Drive file's digest is read then); undefined says it cannot be played, and the preview shows why. */
export function SessionAudioBody({
  name,
  id,
  load,
  onFail,
}: {
  name: string;
  id: string;
  load: () => Promise<AudioItem | undefined>;
  onFail: (words: string) => void;
}) {
  useLanguageUpdates();
  const state = useAudioNow((s) => s.state);
  const current = state?.current;
  const here = current !== undefined && state?.status !== "idle" && itemKey(current) === id;
  const playing = here && (state?.status === "playing" || state?.status === "loading");
  const loadRef = useRef(load);
  loadRef.current = load;
  // a preview that cannot be played says so at once, not at the press
  useEffect(() => {
    let alive = true;
    void loadRef.current().then((item) => {
      if (alive && item === undefined) {
        onFail(t`This audio can’t be played here. Open it on your computer to hear it.`);
      }
    });
    return () => {
      alive = false;
    };
  }, [onFail]);
  const duration = here ? (current?.durationMs ?? 0) : 0;
  const position = here ? (state?.positionMs ?? 0) : 0;
  const press = () => {
    void loadRef
      .current()
      .then((item) => (item === undefined ? onFail(t`This audio can’t be played here. Open it on your computer to hear it.`) : toggleAudio(item)));
  };
  return (
    <View style={styles.stage}>
      <Text variant="body" align="center" numberOfLines={2}>
        {name}
      </Text>
      <View style={styles.scrub}>
        <Scrubber
          share={shareOf(position, duration)}
          positionMs={position}
          durationMs={duration}
          label={name}
          onSeek={(ms) => {
            if (here) {
              void loadSession().then(({ audioSession }) => audioSession().seek(ms));
            }
          }}
        />
      </View>
      <Button variant="soft" label={playing ? t`Pause` : t`Play`} onPress={press} />
    </View>
  );
}

const styles = StyleSheet.create({
  stage: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12, padding: 24 },
  scrub: { width: "100%", maxWidth: 480 },
});
