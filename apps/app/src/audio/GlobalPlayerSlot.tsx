/**
 * The global player: one dock over every route while something is held by the audio session, wherever it started (Music, a chat card, Drive). Its row is
 * the cover, the title, where it came from and how far it is, play or pause, and close; a tap on the words opens a card with the scrubber, previous and
 * next and the way back to the source. On Chat the same dock is part of the composer's stack (`ChatAudioDock`), so this slot stays out of Chat.
 */
import { t } from "@lingui/core/macro";
import { router, usePathname } from "expo-router";
import { useState } from "react";
import { type LayoutChangeEvent, Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { layout, nav, radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/updates";
import { PageFrame } from "@/nav/frame";
import { Button, PressableScale, Text } from "@/ui";
import { dockOwnedElsewhere, dockShown, shareOf, timeLine } from "./dock-model";
import { Cover, DockControl } from "./dock-parts";
import { originApp, originHref, useAudioNow } from "./now-playing";
import { audioSession } from "./session";

const sourceWord = (app: "music" | "chat" | "drive" | "pod"): string =>
  app === "chat" ? t`Chat` : app === "drive" ? t`Drive` : app === "pod" ? t`App` : t`Music`;

/** How far above the screen's foot the tab bar's top is on a phone: where the dock floats. */
const barClearance = (bottomInset: number): number => bottomInset + nav.bar + nav.side + 12;

/** The dock itself, in the flow: placed by whoever draws it (the slot over the bar, or Chat's composer). `fused` squares the foot where the composer joins it. */
export function AudioDock({ fused = false }: { fused?: boolean }) {
  useLanguageUpdates();
  const { colors, elevation } = useTheme();
  const { width } = useWindowDimensions();
  const state = useAudioNow((s) => s.state);
  const [open, setOpen] = useState(false);
  if (!dockShown(state)) {
    return null;
  }
  const item = state.current;
  const app = originApp(item);
  const playing = state.status === "playing" || state.status === "loading";
  const share = shareOf(state.positionMs, item.durationMs);
  const words = app === "music" && item.artist !== "" ? item.artist : sourceWord(app);
  const line = state.needsApp ? t`Open Sylo to keep listening` : `${words} · ${timeLine(state.positionMs, item.durationMs, width)}`;
  const session = audioSession;
  const surface = { backgroundColor: colors.bg.surfaceRaised, borderColor: colors.border.subtle, boxShadow: fused ? undefined : elevation.pill };
  return (
    <View style={[styles.dock, surface, fused ? styles.fused : null]} testID="audio-dock">
      <View style={styles.row}>
        <PressableScale
          onPress={() => setOpen((on) => !on)}
          accessibilityRole="button"
          accessibilityLabel={open ? t`Hide the player controls` : t`Show the player controls`}
          accessibilityState={{ expanded: open }}
          containerStyle={styles.words}
          style={styles.wordsRow}
          testID="audio-dock-open"
        >
          <Cover title={item.title} uri={state.artwork} />
          <View style={styles.text}>
            <Text variant="subheadline.strong" numberOfLines={1}>
              {item.title}
            </Text>
            <Text variant="footnote" color="secondary" numberOfLines={1} testID="audio-dock-line">
              {line}
            </Text>
          </View>
        </PressableScale>
        <DockControl
          symbol={playing ? "pause.fill" : "play.fill"}
          fallback={playing ? "pause" : "play_arrow"}
          label={playing ? t`Pause` : t`Play`}
          onPress={() => session().toggle()}
          testID="audio-dock-toggle"
        />
        <View style={[styles.rule, { backgroundColor: colors.border.subtle }]} />
        <DockControl
          symbol="xmark"
          fallback="close"
          label={t`Close the player`}
          tone="secondary"
          glyph={18}
          onPress={() => session().clear()}
          testID="audio-dock-close"
        />
      </View>
      {open ? (
        <View style={styles.card} testID="audio-dock-card">
          <Scrubber share={share} positionMs={state.positionMs} durationMs={item.durationMs} label={item.title} onSeek={(ms) => session().seek(ms)} />
          <View style={styles.transport}>
            <DockControl symbol="backward.fill" fallback="skip_previous" label={t`Previous`} onPress={() => session().previous()} />
            <DockControl
              symbol={playing ? "pause.fill" : "play.fill"}
              fallback={playing ? "pause" : "play_arrow"}
              label={playing ? t`Pause` : t`Play`}
              onPress={() => session().toggle()}
              size={52}
              glyph={28}
            />
            <DockControl symbol="forward.fill" fallback="skip_next" label={t`Next`} onPress={() => session().next()} />
          </View>
          <Button
            variant="soft"
            label={app === "music" ? t`Open the player` : t`Go to ${sourceWord(app)}`}
            onPress={() => {
              setOpen(false);
              router.push(originHref(item) as never);
            }}
          />
        </View>
      ) : null}
      <View pointerEvents="none" style={[styles.progress, { backgroundColor: colors.accent.solid, width: `${share * 100}%` }]} />
    </View>
  );
}

export function Scrubber({
  share,
  positionMs,
  durationMs,
  label,
  onSeek,
}: {
  share: number;
  positionMs: number;
  durationMs: number;
  label: string;
  onSeek: (ms: number) => void;
}) {
  const { colors } = useTheme();
  const [width, setWidth] = useState(0);
  return (
    <View>
      <Pressable
        accessibilityRole="adjustable"
        accessibilityLabel={t`Position in ${label}`}
        accessibilityValue={{ min: 0, max: Math.round(durationMs / 1000), now: Math.round(positionMs / 1000) }}
        onLayout={(event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width)}
        onPress={(event) => {
          if (width > 0 && durationMs > 0) {
            onSeek((Math.max(0, Math.min(event.nativeEvent.locationX, width)) / width) * durationMs);
          }
        }}
        hitSlop={12}
        style={[styles.track, { backgroundColor: colors.bg.muted }]}
        testID="audio-dock-scrub"
      >
        <View style={{ height: 6, borderRadius: 3, width: `${share * 100}%`, backgroundColor: colors.accent.solid }} />
      </Pressable>
      <View style={styles.times}>
        <Text variant="footnote" color="secondary">
          {timeLine(positionMs, 0, 0)}
        </Text>
        <Text variant="footnote" color="secondary">
          {timeLine(durationMs, 0, 0)}
        </Text>
      </View>
    </View>
  );
}

/** The dock over every route but Music's Now Playing and Chat: above the tab bar on a phone, at the foot of the content beside the rail on a wide window. */
export function GlobalPlayerSlot() {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const pathname = usePathname();
  const shown = useAudioNow((s) => dockShown(s.state));
  if (!shown || dockOwnedElsewhere(pathname)) {
    return null;
  }
  const wide = width >= layout.breakpoints.expanded;
  return (
    <View pointerEvents="box-none" style={[styles.wrap, { bottom: wide ? 16 : barClearance(insets.bottom) }]}>
      <PageFrame>
        <AudioDock />
      </PageFrame>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: "absolute", left: 0, right: 0, paddingHorizontal: nav.side },
  dock: { width: "100%", borderRadius: radius.card, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  fused: { borderBottomLeftRadius: 6, borderBottomRightRadius: 6, borderBottomWidth: 0 },
  row: { flexDirection: "row", alignItems: "center", paddingRight: 4, paddingLeft: 8, paddingVertical: 8 },
  words: { flex: 1, minWidth: 0 },
  wordsRow: { flex: 1, flexDirection: "row", alignItems: "center", gap: 12, minWidth: 0 },
  text: { flex: 1, minWidth: 0 },
  rule: { width: StyleSheet.hairlineWidth, height: 24, marginHorizontal: 6 },
  card: { gap: 12, paddingHorizontal: 16, paddingBottom: 16, paddingTop: 4 },
  track: { height: 6, borderRadius: 3, overflow: "hidden", marginTop: 8 },
  times: { flexDirection: "row", justifyContent: "space-between", marginTop: 6 },
  transport: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 24 },
  progress: { position: "absolute", left: 0, bottom: 0, height: 2 },
});
