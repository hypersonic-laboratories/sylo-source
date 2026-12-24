/**
 * The pieces Music's screens share: the top bar, a song's cover (its own, else a quiet colour from its title), a song's row, a round control
 * and the empty state.
 *
 *   ┌──────────────────────────────────────────┐
 *   │ (‹)  Library                         (+) │   Bar
 *   │ [▦] Song title                  3:07  ♡ ⋯│   SongRow: cover, title and artist, length, the heart
 *   └──────────────────────────────────────────┘
 */
import { t } from "@lingui/core/macro";
import type { MusicTrack } from "@sylo/protocol/client/music";
import { Image } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
import { router } from "expo-router";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { layout, radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/updates";
import { useOnboarding } from "@/state/onboarding";
import { Button, GlassIconButton, PressableScale, Text } from "@/ui";
import { useCover } from "./covers";
import { useMusic } from "./data/store";
import { clock, songArtist, subline, takeLabel, unknownArtist } from "./model";

export const sym = (ios: string, material: string): SymbolViewProps["name"] => ({ ios, android: material, web: material }) as SymbolViewProps["name"];

/** The name a made song carries as its artist: what the person called their Sylo (D11), "Your Sylo" when they have not. */
export function useMadeBy(): string {
  const name = useOnboarding((s) => s.agentName.trim());
  return name === "" ? t`Your Sylo` : name;
}

/** "Take 1" or "Take 2" while another held song came of the same job; undefined for every other song. A made song only reads the library. */
export function useTakeLabel(song: MusicTrack | undefined): string | undefined {
  return useMusic((s) => (song === undefined || song.source !== "made" ? undefined : takeLabel(song, Object.values(s.tracks))));
}

/** The same by a song's id, for a surface that holds the player's copy of a song (the mini-player, Now Playing, the queue) and not the library's. */
export function useTakeLabelOf(id: string | undefined): string | undefined {
  return useMusic((s) => {
    const song = id === undefined ? undefined : s.tracks[id];
    return song === undefined || song.source !== "made" ? undefined : takeLabel(song, Object.values(s.tracks));
  });
}

/** Back from a Music screen: where the person came from, or, with nowhere to go back to (a link), the library. */
export function leave(): void {
  if (router.canGoBack()) router.back();
  else router.replace("/music");
}

export function Bar({ title, right, front = false }: { title: string; right?: ReactNode; front?: boolean }) {
  useLanguageUpdates();
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.bar, { paddingTop: insets.top + 6 }]}>
      <View style={styles.side}>
        {front ? null : <GlassIconButton symbol="chevron.backward" fallback="arrow_back" label={t`Back`} onPress={leave} raised />}
      </View>
      <View style={styles.titles} accessibilityRole="header">
        <Text variant="headline" align="center" numberOfLines={1}>
          {title}
        </Text>
      </View>
      <View style={[styles.side, styles.sideEnd]}>{right}</View>
    </View>
  );
}

/** A round control on the screen's own ground: a glyph and the word a screen reader says. */
export function Control({
  symbol,
  fallback,
  label,
  onPress,
  size = 44,
  glyph = 22,
  tone = "primary",
  disabled = false,
  testID,
  selected,
}: {
  symbol: string;
  fallback: string;
  label: string;
  onPress: () => void;
  size?: number;
  glyph?: number;
  tone?: "primary" | "secondary" | "accent";
  disabled?: boolean;
  testID?: string;
  selected?: boolean;
}) {
  const { colors } = useTheme();
  const tint = disabled ? colors.text.disabled : tone === "accent" ? colors.accent.solid : tone === "secondary" ? colors.text.secondary : colors.text.primary;
  return (
    <PressableScale
      onPress={onPress}
      disabled={disabled}
      pressScale="pressSmall"
      haptic="select"
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={selected === undefined ? undefined : { selected }}
      testID={testID}
      style={{ width: size, height: size, borderRadius: radius.full, alignItems: "center", justifyContent: "center" }}
    >
      <SymbolView name={sym(symbol, fallback)} size={glyph} tintColor={tint} />
    </PressableScale>
  );
}

export function Heart({ on, onPress, size = 44 }: { on: boolean; onPress: () => void; size?: number }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <PressableScale
      onPress={onPress}
      pressScale="pressSmall"
      haptic="select"
      accessibilityRole="button"
      accessibilityLabel={on ? t`Take out of Favourites` : t`Add to Favourites`}
      accessibilityState={{ selected: on }}
      style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}
    >
      <SymbolView
        name={sym(on ? "heart.fill" : "heart", on ? "favorite" : "favorite_border")}
        size={20}
        tintColor={on ? colors.accent.solid : colors.text.tertiary}
      />
    </PressableScale>
  );
}

/** A cover: the picture when there is one, else a soft colour from the title, so a long list reads as songs and not as a column of the same square. */
export function Art({ title, uri, size = 44, round = radius.tile }: { title: string; uri?: string | undefined; size?: number; round?: number }) {
  const { isDark } = useTheme();
  if (uri !== undefined) {
    return <Image source={{ uri }} contentFit="cover" transition={0} style={{ width: size, height: size, borderRadius: round }} />;
  }
  let hash = 0;
  for (const ch of title) hash = (hash * 31 + (ch.codePointAt(0) ?? 0)) % 360;
  const [a, b] = isDark ? [`hsl(${hash}, 32%, 30%)`, `hsl(${(hash + 40) % 360}, 36%, 20%)`] : [`hsl(${hash}, 55%, 78%)`, `hsl(${(hash + 40) % 360}, 60%, 68%)`];
  return (
    <LinearGradient
      colors={[a, b]}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={{ width: size, height: size, borderRadius: round, alignItems: "center", justifyContent: "center" }}
    >
      <SymbolView name={sym("music.note", "music_note")} size={Math.round(size * 0.4)} tintColor={isDark ? "rgba(255,255,255,.6)" : "rgba(255,255,255,.92)"} />
    </LinearGradient>
  );
}

/** A song's cover: the one its file holds, once this device has it. An album's is the first of its songs' that has one. */
export function SongArt({ song, title = song?.title ?? "", ...shape }: { song: MusicTrack | undefined; title?: string; size?: number; round?: number }) {
  return <Art title={title} uri={useCover(song)} {...shape} />;
}

export function SongRow({
  song,
  playing = false,
  onPress,
  onMore,
  onHeart,
  number,
  showArtist = true,
}: {
  song: MusicTrack;
  playing?: boolean;
  onPress: () => void;
  onMore?: () => void;
  onHeart?: () => void;
  /** A track number in place of the cover, as an album lists its songs. */
  number?: number;
  showArtist?: boolean;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const artist = songArtist(song, useMadeBy(), unknownArtist());
  const take = useTakeLabel(song);
  const length = clock(song.durationMs);
  return (
    <View style={styles.row}>
      <PressableScale
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={[song.title, take, artist].filter((part) => part !== undefined && part !== "").join(", ")}
        containerStyle={styles.rowMain}
        style={styles.rowMain}
      >
        {number === undefined ? (
          <SongArt song={song} />
        ) : (
          <View style={styles.number}>
            {playing ? (
              <SymbolView name={sym("waveform", "graphic_eq")} size={16} tintColor={colors.accent.solid} />
            ) : (
              <Text variant="subheadline" color="tertiary">
                {number}
              </Text>
            )}
          </View>
        )}
        <View style={styles.words}>
          <Text variant="body" numberOfLines={1} style={playing ? { color: colors.accent.text } : undefined}>
            {song.title}
          </Text>
          {subline(take, showArtist ? artist : undefined) === "" ? null : (
            <Text variant="footnote" color="secondary" numberOfLines={1}>
              {subline(take, showArtist ? artist : undefined)}
            </Text>
          )}
        </View>
        {length === "" ? null : (
          <Text variant="footnote" color="tertiary" style={styles.length}>
            {length}
          </Text>
        )}
      </PressableScale>
      {onHeart ? <Heart on={song.favourite} onPress={onHeart} size={40} /> : null}
      {onMore ? (
        <Control symbol="ellipsis" fallback="more_horiz" label={t`More about ${song.title}`} onPress={onMore} size={40} glyph={18} tone="secondary" />
      ) : null}
    </View>
  );
}

export function SectionTitle({ children, right }: { children: string; right?: ReactNode }) {
  return (
    <View style={styles.section}>
      <Text variant="title.3" accessibilityRole="header">
        {children}
      </Text>
      {right}
    </View>
  );
}

/** Nothing here yet: one line and the one or two things to do about it. */
export function Empty({ line, actions }: { line: string; actions?: readonly { label: string; onPress: () => void; primary?: boolean }[] }) {
  useLanguageUpdates();
  return (
    <View style={styles.empty} testID="music-empty">
      <View style={styles.emptyArt}>
        <Art title={line} size={96} round={radius.card} />
      </View>
      <Text variant="body" color="secondary" align="center" style={styles.emptyLine}>
        {line}
      </Text>
      <View style={styles.emptyActions}>
        {actions?.map((action) => (
          <Button key={action.label} label={action.label} onPress={action.onPress} variant={action.primary ? "ink" : "secondary"} />
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: "row", alignItems: "center", paddingHorizontal: layout.gutter.compact, paddingBottom: 8, minHeight: 56 },
  side: { width: 88, flexDirection: "row", alignItems: "center" },
  sideEnd: { justifyContent: "flex-end", gap: 4 },
  titles: { flex: 1, alignItems: "center" },
  row: { flexDirection: "row", alignItems: "center", minHeight: 60 },
  rowMain: { flex: 1, flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 8, minHeight: 60 },
  number: { width: 44, alignItems: "center", justifyContent: "center" },
  words: { flex: 1, minWidth: 0 },
  length: { minWidth: 40, textAlign: "right" },
  section: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingTop: 24, paddingBottom: 8 },
  empty: { alignItems: "center", paddingTop: 64, paddingHorizontal: 24, gap: 16 },
  emptyArt: { marginBottom: 8 },
  emptyLine: { maxWidth: 320 },
  emptyActions: { flexDirection: "row", gap: 12, flexWrap: "wrap", justifyContent: "center", marginTop: 8 },
});
