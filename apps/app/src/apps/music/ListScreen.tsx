/**
 * One list of songs with Play and Shuffle: an album, an artist, a playlist, or a made-up one (`favourites`, `recent`, `made`). A playlist can be renamed,
 * have songs taken out and be deleted; a new one starts here, with its name, at `/music/playlist/new`.
 */
import { t } from "@lingui/core/macro";
import { type MusicTrack, playlistNameOk } from "@sylo/protocol/client/music";
import { router, useLocalSearchParams } from "expo-router";
import { useMemo, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { layout } from "@/design";
import { useLanguageUpdates } from "@/i18n/updates";
import { PageFrame } from "@/nav/frame";
import { Button, Field, Text } from "@/ui";
import { music, useMusic } from "./data/store";
import { musicEngine } from "./engine";
import { FOOT_ROOM } from "./MiniPlayer";
import { byTitle, favouriteSongs, groupAlbums, groupArtists, madeSongs, playlistSongs, unknownAlbum, unknownArtist } from "./model";
import { Bar, Control, Empty, SongRow, useMadeBy } from "./parts";
import { playSongs, usePlayer } from "./play";
import { recent } from "./recent";
import { songCount } from "./words";

type Kind = "album" | "artist" | "playlist";

export function ListScreen({ kind }: { kind: Kind }) {
  useLanguageUpdates();
  const { id: raw } = useLocalSearchParams<{ id: string }>();
  const id = decodeURIComponent(raw ?? "");
  const insets = useSafeAreaInsets();
  const trackMap = useMusic((s) => s.tracks);
  const playlistMap = useMusic((s) => s.playlists);
  const playing = usePlayer((s) => s.state?.current?.id);
  const [naming, setNaming] = useState<string | undefined>(id === "new" && kind === "playlist" ? "" : undefined);
  const [sure, setSure] = useState(false);
  const madeBy = useMadeBy();

  const view = useMemo((): { title: string; songs: MusicTrack[]; playlist?: string } => {
    const all = Object.values(trackMap).sort(byTitle);
    if (kind === "album") {
      const album = groupAlbums(all, madeBy).find((a) => a.key === id);
      return { title: album === undefined ? t`Album` : album.title === "" ? unknownAlbum() : album.title, songs: [...(album?.songs ?? [])] };
    }
    if (kind === "artist") {
      const artist = groupArtists(all, madeBy).find((a) => a.key === id);
      return { title: artist === undefined ? t`Artist` : artist.name === "" ? unknownArtist() : artist.name, songs: [...(artist?.songs ?? [])] };
    }
    if (id === "favourites") return { title: t`Favourites`, songs: favouriteSongs(all) };
    if (id === "recent") return { title: t`Recently added`, songs: recent(all) };
    if (id === "made") return { title: t({ message: "Made by your Sylo", context: "songs" }), songs: madeSongs(all) };
    const playlist = playlistMap[id];
    return { title: playlist?.name ?? t`Playlist`, songs: playlist ? playlistSongs(playlist, trackMap) : [], ...(playlist ? { playlist: playlist.id } : {}) };
  }, [kind, id, trackMap, playlistMap, madeBy]);

  const save = async () => {
    const name = (naming ?? "").trim();
    if (!playlistNameOk(name)) return;
    const ids = view.songs.map((song) => song.id);
    const answer = await (view.playlist === undefined ? music.savePlaylist(name, ids) : music.savePlaylist(name, ids, view.playlist as `p${string}`));
    if (answer.ok) {
      setNaming(undefined);
      if (id === "new") router.back();
    }
  };

  const bar = (
    <Bar
      title={id === "new" ? t`New playlist` : view.title}
      right={view.playlist ? <Control symbol="pencil" fallback="edit" label={t`Rename`} onPress={() => setNaming(view.title)} /> : undefined}
    />
  );
  if (naming !== undefined) {
    return (
      <View style={styles.fill}>
        {bar}
        <PageFrame style={styles.pad}>
          <Field label={t`Name`} value={naming} onChangeText={setNaming} autoFocus onSubmitEditing={() => void save()} maxLength={100} />
          <View style={styles.actions}>
            <Button label={view.playlist ? t`Rename` : t`Create`} onPress={() => void save()} disabled={!playlistNameOk(naming.trim())} />
            <Button label={t`Cancel`} variant="ghost" onPress={() => (id === "new" ? router.back() : setNaming(undefined))} />
          </View>
        </PageFrame>
      </View>
    );
  }
  return (
    <View style={styles.fill}>
      {bar}
      <ScrollView
        contentContainerStyle={{ paddingBottom: insets.bottom + FOOT_ROOM, paddingHorizontal: layout.gutter.compact }}
        showsVerticalScrollIndicator={false}
      >
        <PageFrame>
          <Text variant="title.large">{view.title}</Text>
          <Text variant="footnote" color="secondary">
            {songCount(view.songs.length)}
          </Text>
          {view.songs.length === 0 ? (
            <Empty line={t`No songs here yet.`} />
          ) : (
            <>
              <View style={styles.actions}>
                <Button label={t`Play`} onPress={() => void playSongs(view.songs, 0)} />
                <Button
                  label={t`Shuffle`}
                  variant="secondary"
                  onPress={async () => {
                    if (await playSongs(view.songs, 0)) musicEngine().setShuffle(true);
                  }}
                />
              </View>
              {view.songs.map((song, index) => (
                <SongRow
                  key={song.id}
                  song={song}
                  number={kind === "album" ? (song.trackNo ?? index + 1) : undefined}
                  playing={playing === song.id}
                  onPress={() => void playSongs(view.songs, index)}
                  onHeart={() => void music.favourite(song.id, !song.favourite)}
                  onMore={() => router.push(`/music/song/${song.id}` as never)}
                />
              ))}
            </>
          )}
          {view.playlist ? (
            <View style={styles.actions}>
              {sure ? (
                <Button
                  label={t`Delete this playlist`}
                  variant="danger"
                  onPress={() => void music.deletePlaylist(view.playlist as `p${string}`).then(() => router.back())}
                />
              ) : (
                <Button label={t`Delete playlist`} variant="ghost" onPress={() => setSure(true)} />
              )}
            </View>
          ) : null}
        </PageFrame>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  pad: { paddingHorizontal: layout.gutter.compact, gap: 16 },
  actions: { flexDirection: "row", gap: 12, paddingVertical: 16 },
});
