/**
 * Receipt: what stays in the record where a card was, once it's answered ("indicators
 * become receipts"; the approval's ReceiptCapsule and Mepedia's kept line, made one shape).
 *
 *   <Receipt mark="done" text="Code sent to aircanada.com" />
 *   <Receipt mark="neutral" text="You said not now." />
 *   <Receipt mark="done" text="Sent to Priya" actions={[{ label: 'Undo', onPress: undo }]} />
 *
 * - Small and settled: a full-round capsule on the surface with card elevation, or over a picture or the Sylo sky the cards' glass
 *   (./ground) with its rim (`bare` drops the fill when it sits inside a morphing shell that already draws it).
 * - The mark says the outcome before the words do: done is ink with a check, neutral is muted with
 *   a dash (nothing happened: not now, ran out, stopped, ended), working is the same muted disc with
 *   a spinner (still going, the words end in "…"), a lock for anything secret that was handled (a code,
 *   a sign-in), an arrow out for what was handed to another app (a text opened in Messages: sent or not
 *   is yours to know), danger only for a failure (red is only for danger). The words follow the mark: a
 *   check never sits by a "Couldn’t", a dash or the red never by "Used", "Signed in" or "Done"
 *   (receipt-words.test.ts holds every card's receipts to it).
 * - The mark is concentric with the capsule's round end: a 24 disc 8 pt in from the start, top and
 *   bottom of the 40 pt capsule (radius 20 − 8 = 12). A receipt that opens something (what an answered ask showed) ends its words with a small
 *   chevron. A receipt that wraps keeps that end: its corner
 *   is half a one-line capsule at the current text size (`receiptCorner`), and the mark rides the
 *   first line, so at the largest sizes it's a rounded slab, never a circle with its words pressed
 *   into the curve.
 * - Words in footnote 500, never truncated: they wrap, and a wrapped receipt never leaves one word
 *   alone on its last line (`push-out`), a "·" at the start of a line, or a unit away from its number
 *   (parts' `unbroken`). Actions are blue words on the right with a 44 pt hit area.
 */
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import type { ReactNode } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";

import { typeScale, useTheme } from "@/design";
import { PressableScale, Text } from "@/ui";
import { useFontScale } from "../../../ui/useFontScale";
import { useCardGround } from "./ground";
import { unbroken } from "./parts";

/** `line` is no capsule and no mark: the words alone, muted (what the person need not act on or look at: a hand-over the task went on from). */
export type ReceiptMark = "done" | "neutral" | "working" | "lock" | "failed" | "out" | "line";

export type ReceiptAction = { label: string; onPress: () => void; hint?: string };

const GLYPH: Record<Exclude<ReceiptMark, "line">, SymbolViewProps["name"]> = {
  done: { ios: "checkmark", android: "check", web: "check" },
  neutral: { ios: "minus", android: "remove", web: "remove" },
  // drawn as a spinner, never a glyph: the name is only what the record of the mark reads
  working: { ios: "ellipsis", android: "more_horiz", web: "more_horiz" },
  lock: { ios: "lock.fill", android: "lock", web: "lock" },
  failed: { ios: "exclamationmark", android: "priority_high", web: "priority_high" },
  // handed to another app (a text to Messages, a call to the phone): the act left Sylo, so the mark
  // says where it went, never "done" for something only you can finish there
  out: { ios: "arrow.up.right", android: "north_east", web: "north_east" },
};

const CHEVRON: SymbolViewProps["name"] = { ios: "chevron.right", android: "chevron_right", web: "chevron_right" };

/** The capsule's height and the mark inside it: concentric. */
const CAPSULE = 40;
const MARK = 24;
const INSET = (CAPSULE - MARK) / 2;
/** The least padding over and under the words (at 1× the 40 pt capsule gives an 18 pt line 11). */
const PAD_Y = 10;

/** The capsule's corner at this text size: half its one-line height (CardShell's morph lands on it too). */
export function receiptCorner(fontScale: number): number {
  return Math.max(CAPSULE, typeScale.footnote.lineHeight * fontScale + PAD_Y * 2) / 2;
}

export function Receipt({
  mark,
  text,
  actions,
  bare = false,
  onPress,
  hint,
}: {
  mark: ReceiptMark;
  text: string;
  actions?: ReceiptAction[];
  bare?: boolean;
  /** The receipt itself opens something (a closed browser's last page): its words are the button. */
  onPress?: () => void;
  hint?: string;
}) {
  const { colors, elevation } = useTheme();
  const fontScale = useFontScale();
  // over a picture or the Sylo sky the capsule is the cards' glass (./ground), a rim in place of its shadow: a shadow under a see-through capsule shows through it
  const over = useCardGround("surface");
  if (mark === "line") {
    return (
      <Text variant="footnote" accessible accessibilityLabel={text} style={[styles.line, { color: colors.text.secondary }]}>
        {unbroken(text, true)}
      </Text>
    );
  }
  // the first line sits in a one-line capsule's band and the mark centres on it, so the mark stays
  // concentric with the capsule's top corner however many lines follow (8 in at 1×)
  const line = typeScale.footnote.lineHeight * fontScale;
  const band = receiptCorner(fontScale) * 2;
  const padY = (band - line) / 2;
  const markTop = (band - MARK) / 2;
  const ink = mark === "done" || mark === "lock" || mark === "out";
  const fill = mark === "failed" ? colors.status.dangerSolid : ink ? colors.bg.inverse : colors.bg.muted;
  const glyph = mark === "failed" || ink ? colors.text.inverse : colors.text.secondary;
  const quiet = mark === "neutral" || mark === "working";
  return (
    <View
      style={[
        styles.capsule,
        { borderRadius: receiptCorner(fontScale) },
        bare ? null : over.glass ? { backgroundColor: over.ground, ...over.edge } : { backgroundColor: colors.bg.surface, boxShadow: elevation.card },
      ]}
    >
      <Words onPress={onPress} text={text} hint={hint}>
        <View style={[styles.mark, { marginTop: markTop, backgroundColor: fill }]}>
          {mark === "working" ? (
            <ActivityIndicator size="small" color={glyph} style={styles.spinner} />
          ) : (
            <SymbolView name={GLYPH[mark]} size={11} weight="bold" tintColor={glyph} />
          )}
        </View>
        <Text
          variant="footnote"
          lineBreakStrategyIOS="push-out"
          style={[styles.text, { paddingVertical: padY, color: quiet ? colors.text.secondary : colors.text.primary }]}
        >
          {unbroken(text, true)}
        </Text>
        {/* it opens something: a small chevron says so, on the words' first line */}
        {onPress ? (
          <SymbolView name={CHEVRON} size={11} weight="semibold" tintColor={colors.text.tertiary} style={[styles.chevron, { marginTop: band / 2 - 5.5 }]} />
        ) : null}
      </Words>
      {actions?.map((a) => (
        <PressableScale
          key={a.label}
          onPress={a.onPress}
          pressScale="pressSmall"
          accessibilityRole="button"
          accessibilityLabel={a.label}
          accessibilityHint={a.hint}
          style={styles.action}
        >
          <Text variant="footnote" style={[styles.actionText, { color: colors.accent.text }]}>
            {a.label}
          </Text>
        </PressableScale>
      ))}
    </View>
  );
}

/** The receipt's mark and words: one element, a button when the receipt opens something. */
function Words({ onPress, text, hint, children }: { onPress: (() => void) | undefined; text: string; hint: string | undefined; children: ReactNode }) {
  if (onPress === undefined)
    return (
      <View style={styles.main} accessible accessibilityLabel={text}>
        {children}
      </View>
    );
  return (
    <PressableScale
      onPress={onPress}
      pressScale="pressSmall"
      accessibilityRole="button"
      accessibilityLabel={text}
      accessibilityHint={hint}
      hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
      // the press's own wrapper gives way as the words do, so a long receipt wraps inside its capsule and never runs off it
      containerStyle={styles.press}
      style={styles.main}
    >
      {children}
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  capsule: {
    alignSelf: "flex-start",
    maxWidth: "100%",
    flexDirection: "row",
    alignItems: "center",
    paddingStart: INSET,
    paddingEnd: 8,
    minHeight: CAPSULE,
    borderCurve: "continuous",
  },
  main: { flexDirection: "row", alignItems: "flex-start", gap: 10, flexShrink: 1, paddingEnd: 8 },
  press: { flexShrink: 1, minWidth: 0 },
  mark: { width: MARK, height: MARK, borderRadius: MARK / 2, alignItems: "center", justifyContent: "center" },
  // the platform's small spinner is 20 pt: scaled to sit inside the 24 disc the way the 11 pt glyph does
  spinner: { transform: [{ scale: 0.7 }] },
  text: { flexShrink: 1, fontWeight: "500" },
  chevron: { width: 11, height: 11, marginStart: -4 },
  // in line with the words of the messages around it: a capsule's own inset, so a line and a capsule start in one place
  line: { alignSelf: "flex-start", paddingStart: INSET, paddingVertical: 4 },
  action: { minHeight: CAPSULE, paddingHorizontal: 8, justifyContent: "center" },
  actionText: { fontWeight: "600" },
});
