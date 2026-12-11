/**
 * A block's `Quote` (client protocol, rules 983 and 984): a written piece shown whole on one card, never split into messages. An email draft
 * with its To and Subject, a text to send someone, a note, a post. The words are the model's, so the card is a quiet card of the block's
 * family (the Heads-up's), never the send card of `sylo mail send --edit` (../../cards/artifacts/EmailCard), which carries an approval.
 *
 *   ╭──────────────────────────────────────╮
 *   │ (clay) Email to Marrielle Reyes    ⧉ │  the kind's clay picture (./quote-art), who it's for; Copy puts the whole piece on the clipboard
 *   │        Re: Make Payments access      │  its subject, and any other field, one line each
 *   │ ──────────────────────────────────── │
 *   │ Hi Marrielle,                        │  the words at the card's full width, every line break kept, selectable
 *   │                                      │
 *   │ Thanks for the nudge. I’m still …    │  a long piece folds after its first lines; a short one is whole
 *   │ Show all                             │
 *   │ [Open in Gmail ↗]                    │  the block's action, when it has one: it opens or edits, never sends
 *   ╰──────────────────────────────────────╯
 *
 * - Who it's for comes from the field a model names To (in English, Spanish or Korean); the Subject sits under it. Any other field, or a To in a
 *   language the card doesn't know, stays as a line of its own under the title, so nothing the model wrote is dropped.
 * - The fold is measured, not guessed (a hidden copy against one line of the same type), so it follows the text size. A piece folds only when it is
 *   much longer than the fold: one that would hide a line or two is shown whole.
 * - Over a picture or the Sylo sky the card is glass (../cards/ground), as the Heads-up is.
 *
 * Copy is the card's own: it changes nothing anywhere and is there for every kind. A send is never on the card; the block's Buttons ask
 * for it in words, and the send then goes through its own approval.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { UiQuoteField, UiQuoteKind } from "@sylo/protocol/client/ui";
import { Image } from "expo-image";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { copyLabel } from "@/core/platform/copy-feedback";
import { useCopy } from "@/core/platform/use-copy";
import { radius, useTheme } from "@/design";
import { atAlpha } from "@/design/backdrop/panels";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import { More } from "../cards/artifacts/kit";
import { useCardGround } from "../cards/ground";
import { LinkedText } from "./LinkedText";
import { QUOTE_ART } from "./quote-art";
import { kindLabel, type QuoteAction, quoteActionLabel, quoteHead, quoteText } from "./quote-head";

/** A glyph as SF Symbols and Material Symbols name it; the Material names are kept in the web build's icon cut (scripts/subset-fonts.py). */
const glyph = (ios: string, material: string): SymbolViewProps["name"] => ({ ios, android: material, web: material }) as SymbolViewProps["name"];

const OUT = glyph("arrow.up.right", "north_east");
const PENCIL = glyph("square.and.pencil", "edit");
const COPY = glyph("doc.on.doc", "content_copy");
const CHECK = glyph("checkmark", "check");

/** The least height of a button, in points: the platforms' own floor for a tap target. */
const TAP = 44;
/** The kind's clay picture, in points (the Heads-up's). */
const ART = 40;
const CARD_IN = 16;
/** A folded piece shows this many lines; it folds only past `FOLD_PAST`, so a fold never hides a line or two. */
const FOLD_LINES = 6;
const FOLD_PAST = 10;

export function UiQuote({
  kind,
  body,
  fields,
  action,
  onAction,
}: {
  kind: UiQuoteKind;
  body: string;
  fields: readonly UiQuoteField[];
  action?: QuoteAction;
  onAction: () => void;
}) {
  useLanguageUpdates();
  const { colors, isDark } = useTheme();
  // a bubble's grey with no edge; glass over a picture or the sky (../cards/ground)
  const { ground, edge } = useCardGround("bubble");
  const { phase, copy: write } = useCopy();
  const [open, setOpen] = useState(false);
  const [line, setLine] = useState(0);
  const [whole, setWhole] = useState(0);
  const label = kindLabel(kind);
  const { title, lines } = quoteHead(kind, fields);
  const copy = () => void write(quoteText(fields, body));
  // the words' lines, as wrapped at the card's width; until measured the piece is whole, as most are
  const long = line > 0 && Math.round(whole / line) > FOLD_PAST;
  // the tint is the words' own colour, faint: a button on the plain card, the glass and every tone of the sky alike (the Heads-up's)
  const tint = atAlpha(colors.text.primary, isDark ? 0.12 : 0.07);
  return (
    <View style={[styles.card, { backgroundColor: ground }, edge]}>
      <View style={styles.head}>
        <Image source={QUOTE_ART[kind]} style={styles.art} contentFit="contain" accessible={false} />
        <View style={styles.flex}>
          <Text variant="title.card" accessibilityRole="header">
            {title}
          </Text>
          {/* the lines are read with the words (quoteText), so they're drawn here only */}
          <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
            {lines.map((field, i) => (
              <Text key={i} variant="footnote" color="secondary" style={styles.line}>
                {field.label ? <Text variant="footnote" color="tertiary">{`${field.label}  `}</Text> : null}
                {field.value}
              </Text>
            ))}
          </View>
        </View>
        <PressableScale
          onPress={copy}
          haptic="select"
          accessibilityRole="button"
          accessibilityLabel={copyLabel(phase, t`Copy the ${{ kind: label.toLowerCase() }}`)}
          style={styles.copy}
        >
          {phase === "refused" ? (
            // a web page writes the clipboard only in answer to a tap: the words ask for one
            <Text variant="footnote" color="accent" style={styles.strong}>
              {copyLabel(phase, t`Copy`)}
            </Text>
          ) : (
            <SymbolView name={phase === "copied" ? CHECK : COPY} size={18} weight="medium" tintColor={colors.text.secondary} />
          )}
        </PressableScale>
      </View>
      <View style={[styles.words, { borderTopColor: colors.separator }]}>
        <View accessible accessibilityLabel={t`${{ label }}. ${{ quoteText: quoteText(fields, body) }}`}>
          <LinkedText variant="body" selectable numberOfLines={long && !open ? FOLD_LINES : undefined}>
            {body}
          </LinkedText>
        </View>
        <View style={styles.measure} pointerEvents="none" aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <Text variant="body" onLayout={(e) => setLine(e.nativeEvent.layout.height)}>
            <Trans>A</Trans>
          </Text>
          <Text variant="body" onLayout={(e) => setWhole(e.nativeEvent.layout.height)}>
            {body}
          </Text>
        </View>
        {long ? <More open={open} label={t`Show all`} onPress={() => setOpen((o) => !o)} style={styles.more} /> : null}
      </View>
      {action ? (
        <PressableScale
          onPress={onAction}
          haptic="select"
          accessibilityRole={action.kind === "open_url" ? "link" : "button"}
          accessibilityLabel={quoteActionLabel(action)}
          accessibilityHint={action.kind === "open_url" ? t`Shows the link before it opens` : undefined}
          containerStyle={[styles.actWrap, long ? styles.actAfterMore : null]}
          style={[styles.act, { backgroundColor: tint }]}
        >
          <Text variant="button.quiet" style={styles.actWords}>
            {quoteActionLabel(action)}
          </Text>
          <SymbolView name={action.kind === "draft" ? PENCIL : OUT} size={13} weight="semibold" tintColor={colors.text.secondary} />
        </PressableScale>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: radius.card,
    borderCurve: "continuous",
    overflow: "hidden",
    alignSelf: "stretch",
    paddingTop: 14,
    paddingHorizontal: CARD_IN,
    paddingBottom: CARD_IN,
  },
  flex: { flex: 1, minWidth: 0 },
  head: { flexDirection: "row", alignItems: "center", gap: 12 },
  art: { width: ART, height: ART },
  line: { marginTop: 2 },
  strong: { fontWeight: "600" },
  // the glyph's own reach, pulled into the card's edge so it lines up with the words under it
  copy: { minWidth: TAP, minHeight: TAP, marginEnd: -10, alignItems: "center", justifyContent: "center" },
  // the words take the card's whole width, under a hairline from edge to edge of the words
  words: { marginTop: 12, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth },
  measure: { position: "absolute", top: 0, left: 0, right: 0, opacity: 0 },
  more: { marginTop: 2 },
  actWrap: { alignSelf: "flex-start", marginTop: 14 },
  actAfterMore: { marginTop: 6 },
  act: { minHeight: TAP, borderRadius: 999, paddingHorizontal: 16, flexDirection: "row", alignItems: "center", gap: 6 },
  actWords: { flexShrink: 1 },
});
