/**
 * Music's front: the songs, albums, artists and playlists the person has, with Favourites, Recently added and Made by your Sylo on top. With no songs it
 * is one line and two things to do. Search is local over what the library holds (the whole library is read once, 200 a page).
 *
 *   ┌──────────────────────────────────────┐
 *   │ Music                        (✦) (+) │
 *   │ [ Search                           ] │
 *   │ ♥ Favourites  ·  Recently added  ·   │
 *   │ [Songs|Albums|Artists|Playlists]     │
 *   │ ▦ Song                       3:07 ♡ ⋯│
 *   └──────────────────────────────────────┘
 */
import { t } from "@lingui/core/macro";
import type { MusicTrack, Playlist } from "@sylo/protocol/client/music";
import { router } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useMemo, useState } from "react";
import { FlatList, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { layout, radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/updates";
import { PageFrame } from "@/nav/frame";
import { useSession } from "@/session/session";
import { Button, Field, PressableScale, Segmented, Text } from "@/ui";
import { music, useMusic } from "./data/store";
import { MakingRow, useJobs } from "./Making";
import { FOOT_ROOM } from "./MiniPlayer";
import {
  type Album,
  type Artist,
  byTitle,
  favouriteSongs,
  groupAlbums,
  groupArtists,
  madeSongs,
  playlistSongs,
  searchSongs,
  UNKNOWN_KEY,
  unknownAlbum,
  unknownArtist,
} from "./model";
import { Bar, Control, Empty, SongArt, SongRow, sym, useMadeBy } from "./parts";
import { playSongs, usePlayer } from "./play";
import { recent } from "./recent";
import { albumCount, loadWords, retries, songCount } from "./words";

type Part = "songs" | "albums" | "artists" | "playlists";
type Item =
  | { kind: "song"; song: MusicTrack; index: number }
  | { kind: "album"; album: Album }
  | { kind: "artist"; artist: Artist }
  | { kind: "playlist"; playlist: Playlist }
  | { kind: "new" };

const open = (path: string) => router.push(path as never);
const albumHref = (album: Album) => `/music/album/${encodeURIComponent(album.key)}`;

export function LibraryScreen() {
  useLanguageUpdates();
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const status = useMusic((s) => s.status);
  const why = useMusic((s) => s.why);
  const isCompanion = useSession((s) => s.chat?.getSnapshot().isCompanion === true);
  const trackMap = useMusic((s) => s.tracks);
  const playlistMap = useMusic((s) => s.playlists);
  const playing = usePlayer((s) => s.state?.current?.id);
  const jobs = useJobs();
  const [part, setPart] = useState<Part>("songs");
  const [query, setQuery] = useState("");
  const madeBy = useMadeBy();
  const songs = useMemo(() => Object.values(trackMap).sort(byTitle), [trackMap]);
  const found = useMemo(() => searchSongs(songs, query), [songs, query]);
  const albums = useMemo(() => groupAlbums(found, madeBy), [found, madeBy]);
  const artists = useMemo(() => groupArtists(found, madeBy), [found, madeBy]);
  const playlists = useMemo(() => Object.values(playlistMap).sort((a, b) => a.name.localeCompare(b.name)), [playlistMap]);
  const favourites = useMemo(() => favouriteSongs(songs), [songs]);
  const made = useMemo(() => madeSongs(songs), [songs]);
  const active = jobs.filter((job) => job.state === "making" || Date.now() - job.startedAt < 10 * 60 * 1000);

  const items: Item[] = useMemo(() => {
    if (part === "songs") return found.map((song, index) => ({ kind: "song", song, index }));
    if (part === "albums") return albums.map((album) => ({ kind: "album", album }));
    if (part === "artists") return artists.map((artist) => ({ kind: "artist", artist }));
    return [...playlists.map((playlist): Item => ({ kind: "playlist", playlist })), { kind: "new" }];
  }, [part, found, albums, artists, playlists]);

  const bar = (
    <Bar
      front
      title={t`Music`}
      right={
        <>
          <Control symbol="sparkles" fallback="auto_awesome" label={t`Make a song`} onPress={() => open("/music/make")} />
          <Control symbol="plus" fallback="add" label={t`Add songs`} onPress={() => open("/music/add")} />
        </>
      }
    />
  );

  if (status === "ready" && songs.length === 0 && playlists.length === 0 && active.length === 0) {
    return (
      <View style={styles.fill}>
        {bar}
        <PageFrame>
          <Empty
            line={t`Your music will be here. Add songs, or have your Sylo make one.`}
            actions={[
              { label: t`Add songs`, onPress: () => open("/music/add"), primary: true },
              { label: t`Make a song`, onPress: () => open("/music/make") },
            ]}
          />
        </PageFrame>
      </View>
    );
  }
  if (status === "idle" || status === "loading" || status === "unavailable" || status === "failed") {
    const retry = status === "unavailable" || (status === "failed" && retries(why));
    return (
      <View style={styles.fill}>
        {bar}
        <PageFrame>
          {active.map((job) => (
            <MakingRow key={job.id} job={job} />
          ))}
          <View style={styles.quiet}>
            <Text variant="body" color="secondary" align="center">
              {status === "unavailable" ? t`Your Sylo can’t be reached right now.` : status === "failed" ? loadWords(why, isCompanion) : t`Getting your music`}
            </Text>
            {retry ? <Button label={t`Try again`} variant="secondary" onPress={() => music.reload()} /> : null}
          </View>
        </PageFrame>
      </View>
    );
  }

  const shortcut = (label: string, symbol: string, fallback: string, count: number, to: string) =>
    count === 0 ? null : (
      <PressableScale
        key={to}
        onPress={() => open(to)}
        accessibilityRole="button"
        accessibilityLabel={`${label}, ${songCount(count)}`}
        style={[styles.shortcut, { backgroundColor: colors.bg.sunken }]}
        containerStyle={styles.shortcutBox}
      >
        <SymbolView name={sym(symbol, fallback)} size={20} tintColor={colors.accent.solid} />
        <Text variant="subheadline.strong" numberOfLines={1}>
          {label}
        </Text>
        <Text variant="caption" color="secondary">
          {songCount(count)}
        </Text>
      </PressableScale>
    );

  const header = (
    <View>
      {active.map((job) => (
        <MakingRow key={job.id} job={job} />
      ))}
      <View style={styles.search}>
        <Field
          value={query}
          onChangeText={setQuery}
          placeholder={t`Search your music`}
          accessibilityLabel={t`Search your music`}
          autoCapitalize="none"
          autoCorrect={false}
        />
      </View>
      {query === "" ? (
        <View style={styles.shortcuts}>
          {shortcut(t`Favourites`, "heart.fill", "favorite", favourites.length, "/music/playlist/favourites")}
          {shortcut(t`Recently added`, "clock", "schedule", recent(songs).length, "/music/playlist/recent")}
          {shortcut(t({ message: "Made by your Sylo", context: "songs" }), "sparkles", "auto_awesome", made.length, "/music/playlist/made")}
        </View>
      ) : null}
      <View style={styles.segments}>
        <Segmented
          label={t`Show`}
          value={part}
          onChange={setPart}
          options={[
            { id: "songs", label: t`Songs` },
            { id: "albums", label: t`Albums` },
            { id: "artists", label: t`Artists` },
            { id: "playlists", label: t`Playlists` },
          ]}
        />
      </View>
    </View>
  );

  const draw = ({ item }: { item: Item }) => {
    if (item.kind === "song") {
      return (
        <SongRow
          song={item.song}
          playing={playing === item.song.id}
          onPress={() => void playSongs(found, item.index)}
          onHeart={() => void music.favourite(item.song.id, !item.song.favourite)}
          onMore={() => open(`/music/song/${item.song.id}`)}
        />
      );
    }
    if (item.kind === "album")
      return (
        <TileRow
          title={item.album.title === "" ? unknownAlbum() : item.album.title}
          line={`${item.album.artist === "" ? "" : `${item.album.artist} · `}${songCount(item.album.songs.length)}`}
          cover={item.album.key === UNKNOWN_KEY ? undefined : item.album.songs.find((song) => song.art !== undefined)}
          onPress={() => open(albumHref(item.album))}
        />
      );
    if (item.kind === "artist") {
      return (
        <TileRow
          title={item.artist.name === "" ? unknownArtist() : item.artist.name}
          line={`${albumCount(item.artist.albums.length)} · ${songCount(item.artist.songs.length)}`}
          round
          onPress={() => open(`/music/artist/${encodeURIComponent(item.artist.key)}`)}
        />
      );
    }
    if (item.kind === "playlist")
      return (
        <TileRow
          title={item.playlist.name}
          line={songCount(playlistSongs(item.playlist, trackMap).length)}
          onPress={() => open(`/music/playlist/${item.playlist.id}`)}
        />
      );
    return <TileRow title={t`New playlist`} line="" add onPress={() => open("/music/playlist/new")} />;
  };

  return (
    <View style={styles.fill}>
      {bar}
      <PageFrame style={styles.fill}>
        <FlatList
          data={items}
          keyExtractor={(item, index) =>
            item.kind === "song"
              ? item.song.id
              : item.kind === "album"
                ? item.album.key
                : item.kind === "artist"
                  ? item.artist.key
                  : item.kind === "playlist"
                    ? item.playlist.id
                    : `new${index}`
          }
          renderItem={draw}
          ListHeaderComponent={header}
          ListEmptyComponent={
            <Text variant="body" color="secondary" align="center" style={styles.none}>
              {query === "" ? t`Nothing here yet.` : t`Nothing matches that.`}
            </Text>
          }
          contentContainerStyle={{ paddingBottom: insets.bottom + FOOT_ROOM, paddingHorizontal: layout.gutter.compact }}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          initialNumToRender={20}
          windowSize={9}
        />
      </PageFrame>
    </View>
  );
}

/** A row of albums, artists or playlists: a cover (round for an artist), the name, one line under it. */
export function TileRow({
  title,
  line,
  cover,
  onPress,
  round = false,
  add = false,
}: {
  title: string;
  line: string;
  /** The song whose cover stands for the row's. */
  cover?: MusicTrack | undefined;
  onPress: () => void;
  round?: boolean;
  add?: boolean;
}) {
  const { colors } = useTheme();
  return (
    <PressableScale
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={line === "" ? title : `${title}, ${line}`}
      containerStyle={styles.tile}
      style={styles.tile}
    >
      {add ? (
        <View style={[styles.addArt, { backgroundColor: colors.accent.subtle }]}>
          <SymbolView name={sym("plus", "add")} size={20} tintColor={colors.accent.solid} />
        </View>
      ) : (
        <SongArt song={cover} title={title} size={48} round={round ? radius.full : radius.tile} />
      )}
      <View style={styles.words}>
        <Text variant="body" numberOfLines={1}>
          {title}
        </Text>
        {line === "" ? null : (
          <Text variant="footnote" color="secondary" numberOfLines={1}>
            {line}
          </Text>
        )}
      </View>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  quiet: { alignItems: "center", gap: 16, paddingTop: 80, paddingHorizontal: 24 },
  search: { paddingTop: 4 },
  shortcuts: { flexDirection: "row", gap: 8, flexWrap: "wrap", paddingTop: 12 },
  shortcutBox: { flexGrow: 1, flexBasis: 140 },
  shortcut: { borderRadius: radius.row, padding: 12, gap: 2 },
  segments: { paddingVertical: 12 },
  none: { paddingTop: 40 },
  tile: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 64, paddingVertical: 8 },
  words: { flex: 1, minWidth: 0 },
  addArt: { width: 48, height: 48, borderRadius: radius.tile, alignItems: "center", justifyContent: "center" },
});
