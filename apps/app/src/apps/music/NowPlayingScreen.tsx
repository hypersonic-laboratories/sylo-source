/**
 * Now Playing: the cover, the song, its heart, the scrubber, previous / play / next with shuffle and repeat, and what is queued. The mini-player opens it.
 *
 *   ┌──────────────────────────────┐
 *   │            [ cover ]         │
 *   │ Title                      ♡ │
 *   │ Artist                       │
 *   │ ───────●─────────  1:02 3:07 │
 *   │   ⇄    ⏮    ⏯    ⏭    ⟳    │
 *   │ Up next …                    │
 *   └──────────────────────────────┘
 */
import { t } from "@lingui/core/macro";
import { router } from "expo-router";
import { useState } from "react";
import { type LayoutChangeEvent, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { RepeatMode } from "@/audio/types";
import { layout, radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/updates";
import { PageFrame } from "@/nav/frame";
import { Button, Text } from "@/ui";
import { music, useMusic } from "./data/store";
import { musicEngine } from "./engine";
import { nowPlayingFoot } from "./MiniPlayer";
import { clock, subline } from "./model";
import { Art, Bar, Control, Heart, SongArt, useTakeLabelOf } from "./parts";
import { usePlayer } from "./play";

const NEXT_REPEAT: Record<RepeatMode, RepeatMode> = { off: "all", all: "one", one: "off" };

export function NowPlayingScreen() {
  useLanguageUpdates();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const state = usePlayer((s) => s.state);
  const queue = usePlayer((s) => s.queue);
  const song = useMusic((s) => (state?.current ? s.tracks[state.current.id] : undefined));
  const take = useTakeLabelOf(state?.current?.id);
  const wide = useWindowDimensions().width >= layout.breakpoints.expanded;
  const [width, setWidth] = useState(0);
  const [drag, setDrag] = useState<number | undefined>(undefined);
  const track = state?.current;
  if (!track || !state) {
    return (
      <View style={styles.fill}>
        <Bar title={t`Now playing`} />
        <View style={styles.quiet}>
          <Text variant="body" color="secondary" align="center">
            {t`Nothing is playing.`}
          </Text>
          <Button label={t`Back to your music`} variant="secondary" onPress={() => router.back()} />
        </View>
      </View>
    );
  }
  const engine = musicEngine();
  const playing = state.status === "playing" || state.status === "loading";
  const share =
    drag !== undefined && width > 0 ? Math.max(0, Math.min(1, drag / width)) : track.durationMs > 0 ? Math.min(1, state.positionMs / track.durationMs) : 0;
  const repeatWord = state.repeat === "off" ? t`Repeat off` : state.repeat === "all" ? t`Repeat all` : t`Repeat one`;
  const seek = (x: number) => {
    if (width > 0 && track.durationMs > 0) engine.seek(Math.round(Math.max(0, Math.min(1, x / width)) * track.durationMs));
  };
  return (
    <View style={styles.fill}>
      <Bar title={t`Now playing`} />
      <ScrollView
        contentContainerStyle={{ paddingBottom: nowPlayingFoot(insets.bottom, wide), paddingHorizontal: layout.gutter.compact }}
        showsVerticalScrollIndicator={false}
      >
        <PageFrame>
          <View style={styles.art}>
            <Art title={track.title} uri={state.artwork} size={280} round={radius.panel} />
          </View>
          <View style={styles.head}>
            <View style={styles.words}>
              <Text variant="title.2" numberOfLines={2}>
                {track.title}
              </Text>
              <Text variant="body" color="secondary" numberOfLines={1}>
                {subline(take, track.artist)}
              </Text>
            </View>
            {song ? <Heart on={song.favourite} onPress={() => void music.favourite(song.id, !song.favourite)} /> : null}
          </View>
          <View
            onStartShouldSetResponder={() => true}
            onResponderGrant={(event) => setDrag(event.nativeEvent.locationX)}
            onResponderMove={(event) => setDrag(event.nativeEvent.locationX)}
            onResponderRelease={(event) => {
              seek(event.nativeEvent.locationX);
              setDrag(undefined);
            }}
            onResponderTerminate={() => setDrag(undefined)}
            accessible
            accessibilityRole="adjustable"
            accessibilityLabel={t`Position`}
            accessibilityValue={{ text: `${clock(state.positionMs)} / ${clock(track.durationMs)}` }}
            style={styles.scrub}
          >
            <View
              onLayout={(event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width)}
              style={[styles.track, { backgroundColor: colors.border.default }]}
            >
              <View style={[styles.done, { backgroundColor: colors.text.primary, width: `${share * 100}%` }]} />
            </View>
          </View>
          <View style={styles.times}>
            <Text variant="caption" color="tertiary">
              {clock(state.positionMs)}
            </Text>
            <Text variant="caption" color="tertiary">
              {clock(track.durationMs)}
            </Text>
          </View>
          <View style={styles.controls}>
            <Control
              symbol="shuffle"
              fallback="shuffle"
              label={state.shuffle ? t`Shuffle on` : t`Shuffle off`}
              onPress={() => engine.setShuffle(!state.shuffle)}
              tone={state.shuffle ? "accent" : "secondary"}
              selected={state.shuffle}
            />
            <Control symbol="backward.fill" fallback="skip_previous" label={t`Previous song`} onPress={() => engine.previous()} size={56} glyph={28} />
            <Control
              symbol={playing ? "pause.circle.fill" : "play.circle.fill"}
              fallback={playing ? "pause_circle" : "play_circle"}
              label={playing ? t`Pause` : t`Play`}
              onPress={() => engine.toggle()}
              size={72}
              glyph={64}
            />
            <Control symbol="forward.fill" fallback="skip_next" label={t`Next song`} onPress={() => engine.next()} size={56} glyph={28} />
            <Control
              symbol={state.repeat === "one" ? "repeat.1" : "repeat"}
              fallback={state.repeat === "one" ? "repeat_one" : "repeat"}
              label={repeatWord}
              onPress={() => engine.setRepeat(NEXT_REPEAT[state.repeat])}
              tone={state.repeat === "off" ? "secondary" : "accent"}
              selected={state.repeat !== "off"}
            />
          </View>
          {state.needsApp ? (
            <Text variant="footnote" color="secondary" align="center">
              {t`Open Sylo to keep listening`}
            </Text>
          ) : null}
          <View style={styles.queueHead}>
            <Text variant="title.3" accessibilityRole="header">
              {t`Queue`}
            </Text>
            <Button label={t`Clear`} variant="ghost" size="compact" onPress={() => engine.clear()} />
          </View>
          {queue.map((item, index) => (
            <QueuedRow key={`${item.id}:${index}`} item={item} current={item.id === track.id && index === 0} accent={colors.accent.text} />
          ))}
        </PageFrame>
      </ScrollView>
    </View>
  );
}

/** One queued song: its cover, title, and the take label before the artist, as the player's line says it. */
function QueuedRow({ item, current, accent }: { item: { id: string; title: string; artist: string }; current: boolean; accent: string }) {
  const take = useTakeLabelOf(item.id);
  const song = useMusic((s) => s.tracks[item.id]);
  return (
    <View style={styles.queued}>
      <SongArt song={song} title={item.title} size={36} />
      <View style={styles.words}>
        <Text variant="subheadline" numberOfLines={1} style={current ? { color: accent } : undefined}>
          {item.title}
        </Text>
        <Text variant="caption" color="secondary" numberOfLines={1}>
          {subline(take, item.artist)}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  quiet: { alignItems: "center", gap: 16, paddingTop: 80 },
  art: { alignItems: "center", paddingTop: 8, paddingBottom: 24 },
  head: { flexDirection: "row", alignItems: "center", gap: 8 },
  words: { flex: 1, minWidth: 0 },
  scrub: { height: 28, justifyContent: "center", marginTop: 12 },
  track: { height: 4, borderRadius: 2, overflow: "hidden" },
  done: { height: 4, borderRadius: 2 },
  times: { flexDirection: "row", justifyContent: "space-between" },
  controls: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingVertical: 12 },
  queueHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingTop: 24 },
  queued: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 48 },
});
