/**
 * The pieces every chat card is built from, so a code request, an email draft and a sign-in read
 * as one family (in look, words and accessibility). Each card composes these inside its
 * CardShell; none of them is a card on its own.
 *
 *   <CardHead title="Sylo needs the code aircanada.com sent" site={{ domain: 'aircanada.com' }} />
 *   <CardHead title="Draft to Priya" surface="Gmail" glyph={{ ios: 'envelope', … }} />
 *   <Detail text={email.body} />                         // the whole payload, behind "Show all" past 6 lines
 *   <Actions primary={{ label: 'Send to Priya', onPress: send, haptic: 'commit' }} notNow={decline} />
 *   <Facts rows={[{ label: 'To', value: 'Priya Desai' }, …]} />
 *
 * - Titles are Sylo's sentence, sentence case, `headline` (never an all-caps eyebrow).
 *   With a glyph, the disc (40, on the disc scale) heads both lines: the title and the line under it
 *   share one left edge.
 * - The answers: the act and "Not now" beside it, equals in size (44 pt, half the row each): only the fill says which is the yes (the act
 *   solid, the decline the card's quiet grey), and the decline has no haptic. A third way ("Send a new code", "Sign
 *   in yourself", "Allow for this errand") is quieter: a word in the accent, centred under the pair,
 *   44 pt to hit. While the act is busy the others wait with it and look it (as the money card's Not
 *   now does); busy keeps its label.
 * - Show all never hides what you're agreeing to: past six lines it folds, and one tap shows all
 *   of it (KyKu clipped emails at 600 characters; Sylo never clips).
 * - Inner radii are concentric with the panel (radius − inset).
 * - A line that wraps keeps its last word company (`push-out` on iOS: no one-word last line), and a
 *   time or a size never breaks from its unit (`unbroken`: "9:35 PM", "38 GB").
 */

import { t } from "@lingui/core/macro";
import { Image, type ImageSource } from "expo-image";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { type ReactNode, useState } from "react";
import { type LayoutChangeEvent, StyleSheet, useWindowDimensions, View } from "react-native";
import { concentric, type HapticToken, radius, typeScale, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import type { SiteRef } from "@/mock/events";
import { BalancedText, Button, headLine, LetterDisc, lastWordsTogether, PressableScale, Text, useFirstLine } from "@/ui";
import { useFontScale } from "../../../ui/useFontScale";
import { pairId } from "./pair";
import { ACT_MAX } from "./size";

/** The panel's inner padding (CardShell's default): inner shapes are concentric with it. */
export const CARD_PAD = 16;

/**
 * Typesetting for a card's lines (the no-break space): a number keeps its unit ("9:35 PM",
 * "38 GB"), a flight its code ("TAP 1331"), and a "·" the word before it (a line never starts with
 * one). With `last`, the last two words stay together too: no one-word last line on any platform
 * (iOS's `push-out` misses some, as "…TAP 1331 · / $620" did, and web and Android have none).
 */
export function unbroken(s: string, last = false): string {
  const t = s
    .replace(/(\d) (AM|PM|GB|MB|KB|min)\b/g, "$1\u00A0$2")
    .replace(/\b([A-Z]{2,3}) (\d{1,4})\b/g, "$1\u00A0$2")
    .replace(/ · /g, "\u00A0· ");
  // the last word is everything after the last plain space ("2 pages" is already one)
  return last ? lastWordsTogether(t) : t;
}

export { useFirstLine };

/** The card's head: Sylo's sentence, and where it acts (a site's letter disc, or a service). */
export function CardHead({
  title,
  site,
  surface,
  glyph,
  art,
  detail,
  line,
  titleLines,
  inset = 0,
}: {
  title: string;
  site?: SiteRef;
  surface?: string;
  glyph?: SymbolViewProps["name"];
  /** A clay picture in the glyph's place (a text's speech bubble, a call's desk phone: ./phone/art), drawn bare at the disc's size. */
  art?: ImageSource;
  detail?: string;
  /** The line under the title in its own words (a sign-in's "Sylo needs it to …"), in place of "on site · detail"; the site's disc still heads it. */
  line?: string;
  /** Most lines the title takes before it is cut (a title someone else wrote: the card's answers must stay in view). */
  titleLines?: number;
  /** Room kept clear at the far end of the title and its line, so neither runs to the card's own edge. */
  inset?: number;
}) {
  const { colors } = useTheme();
  const disc = useFirstLine(typeScale.footnote.lineHeight, 16);
  const where = line ?? (site || surface || detail ? [site ? `on ${site.domain}` : surface, detail].filter(Boolean).join(" · ") : null);
  const words = (
    <View style={[styles.head, glyph || art ? styles.flex : null, inset ? { paddingEnd: inset } : null]}>
      {titleLines === undefined ? (
        <Text variant="headline" accessibilityRole="header" lineBreakStrategyIOS="push-out">
          {headLine(unbroken(title))}
        </Text>
      ) : (
        <BalancedText variant="headline" accessibilityRole="header" numberOfLines={titleLines}>
          {headLine(unbroken(title))}
        </BalancedText>
      )}
      {where ? (
        <View style={styles.where}>
          {site ? <LetterDisc domain={site.domain} size={16} style={{ marginTop: disc }} /> : null}
          <Text variant="footnote" color="tertiary" lineBreakStrategyIOS="push-out" style={styles.flex}>
            {unbroken(where, true)}
          </Text>
        </View>
      ) : null}
    </View>
  );
  if (art) {
    return (
      <View style={[styles.headRow, where ? null : styles.headRowCentred]}>
        <Image source={art} style={[styles.glyph, where ? styles.glyphTwoLines : null]} contentFit="contain" accessible={false} />
        {words}
      </View>
    );
  }
  if (!glyph) return words;
  return (
    // the disc heads the title and its line together (centred on the two of them; a long title wraps beside it)
    <View style={[styles.headRow, where ? null : styles.headRowCentred]}>
      <View style={[styles.glyph, where ? styles.glyphTwoLines : null, { backgroundColor: colors.bg.sunken }]}>
        <SymbolView name={glyph} size={18} weight="regular" tintColor={colors.text.primary} />
      </View>
      {words}
    </View>
  );
}

/** `disabled`: the act can't be done right now (an ask whose time has passed); it looks it, and the other answers still answer. */
export type Act = { label: string; onPress: () => void; haptic?: HapticToken; busy?: boolean; dimmed?: boolean; disabled?: boolean; hint?: string };

/**
 * A pair of answers kept one height ("Not now" is never smaller than the act). At
 * large text sizes one label can wrap while the other doesn't ("Take control" on two lines, "Not
 * now" on one); each reports its natural height, and both take the taller as their face's min height
 * (Button's `minHeight`). Measured afresh when the window's width, the text size or the labels change, so it never ratchets or holds a stale size.
 *
 *   const pair = usePairHeight(`${primary.label}|${notNowLabel}`);
 *   <View onLayout={pair.onLayout}><Button minHeight={pair.h} … /></View>   (×2)
 */
export function usePairHeight(key: string) {
  const fontScale = useFontScale();
  const { width } = useWindowDimensions();
  const id = pairId(fontScale, width, key);
  const [pair, setPair] = useState({ id, h: 0 });
  if (pair.id !== id) setPair({ id, h: 0 });
  const h = pair.id === id ? pair.h : 0;
  return {
    h: h || undefined,
    onLayout: (e: LayoutChangeEvent) => {
      const next = e.nativeEvent.layout.height;
      // both report in the same layout pass: keep the taller (an updater, so the second can't undo the first)
      setPair((p) => {
        const had = p.id === id ? p.h : 0;
        return next > had + 0.5 ? { id, h: next } : p;
      });
    },
  };
}

/**
 * The row a pair of answers sits in ("Not now" at the start, the act after it). Its faces are made again, and so measured again by the platform,
 * whenever the window's width or the text size changes. A "Not now" that hugs its words was seen drawn as "Not" on an Android foldable 9 to 20 s after a
 * resize and after a rotate, at text size 1.0 only, and the web, which measures a label on every layout, never shows it: the platform's text measure is
 * taken once for a face and not again on a window change (inferred, not read from the platform), so this takes it again by making the face again.
 * A label wraps or the pair stacks; it is never cut. Every pair of answers in Chat is drawn in one.
 */
export function Pair({ stacked = false, alone = false, children }: { stacked?: boolean; alone?: boolean; children: ReactNode }) {
  const fontScale = useFontScale();
  const { width } = useWindowDimensions();
  return (
    <View key={pairId(fontScale, width)} style={[styles.pair, stacked ? styles.pairStacked : null, alone ? styles.pairAlone : null]}>
      {children}
    </View>
  );
}

/**
 * The one "Not now" face of every pair of answers: Actions' and the onboarding cards' (Connect, Import). Beside the act it is the act's equal in size
 * (`even`: the same 44 pt face, half the row each, up to a pill's width), and only its fill says which is the yes, as for an approval's
 * "Send" beside a much smaller "Not now". `hug` false (a lone decline, or one stacked under the act) has the row to itself. No haptic.
 */
export function Decline({
  label = t`Not now`,
  onPress,
  disabled,
  hint,
  variant = "secondary",
  hug = true,
}: {
  label?: string;
  onPress: () => void;
  disabled?: boolean;
  hint?: string;
  variant?: "ghost" | "secondary";
  hug?: boolean;
}) {
  return (
    <View style={hug ? styles.act : null}>
      <Button size="card" variant={variant} label={label} onPress={onPress} haptic={null} disabled={disabled} accessibilityHint={hint} even={hug} />
    </View>
  );
}

/**
 * The card's answers on one line: "Not now" at the start and the act after it, half the row each, so the pair is one 44 pt line.
 * Where the labels do not fit (large text sizes, a narrow card) the act has the row and "Not now" sits centred under it. An optional third
 * way, quieter still.
 */
export function Actions({
  primary,
  notNow,
  extra,
  also,
  ways = [],
  notNowLabel = t`Not now`,
  notNowHint,
}: {
  primary?: Act;
  notNow?: () => void;
  extra?: Act;
  /** A fourth way, as quiet as the third, under it. */
  also?: Act;
  /** More quiet ways still (a sign-in's "Use a different login"): all of them share the row under the pair, wrapping as they must. */
  ways?: readonly Act[];
  notNowLabel?: string;
  notNowHint?: string;
}) {
  // the act is busy (a code being checked): nothing else answers until it's done, and it looks so
  const waiting = !!primary?.busy;
  const fontScale = useFontScale();
  const both = !!primary && !!notNow;
  // stacked at large text sizes; and a lone answer has the row to itself (a "Not now" with no act beside it, half a row at the far end, read as a leftover)
  const stacked = fontScale >= 1.3 || !both;
  const quiet = [extra, also, ...ways].filter((act): act is Act => act !== undefined);
  return (
    <View style={styles.actions}>
      <Pair stacked={stacked}>
        {primary ? (
          <View style={stacked ? null : styles.act}>
            <Button
              size="card"
              label={primary.label}
              onPress={primary.onPress}
              haptic={primary.haptic}
              loading={primary.busy}
              dimmed={primary.dimmed}
              disabled={primary.disabled}
              accessibilityHint={primary.hint}
              even={both && !stacked}
            />
          </View>
        ) : null}
        {notNow ? (
          <Decline
            label={notNowLabel}
            onPress={notNow}
            disabled={waiting}
            hint={notNowHint}
            variant="secondary"
            // a lone decline, or one stacked under the act, has the row to itself: no floor
            hug={both && !stacked}
          />
        ) : null}
      </Pair>
      {quiet.length > 1 ? (
        // the quiet ways side by side, wrapping as they must: stacked, their hit areas would overlap (each reaches past its words)
        <View style={styles.quietRow}>
          {quiet.map((act) => (
            <Quiet key={act.label} act={act} disabled={waiting} />
          ))}
        </View>
      ) : quiet[0] ? (
        <Quiet act={quiet[0]} disabled={waiting} />
      ) : null}
    </View>
  );
}

/** The third way: a word in the accent under the pair (never a third pill that looks like "Not now"). */
export function Quiet({ act, disabled }: { act: Act; disabled: boolean }) {
  const { colors } = useTheme();
  const off = disabled || !!act.busy;
  return (
    <PressableScale
      onPress={off ? undefined : act.onPress}
      disabled={disabled}
      haptic={off ? undefined : act.haptic}
      pressScale="pressSmall"
      accessibilityRole="button"
      accessibilityLabel={act.label}
      accessibilityHint={act.hint}
      accessibilityState={{ disabled: off, busy: !!act.busy }}
      containerStyle={styles.quietHit}
      style={styles.quiet}
    >
      <Text variant="subheadline" align="center" style={[styles.quietLabel, { color: off ? colors.text.disabled : colors.accent.text }]}>
        {act.label}
      </Text>
    </PressableScale>
  );
}

/**
 * Label · value rows (the approval card's rows, for any card): "To · Priya Desai". Every row is shown, whole. `labelWidth` widens the label
 * column for longer labels ("In reply to"), so none breaks inside a word.
 */
export function Facts({ rows, labelWidth }: { rows: readonly { label: string; value: string; note?: string }[]; labelWidth?: number }) {
  const { colors } = useTheme();
  // at accessibility sizes the label sits above its value (rows stack): a 52 pt label
  // column broke "From" into "Fro / m" at AX2
  const stacked = useFontScale() >= 1.35;
  return (
    <View style={[styles.facts, { borderColor: colors.separator }]}>
      {rows.map((r, i) => (
        <View
          // by place too: two rows can share a label (each file attached to a message)
          key={`${i}:${r.label}`}
          style={[styles.fact, stacked ? styles.factStacked : null, i > 0 ? { borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.separator } : null]}
          accessible
          accessibilityLabel={r.note ? t`${{ label: r.label }}: ${{ value: r.value }}. ${{ note: r.note }}` : t`${{ label: r.label }}: ${{ value: r.value }}`}
        >
          <Text variant="footnote" color="tertiary" style={stacked ? null : [styles.factLabel, labelWidth ? { width: labelWidth } : null]}>
            {r.label}
          </Text>
          <View style={stacked ? styles.flexStacked : styles.flex}>
            <Text variant="subheadline" style={styles.tabular} selectable>
              {unbroken(r.value)}
            </Text>
            {r.note ? (
              <Text variant="caption" color="tertiary">
                {r.note}
              </Text>
            ) : null}
          </View>
        </View>
      ))}
    </View>
  );
}

/**
 * Exactly what you're agreeing to, recessed: folded past six lines, all of it one tap away. `unfolded` shows it all, for a command the yes runs. `plain` has
 * no tray: the person's own words, on a card whose tray holds someone else's.
 *
 * Whether six lines hide anything is measured, not counted: an unseen copy of the whole text lays
 * out beside the folded one, and "Show all" appears when it's taller. (onTextLayout would count the
 * lines on iOS and Android, but never fires on web, where a long detail would be cut with no way to
 * read the rest.)
 */
export function Detail({
  text,
  children,
  mono = false,
  unfolded = false,
  plain = false,
}: {
  text?: string;
  children?: ReactNode;
  mono?: boolean;
  unfolded?: boolean;
  plain?: boolean;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const [folded, setFolded] = useState(0);
  const [whole, setWhole] = useState(0);
  const long = !unfolded && whole > folded + 1;
  const variant = mono ? "mono.code" : "subheadline";
  // "lands 9:35 PM" never leaves its PM on a line of its own
  const words = text === undefined ? undefined : unbroken(text);
  return (
    <View style={plain ? styles.detailPlain : [styles.detail, { backgroundColor: colors.bg.sunken }]}>
      {words !== undefined ? (
        <View>
          <Text
            variant={variant}
            numberOfLines={open || unfolded ? undefined : 6}
            onLayout={(e) => {
              if (!open) setFolded(e.nativeEvent.layout.height);
            }}
            selectable={!unfolded}
          >
            {words}
          </Text>
          <Text
            variant={variant}
            style={styles.unseen}
            onLayout={(e) => setWhole(e.nativeEvent.layout.height)}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            aria-hidden
          >
            {words}
          </Text>
        </View>
      ) : (
        children
      )}
      {long || open ? (
        <PressableScale
          onPress={() => setOpen((o) => !o)}
          pressScale="pressSmall"
          accessibilityRole="button"
          accessibilityLabel={open ? t`Show less` : t`Show all`}
          style={styles.more}
        >
          <Text variant="footnote" style={{ color: colors.accent.text, fontWeight: "600" }}>
            {open ? t`Show less` : t`Show all`}
          </Text>
        </PressableScale>
      ) : null}
    </View>
  );
}

/** A quiet line under a card's body: a deadline, a privacy fact ("Filled from your Vault. The model never sees it."). */
export function Note({ glyph, text, tone = "tertiary" }: { glyph?: SymbolViewProps["name"]; text: string; tone?: "tertiary" | "secondary" | "danger" }) {
  const { colors } = useTheme();
  const tint = tone === "danger" ? colors.status.dangerText : tone === "secondary" ? colors.text.secondary : colors.text.tertiary;
  const down = useFirstLine(typeScale.footnote.lineHeight, 12);
  return (
    <View style={styles.note} accessible accessibilityLabel={text}>
      {glyph ? <SymbolView name={glyph} size={12} tintColor={tint} style={[styles.noteGlyph, { marginTop: down }]} /> : null}
      <Text variant="footnote" lineBreakStrategyIOS="push-out" style={[styles.flex, { color: tint }]}>
        {unbroken(text, true)}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  // in a column (a stacked fact) it is only as tall as its words, never the height the list row offers
  flexStacked: { minWidth: 0 },
  head: { gap: 4 },
  headRow: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  headRowCentred: { alignItems: "center" },
  // the disc scale's 40 (16 / 24 / 32 / 40); with a line under the title it centres on the pair
  // (22 + 4 + 18 = 44 tall: 2 pt above)
  glyph: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
  glyphTwoLines: { marginTop: 2 },
  // a wrapped line keeps its disc on the first line (useFirstLine)
  where: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  actions: { gap: 8, marginTop: 2 },
  // the decline first in reading order on the line, the act after it; in the tree the act comes first, so a screen reader meets it first
  pair: { flexDirection: "row-reverse", alignItems: "center", gap: 8 },
  pairStacked: { flexDirection: "column", alignItems: "stretch" },
  // a lone decline sits centred on its line
  pairAlone: { justifyContent: "center" },
  // the act fills the row on a phone and stops at a pill's width on a wide screen, so it never stretches across a desktop card
  act: { flex: 1, maxWidth: ACT_MAX },
  // the word's own 20 pt line inside a 44 pt target: 16 pt clear of the pill above, and its last
  // 12 pt sit in the panel's padding, so the word ends a padding's width from the card's edge
  quietHit: { alignSelf: "center", marginTop: -4, marginBottom: -12 },
  // a wrapped line gives back what quietHit takes above and below, so two lines stand 44 pt apart
  quietRow: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", rowGap: 16 },
  quiet: { minHeight: 44, paddingHorizontal: 16, justifyContent: "center" },
  quietLabel: { fontWeight: "600" },
  facts: { borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth },
  fact: { flexDirection: "row", alignItems: "flex-start", gap: 12, paddingVertical: 8 },
  factLabel: { width: 52, paddingTop: 1 },
  factStacked: { flexDirection: "column", gap: 2 },
  tabular: { fontVariant: ["tabular-nums"] },
  detail: { borderRadius: concentric(radius.panel, CARD_PAD), borderCurve: "continuous", padding: 14, gap: 8 },
  detailPlain: { gap: 8 },
  more: { alignSelf: "flex-start", minHeight: 32, justifyContent: "center" },
  // the whole text, laid out at the same width but never seen, touched or read aloud
  unseen: { position: "absolute", top: 0, start: 0, end: 0, opacity: 0, pointerEvents: "none", userSelect: "none" },
  note: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  noteGlyph: { width: 12, height: 12 },
});
