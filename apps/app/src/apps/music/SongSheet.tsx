/** What can be done with one song: queue it, heart it, put it in a playlist, go to its album or artist, take it out of Music or delete its file. */
import { t } from "@lingui/core/macro";
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/updates";
import { PressableScale, Text } from "@/ui";
import { DetailSheet } from "@/ui/DetailSheet";
import { useSheetClose } from "@/ui/useSheetClose";
import { music, useMusic } from "./data/store";
import { artistOf } from "./model";
import { SongArt, useMadeBy } from "./parts";
import { playSongs } from "./play";

function Action({ label, onPress, danger = false }: { label: string; onPress: () => void; danger?: boolean }) {
  const { colors } = useTheme();
  return (
    <PressableScale onPress={onPress} accessibilityRole="button" accessibilityLabel={label} containerStyle={styles.action} style={styles.action}>
      <Text variant="body" style={danger ? { color: colors.status.dangerText } : undefined}>
        {label}
      </Text>
    </PressableScale>
  );
}

export function SongSheet() {
  useLanguageUpdates();
  const { id } = useLocalSearchParams<{ id: string }>();
  const song = useMusic((s) => s.tracks[id ?? ""]);
  const playlists = useMusic((s) => s.playlists);
  const { leaving, close } = useSheetClose("/music");
  const [picking, setPicking] = useState(false);
  const [sure, setSure] = useState(false);
  const madeBy = useMadeBy();
  if (!song)
    return (
      <DetailSheet label={t`Song`} leaving={leaving} onDismiss={() => close()}>
        {null}
      </DetailSheet>
    );
  const then = (run: () => void) => () => close(run);
  const artist = artistOf(song, madeBy);
  return (
    <DetailSheet label={song.title} leaving={leaving} onDismiss={() => close()}>
      <View style={styles.head}>
        <SongArt song={song} size={56} />
        <View style={styles.words}>
          <Text variant="headline" numberOfLines={1}>
            {song.title}
          </Text>
          {artist === "" ? null : (
            <Text variant="footnote" color="secondary" numberOfLines={1}>
              {artist}
            </Text>
          )}
        </View>
      </View>
      {picking ? (
        <>
          {Object.values(playlists)
            .sort((a, b) => a.name.localeCompare(b.name))
            .map((list) => (
              <Action
                key={list.id}
                label={list.name}
                onPress={then(() => void music.savePlaylist(list.name, list.tracks.includes(song.id) ? list.tracks : [...list.tracks, song.id], list.id))}
              />
            ))}
          <Action label={t`New playlist`} onPress={then(() => router.push("/music/playlist/new" as never))} />
        </>
      ) : (
        <>
          <Action label={t`Play next`} onPress={then(() => void playSongs([song], 0, "next"))} />
          <Action label={t`Add to queue`} onPress={then(() => void playSongs([song], 0, "queue"))} />
          <Action
            label={song.favourite ? t`Take out of Favourites` : t`Add to Favourites`}
            onPress={then(() => void music.favourite(song.id, !song.favourite))}
          />
          <Action label={t`Add to a playlist`} onPress={() => setPicking(true)} />
          {song.album === undefined ? null : (
            <Action label={t`Go to album`} onPress={then(() => router.push(`/music/album/${encodeURIComponent(`${artist}\u0000${song.album}`)}` as never))} />
          )}
          {artist === "" ? null : <Action label={t`Go to artist`} onPress={then(() => router.push(`/music/artist/${encodeURIComponent(artist)}` as never))} />}
          <Action label={t`Remove from Music`} onPress={then(() => void music.remove([song.id], false))} />
          {sure ? (
            <Action danger label={t`Delete the file`} onPress={then(() => void music.remove([song.id], true))} />
          ) : (
            <Action danger label={t`Delete…`} onPress={() => setSure(true)} />
          )}
        </>
      )}
    </DetailSheet>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "center", gap: 12, paddingBottom: 12 },
  words: { flex: 1, minWidth: 0 },
  action: { minHeight: 48, justifyContent: "center" },
});
