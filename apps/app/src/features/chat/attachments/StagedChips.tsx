/**
 * The chips over the composer's field: one for each attachment staged. A picture is its own small picture, a file is its kind and name. Each
 * says where it is: Queued (waiting its turn), a percent while it goes up, nothing once it is Ready (the picture or the name stands alone), or Retry when it failed, with the reason in
 * a line under the row for each failed chip (every failed chip shows its own reason, short on the chip). A failed chip is never sent, and does not
 * stop the rest from going. The x takes it away (and stops its upload). Send takes the chips that did not fail with the message at once, whatever is still going up.
 *
 * Each chip draws its own progress bar while it goes up (progress.ts). Pressing a chip opens what it holds: a picture full screen among the other
 * staged pictures (pull down to close, pinch to zoom), a file in its preview (preview/FilePreview.tsx); a failed chip tries again.
 */

import { t } from "@lingui/core/macro";
import { Image } from "expo-image";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useTheme, withAlpha } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PictureRim, PressableScale, Text } from "@/ui";
import { LocalLightbox } from "./Lightbox";
import { failureWords, kindGlyph, kindName, kindWord, retryable, shortFailureWords } from "./limits";
import { clear, useNote } from "./notes";
import { FilePreview } from "./preview/FilePreview";
import { barOf, barValue } from "./progress";
import type { Chip } from "./staging";
import { staging, useStaged } from "./state";
import { chipRowRests, type Pressed, pressOf } from "./viewer";

const TILE = 60;
/** A staged tile's corner (its rim follows it). */
const TILE_R = 14;
const FILE_W = 164;

/** What a chip says of itself, in a word or a number. */
export function stateWords(chip: Pick<Chip, "phase" | "percent">): string {
  switch (chip.phase) {
    case "queued":
      return t`Queued`;
    case "uploading":
      return `${chip.percent}%`;
    case "ready":
      return t`Ready`;
    default:
      return t`Retry`;
  }
}

/** What a screen reader says of a chip. */
export function chipLabel(chip: Chip): string {
  const what = chip.kind === "image" ? t`Photo` : kindName(kindWord(chip.name, chip.mime));
  switch (chip.phase) {
    case "queued":
      return t`${what}, ${{ name: chip.name }}, waiting to upload`;
    case "uploading":
      return t`${what}, ${{ name: chip.name }}, uploading, ${{ percent: chip.percent }} percent`;
    case "ready":
      return `${what}, ${chip.name}, ready`;
    default:
      return `${what}, ${chip.name}, failed. ${failureWords(chip.failure ?? "refused")}${retryable(chip.failure ?? "refused") ? t` Double tap to try again.` : ""}`;
  }
}

export function StagedChips() {
  useLanguageUpdates();
  const { chips } = useStaged();
  const note = useNote();
  const failed = chips.filter((chip) => chip.phase === "failed");
  const [viewing, setViewing] = useState<Pressed | undefined>(undefined);
  const press = (id: string) => {
    const pressed = pressOf(chips, id);
    if (pressed.open === "retry") staging.retry(id);
    else if (pressed.open !== "nothing") setViewing(pressed);
  };
  // a chip added (or a failure shown) at the far end comes into view, so its x is whole, not clipped by the row's edge
  const row = useRef<ScrollView>(null);
  const held = useRef(0);
  // the row is gone with its last chip: the next to come starts a row again
  useEffect(() => {
    if (chips.length === 0) held.current = 0;
  }, [chips.length]);
  if (chips.length === 0 && note === undefined) return null;
  return (
    <View style={styles.strip}>
      {chips.length > 0 ? (
        <ScrollView
          ref={row}
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.row}
          keyboardShouldPersistTaps="handled"
          onContentSizeChange={() => {
            // a row that comes up with chips starts at the first (a phone's width holds only some), not at the far end
            const rests = chipRowRests(held.current, chips.length);
            if (rests === "end") row.current?.scrollToEnd({ animated: true });
            else if (rests === "start") row.current?.scrollTo({ x: 0, animated: false });
            held.current = chips.length;
          }}
        >
          {chips.map((chip) => (
            <ChipView key={chip.id} chip={chip} onPress={() => press(chip.id)} />
          ))}
        </ScrollView>
      ) : null}
      {viewing?.open === "pictures" ? <LocalLightbox pictures={viewing.pictures} startId={viewing.startId} onClose={() => setViewing(undefined)} /> : null}
      {viewing?.open === "file" ? (
        <FilePreview
          file={{ name: viewing.chip.name, mime: viewing.chip.mime, size: viewing.chip.size, source: viewing.chip.source }}
          onClose={() => setViewing(undefined)}
        />
      ) : null}
      {failed.map((chip) => (
        <Text key={chip.id} variant="footnote" color="danger" style={styles.line} numberOfLines={2} accessibilityLiveRegion="polite">
          {chip.name}: {failureWords(chip.failure ?? "refused")}
        </Text>
      ))}
      {note !== undefined ? <NoteLine words={note} /> : null}
    </View>
  );
}

function NoteLine({ words }: { words: string }) {
  useLanguageUpdates();
  return (
    <PressableScale onPress={clear} accessibilityLabel={t`${words} Dismiss`} containerStyle={styles.line}>
      <Text variant="footnote" color="secondary">
        {words}
      </Text>
    </PressableScale>
  );
}

function ChipView({ chip, onPress }: { chip: Chip; onPress: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const canRetry = chip.phase === "failed" && retryable(chip.failure ?? "refused");
  const image = chip.kind === "image";
  const scrim = chip.phase === "failed" ? withAlpha(colors.status.dangerSolid, 0.78) : chip.phase === "ready" ? "transparent" : "rgba(0,0,0,.42)";
  const failedWords = shortFailureWords(chip.failure ?? "refused");
  const bar = barOf(chip);
  // a failed chip says why, in its own few words; Retry is the tile's tap, said by the arrow
  const overlay = chip.phase === "ready" ? null : chip.phase === "failed" ? failedWords : stateWords(chip);
  const mark = (
    <View style={[styles.tile, { backgroundColor: colors.bg.muted }]}>
      {image && chip.preview ? (
        <>
          <Image source={{ uri: chip.preview }} style={StyleSheet.absoluteFill} contentFit="contain" accessibilityIgnoresInvertColors recyclingKey={chip.id} />
          {/* where the picture meets the composer: its 1 pt inside outline, under the scrim and the bar */}
          <PictureRim radius={TILE_R} />
        </>
      ) : (
        <SymbolView name={kindGlyph(kindWord(chip.name, chip.mime)) as SymbolViewProps["name"]} size={26} weight="regular" tintColor={colors.text.secondary} />
      )}
      {image && chip.phase !== "ready" ? (
        <View style={[StyleSheet.absoluteFill, styles.overlay, { backgroundColor: scrim }]}>
          {chip.phase === "failed" && canRetry ? (
            <SymbolView name={{ ios: "arrow.clockwise", android: "refresh", web: "refresh" }} size={16} weight="semibold" tintColor="#fff" />
          ) : null}
          <Text variant="caption.strong" style={styles.overlayWords} numberOfLines={chip.phase === "failed" ? 3 : 1}>
            {overlay}
          </Text>
        </View>
      ) : null}
      {image && bar.shown ? <ChipBar chip={chip} fraction={bar.fraction} style={styles.barOnPicture} track="rgba(255,255,255,.35)" fill="#fff" /> : null}
    </View>
  );
  const face = image ? (
    mark
  ) : (
    <View style={[styles.file, { backgroundColor: colors.bg.muted }]}>
      {mark}
      <View style={styles.fileWords}>
        <Text variant="subheadline.strong" numberOfLines={1}>
          {chip.name}
        </Text>
        <Text
          variant="footnote"
          style={{ color: chip.phase === "failed" ? colors.status.dangerText : colors.text.secondary }}
          numberOfLines={chip.phase === "failed" ? 2 : 1}
        >
          {chip.phase === "failed" ? (canRetry ? `${failedWords} · Retry` : failedWords) : overlay}
        </Text>
        {bar.shown ? <ChipBar chip={chip} fraction={bar.fraction} style={styles.barOnFile} track={colors.border.subtle} fill={colors.accent.solid} /> : null}
      </View>
    </View>
  );
  return (
    <View style={styles.chip}>
      <PressableScale
        onPress={onPress}
        disabled={chip.phase === "failed" && !canRetry}
        accessibilityLabel={chipLabel(chip)}
        accessibilityHint={chip.phase === "failed" ? undefined : image ? t`Opens the photo` : t`Opens a preview`}
        accessibilityRole="button"
        pressScale="pressSmall"
        hitSlop={0}
      >
        {face}
      </PressableScale>
      <PressableScale
        onPress={() => staging.remove(chip.id)}
        accessibilityLabel={t`Remove ${{ name: chip.name }}`}
        pressScale="pressSmall"
        hitSlop={12}
        containerStyle={styles.x}
        style={[styles.xFace, { backgroundColor: colors.bg.inverse }]}
      >
        <SymbolView name={{ ios: "xmark", android: "close", web: "close" }} size={10} weight="bold" tintColor={colors.text.inverse} />
      </PressableScale>
    </View>
  );
}

/** The chip's own bar: a thin track with the part sent filled in. */
function ChipBar({ chip, fraction, style, track, fill }: { chip: Chip; fraction: number; style: object; track: string; fill: string }) {
  return (
    <View style={[styles.track, style, { backgroundColor: track }]} accessibilityRole="progressbar" accessibilityValue={barValue(chip)}>
      <View style={[styles.fill, { width: `${Math.round(fraction * 100)}%`, backgroundColor: fill }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  track: { height: 3, borderRadius: 2, overflow: "hidden" },
  fill: { height: 3, borderRadius: 2 },
  barOnPicture: { position: "absolute", start: 6, end: 6, bottom: 6 },
  barOnFile: { alignSelf: "stretch", marginTop: 3 },
  strip: { paddingTop: 10, paddingHorizontal: 10, gap: 6 },
  // the end padding holds the last chip's x (it sits 6 pt past the chip's corner) whole inside the row's edge
  row: { gap: 10, paddingTop: 6, paddingEnd: 16 },
  chip: { position: "relative" },
  tile: { width: TILE, height: TILE, borderRadius: TILE_R, borderCurve: "continuous", overflow: "hidden", alignItems: "center", justifyContent: "center" },
  overlay: { alignItems: "center", justifyContent: "center", gap: 2 },
  overlayWords: { color: "#fff", fontVariant: ["tabular-nums"], textAlign: "center", paddingHorizontal: 3 },
  file: {
    width: FILE_W,
    height: TILE,
    borderRadius: 14,
    borderCurve: "continuous",
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingEnd: 12,
    overflow: "hidden",
  },
  fileWords: { flex: 1, gap: 1 },
  x: { position: "absolute", top: -6, end: -6 },
  xFace: { width: 22, height: 22, borderRadius: 11, alignItems: "center", justifyContent: "center" },
  line: { paddingHorizontal: 6, paddingBottom: 2 },
});
