/**
 * /lab?section=icons — the kind glyphs first (the Journal, Approvals and Routines rows' icons: twenty
 * drawn in code, on their discs and bare, with the fallback they replace), then the three judged
 * tab-glyph directions side by side:
 * every glyph at 16, 24 and 64 pt in both states, each set as a bar, and the shipped one marked.
 * "Use in the bar" swaps the live tab bar to that set (dev only; the same as `?iconset=` on a tab
 * route; iOS uses the matching review symbol sets). Drawn with react-native-svg on every platform:
 * this page shows the 24-unit paths themselves (iOS draws the generated symbol sets in the bar).
 *
 * The bar is Chat · Today · Things · Library · Mepedia, all in one capsule.
 * Search left the bar; its glyph stays in every set and is shown here, marked, so the
 * set can be swapped back without a redesign.
 */
import { router } from "expo-router";
import { StyleSheet, View } from "react-native";
import Svg, { Path } from "react-native-svg";

import { radius, useTheme } from "@/design";
import { KIND_GLYPH_IDS, KIND_GLYPH_VIEWBOX, KIND_GLYPHS } from "@/design/glyphs/sylo-kinds";
import { NAV_GLYPH_VIEWBOX, type NavGlyphId, type NavGlyphPaths, syloNavGlyphs } from "@/design/glyphs/sylo-nav";
import { NAV_ICON_SET_KEYS, NAV_ICON_SETS, type NavIconSetKey } from "@/dev/nav-iconsets";
import { setNavGlyphSet, useNavGlyphSetKey } from "@/nav/glyphSet";
import { TABS } from "@/nav/tabs";
import { KindDisc, LetterDisc, PressableScale, Text } from "@/ui";

import { Card, Section } from "./LabKit";

/** Every glyph in the set, bar order, then the ones kept out of the bar (Search). */
const ALL = Object.keys(syloNavGlyphs) as NavGlyphId[];
const IN_BAR = new Set<NavGlyphId>(TABS.map((t) => t.id));
const NAME: Record<NavGlyphId, string> = {
  chat: "Chat",
  feed: "Feed",
  ideas: "Ideas",
  today: "Today",
  things: "Tasks",
  library: "Drive",
  mepedia: "Mepedia",
  remote: "Code",
  search: "Search",
};
/** The form iOS draws: solid, except Search's plain lens. */
const iosForm = (g: NavGlyphPaths, id: NavGlyphId) => (id === "search" ? g.idle : g.selected);

function G({ d, size, color }: { d: string; size: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox={NAV_GLYPH_VIEWBOX}>
      <Path d={d} fill={color} />
    </Svg>
  );
}

export function IconsSection() {
  const { colors } = useTheme();
  const live = useNavGlyphSetKey();
  return (
    <>
      <Section
        title={`Kind glyphs · ${KIND_GLYPH_IDS.length}`}
        note="The rows' icons in the Journal, Approvals and Routines (features/sylo/kinds.ts picks one). Each: on its 40 pt disc, then bare at 20 pt. Anything without a kind keeps its letter disc, last."
      >
        <Card style={styles.kinds}>
          {KIND_GLYPH_IDS.map((id) => (
            <View key={id} style={styles.kind}>
              <KindDisc kind={id} />
              <Svg width={20} height={20} viewBox={KIND_GLYPH_VIEWBOX}>
                <Path d={KIND_GLYPHS[id]} fill={colors.text.primary} />
              </Svg>
              <Text variant="caption2" color="tertiary" numberOfLines={1}>
                {id}
              </Text>
            </View>
          ))}
          <View style={styles.kind}>
            <LetterDisc domain="northside.ca" size={40} />
            <View style={styles.kindBare} />
            <Text variant="caption2" color="tertiary" numberOfLines={1}>
              fallback
            </Text>
          </View>
        </Card>
      </Section>

      <Section
        title="Tab glyphs · three directions"
        note="Each cell: idle then selected, at 24 and 16 pt. Android and web draw idle → selected; iOS draws the solid form in both states. Search is kept in every set but is not in the bar."
      >
        <Card style={styles.compare}>
          <View style={styles.cmpRow}>
            <View style={styles.cmpHead} />
            {NAV_ICON_SET_KEYS.map((k) => (
              <View key={k} style={styles.cmpCell}>
                <Text variant="caption.strong" color={NAV_ICON_SETS[k].winner ? "accent" : "secondary"}>
                  {NAV_ICON_SETS[k].winner ? `${k} ★` : k}
                </Text>
              </View>
            ))}
          </View>
          {ALL.map((id) => (
            <View key={id} style={[styles.cmpRow, !IN_BAR.has(id) && styles.kept]}>
              <View style={styles.cmpHead}>
                <Text variant="caption" color="secondary">
                  {NAME[id]}
                </Text>
                {!IN_BAR.has(id) ? (
                  <Text variant="caption2" color="tertiary">
                    kept, not in bar
                  </Text>
                ) : null}
              </View>
              {NAV_ICON_SET_KEYS.map((k) => (
                <Pair key={k} g={NAV_ICON_SETS[k].glyphs[id]} />
              ))}
            </View>
          ))}
        </Card>
      </Section>

      {NAV_ICON_SET_KEYS.map((k) => (
        <SetCard key={k} k={k} live={live === k} />
      ))}

      <Section title="Use a direction in the bar" note="Sticks until changed. On a tab route, ?iconset=pod|plush|native does the same.">
        <View style={styles.buttons}>
          {NAV_ICON_SET_KEYS.map((k) => (
            <PressableScale
              key={k}
              accessibilityRole="button"
              accessibilityState={{ selected: live === k }}
              accessibilityLabel={`Use ${NAV_ICON_SETS[k].label} in the tab bar`}
              onPress={() => {
                setNavGlyphSet(k);
                router.navigate(`/today?iconset=${k}`);
              }}
              style={[styles.button, { backgroundColor: live === k ? colors.bg.inverse : colors.bg.sunken }]}
            >
              <Text variant="subheadline.strong" style={{ color: live === k ? colors.text.inverse : colors.text.primary }}>
                {k}
              </Text>
            </PressableScale>
          ))}
        </View>
      </Section>
    </>
  );
}

function Pair({ g }: { g: NavGlyphPaths }) {
  const { colors } = useTheme();
  return (
    <View style={styles.cmpCell}>
      <View style={styles.pair}>
        <G d={g.idle} size={24} color={colors.text.primary} />
        <G d={g.selected} size={24} color={colors.accent.text} />
      </View>
      <View style={styles.pair}>
        <G d={g.idle} size={16} color={colors.text.primary} />
        <G d={g.selected} size={16} color={colors.text.primary} />
      </View>
    </View>
  );
}

/** A bar as drawn: the capsule's tabs (the first selected). `ios`: solid forms, labels in the tint. */
function Bar({ glyphs, ios }: { glyphs: Record<NavGlyphId, NavGlyphPaths>; ios: boolean }) {
  const { colors } = useTheme();
  const size = ios ? 25 : 24;
  return (
    <View style={styles.barRow}>
      <View style={[styles.bar, { backgroundColor: colors.bg.sunken }]}>
        {TABS.map((t, i) => {
          const g = glyphs[t.id];
          const tint = i === 0 ? colors.accent.text : colors.text.primary;
          return (
            <View key={t.id} style={styles.barItem}>
              <G d={ios ? iosForm(g, t.id) : i === 0 ? g.selected : g.idle} size={size} color={tint} />
              <Text variant="caption2" color={i === 0 ? "accent" : "primary"}>
                {t.label}
              </Text>
            </View>
          );
        })}
      </View>
    </View>
  );
}

function SetCard({ k, live }: { k: NavIconSetKey; live: boolean }) {
  const { colors } = useTheme();
  const set = NAV_ICON_SETS[k];
  const ids = TABS.map((t) => t.id);
  return (
    <Section title={`${set.winner ? "★ " : ""}${set.label}${live ? " · in the bar now" : ""}`} note={set.note}>
      <Card style={set.winner ? { borderWidth: 2, borderColor: colors.accent.text } : undefined}>
        <Text variant="caption" color="tertiary">
          64 pt · idle
        </Text>
        <View style={styles.row64}>
          {ids.map((id) => (
            <G key={id} d={set.glyphs[id].idle} size={64} color={colors.text.primary} />
          ))}
        </View>
        <Text variant="caption" color="tertiary">
          64 pt · selected
        </Text>
        <View style={styles.row64}>
          {ids.map((id) => (
            <G key={id} d={set.glyphs[id].selected} size={64} color={colors.text.primary} />
          ))}
        </View>
        <Text variant="caption" color="tertiary">
          Android / web bar (Chat selected) · iOS bar (solid in both states)
        </Text>
        <Bar glyphs={set.glyphs} ios={false} />
        <Bar glyphs={set.glyphs} ios />
        <View style={styles.row16}>
          {ALL.map((id) => (
            <G key={id} d={set.glyphs[id].idle} size={16} color={colors.text.secondary} />
          ))}
          <View style={{ width: 8 }} />
          {ALL.map((id) => (
            <G key={id} d={set.glyphs[id].selected} size={16} color={colors.text.secondary} />
          ))}
        </View>
      </Card>
    </Section>
  );
}

const styles = StyleSheet.create({
  kinds: { flexDirection: "row", flexWrap: "wrap", rowGap: 14, paddingHorizontal: 6 },
  kind: { width: "20%", alignItems: "center", gap: 6 },
  kindBare: { width: 20, height: 20 },
  compare: { gap: 10, paddingHorizontal: 10 },
  cmpRow: { flexDirection: "row", alignItems: "center" },
  kept: { opacity: 0.55 },
  cmpHead: { width: 64 },
  cmpCell: { flex: 1, alignItems: "center", gap: 6 },
  pair: { flexDirection: "row", gap: 8, alignItems: "center" },
  row64: { flexDirection: "row", justifyContent: "space-between" },
  // six glyphs × two states at 16 pt fit one row on a 390 pt screen at an 8 pt gap (10 wrapped Search)
  row16: { flexDirection: "row", gap: 8, alignItems: "center", justifyContent: "center", paddingTop: 4 },
  barRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  bar: { flex: 1, flexDirection: "row", justifyContent: "space-around", paddingVertical: 8, borderRadius: radius.full, borderCurve: "continuous" },
  barItem: { alignItems: "center", gap: 2, minWidth: 48 },
  buttons: { flexDirection: "row", gap: 8 },
  button: { borderRadius: radius.full, paddingHorizontal: 16, height: 40, justifyContent: "center", borderCurve: "continuous" },
});
