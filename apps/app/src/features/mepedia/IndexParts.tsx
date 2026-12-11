/**
 * The index's parts, shared by the phone's page under the map and the web's panel beside it (when
 * no page is picked): a section's heading, a newest line with its receipt (Recently learned), and
 * one of Memory's tools. Every row starts its words at the same place (54: a 40 pt column and the
 * rows' 14 pt gap), so the index reads as one list.
 */
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { StyleSheet, View } from "react-native";

import { useTheme } from "@/design";
import { PressableScale, Text } from "@/ui";
import { useFontScale } from "../../ui/useFontScale";
import { PageAvatar } from "./PageAvatar";
import { AX_TOP, ROW_AVATAR, ROW_GAP } from "./PageRow";
import type { PageEntry, PageLine } from "./pages/source";
import type { Source } from "./types";
import { sourceChip } from "./words";

/** A second-level heading (react-native-web renders it <h2>; native ignores the level). */
export const H2 = { "aria-level": 2 } as object;

export function SectionTitle({ title, style }: { title: string; style?: object }) {
  return (
    <Text variant="title.3" accessibilityRole="header" {...H2} style={[styles.sectionTitle, style]}>
      {title}
    </Text>
  );
}

/** One of Memory's tools: a glyph on a soft disc (aligned with the pages' avatars), its name, and a chevron when it opens a page. */
export function ToolRow({
  icon,
  title,
  onPress,
  hint,
  opens = false,
  danger = false,
  carded = false,
}: {
  icon: SymbolViewProps["name"];
  title: string;
  onPress: () => void;
  hint: string;
  opens?: boolean;
  /** A row that takes something away (Forget everything): its words and glyph in the danger colour. */
  danger?: boolean;
  /** In a card of a sheet (ui/SheetParts): padded in from the card's edge, its glyph's disc a step off the card. */
  carded?: boolean;
}) {
  const { colors } = useTheme();
  const tall = useFontScale() >= AX_TOP;
  return (
    <PressableScale
      onPress={onPress}
      pressScale="pressLarge"
      accessibilityRole={opens ? "link" : "button"}
      accessibilityLabel={title}
      accessibilityHint={hint}
      style={[styles.tool, carded && styles.toolCarded, tall && styles.rowTall]}
    >
      <View style={[styles.toolIcon, { backgroundColor: carded ? colors.bg.surfaceRaised : colors.bg.sunken }]}>
        <SymbolView name={icon} size={18} weight="regular" tintColor={danger ? colors.status.dangerText : colors.text.primary} />
      </View>
      <Text variant="body" style={[styles.toolTitle, danger && { color: colors.status.dangerText }]}>
        {title}
      </Text>
      {opens ? (
        <SymbolView
          name={{ ios: "chevron.right", android: "chevron_right", web: "chevron_right" }}
          size={13}
          weight="semibold"
          tintColor={colors.text.tertiary}
        />
      ) : null}
    </PressableScale>
  );
}

/**
 * A newest line with its receipt: the fact, then whose page and where it came from (pages/view.ts
 * `recentLines`: only where the source says where lines came from). The page's disc
 * is 32 (it says whose line it is, a step under the index's 40) in the index's 40 pt column, so every
 * row starts its words at the same place (54).
 */
export function Learned({
  page,
  fact,
  source,
  now,
  hint,
  onOpen,
  onHover,
}: {
  page: PageEntry;
  fact: PageLine;
  source: Source;
  now: number;
  hint: string;
  onOpen: () => void;
  onHover?: (inside: boolean) => void;
}) {
  const who = page.name;
  const from = sourceChip(source, now);
  const tall = useFontScale() >= AX_TOP;
  return (
    <PressableScale
      onPress={onOpen}
      onHoverIn={onHover ? () => onHover(true) : undefined}
      onHoverOut={onHover ? () => onHover(false) : undefined}
      pressScale="pressLarge"
      accessibilityRole="link"
      accessibilityLabel={`${fact.text}. ${who}. ${from}`}
      accessibilityHint={hint}
      style={[styles.learned, tall && styles.rowTall]}
    >
      <View style={styles.learnedDisc}>
        <PageAvatar page={page} size={32} />
      </View>
      <View style={styles.learnedBody}>
        <Text variant="body">{fact.text}</Text>
        {/* wraps rather than clipping where it came from at large sizes */}
        <Text variant="footnote" color="tertiary" style={styles.tabular}>
          {`${who} · ${from}`}
        </Text>
      </View>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  sectionTitle: { marginBottom: 6 },
  learned: { flexDirection: "row", alignItems: "center", gap: ROW_GAP, paddingVertical: 10 },
  rowTall: { alignItems: "flex-start" },
  learnedDisc: { width: ROW_AVATAR, alignItems: "center" },
  learnedBody: { flex: 1, minWidth: 0, gap: 2 },
  tool: { flexDirection: "row", alignItems: "center", gap: ROW_GAP, minHeight: 56, paddingVertical: 8 },
  toolCarded: { paddingHorizontal: 14 },
  toolIcon: { width: ROW_AVATAR, height: ROW_AVATAR, borderRadius: ROW_AVATAR / 2, alignItems: "center", justifyContent: "center" },
  toolTitle: { flex: 1 },
  tabular: { fontVariant: ["tabular-nums"] },
});
