/**
 * The layer rows read from further back are laid out in before the list shows them (./held-rows.ts): off screen, invisible, untouchable and
 * hidden from screen readers, at the width of the list's rows, each in the same column a list row has, so the height it reports is the one
 * the list would measure. A few rows a frame, so a page never costs one long frame.
 */
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";

import { layout } from "@/design";
import type { HeldRows } from "./Transcript.types";
import { useChatMax } from "./useChatColumn";

/** Rows laid out a frame. */
const PER_FRAME = 4;

export function HeldRowsLayer({ held }: { held: HeldRows | undefined }) {
  const colMax = useChatMax();
  const total = held?.rows.length ?? 0;
  const head = held?.rows[0]?.row.id;
  // how many of the page's rows are laid out so far: a new page starts again
  const [drawn, setDrawn] = useState({ head, count: PER_FRAME });
  if (drawn.head !== head) setDrawn({ head, count: PER_FRAME });
  useEffect(() => {
    if (drawn.count >= total) return;
    const frame = requestAnimationFrame(() => setDrawn((d) => ({ ...d, count: d.count + PER_FRAME })));
    return () => cancelAnimationFrame(frame);
  }, [drawn, total]);
  if (!held || total === 0) return null;
  return (
    <View pointerEvents="none" aria-hidden importantForAccessibility="no-hide-descendants" style={styles.clip}>
      <View style={styles.layer}>
        {held.rows.slice(0, drawn.count).map(({ row, prev }, i) => (
          <View
            key={row.id}
            style={[styles.column, { maxWidth: colMax }]}
            onLayout={(e) => {
              const { height, width } = e.nativeEvent.layout;
              held.onSize(i, height, width);
            }}
          >
            {held.render(row, prev)}
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  // invisible and clipped to the chat's own box, so it never shows or lengthens the page
  clip: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, overflow: "hidden", opacity: 0 },
  // the list's own gutter on each side
  layer: { position: "absolute", top: 0, left: layout.gutter.compact, right: layout.gutter.compact },
  column: { width: "100%", alignSelf: "center" },
});
