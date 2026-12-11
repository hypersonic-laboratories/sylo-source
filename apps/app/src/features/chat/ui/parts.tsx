/**
 * What every component of a block shares: its surface, how it arrives while the block streams, the skeleton it stands as before its
 * statement is whole, and the words a component that didn't pass falls back to.
 *
 * THE LOOK: "your Sylo laid this out". A block is model-written, so it must never pass for what the pod verified (mock/cards/types: a card
 * is built from verified data, never from the model's words). Verified cards are lifted: a deep soft shadow, a beam when they need you, a
 * pick badge, a choose button. Generated UI is flat and calm instead: the surface, a hairline rim, radius `card` 24, no shadow beyond a
 * hairline's, no beam, no badge, no danger red, no slide or hold. It sits in the transcript the way a laid-out page sits in a letter.
 *
 *   <UiPanel>…</UiPanel>                       the surface (radius 24, 16 pt in)
 *   <Arrive animate>…</Arrive>                 a component arriving while the block streams: a 150 ms fade and 4 pt rise; Reduce Motion: none
 *   <PendingShape shape="Table" />             a skeleton in the shape of what its statement is starting to write
 *   <FallbackText text="…" />                  a component that didn't pass, as its plain words
 */
import { Children, type ReactNode, useEffect, useRef, useState } from "react";
import { type DimensionValue, Platform, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, { type SharedValue, useAnimatedScrollHandler, useAnimatedStyle, useSharedValue } from "react-native-reanimated";

import { cssEase, distance, duration, radius, useAmbientMotion, useReducedMotion, useTheme, type ViewStyleProp } from "@/design";
import { SidewaysScroll } from "@/features/chat/SidewaysScroll";
import { SkeletonBlock, SkeletonCircle, SkeletonText } from "@/ui";
import { type ShapeName, tileBleed, tileColumns, tileLineMask, tilePeekOpacity } from "./blocks";
import { LinkedText } from "./LinkedText";

/** Space between a block's components, and inside a panel. */
export const STACK_GAP = 12;
export const PANEL_PAD = 16;
/** A tile's radius (an option, a stat): concentric with nothing, a step under the panel's. */
export const TILE_RADIUS = 20;

/** The block's surface: flat, a hairline rim, never a shadow (that is a verified card's). */
export function usePanelStyle(): ViewStyleProp {
  const { colors, isDark } = useTheme();
  return {
    backgroundColor: colors.bg.surface,
    // light: a white surface on a white canvas takes its edge from the rim alone, a touch firmer than a separator
    boxShadow: `inset 0 0 0 1px ${isDark ? colors.border.subtle : "rgba(17,18,23,.10)"}`,
    borderRadius: radius.card,
    borderCurve: "continuous",
  };
}

export function UiPanel({
  children,
  style,
  padded = true,
  ...rest
}: { children: ReactNode; style?: ViewStyleProp; padded?: boolean } & Omit<React.ComponentProps<typeof View>, "style">) {
  const panel = usePanelStyle();
  return (
    <View {...rest} style={[panel, padded ? styles.padded : null, style]}>
      {children}
    </View>
  );
}

const RISE = { from: { opacity: 0, transform: [{ translateY: distance.micro }] }, to: { opacity: 1, transform: [{ translateY: 0 }] } };

/** A component that arrives while the block streams fades in place; one already there when the block mounts sits still. */
export function Arrive({ animate, children }: { animate: boolean; children: ReactNode }) {
  const reduced = useReducedMotion();
  // Reduce Motion: rows appear without the fade (the design's word); a fade alone would be gentle, but appearing is calmer still
  const style =
    animate && !reduced
      ? {
          animationName: RISE,
          animationDuration: duration.quick,
          animationTimingFunction: cssEase.out,
          // on the web an animation held after its end (`both`) walls in a glass card's backdrop blur (../cards/ground), so there it holds only its start;
          // a phone keeps `both` (Reanimated left the card unseen with `backwards`), and it draws no blur
          animationFillMode: Platform.OS === "web" ? ("backwards" as const) : ("both" as const),
        }
      : null;
  return <Animated.View style={style}>{children}</Animated.View>;
}

const BREATHE = { from: { opacity: 1 }, to: { opacity: 0.55 } };

/** The bones breathe while they wait, slowly, and only on the screen in front with the app open; under Reduce Motion they hold still (the ambient gate). */
function Bones({ children }: { children: ReactNode }) {
  const breathing = useAmbientMotion();
  return (
    <Animated.View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={
        !breathing
          ? null
          : {
              animationName: BREATHE,
              animationDuration: 900,
              animationDirection: "alternate",
              animationIterationCount: "infinite",
              animationTimingFunction: cssEase.inOut,
            }
      }
    >
      {children}
    </Animated.View>
  );
}

/**
 * A skeleton in the shape of the component its statement is starting to write, a little shorter than the component usually is, so the
 * block grows downward when it lands and never pulls back. Its bones carry no label: the block's own says it is being laid out.
 */
export function PendingShape({ shape }: { shape: ShapeName | undefined }) {
  const panel = usePanelStyle();
  switch (shape) {
    case "Buttons":
      return (
        <Bones>
          <View style={styles.row}>
            <SkeletonBlock width={112} height={40} radius={20} />
            <SkeletonBlock width={96} height={40} radius={20} />
          </View>
        </Bones>
      );
    case "Options":
    case "Stats":
      return (
        <Bones>
          <View style={styles.row}>
            {[0, 1].map((i) => (
              <View key={i} style={[panel, styles.tile, { borderRadius: TILE_RADIUS, height: shape === "Options" ? 104 : 80 }]}>
                {shape === "Options" ? <SkeletonCircle size={28} /> : null}
                <SkeletonText variant="subheadline" lines={shape === "Options" ? 2 : 1} widths={["80%", "56%"]} />
                {shape === "Stats" ? <SkeletonBlock width="48%" height={18} radius={6} /> : null}
              </View>
            ))}
          </View>
        </Bones>
      );
    case "Chart":
      return (
        <Bones>
          <View style={[panel, styles.padded, { gap: 14 }]}>
            <SkeletonText variant="footnote" widths={["40%"]} />
            <SkeletonBlock height={104} radius={10} />
          </View>
        </Bones>
      );
    case "Fares":
    case "Stays":
      // the list's own rows: a disc, two lines and a price, hairline between
      return (
        <Bones>
          <View style={[panel, styles.pickRows]}>
            {[0, 1, 2].map((i) => (
              <View key={i} style={styles.pickRow}>
                <SkeletonCircle size={32} />
                <SkeletonText variant="subheadline" lines={2} widths={["68%", "44%"]} style={styles.flex} />
                <SkeletonBlock width={44} height={18} radius={6} />
              </View>
            ))}
          </View>
        </Bones>
      );
    case "Timeline":
    case "Checklist":
    case "Table":
      return (
        <Bones>
          <View style={[panel, styles.padded, { gap: 12 }]}>
            {[0, 1, 2].map((i) => (
              <View key={i} style={styles.line}>
                {shape === "Table" ? null : <SkeletonCircle size={shape === "Timeline" ? 9 : 20} />}
                <SkeletonText variant="subheadline" widths={[BONE_WIDTHS[i] ?? "80%"]} style={styles.flex} />
              </View>
            ))}
          </View>
        </Bones>
      );
    case undefined:
      // a statement not begun: one slim line, the least any part takes, so whatever lands there only grows the block
      return (
        <Bones>
          <View style={[panel, styles.padded]}>
            <SkeletonText variant="subheadline" widths={["64%"]} />
          </View>
        </Bones>
      );
    default:
      // Place, Flight, Link: a short panel
      return (
        <Bones>
          <View style={[panel, styles.padded, { gap: 8 }]}>
            <SkeletonText variant="headline" widths={["52%"]} />
            <SkeletonText variant="subheadline" widths={["76%"]} />
          </View>
        </Bones>
      );
  }
}

/**
 * A component that didn't pass, or a block that didn't read, as its plain words (the protocol's fallback). A message with a block is ONE bubble (../SyloParts): its
 * words and the block sit inline in that one face, so these draw no face of their own, only the words, as the reply's own words are.
 */
export function FallbackText({ text }: { text: string }) {
  return <LinkedText variant="body">{text}</LinkedText>;
}

/**
 * Tiles laid evenly (./blocks `tileColumns`): one row of equal cells, rows of two, one to a row, or one line that scrolls sideways to the
 * screen's edges at each tile's own `width`. The line reaches each edge by what lies between the tiles and it (`tileBleed`), not a fixed
 * `bleed`: a reply's column is narrower than the screen, and a line cut 16 pt past it showed its last tile sliced off in mid-air. Rows hold tiles of one height. Until they are measured they lay out at `seed` (the chat
 * column's width, `useChatMax`: a block stands as wide as it), so the first frame is the layout that stays: two columns guessed first drew
 * three tiles 2 + 1, then reflowed.
 */
export function Tiles({
  min,
  width,
  overflow,
  gap = 8,
  bleed = 16,
  seed = 0,
  children,
}: {
  min: number;
  width: number;
  overflow: "scroll" | "stack";
  gap?: number;
  bleed?: number;
  /** The width to lay out at until the tiles are measured. */
  seed?: number;
  children: ReactNode;
}) {
  const [measured, setRoom] = useState(0);
  const [edges, setEdges] = useState<{ left: number; right: number } | null>(null);
  const box = useRef<View>(null);
  const screen = useWindowDimensions().width;
  const room = measured > 0 ? measured : seed;
  // where the box sits on the screen: once laid out, and again once a screen's push or a swiped row has settled (measureInWindow counts
  // ancestors' transforms, so a box measured mid-slide would keep a wrong edge), and whenever the window's width changes. A hidden box
  // measures as nothing, and is skipped.
  const place = () =>
    box.current?.measureInWindow((x, _y, w) => {
      if (!(w > 0)) return;
      const left = Math.round(x);
      const right = Math.round(screen - x - w);
      setEdges((was) => (was?.left === left && was.right === right ? was : { left, right }));
    });
  useEffect(() => {
    place();
    const settled = setTimeout(place, 600);
    return () => clearTimeout(settled);
  }, [screen]);
  const items = Children.toArray(children);
  const columns = room > 0 ? tileColumns(items.length, room, min, gap, overflow) : Math.min(items.length, 2);
  const lead = tileBleed(edges?.left, bleed);
  const trail = tileBleed(edges?.right, bleed);
  // the cue that the line scrolls: on the web its edges with more beyond them fade (a mask, so the sky or a picture shows through as it is); a phone
  // has no mask for a view, so each tile there is drawn as faint as it is hidden, and the one peeking in at the screen's edge is dim (./blocks)
  const offset = useSharedValue(0);
  const onPhoneScroll = useAnimatedScrollHandler((e) => {
    offset.value = e.contentOffset.x;
  });
  const span = useRef({ view: 0, content: 0, x: 0 });
  const [more, setMore] = useState({ start: false, end: false });
  const judge = (next: Partial<typeof span.current>) => {
    span.current = { ...span.current, ...next };
    const { view, content, x } = span.current;
    const start = x > 1;
    const end = view > 0 && content - view - x > 1;
    setMore((was) => (was.start === start && was.end === end ? was : { start, end }));
  };
  const mask = Platform.OS === "web" ? tileLineMask(more.start, more.end) : undefined;
  // a line that comes back (a window narrowed, widened, narrowed) starts at its first tile: so does what it remembers of its scroll
  const scrolls = columns === "scroll";
  useEffect(() => {
    if (scrolls) return;
    offset.value = 0;
    span.current = { view: 0, content: 0, x: 0 };
    setMore({ start: false, end: false });
  }, [scrolls, offset]);
  const rows: ReactNode[][] = [];
  if (columns !== "scroll") for (let i = 0; i < items.length; i += columns) rows.push(items.slice(i, i + columns));
  return (
    <View
      ref={box}
      onLayout={(e) => {
        setRoom(e.nativeEvent.layout.width);
        place();
      }}
      accessibilityRole="list"
    >
      {columns === "scroll" ? (
        <SidewaysScroll
          showsHorizontalScrollIndicator={false}
          style={[{ marginLeft: -lead, marginRight: -trail }, mask ? ({ maskImage: mask, WebkitMaskImage: mask } as object) : null]}
          contentContainerStyle={[styles.tileLine, { gap, paddingLeft: lead, paddingRight: trail }]}
          onScroll={Platform.OS === "web" ? (e) => judge({ x: e.nativeEvent.contentOffset.x }) : onPhoneScroll}
          onLayout={(e) => judge({ view: e.nativeEvent.layout.width })}
          onContentSizeChange={(w) => judge({ content: w })}
        >
          {items.map((item, i) =>
            Platform.OS === "web" ? (
              <View key={i} style={{ width }}>
                {item}
              </View>
            ) : (
              <PeekTile key={i} from={lead + i * (width + gap)} width={width} view={room + lead + trail} offset={offset}>
                {item}
              </PeekTile>
            ),
          )}
        </SidewaysScroll>
      ) : (
        <View style={{ gap }}>
          {rows.map((row, r) => (
            <View key={r} style={[styles.tileLine, { gap }]}>
              {row.map((item, i) => (
                <View key={i} style={styles.tileCell}>
                  {item}
                </View>
              ))}
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

/** A tile in a phone's sideways line, drawn as faint as it is hidden (./blocks `tilePeekOpacity`); it follows the scroll on the UI thread. */
function PeekTile({ from, width, view, offset, children }: { from: number; width: number; view: number; offset: SharedValue<number>; children: ReactNode }) {
  const seen = useAnimatedStyle(() => ({ opacity: tilePeekOpacity(from, from + width, offset.value, view) }));
  return <Animated.View style={[{ width }, seen]}>{children}</Animated.View>;
}

/** A thin rule between rows inside a panel, inset from both its edges, so it never meets the rim. */
export function Hairline({ inset = PANEL_PAD }: { inset?: number }) {
  const { colors } = useTheme();
  return <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: colors.separator, marginHorizontal: inset }} />;
}

const BONE_WIDTHS: DimensionValue[] = ["88%", "72%", "80%"];

const styles = StyleSheet.create({
  padded: { paddingHorizontal: PANEL_PAD, paddingVertical: 14 },
  row: { flexDirection: "row", gap: 8 },
  tile: { flex: 1, padding: 14, gap: 10 },
  line: { flexDirection: "row", alignItems: "center", gap: 12 },
  flex: { flex: 1 },
  pickRows: { paddingVertical: 4 },
  pickRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: PANEL_PAD, paddingVertical: 10 },
  tileLine: { flexDirection: "row", alignItems: "stretch" },
  tileCell: { flex: 1, flexBasis: 0, minWidth: 0 },
});
