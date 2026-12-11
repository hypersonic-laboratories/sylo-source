/**
 * A task's tile in the grid at the top of Computers: its page as a picture, then the task, how it stands, and where it runs.
 *
 *   ┌────────────┐
 *   │   still    │   Hold seat on UA 837
 *   │ [Needs you]│   ● Needs you
 *   └────────────┘   ☁ Dex’s Browser
 *
 * - The picture is the latest still the box sent (taskThumbs.ts, StillImage.tsx: decorative, the text below says everything), drawn from the top of the
 *   page. While one is on its way the tile wears the bones of a browser page with the light across them, for a few seconds only (STILL_WAIT_MS); then,
 *   and for a task in the person's own Chrome, which has no still, it settles on its place (the cloud, or Chrome's mark) and "Tap to watch". Never a
 *   site's name or letter: nothing here is drawn from a page the phone has not seen.
 * - A task that needs the person has the light around it and "Needs you" on the picture, over the last still taken before it handed them the browser
 *   (the box takes none of a page they may be typing on), so it says so at a glance and is never faded as if it had gone stale. One that handed the
 *   browser over before it ever had a still (a site that needed a sign-in at once) has no page to show: its picture is a plain "Needs you" with a hand,
 *   under the same light, so it reads as asking, never as a blank that failed to load. It comes from the same word the chat's card says (browserRows.ts).
 * - One accessibility element: title, how it stands, where it runs and the site. It opens the task's live view (the caller's `onPress`).
 */

import { Trans } from "@lingui/react/macro";
import { SymbolView } from "expo-symbols";
import { memo, type ReactNode, useEffect, useRef } from "react";
import { StyleSheet, View } from "react-native";
import { radius, useTheme } from "@/design";
import { Beam } from "@/fx";
import { PressableScale, Skeleton, SkeletonBlock, Text } from "@/ui";
import { pageBone, previewLoadingLabel } from "@/ui/bones";
import type { TaskRow } from "./browserRows";
import { ChromeMark } from "./ChromeMark";
import { type Place, pausedStill, placeLine, sameTile, type TileFace, type TileTone, tileFace, toneOf, toneWord } from "./computers";
import { StillImage } from "./StillImage";
import { STILL_WAIT_MS, useElapsed } from "./useElapsed";

/** The light's own width around a picture, kept on every tile so a state change never moves its neighbours. */
const RING = 2;
const THUMB_RADIUS = 16;
/** The picture's shape: a window's top, as tall as it is wide and a quarter again. */
const THUMB_ASPECT = 4 / 5;
/** How long a finger stays down before it counts as meaning to open the tile: a scroll across tiles never does. */
export const HOLD_MS = 180;
/** The text on the amber chip: dark in both themes, which holds 9:1 on the amber of either. */
const ON_AMBER = "#1B1303";

type TaskTileProps = {
  row: TaskRow;
  place: Place;
  /** The whole tile's width: the grid's column. */
  width: number;
  uri?: string;
  stale?: boolean;
  /** A still is on its way (the cloud box sends one): the bones carry the light, for a few seconds. */
  loading?: boolean;
  /** Opens the task. One function for every tile (it is handed the row), so a tile is not redrawn for a new closure. */
  onPress: (row: TaskRow) => void;
  /** The finger has stayed down for a moment (not a scroll passing over): the view the press is about to open can be asked for now. Also one function for all. */
  onHold?: (row: TaskRow) => void;
  hint: string;
};

/** Drawn again only when something it shows has changed (computers.ts `sameTile`): not for each chat update or the minute passing. */
export const TaskTile = memo(TaskTileView, (a, b) => {
  return (
    sameTile(a, b) &&
    a.width === b.width &&
    a.uri === b.uri &&
    a.stale === b.stale &&
    a.loading === b.loading &&
    a.onPress === b.onPress &&
    a.onHold === b.onHold &&
    a.hint === b.hint
  );
});

function TaskTileView({ row, place, width, uri, stale, loading = false, onPress, onHold, hint }: TaskTileProps) {
  const { colors, elevation } = useTheme();
  const tone = toneOf(row);
  // (the row says whose hold it is: the run names the screen, core/browser/holder.ts)
  const word = toneWord(tone, row.elsewhere === true);
  const face = tileFace({ uri, loading, waited: useElapsed(loading && uri === undefined, STILL_WAIT_MS), needs: tone === "needs" });
  const holding = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const letGo = () => {
    clearTimeout(holding.current);
    holding.current = undefined;
  };
  useEffect(() => letGo, []);
  return (
    <PressableScale
      onPress={() => onPress(row)}
      onPressIn={() => {
        letGo();
        if (onHold !== undefined) {
          holding.current = setTimeout(() => onHold(row), HOLD_MS);
        }
      }}
      onPressOut={letGo}
      accessibilityRole="button"
      accessibilityLabel={[row.title, word, placeLine(place, row.site), place.kind === "cloud" ? row.site : undefined].filter(Boolean).join(". ")}
      accessibilityHint={hint}
      pressScale="pressLarge"
      style={{ width }}
    >
      <Beam variant="ring" active={tone === "needs"} moving={false} radius={THUMB_RADIUS + RING} stroke={RING} style={styles.ring}>
        <View style={[styles.thumb, { backgroundColor: colors.bg.sunken, boxShadow: elevation.thumb }]}>
          {uri !== undefined ? <StillImage uri={uri} stale={stale === true && !pausedStill(row)} /> : <Resting place={place} face={face} />}
          {/* with no picture the tile itself says it (Resting): the chip rides on a picture or the bones */}
          {tone === "needs" && face !== "needs" ? <NeedsChip /> : null}
        </View>
      </Beam>
      <Text variant="footnote" numberOfLines={2} wholeWords style={styles.title}>
        {row.title}
      </Text>
      <View style={styles.line}>
        <Dot tone={tone} />
        <Text
          variant="caption"
          color={tone === "needs" ? "warning" : "secondary"}
          numberOfLines={1}
          style={[styles.word, tone === "needs" ? styles.needs : undefined]}
        >
          {word}
        </Text>
      </View>
      <View style={styles.line}>
        <PlaceMark place={place} size={12} />
        <Text variant="caption" color="secondary" numberOfLines={1} style={styles.word}>
          {placeLine(place, row.site)}
        </Text>
      </View>
    </PressableScale>
  );
}

/** "Needs you" on the picture itself: amber, solid, so it reads over any page. */
function NeedsChip() {
  const { colors } = useTheme();
  return (
    <View style={[styles.chip, { backgroundColor: colors.status.warningSolid }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <SymbolView name={{ ios: "hand.raised.fill", android: "back_hand", web: "back_hand" }} size={11} weight="semibold" tintColor={ON_AMBER} />
      <Text variant="caption" style={[styles.chipText, { color: ON_AMBER }]}>
        <Trans>Needs you</Trans>
      </Text>
    </View>
  );
}

/** The mark of where a task runs: the cloud, Chrome's own, or a plain globe while its run has not said which. */
export function PlaceMark({ place, size }: { place: Place; size: number }) {
  const { colors } = useTheme();
  if (place.kind === "chrome") return <ChromeMark size={size} />;
  const symbol = place.kind === "cloud" ? "cloud" : "language";
  return (
    <SymbolView
      name={{ ios: place.kind === "cloud" ? "cloud" : "globe", android: symbol, web: symbol }}
      size={size}
      weight="regular"
      tintColor={colors.text.secondary}
    />
  );
}

/** A browser page's bones: its address bar, a picture, three lines. */
function PageBones({ block }: { block: (props: { width?: `${number}%`; height: number; radius?: number }) => ReactNode }) {
  return (
    <View style={styles.bones}>
      {block({ width: "100%", height: 14, radius: 7 })}
      {block({ width: "100%", height: 64, radius: 10 })}
      {block({ width: "86%", height: 8, radius: 4 })}
      {block({ width: "100%", height: 8, radius: 4 })}
      {block({ width: "62%", height: 8, radius: 4 })}
      {block({ width: "100%", height: 30, radius: 10 })}
    </View>
  );
}

/**
 * What stands in the picture with no still: the bones with the one light while a still is coming, and only for a few seconds; after that, and where none
 * will come, the place the task runs and a way in, so the tile reads as finished, never as a page that did not load.
 */
function Resting({ place, face }: { place: Place; face: TileFace }) {
  const theme = useTheme();
  if (face === "needs") return <NeedsYouFace />;
  if (face === "bones") {
    return (
      <Skeleton
        loading
        label={previewLoadingLabel()}
        tone="page"
        delay={0}
        style={styles.fill}
        bones={<PageBones block={(props) => <SkeletonBlock {...props} />} />}
      >
        {null}
      </Skeleton>
    );
  }
  return (
    <View style={[styles.fill, styles.place]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <View style={[styles.placeMark, { backgroundColor: pageBone(theme) }]}>
        <PlaceMark place={place} size={22} />
      </View>
      <Text variant="caption" color="secondary">
        <Trans>Tap to watch</Trans>
      </Text>
    </View>
  );
}

/** The picture of a task that needs the person and has no page to show yet: an amber hand, "Needs you", and the way in. */
function NeedsYouFace() {
  const { colors } = useTheme();
  return (
    <View style={[styles.fill, styles.place]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <View style={[styles.placeMark, { backgroundColor: colors.status.warningSolid }]}>
        <SymbolView name={{ ios: "hand.raised.fill", android: "back_hand", web: "back_hand" }} size={22} weight="semibold" tintColor={ON_AMBER} />
      </View>
      <Text variant="footnote" color="warning" style={styles.chipText}>
        <Trans>Needs you</Trans>
      </Text>
      <Text variant="caption" color="secondary">
        <Trans>Tap to help</Trans>
      </Text>
    </View>
  );
}

function Dot({ tone }: { tone: TileTone }) {
  const { colors } = useTheme();
  const fill = tone === "needs" ? colors.status.warningSolid : tone === "yours" ? colors.accent.solid : colors.status.successSolid;
  return <View style={[styles.dot, { backgroundColor: fill }]} />;
}

const styles = StyleSheet.create({
  ring: { padding: RING },
  thumb: { width: "100%", aspectRatio: THUMB_ASPECT, borderRadius: THUMB_RADIUS, overflow: "hidden" },
  fill: { flex: 1 },
  bones: { gap: 10, padding: 12 },
  place: { alignItems: "center", justifyContent: "center", gap: 8 },
  placeMark: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
  chip: {
    position: "absolute",
    left: 8,
    bottom: 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: radius.full,
  },
  chipText: { fontWeight: "600" },
  title: { fontWeight: "500", marginTop: 4, paddingHorizontal: RING },
  line: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: RING, marginTop: 3 },
  word: { flexShrink: 1 },
  needs: { fontWeight: "500" },
  dot: { width: 8, height: 8, borderRadius: radius.full },
});
