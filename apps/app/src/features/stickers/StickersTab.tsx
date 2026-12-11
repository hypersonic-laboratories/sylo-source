/**
 * Stickers: what you and your Sylo have done together, collected (Your Sylo's first section; the stickers design, "The sticker book").
 *
 *   14 of 28 collected             ← the collected count over a bar, full column width
 *   ▕██████░░░░░░░░░░░▏
 *   Hello                       ▕██░▏ 4 of 6     ← each shelf: its count with a thin bar
 *   [◉] [◉] [◉] [◉] [◌] [◌]       ← one row per pack, scrolling sideways, 88 pt stickers
 *   …
 *   Secret                            1 · 5 more
 *   [★] [?] [?] [?] [?] [?]
 *
 * - Each pack is one horizontal row (evenness: never a wrapped grid with a short last line). Earned first in the order earned, at their
 *   seeded lean as if stuck on by hand, all in the person's current creature; then the locked silhouettes your Sylo offers; then the secret
 *   slots. What goes where is ./book.ts.
 * - Pressed in, an earned sticker lifts off the page (scale 1.04, its ambient shadow lower and wider); a locked or secret one presses in as
 *   any button does.
 * - A blue dot on a sticker earned and not yet opened in the book on this device.
 * - Empty: every pack's silhouettes and one line. Before the book has reached this device: nothing (the line would be untrue).
 * - Each sticker is a button that opens its sheet (/sylo/sticker/[id]: a form sheet; on the wide web a dialog over the panel), named for a
 *   screen reader as the design words it ("Plugged in, sticker, earned October 14").
 * - Progress moves: the header bar, the shelf bars and their numbers fill from the counts this book last showed on this device
 *   (./progress-seen.ts) to what it holds now, on `plush`, as the book opens (./progress.ts, ./ProgressMeter.tsx); the first time, and
 *   under Reduce Motion, they are simply there. What it shows is then remembered as where it fills from next time.
 * - The rows run to the page's edges (they scroll under the gutter), so a sticker half in view says there is more.
 */

import { t } from "@lingui/core/macro";
import { LinearGradient } from "expo-linear-gradient";
import { router } from "expo-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { BOOK_WORDS, PROGRESS_WORDS } from "@/core/stickers/words";
import { useTheme, withAlpha } from "@/design";
import { stickerHref } from "@/features/sylo/open";
import { useLanguageUpdates } from "@/i18n/Provider";
import type { Species } from "@/presence/store";
import { PressableScale, Text } from "@/ui";
import { StickerArt } from "./art/StickerArt";
import { useStickerLook } from "./art/use-sticker-look";
import { artIdFor, bookView, type Slot } from "./book";
import { useBookSeen } from "./book-seen";
import { BUILD_HAS } from "./build";
import { ProgressBar, useClimbing } from "./ProgressMeter";
import { bookProgress, type Count, seenCountsOf } from "./progress";
import { useProgressSeen } from "./progress-seen";
import { useStickers } from "./source";

/** The book's sticker (pt), and the room each takes in its row. */
const SIZE = 88;
const GAP = 14;
/** The fills start a beat after the book opens, so the eye is there to see them. */
const FILL_AFTER = 250;
/** A shelf's bar (its width), and the header bar's height. */
const SHELF_BAR = 44;
const HEADER_BAR = 6;

export function StickersTab({ gutter }: { gutter: number }) {
  const book = useStickers();
  const opened = useBookSeen((s) => s.opened);
  const view = bookView(book, new Set(opened), BUILD_HAS);
  const species = useStickerLook();
  // where the fills start: what this device last showed, read once as the book opens (what it shows from then on is remembered below)
  const [last] = useState(() => useProgressSeen.getState().last);
  const progress = bookProgress(view, last);
  const counts = seenCountsOf(view);
  const countsKey = JSON.stringify(counts);
  useEffect(() => {
    if (book.ready) useProgressSeen.getState().saw(JSON.parse(countsKey));
  }, [book.ready, countsKey]);
  return (
    <View style={styles.book}>
      {view.total > 0 ? <Header count={progress.total} /> : null}
      {view.empty ? (
        <Text variant="body" color="secondary">
          {BOOK_WORDS.empty}
        </Text>
      ) : null}
      {view.shelves.map((shelf) => {
        const count = shelf.pack === "newer" ? undefined : progress.packs[shelf.pack];
        return (
          <View key={shelf.pack} style={styles.shelf}>
            <View style={styles.head}>
              <Text variant="headline" accessibilityRole="header" style={styles.name}>
                {shelf.name}
              </Text>
              {count ? (
                <ShelfCount count={count} words={shelf.count} />
              ) : (
                <Text variant="footnote" color="secondary">
                  {shelf.count}
                </Text>
              )}
            </View>
            <ShelfRow gutter={gutter}>
              {shelf.slots.map((slot) => (
                <Sticker key={slot.key} slot={slot} species={species} />
              ))}
            </ShelfRow>
          </View>
        );
      })}
    </View>
  );
}

/** How far the fade reaches in from the screen's edge, and how close to the end of a shelf counts as at it. */
const FADE = 44;
const AT_END = 4;

/**
 * A shelf's stickers in a row that scrolls sideways, bleeding to the screen's edges. Where more wait beyond the edge, the last visible
 * one fades into the page instead of being cut off, which says the row moves; at the end of the row the fade is gone.
 */
function ShelfRow({ gutter, children }: { gutter: number; children: ReactNode }) {
  const { colors } = useTheme();
  // what the row holds, what shows of it, how far it has been scrolled: only whether more waits re-renders
  const size = useRef({ content: 0, view: 0, x: 0 });
  const [more, setMore] = useState(false);
  const update = (next: Partial<typeof size.current>) => {
    Object.assign(size.current, next);
    const { content, view, x } = size.current;
    setMore(content - view - x > AT_END);
  };
  const edge = colors.bg.grouped;
  return (
    <View style={{ marginHorizontal: -gutter }}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        scrollEventThrottle={32}
        onLayout={(e) => update({ view: e.nativeEvent.layout.width })}
        onContentSizeChange={(content) => update({ content })}
        onScroll={(e) => update({ x: e.nativeEvent.contentOffset.x })}
        contentContainerStyle={[styles.row, { paddingHorizontal: gutter }]}
      >
        {children}
      </ScrollView>
      {more ? (
        <LinearGradient
          pointerEvents="none"
          colors={[withAlpha(edge, 0), edge]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 0 }}
          style={[styles.fade, { width: FADE }]}
        />
      ) : null}
    </View>
  );
}

/** The book's header: "14 of 28 collected", the 14 climbing, over a bar the width of the column. */
function Header({ count }: { count: Count }) {
  useLanguageUpdates();
  const have = useClimbing(count, FILL_AFTER);
  return (
    <View
      style={styles.header}
      accessible
      accessibilityLabel={t`${{ to: count.to }} of ${{ of: count.of }} stickers ${{ collected: PROGRESS_WORDS.collected }}`}
    >
      <Text variant="footnote" color="secondary" style={styles.tabular}>
        {PROGRESS_WORDS.total(have, count.of)}
      </Text>
      <ProgressBar count={count} delay={FILL_AFTER} height={HEADER_BAR} />
    </View>
  );
}

/**
 * A shelf's count with its thin bar. The words are the shelf's own ("4 of 6"; the secret shelf "1 · 5 more"), written as they climb: a
 * plain "n of m" climbs with the bar; the secret shelf's words stay as they are (the bar moves alone).
 */
function ShelfCount({ count, words }: { count: Count; words: string }) {
  const have = useClimbing(count, FILL_AFTER);
  const plain = words === `${count.to} of ${count.of}`;
  return (
    <View style={styles.count} accessible accessibilityLabel={words}>
      <ProgressBar count={count} delay={FILL_AFTER} width={SHELF_BAR} height={4} />
      <Text variant="footnote" color="secondary" style={styles.tabular}>
        {plain ? `${have} of ${count.of}` : words}
      </Text>
    </View>
  );
}

/** Pressed in: the sticker lifts off the page (a touch larger, its ambient shadow lower and wider), as a real one would. */
const LIFT = 1.04;

function Sticker({ slot, species }: { slot: Slot; species: Species }) {
  const { colors } = useTheme();
  const [lifted, setLifted] = useState(false);
  return (
    <PressableScale
      onPress={() => router.push(stickerHref(slot.id))}
      onPressIn={() => setLifted(true)}
      onPressOut={() => setLifted(false)}
      pressScale={slot.state === "earned" ? LIFT : "pressSmall"}
      accessibilityRole="button"
      accessibilityLabel={slot.label}
      style={styles.cell}
    >
      <View style={slot.tilt ? { transform: [{ rotate: `${slot.tilt}deg` }] } : null}>
        {/* the book has shown it: no sweep each time the row comes back into view */}
        <StickerArt id={artIdFor(slot.id, slot.state)} size={SIZE} species={species} state={slot.state} shine={false} lifted={lifted} />
      </View>
      {slot.dot ? <View pointerEvents="none" style={[styles.dot, { backgroundColor: colors.accent.solid, borderColor: colors.bg.grouped }]} /> : null}
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  book: { gap: 20, marginTop: 8 },
  shelf: { gap: 6 },
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  header: { gap: 8 },
  count: { flexDirection: "row", alignItems: "center", gap: 8 },
  // the numbers climb without the line shifting under them
  tabular: { fontVariant: ["tabular-nums"] },
  name: { flexShrink: 1 },
  // room above and below for the lean, the lift and the shadow, so none is clipped by the row
  row: { gap: GAP, paddingVertical: 12 },
  fade: { position: "absolute", top: 0, bottom: 0, right: 0 },
  cell: { width: SIZE, height: SIZE },
  dot: { position: "absolute", top: 2, right: 2, width: 12, height: 12, borderRadius: 6, borderWidth: 2 },
});
