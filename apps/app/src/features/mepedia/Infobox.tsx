/**
 * Infobox: the page at a glance, the box an encyclopedia article keeps beside its lead.
 *
 *   ┌───────────────────────────────┐
 *   │        ┌─────────────┐         │   the picture from memory, when there is one; none when there
 *   │        │   (photo)   │         │   isn't (Wikipedia shows no image rather than a stand-in)
 *   │        └─────────────┘         │
 *   │  Sam at home, in a photo you   │   caption, with its own citation (a picture has a source too)
 *   │  sent in Chat [6]              │
 *   │   At a glance                  │   a header band on sunken (the box's top when there is no picture)
 *   │  Relation   Your partner [1]   │   label · value · citation; a value naming a page or a thing links
 *   │  Food       No shellfish [2]   │
 *   │   In Tasks                     │   the open loops, each opening in Tasks
 *   │  ◠ Dinner for 4, Friday  On it │
 *   └───────────────────────────────┘
 *
 * The page's name is its heading, just above the box, and is not said again in it.
 * Content, never glass (Mepedia panels are content): bg.surface, a hairline, radius.card.
 * Header bands are neutral, a tinted fill: no coloured rule down their edge (owner: no side markers). The kind's colour is its dot beside the
 * page's kind, above the box.
 * At accessibility sizes a row stacks its label over its value (rows reflow).
 */

import { t } from "@lingui/core/macro";
import { Image } from "expo-image";
import { StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import { radius, typeScale, useTheme } from "@/design";
import { derive, stateWords } from "@/features/things/derive";
import { useListMotion } from "@/features/things/motion";
import { ThingMark } from "@/features/things/ThingMark";
import type { Thing } from "@/features/things/types";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import { useFontScale } from "../../ui/useFontScale";
import { CiteText } from "./CiteText";
import type { PageEntry } from "./pages/source";
import { PHOTO_LINE } from "./refs";

export type InfoboxProps = {
  page: PageEntry;
  /** Lines you can see (a hidden sensitive line stays out of the box). */
  visible: (line: string) => boolean;
  numberOf: (line: string) => number | undefined;
  loops: Thing[];
  now: number;
  onPage: (id: string) => void;
  onThing: (id: string) => void;
  onCite: (n: number) => void;
};

export function Infobox({ page, visible, numberOf, loops, now, onPage, onThing, onCite }: InfoboxProps) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const fontScale = useFontScale();
  // a line that leaves the box (Forget) fades; the rows under it settle into its place (Things' beat)
  const motion = useListMotion();
  const reflow = motion.settle;
  // at the largest sizes the label column would break words ("Pass / port"): label over value instead
  const stacked = fontScale >= AX_STACK;
  const rows = page.lines.filter((f) => f.box && visible(f.id));
  const photoRef = page.photo ? numberOf(PHOTO_LINE) : undefined;

  // a citation keeps to the word before it (a no-break space): "every 3 months" filled its line and
  // "[5]" wrapped alone onto the next
  const cite = (n: number | undefined) =>
    n ? (
      <CiteText
        variant="caption"
        accessibilityRole="link"
        accessibilityLabel={t`Source ${n}`}
        onPress={() => onCite(n)}
        style={[styles.cite, { color: colors.text.link }]}
      >
        {`\u00A0[${n}]`}
      </CiteText>
    ) : null;

  return (
    // the box's own size settles with its rows (its frame animates, so the border never jumps)
    <Animated.View layout={reflow} style={[styles.box, { backgroundColor: colors.bg.surface, borderColor: colors.border.subtle }]}>
      {page.photo ? (
        <View style={styles.figure}>
          <View style={styles.photo}>
            <Image
              source={page.photo.file}
              style={StyleSheet.absoluteFill}
              contentFit="cover"
              transition={0}
              accessible
              accessibilityLabel={page.photo.caption}
            />
            {/* a picture gets a 1 pt inside outline where it meets the surface */}
            <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.photoRim, { boxShadow: `inset 0 0 0 1px ${colors.border.subtle}` }]} />
          </View>
          <Text variant="footnote" color="secondary" align="center" style={styles.caption}>
            {page.photo.caption}
            {cite(photoRef)}
          </Text>
        </View>
      ) : null}

      {rows.length ? (
        <>
          {/* with no picture above it the band is the box's top, never a blank strip over it */}
          <Band label={t`At a glance`} first={!page.photo} />
          {rows.map((f, i) => {
            const b = f.box!;
            const linked = b.page ?? b.thing;
            return (
              <Animated.View
                key={f.id}
                layout={reflow}
                exiting={motion.exit}
                style={[styles.row, stacked && styles.rowStacked, i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.separator }]}
              >
                <Text variant="footnote" style={[styles.label, stacked && styles.labelStacked, { color: colors.text.secondary }]}>
                  {b.label}
                </Text>
                <Text variant="subheadline" style={stacked ? styles.valueStacked : styles.value}>
                  {linked ? (
                    <Text
                      variant="subheadline"
                      accessibilityRole="link"
                      onPress={() => (b.page ? onPage(b.page) : onThing(b.thing!))}
                      style={{ color: colors.text.link }}
                    >
                      {unit(b.value)}
                    </Text>
                  ) : (
                    unit(b.value)
                  )}
                  {cite(numberOf(f.id))}
                </Text>
              </Animated.View>
            );
          })}
        </>
      ) : null}

      {loops.length ? (
        <Animated.View layout={reflow}>
          <Band label={t`In Tasks`} first={!page.photo && rows.length === 0} />
          {loops.map((loop, i) => (
            <PressableScale
              key={loop.id}
              onPress={() => onThing(loop.id)}
              pressScale="pressLarge"
              accessibilityLabel={`${loop.title}. ${stateWords(loop, now)}`}
              accessibilityHint={t`Opens it in Tasks`}
              style={[styles.loop, stacked && styles.loopStacked, i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.separator }]}
            >
              {/* stacked, the mark keeps to the title's first line */}
              <View style={stacked ? { marginTop: (LOOP_LINE * fontScale - MARK) / 2 } : null}>
                <ThingMark state={loop.state} dial={derive(loop, now).dial} size={MARK} />
              </View>
              {/* stacked: the title keeps every word (one line clipped it to "Ma…") and the state goes under it */}
              <View style={[styles.loopText, stacked && styles.loopTextStacked]}>
                <Text variant="subheadline" numberOfLines={stacked ? undefined : 1} style={[!stacked && styles.loopTitle, { color: colors.text.link }]}>
                  {loop.title}
                </Text>
                <Text variant="footnote" color="tertiary" numberOfLines={stacked ? undefined : 1} style={styles.loopState}>
                  {stateWords(loop, now).split(" · ")[0]}
                </Text>
              </View>
            </PressableScale>
          ))}
        </Animated.View>
      ) : null}
    </Animated.View>
  );
}

/** A section band inside the box: neutral, a tinted fill. The `first` one, with nothing above it, starts at the box's top edge. */
function Band({ label, first }: { label: string; first: boolean }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.band, first && styles.bandFirst, { backgroundColor: colors.bg.sunken }]} accessible accessibilityRole="header">
      <Text variant="footnote" style={styles.bandText}>
        {label}
      </Text>
    </View>
  );
}

/** A number keeps to the word it counts or times ("every 3 / months" → "every / 3 months", "4:30 PM"). */
const unit = (value: string) => value.replace(/(\d) (?=[A-Za-z])/g, "$1\u00A0");

/** Above this text scale the box's rows stack (the Toast's and the accessory's switch, at xxxLarge). */
const AX_STACK = 1.35;
/** An open loop's mark, and the line it sits beside (subheadline's 20 pt, which grows with the text). */
const MARK = 18;
const LOOP_LINE = 20;

const styles = StyleSheet.create({
  // a card like every other (radius.card); what's inside keeps a 14 pt inset
  box: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.card, borderCurve: "continuous", paddingTop: 14, paddingBottom: 6, overflow: "hidden" },
  figure: { marginTop: 12, paddingHorizontal: 14, alignItems: "center" },
  photo: { width: "100%", aspectRatio: 1, maxWidth: 360, borderRadius: radius.tile, borderCurve: "continuous", overflow: "hidden" },
  photoRim: { borderRadius: radius.tile, borderCurve: "continuous" },
  caption: { marginTop: 8, maxWidth: 360 },
  band: { marginTop: 12, marginBottom: 2, paddingVertical: 7, paddingHorizontal: 14 },
  // the box's 14 pt top inset is for its picture: a band that opens the box sits flush with its top edge, as a header
  bandFirst: { marginTop: -14 },
  bandText: { fontWeight: "600" },
  row: { flexDirection: "row", gap: 12, paddingVertical: 9, marginHorizontal: 14 },
  rowStacked: { flexDirection: "column", gap: 2 },
  label: { width: "34%", fontWeight: "600", paddingTop: 1 },
  labelStacked: { width: "auto", paddingTop: 0 },
  value: { flex: 1, minWidth: 0 },
  // stacked (a column) it is only as tall as its words, never the height its list row's container offers
  valueStacked: { minWidth: 0 },
  cite: { fontSize: typeScale.caption2.fontSize, fontVariant: ["tabular-nums"] },
  loop: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 10, marginHorizontal: 14 },
  loopStacked: { alignItems: "flex-start" },
  loopText: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 10 },
  loopTextStacked: { flexDirection: "column", alignItems: "flex-start", gap: 2 },
  loopTitle: { flex: 1, minWidth: 0 },
  loopState: { flexShrink: 0 },
});
