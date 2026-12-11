/**
 * Your Sylo's list pieces: a section heading, a row (disc, title, line, meta), a glyph disc, an
 * empty state, and the way out of the sheet to a thing or a page.
 *
 *   <Heading title="Today" />
 *   <ListRow leading={<LetterDisc domain="tap.pt" size={40} />} title="Lisbon, Oct 12–15"
 *            line="Ranked your 4 options · 6 steps" meta="8:49 AM" onPress={…} />
 *
 * Rows are one accessibility element with everything they say.
 */

import { t } from "@lingui/core/macro";
import { type Href, router } from "expo-router";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { EmptyArt, type EmptyArtName, useEmptyArt } from "@/presence/media/EmptyArt";
import { lastWordsTogether, PressableScale, Text } from "@/ui";
import { useFontScale } from "../../ui/useFontScale";

/**
 * Leave for a thing, a page or Chat. The sheet: the stack below takes the route and the sheet goes.
 * The web's right sidebar: the page beside it takes the route and it stays (lying over the page, it
 * steps aside: SyloPanel registers that here).
 */
export function leaveTo(href: Href) {
  leaveWith(() => router.navigate(href));
}

/** `leaveTo` for a way out that is not a plain route (a message opened in the chat). */
export function leaveWith(go: () => void) {
  beforeLeave?.();
  go();
}

let beforeLeave: (() => void) | null = null;

/** The web's panel: what to do when a row leaves (SyloPanel.web.tsx). */
export function leavingFromPanel(fn: () => void) {
  beforeLeave = fn;
}

export function Heading({ title, first = false }: { title: string; first?: boolean }) {
  return (
    <Text variant="headline" accessibilityRole="header" style={[styles.heading, first && styles.headingFirst]}>
      {title}
    </Text>
  );
}

/** A round tile holding a mark. */
export function MarkDisc({ children, size = 40 }: { children: ReactNode; size?: number }) {
  const { colors } = useTheme();
  return <View style={[styles.disc, { width: size, height: size, borderRadius: size / 2, backgroundColor: colors.bg.sunken }]}>{children}</View>;
}

export function GlyphDisc({ icon, size = 40 }: { icon: SymbolViewProps["name"]; size?: number }) {
  const { colors } = useTheme();
  return (
    <MarkDisc size={size}>
      <SymbolView name={icon} size={Math.round(size * 0.45)} weight="regular" tintColor={colors.text.secondary} />
    </MarkDisc>
  );
}

type ListRowProps = {
  leading?: ReactNode;
  title: string;
  line?: string;
  meta?: string;
  /** Under the text, in its column: a task's progress. */
  below?: ReactNode;
  trailing?: ReactNode;
  /** A chevron after the text: this row opens something. */
  chevron?: boolean;
  onPress?: () => void;
  accessibilityHint?: string;
};

export function ListRow({ leading, title, line, meta, below, trailing, chevron = false, onPress, accessibilityHint }: ListRowProps) {
  const { colors } = useTheme();
  const fontScale = useFontScale();
  return (
    <PressableScale
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole={onPress ? "button" : "text"}
      pressScale="pressLarge"
      accessibilityLabel={[title, line, meta].filter(Boolean).join(". ")}
      accessibilityHint={accessibilityHint}
      style={styles.row}
    >
      {leading ? <View style={styles.leading}>{leading}</View> : null}
      <View style={styles.body}>
        {/* a domain is one long word: at AX sizes the title and its line never break inside one
            ("aircanada.c / om", "opentable.co / m") */}
        <Text variant="headline" wholeWords>
          {title}
        </Text>
        {line ? (
          <Text variant="subheadline" color="secondary" wholeWords>
            {line}
          </Text>
        ) : null}
        {meta ? (
          <Text variant="footnote" color="tertiary" style={styles.meta}>
            {meta}
          </Text>
        ) : null}
        {below}
      </View>
      {trailing}
      {chevron ? (
        // on the title's first line, at any text size
        <View style={{ marginTop: Math.max(0, (TITLE_LINE * fontScale - CHEVRON) / 2) }}>
          <SymbolView
            name={{ ios: "chevron.right", android: "chevron_right", web: "chevron_right" }}
            size={13}
            weight="semibold"
            tintColor={colors.text.tertiary}
          />
        </View>
      ) : null}
    </PressableScale>
  );
}

/** An empty section: what the place is, what fills it, with room for one action; filmed, its scene above the words where it has one. */
export function Empty({ title, line, art, children }: { title: string; line: string; art?: EmptyArtName; children?: ReactNode }) {
  useLanguageUpdates();
  const showArt = useEmptyArt() && art !== undefined;
  return (
    <View style={styles.empty} accessible accessibilityLabel={t`${title}. ${line}`}>
      {showArt ? <EmptyArt name={art} size={128} /> : null}
      <Text variant="headline" align="center" lineBreakStrategyIOS="push-out">
        {title}
      </Text>
      <Text variant="subheadline" color="secondary" align="center" lineBreakStrategyIOS="push-out">
        {lastWordsTogether(line)}
      </Text>
      {children}
    </View>
  );
}

/** The headline line a chevron sits on (22 pt, growing with the text). */
const TITLE_LINE = 22;
const CHEVRON = 16;

const styles = StyleSheet.create({
  heading: { marginTop: 28, marginBottom: 6 },
  headingFirst: { marginTop: 20 },
  disc: { alignItems: "center", justifyContent: "center" },
  row: { flexDirection: "row", alignItems: "flex-start", gap: 14, paddingVertical: 12 },
  leading: { paddingTop: 2 },
  body: { flex: 1, minWidth: 0, gap: 2 },
  meta: { marginTop: 2, fontVariant: ["tabular-nums"] },
  empty: { alignItems: "center", gap: 6, paddingVertical: 48, paddingHorizontal: 24 },
});
