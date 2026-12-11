/**
 * /lab?section=nav — the presence accessory in BOTH placements × every state (the live bar never
 * minimises yet, so the inline copy can't be seen there), plus the tab glyphs at bar size and at
 * iPhone Duo's icon-only column size (every glyph must read without its label). The bar is Chat ·
 * Today · Things · Library · Mepedia, all in one capsule.
 *
 * The capsules here are a stand-in for the system's UITabAccessory glass (a GlassView over a wash),
 * sized like the real one; the content inside is the exact component the bar hosts.
 */
import { StyleSheet, View } from "react-native";
import Svg, { Path } from "react-native-svg";

import { radius, useTheme } from "@/design";
import { NAV_GLYPH_VIEWBOX, type NavGlyphId } from "@/design/glyphs/sylo-nav";
import { Sky } from "@/fx";
import { AccessoryContent } from "@/nav/accessory/AccessoryContent";
import { type AccessoryDevState, type AccessoryView, deriveAccessory } from "@/nav/accessory/store";
import { useNavGlyphs } from "@/nav/glyphSet";
import { TABS } from "@/nav/tabs";

import { useLook } from "@/state/look";
import { Glass, Switch, Text } from "@/ui";

import { Caption, Section } from "./LabKit";

// idle draws nothing, so it has no capsule to show
const STATES: AccessoryDevState[] = ["undo", "needs", "working", "news", "sealed", "offline"];
const NAME = "Sylo";

function viewFor(state: AccessoryDevState): AccessoryView {
  const base = { name: NAME, items: [], activeTurnId: null, news: null };
  if (state === "undo") {
    const undo = { id: 0, label: "Archived 3 emails", short: "Archived", startedAt: Date.now(), ms: 60000, run: () => {} };
    return deriveAccessory({ ...base, mood: "idle", undo, dev: undefined });
  }
  const mood = state === "working" ? "working" : state === "needs" ? "needsYou" : state === "sealed" ? "sealed" : state === "offline" ? "offline" : "idle";
  return deriveAccessory({ ...base, mood, undo: null, dev: state === "sealed" || state === "offline" ? undefined : state });
}

/** A tab glyph as the iOS bar draws it: the solid form (Search, kept out of the bar, would be the plain lens). */
function BarGlyph({ id, size, color }: { id: NavGlyphId; size: number; color: string }) {
  const g = useNavGlyphs()[id];
  return (
    <Svg width={size} height={size} viewBox={NAV_GLYPH_VIEWBOX}>
      <Path d={id === "search" ? g.idle : g.selected} fill={color} />
    </Svg>
  );
}

export function NavSection() {
  const { colors } = useTheme();
  const look = useLook();
  return (
    <>
      <Section
        title="Look (the same as Settings → Appearance)"
        note="Persisted (sylo.look). Reduce transparency turns every SyloNav surface, the composer and every Glass solid on every platform: the only path in Safari, Firefox and on Android. Shortcuts: ⌘/Ctrl 1–5 on web (bar order, Mepedia 5)."
      >
        <View style={styles.toggle}>
          <Text variant="body">Reduce transparency</Text>
          <Switch accessibilityLabel="Reduce transparency" value={look.reduceTransparency} onValueChange={(v) => look.set({ reduceTransparency: v })} />
        </View>
        <View style={styles.toggle}>
          <Text variant="body">Keyboard shortcuts (web)</Text>
          <Switch accessibilityLabel="Keyboard shortcuts" value={look.keyboardShortcuts} onValueChange={(v) => look.set({ keyboardShortcuts: v })} />
        </View>
      </Section>

      <Section
        title="Accessory · regular and inline"
        note="Priority Undo > Needs you > Working > News > Sealed or Offline; idle draws nothing. Regular sits above the bar; inline sits beside the minimised bar."
      >
        <View style={styles.stage}>
          <View style={StyleSheet.absoluteFill} pointerEvents="none">
            <Sky intensity="panel" moving={false} />
          </View>
          {STATES.map((s) => {
            const view = viewFor(s);
            return (
              <View key={s} style={styles.pair}>
                <Text variant="caption.strong" color="secondary">
                  {s}
                </Text>
                <Glass style={styles.regular}>
                  <AccessoryContent view={view} placement="regular" />
                </Glass>
                <View style={styles.inlineRow}>
                  <Glass style={styles.minimised}>
                    <BarGlyph id="today" size={24} color={colors.accent.text} />
                  </Glass>
                  <Glass style={styles.inline}>
                    <AccessoryContent view={view} placement="inline" />
                  </Glass>
                </View>
              </View>
            );
          })}
        </View>
      </Section>

      <Section
        title="Tab glyphs"
        note="Sylo's own set (all directions: section=icons). Capsule: Chat · Today · Things · Drive · Mepedia. iOS: solid in both states (tint + lens carry selection). Bar ~25 pt with label; Duo's vertical column is icon-only."
      >
        <View style={styles.glyphRow}>
          <View style={[styles.glyphs, { backgroundColor: colors.bg.sunken }]}>
            {TABS.map((t, i) => (
              <View key={t.id} style={styles.glyph}>
                <BarGlyph id={t.id} size={25} color={i === 0 ? colors.accent.text : colors.text.primary} />
                <Text variant="caption2" color={i === 0 ? "accent" : "primary"}>
                  {t.label}
                </Text>
              </View>
            ))}
          </View>
        </View>
        <View style={[styles.column, { backgroundColor: colors.bg.sunken }]}>
          {TABS.map((t) => (
            <BarGlyph key={t.id} id={t.id} size={22} color={colors.text.primary} />
          ))}
        </View>
        <Caption>Duo column (icons only, 22 pt)</Caption>
      </Section>
    </>
  );
}

const styles = StyleSheet.create({
  toggle: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingVertical: 6 },
  stage: { borderRadius: radius.card, borderCurve: "continuous", overflow: "hidden", padding: 12, gap: 18 },
  pair: { gap: 8 },
  // why 48 / 40: the system accessory's measured height on a 402 pt iPhone (regular) and the minimised row
  regular: { height: 48, borderRadius: radius.full, flexDirection: "row" },
  inlineRow: { flexDirection: "row", gap: 8, alignItems: "center" },
  minimised: { width: 48, height: 48, borderRadius: radius.full, alignItems: "center", justifyContent: "center" },
  inline: { flex: 1, height: 48, borderRadius: radius.full, flexDirection: "row" },
  glyphRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  glyphs: { flex: 1, flexDirection: "row", justifyContent: "space-around", paddingVertical: 8, borderRadius: radius.full, borderCurve: "continuous" },
  glyph: { alignItems: "center", gap: 2 },
  column: { alignSelf: "center", width: 84, paddingVertical: 16, borderRadius: radius.panel, borderCurve: "continuous", alignItems: "center", gap: 22 },
});
