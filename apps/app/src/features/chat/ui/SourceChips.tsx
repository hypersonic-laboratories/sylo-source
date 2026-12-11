/**
 * A reply's sources, in place of its line of links (./source-chips `sourceRun`). Several sources are one pill, the sites' discs stacked and "Sources · 4";
 * a tap opens the list below it (each source's title and site, each opening its page as any link in a reply does, `LinkOpen`) and a second tap closes it.
 * One source is the same pill, "Sources · 1", that opens a list of one: the control reads the same at the end of every reply. The discs are
 * the sites' own favicons (vault/SiteIcon `faviconOnly`: this device asks the cited site itself, never an icon service or Sylo's servers), the letter disc
 * until one loads and where a site has none; the web build, whose content policy loads no picture from another address, keeps the letters.
 *
 *   <SourceChips run={run} open={openLink} />
 */
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { radius, useTheme } from "@/design";
import { SiteIcon } from "@/features/vault/SiteIcon";
import { PressableScale, Text } from "@/ui";

import { opensList, pillLabel, pillText, type SourceRun, sourceLabel, sourceRows } from "./source-chips";

/** `open` is how a tap opens a page: the one a reply's links use (fx/StreamingText `LinkOpen`), given here so this file need not import it back. */
export function SourceChips({ run, open }: { run: SourceRun; open: (href: string) => void }) {
  const { colors } = useTheme();
  const [listed, setListed] = useState(false);
  const rows = sourceRows(run.sources);
  const pill = [styles.pill, { backgroundColor: colors.bg.sunken, borderColor: colors.border.default }];
  return (
    <View style={styles.column}>
      <PressableScale
        onPress={() => setListed((v) => !v)}
        accessibilityRole="button"
        accessibilityState={{ expanded: listed }}
        accessibilityLabel={pillLabel(run)}
        style={pill}
      >
        <View style={styles.stack} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
          {[...new Set(run.sources.map((s) => s.host))].slice(0, 4).map((host, i, shown) => (
            <View key={host} style={[styles.ring, { backgroundColor: colors.bg.sunken, marginStart: i === 0 ? 0 : -6, zIndex: shown.length - i }]}>
              <SiteIcon domain={host} size={16} faviconOnly />
            </View>
          ))}
        </View>
        <Text variant="caption" color="secondary" style={styles.label}>
          {pillText(run)}
        </Text>
      </PressableScale>
      {listed && opensList(run) ? (
        <View style={[styles.list, { borderColor: colors.border.default }]}>
          {run.sources.map((s, i) => (
            <PressableScale
              key={s.href}
              onPress={() => open(s.href)}
              accessibilityRole="link"
              accessibilityLabel={sourceLabel(s)}
              style={[styles.item, i > 0 ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border.default } : null]}
            >
              <SiteIcon domain={s.host} size={24} faviconOnly />
              <View style={styles.itemWords}>
                <Text variant="footnote" numberOfLines={1}>
                  {rows[i]?.title}
                </Text>
                {rows[i]?.sub ? (
                  <Text variant="caption" color="tertiary" numberOfLines={1}>
                    {rows[i]?.sub}
                  </Text>
                ) : null}
              </View>
            </PressableScale>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  column: { gap: 8, alignItems: "flex-start" },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: 28,
    paddingStart: 6,
    paddingEnd: 10,
    borderRadius: radius.full,
    borderWidth: StyleSheet.hairlineWidth,
    borderCurve: "continuous",
    maxWidth: "100%",
    alignSelf: "flex-start",
  },
  // The label sizes the pill and never shrinks. It is drawn in the system face: on Android Inter's measured width came out short of its glyphs in a label that hugs its words (the count was
  // cut, and measuring again once the faces were in did not help), and the system face measures what it draws.
  label: { flexShrink: 0, fontFamily: undefined },
  stack: { flexDirection: "row", alignItems: "center" },
  ring: { padding: 1.5, borderRadius: 10 },
  list: { alignSelf: "stretch", borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.row, borderCurve: "continuous", overflow: "hidden" },
  item: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 8, paddingHorizontal: 10 },
  itemWords: { flex: 1, gap: 1 },
});
