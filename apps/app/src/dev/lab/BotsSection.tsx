/**
 * /lab?section=bots: the plush bots (presence/plush), every shape, live.
 *   &state=idle|working|sleeping|thinking|happy|talking|needsYou (or the chips) · &shape=<id> one, large
 *   &size=<pt> (default 112) · &fur=<0–1.5> · &bg=dark · &yaw=&pitch=&spin= (radians: a held pose)
 * Tap a bot: it jumps and turns round.
 */
import { useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { useTheme } from "@/design";
import { PlushBot, type PlushState, SHAPE_IDS, SHAPES, type ShapeId } from "@/presence/plush";
import { PressableScale, Text } from "@/ui";

const STATES: PlushState[] = ["idle", "working", "sleeping", "thinking", "happy", "talking", "needsYou"];

export function BotsSection() {
  const { colors } = useTheme();
  const params = useLocalSearchParams<{
    state?: string;
    shape?: string;
    size?: string;
    fur?: string;
    bg?: string;
    yaw?: string;
    pitch?: string;
    spin?: string;
  }>();
  const [state, setState] = useState<PlushState>(STATES.includes(params.state as PlushState) ? (params.state as PlushState) : "idle");
  const one = SHAPE_IDS.includes(params.shape as ShapeId) ? (params.shape as ShapeId) : null;
  const size = Number(params.size) || (one ? 300 : 112);
  const fur = params.fur ? Number(params.fur) : 1;
  const ground = params.bg === "dark" ? "#16151C" : "#EFECE8";
  const held =
    params.yaw || params.pitch || params.spin ? { yaw: Number(params.yaw) || 0, pitch: Number(params.pitch) || 0, spin: Number(params.spin) || 0 } : undefined;
  return (
    <View style={styles.wrap}>
      <View style={styles.chips}>
        {STATES.map((s) => (
          <PressableScale
            key={s}
            onPress={() => setState(s)}
            accessibilityRole="button"
            accessibilityState={{ selected: s === state }}
            style={[styles.chip, { backgroundColor: s === state ? colors.accent.solid : colors.bg.sunken }]}
          >
            <Text variant="footnote" style={{ color: s === state ? "#fff" : colors.text.primary }}>
              {s}
            </Text>
          </PressableScale>
        ))}
      </View>
      <View style={[styles.grid, { backgroundColor: ground }]}>
        {(one ? [one] : SHAPE_IDS).map((id) => (
          <View key={id} style={styles.cell}>
            <PlushBot shape={id} state={state} size={size} fur={fur} pose={held} />
            <Text variant="caption" style={{ color: params.bg === "dark" ? "#bbb" : colors.text.secondary }}>
              {SHAPES[id].label}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 12 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  chip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 99 },
  grid: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 4, borderRadius: 20, paddingVertical: 12 },
  cell: { alignItems: "center" },
});
