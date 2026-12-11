/**
 * What a live picture's box shows while its first frame is on the way: the bones of a browser (its address bar, a hero picture, lines of text)
 * with the one light across them, filling the whole frame so the screen never stands as a black box with a grey band in it. The words say what
 * it waits for ("Connecting to the browser…"); nothing here is drawn from a page, so nothing names a site.
 */
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { DarkScope } from "@/design";
import { Skeleton, SkeletonBlock, SkeletonCircle, Text } from "@/ui";
import { previewLoadingLabel } from "@/ui/bones";

const PAGE_PAD = 14;
const GAP = 12;
const BAR_H = 26;

export { previewLoadingLabel };

/**
 * The bones and their words filling whatever box they are in, measured: the full view's picture area, which is as big as the window leaves it
 * (`onDark`: the takeover is always dark, whatever the person's theme). `size` is the box's size as its screen knows it, drawn from the first frame,
 * so the box is never plain while it is measured.
 */
export function PreviewFill({ words, onDark = false, size }: { words: string; onDark?: boolean; size?: { width: number; height: number } }) {
  const [measured, setBox] = useState<{ width: number; height: number } | undefined>(undefined);
  const box = measured ?? size;
  const inner =
    box === undefined || box.width < 1 || box.height < 1 ? null : (
      <>
        <PreviewSkeleton width={box.width} height={box.height} />
        <PreviewWords words={words} height={box.height} />
      </>
    );
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none" onLayout={(e) => setBox(e.nativeEvent.layout)}>
      {onDark ? <DarkScope>{inner}</DarkScope> : inner}
    </View>
  );
}

export function PreviewSkeleton({ width, height }: { width: number; height: number }) {
  return (
    <View style={[styles.fill, { width, height }]} pointerEvents="none">
      <Skeleton loading label={previewLoadingLabel()} tone="page" delay={0} style={{ width, height }} bones={<Bones height={height} />}>
        {null}
      </Skeleton>
    </View>
  );
}

/** The hero picture's height in a frame this tall. */
function heroHeight(frame: number): number {
  return Math.min(190, Math.max(90, frame * 0.26));
}

function Bones({ height }: { height: number }) {
  // a page's rows, as many as the frame holds
  const rows = Math.max(0, Math.floor((height - 330) / 28));
  return (
    <View style={styles.page}>
      <View style={styles.bar}>
        <SkeletonCircle size={10} />
        <SkeletonCircle size={10} />
        <SkeletonCircle size={10} />
        <SkeletonBlock height={BAR_H} radius={13} style={styles.address} />
      </View>
      <SkeletonBlock height={heroHeight(height)} radius={14} />
      <SkeletonBlock width="58%" height={14} radius={7} />
      <SkeletonBlock width="100%" height={9} radius={5} />
      <SkeletonBlock width="92%" height={9} radius={5} />
      <SkeletonBlock width="64%" height={9} radius={5} />
      <View style={styles.cards}>
        <SkeletonBlock width="48%" height={96} radius={12} />
        <SkeletonBlock width="48%" height={96} radius={12} />
      </View>
      {Array.from({ length: rows }, (_, i) => (
        <SkeletonBlock key={i} width={i % 3 === 2 ? "70%" : "100%"} height={9} radius={5} />
      ))}
    </View>
  );
}

/** The words over the bones, centred in the hero picture. */
export function PreviewWords({ words, height }: { words: string; height: number }) {
  return (
    <View style={[styles.words, { top: PAGE_PAD + BAR_H + 4 + GAP, height: heroHeight(height) }]} pointerEvents="none">
      <Text variant="footnote" color="tertiary" align="center">
        {words}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { position: "absolute", top: 0, left: 0 },
  page: { padding: PAGE_PAD, gap: GAP },
  bar: { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 4, height: BAR_H },
  address: { flex: 1, marginLeft: 8 },
  cards: { flexDirection: "row", justifyContent: "space-between" },
  // inside the hero picture's grey, with room at its sides: a long line wraps there and never runs to the box's edge
  words: { position: "absolute", right: 0, left: 0, alignItems: "center", justifyContent: "center", paddingHorizontal: PAGE_PAD + 16 },
});
